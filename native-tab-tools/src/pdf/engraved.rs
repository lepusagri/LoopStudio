//! Engraved tablature: drawn string lines with fret numbers as text, as exported by Guitar
//! Pro, MuseScore, TuxGuitar and similar editors.
use super::common::{max, min, runs, shared_bars, split_fret_number, text_of};
use super::model::{Direction, Harmonic, Link, Side, Source, TabEvent, TabSystem};
use super::notation;
use super::reader::{Char, Page, Segment, group_lines};
use super::rhythm_marks::{self, Frame, drawn_y, glyph_ys};
use super::{annotations, bar_signs};

const MIN_STRINGS: usize = 4;
const MAX_STRINGS: usize = 8;
const STACCATO: char = '\u{e4a2}';

#[derive(Clone, Copy, Debug)]
struct StaffLine {
    y: f64,
    x0: f64,
    x1: f64,
}
/// The string lines of one tab staff, top to bottom.
struct Staff {
    lines: Vec<StaffLine>,
    frame: Frame,
}
impl Staff {
    fn new(lines: Vec<StaffLine>) -> Self {
        let (first, last) = (lines[0], lines[lines.len() - 1]);
        let frame = Frame {
            top: first.y,
            bottom: last.y,
            x0: first.x0,
            x1: first.x1,
            spacing: (last.y - first.y) / (lines.len() - 1) as f64,
        };
        Self { lines, frame }
    }
    fn y(&self, string: u8) -> f64 {
        self.lines[string as usize - 1].y
    }
}

/// Merges horizontal segments on the same height into full-width lines.
fn staff_lines(page: &Page) -> Vec<StaffLine> {
    let mut horizontals: Vec<_> = page
        .segments
        .iter()
        .chain(page.curves.iter().filter(|s| !s.curved))
        .filter(|s| s.is_horizontal() && s.width() > 0.02 * page.width)
        .collect();
    let row = |s: &Segment| (s.yc() * 10.).round_ties_even();
    horizontals.sort_by(|a, b| row(a).total_cmp(&row(b)).then(a.x0.total_cmp(&b.x0)));
    let mut lines: Vec<StaffLine> = vec![];
    for s in horizontals {
        match lines.last_mut() {
            Some(last) if (last.y - s.yc()).abs() <= 0.5 && s.x0 <= last.x1 + 0.1 * page.width => {
                last.x0 = last.x0.min(s.x0);
                last.x1 = last.x1.max(s.x1);
            }
            _ => lines.push(StaffLine {
                y: s.yc(),
                x0: s.x0,
                x1: s.x1,
            }),
        }
    }
    // Short staves exist (a last bar on its own line); `staves` checks spacing and extent.
    lines.retain(|l| l.x1 - l.x0 > 0.08 * page.width);
    lines
}

/// Runs of equally spaced, equally long lines.
fn staves(lines: Vec<StaffLine>) -> Vec<Staff> {
    let mut found: Vec<Vec<StaffLine>> = vec![];
    for line in lines {
        if let Some(run) = found.last_mut() {
            let previous = run[run.len() - 1];
            let gap = line.y - previous.y;
            let first_gap = (run.len() >= 2).then(|| run[1].y - run[0].y);
            let same_extent =
                (line.x0 - previous.x0).abs() < 5. && (line.x1 - previous.x1).abs() < 5.;
            if same_extent && gap > 2. && first_gap.is_none_or(|g| (gap - g).abs() <= 0.15 * gap) {
                run.push(line);
                continue;
            }
            // A shorter line inside the staff (the thick bar of a long rest) does not split it.
            if first_gap.is_some_and(|g| gap < g)
                && line.x1 - line.x0 < 0.9 * (previous.x1 - previous.x0)
            {
                continue;
            }
        }
        found.push(vec![line]);
    }
    found
        .into_iter()
        .filter(|run| (MIN_STRINGS..=MAX_STRINGS).contains(&run.len()))
        .map(Staff::new)
        .collect()
}

/// Parentheses drawn as thin curves hugging both sides of a number.
fn drawn_parentheses(first: &Char, last: &Char, curves: &[Segment], spacing: f64) -> bool {
    let height = first.height();
    let brackets = || {
        curves.iter().filter(|c| {
            c.width() <= 0.4 * spacing
                && (0.5 * height..=1.5 * height).contains(&c.height())
                && c.top < first.bottom
                && c.bottom > first.top
        })
    };
    let (x0, x1) = (first.x0, last.x1);
    brackets().any(|c| (x0 - 0.35 * spacing..=x0 + 0.1 * spacing).contains(&c.x1))
        && brackets().any(|c| (x1 - 0.1 * spacing..=x1 + 0.35 * spacing).contains(&c.x0))
}

fn numbers_on_staff(page: &Page, staff: &Staff) -> Vec<TabEvent> {
    let f = staff.frame;
    // Fret digits are about one staff space tall; time signatures are about two.
    let candidates: Vec<_> = page
        .chars
        .iter()
        .filter(|c| {
            (f.x0..=f.x1).contains(&c.xc())
                && (f.top - 0.5 * f.spacing..=f.bottom + 0.5 * f.spacing).contains(&c.yc())
                && (c.is_digit() || "xX()".contains(c.text))
                && c.height() <= 1.6 * f.spacing
        })
        .collect();
    let mut heights: Vec<_> = candidates
        .iter()
        .filter(|c| c.is_digit())
        .map(|c| c.height())
        .collect();
    heights.sort_by(f64::total_cmp);
    // Most digits are normal notes, not grace notes.
    let typical = heights.get(3 * heights.len() / 4).copied().unwrap_or(0.);
    let mut events = vec![];
    for (i, line) in staff.lines.iter().enumerate() {
        let mut on_line: Vec<_> = candidates
            .iter()
            .copied()
            .filter(|c| (c.yc() - line.y).abs() <= 0.4 * f.spacing)
            .collect();
        on_line.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        // A grace note is printed small and can overlap the note it leads to: small and normal
        // characters are read apart, so their digits never join.
        let (small, normal): (Vec<_>, Vec<_>) = on_line
            .into_iter()
            .partition(|c| c.height() < 0.85 * typical);
        let mut found = line_numbers(&small, i as u8 + 1, true, f.spacing, &page.curves);
        found.extend(line_numbers(
            &normal,
            i as u8 + 1,
            false,
            f.spacing,
            &page.curves,
        ));
        found.sort_by(|a, b| a.x.total_cmp(&b.x));
        events.extend(found);
    }
    events
}

/// The notes characters of one size write on a string line. Digits that touch make one
/// number ("12"), or several frets when they cannot be one ("57").
fn line_numbers(
    line: &[&Char],
    string: u8,
    grace: bool,
    spacing: f64,
    curves: &[Segment],
) -> Vec<TabEvent> {
    let mut events = vec![];
    let mut i = 0;
    while i < line.len() {
        let c = line[i];
        if "xX".contains(c.text) {
            events.push(TabEvent {
                x: c.xc(),
                string,
                ..TabEvent::default()
            });
        }
        if !c.is_digit() {
            i += 1;
            continue;
        }
        let mut j = i;
        while j + 1 < line.len()
            && line[j + 1].is_digit()
            && line[j + 1].x0 - line[j].x1 < 0.3 * c.width()
        {
            j += 1;
        }
        let parenthesized =
            (i > 0 && line[i - 1].text == '(' && line.get(j + 1).is_some_and(|c| c.text == ')'))
                || drawn_parentheses(line[i], line[j], curves, spacing);
        let frets = split_fret_number(&text_of(&line[i..=j]));
        for (k, fret) in frets.iter().enumerate() {
            let x = if frets.len() == 1 {
                (line[i].x0 + line[j].x1) / 2.
            } else {
                line[i + k].xc()
            };
            events.push(TabEvent {
                x,
                string,
                fret: Some(*fret),
                parenthesized,
                grace,
                ..TabEvent::default()
            });
        }
        i = j + 1;
    }
    events
}

/// Marks each parenthesised note with whether a tie arc arrives at it: a flat curve along its
/// string that ends just before it. On the first note of a line a stub from the start counts.
fn tie_arrivals(events: &mut [TabEvent], staff: &Staff, curves: &[Segment]) {
    let (s, left) = (staff.frame.spacing, staff.frame.x0);
    for i in 0..events.len() {
        if !events[i].parenthesized {
            continue;
        }
        let (x, string) = (events[i].x, events[i].string);
        let y = staff.y(string);
        let before = max(events
            .iter()
            .filter(|e| e.string == string && e.x < x - 0.5 * s)
            .map(|e| e.x));
        let start = before.unwrap_or(left - s) - 1.5 * s;
        events[i].tie_arc = Some(curves.iter().any(|c| {
            let stub = before.is_none() && c.width() > 0.2 * s && c.x0 <= left + 2. * s;
            c.height() < 0.8 * s
                && (c.width() > s || stub)
                && (c.yc() - y).abs() <= 1.3 * s
                && (x - 2.5 * s..=x + 0.3 * s).contains(&c.x1)
                && c.x0 >= start
        }));
    }
}

/// "H" / "P" above the staff belong to the pair of notes they stand between.
fn apply_legato_marks(page: &Page, staff: &Staff, events: &mut [TabEvent]) {
    let f = staff.frame;
    let mut order: Vec<usize> = (0..events.len()).collect();
    order.sort_by(|&a, &b| {
        events[a]
            .string
            .cmp(&events[b].string)
            .then(events[a].x.total_cmp(&events[b].x))
    });
    for c in &page.chars {
        let link = match c.text {
            'H' => Link::Hammer,
            'P' => Link::Pull,
            _ => continue,
        };
        if !(f.top - 3. * f.spacing..f.top).contains(&c.yc())
            || !(f.x0..=f.x1).contains(&c.xc())
            || !is_isolated_letter(c, page)
        {
            continue;
        }
        let best = order
            .windows(2)
            .filter_map(|pair| {
                let (a, b) = (&events[pair[0]], &events[pair[1]]);
                let span = b.x - a.x;
                (a.string == b.string
                    && a.fret.is_some()
                    && b.fret.is_some()
                    && a.x < c.xc()
                    && c.xc() < b.x
                    && span <= 6. * f.spacing)
                    .then(|| (((a.x + b.x) / 2. - c.xc()).abs() + 0.5 * span, pair[1]))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((_, i)) = best {
            events[i].link = Some(link);
        }
    }
}
/// Arcs between neighbouring numbers of a string: a tie when the fret repeats, else a hammer-on
/// or pull-off. MuseScore and LilyPond print them without letters or parentheses.
fn apply_slurs(curves: &[Segment], staff: &Staff, events: &mut [TabEvent]) {
    let s = staff.frame.spacing;
    for arc in curves
        .iter()
        .filter(|c| c.height() < 0.8 * s && c.width() > 0.5 * s)
    {
        // The arc runs above its numbers; under the lowest string it can also run below.
        let pair = (1..=staff.lines.len() as u8).find_map(|string| {
            let height = staff.y(string) - arc.yc();
            let lowest = usize::from(string) == staff.lines.len();
            if !(0.2 * s..=1.2 * s).contains(&height)
                && !(lowest && (0.2 * s..=1.2 * s).contains(&-height))
            {
                return None;
            }
            let near = |x: f64, end: f64| (x - end).abs() <= 1.2 * s;
            let mut on_string: Vec<usize> = (0..events.len())
                .filter(|&i| events[i].string == string && !events[i].grace)
                .collect();
            on_string.sort_by(|&a, &b| events[a].x.total_cmp(&events[b].x));
            on_string
                .windows(2)
                .map(|w| (w[0], w[1]))
                .find(|&(a, b)| near(events[a].x, arc.x0) && near(events[b].x, arc.x1))
        });
        let Some((a, b)) = pair else {
            continue;
        };
        let (Some(from), Some(to)) = (events[a].fret, events[b].fret) else {
            continue;
        };
        if from == to {
            events[b].parenthesized = true;
        } else if events[b].link.is_none() {
            events[b].link = Some(if to > from { Link::Hammer } else { Link::Pull });
        }
    }
}
/// Not part of a word such as "Post-Chorus" or "P.M.".
fn is_isolated_letter(c: &Char, page: &Page) -> bool {
    let touching = 0.0..0.5 * c.width();
    !page.chars.iter().any(|o| {
        !std::ptr::eq(o, c)
            && (o.yc() - c.yc()).abs() < 0.3 * c.height()
            && (o.text.is_alphabetic() || o.text == '.')
            && (touching.contains(&(o.x0 - c.x1)) || touching.contains(&(c.x0 - o.x1)))
    })
}

/// Bar lines that a tie crosses from a note into an empty bar (the tied note is not printed,
/// and a whole note has no stem).
fn ties_into_empty_bars(
    curves: &[Segment],
    staff: &Staff,
    events: &[TabEvent],
    bars: &[f64],
) -> Vec<f64> {
    let s = staff.frame.spacing;
    bars.windows(2)
        .filter(|w| !events.iter().any(|e| (w[0]..w[1]).contains(&e.x)))
        .map(|w| w[0])
        .filter(|&bar| {
            staff.lines.iter().enumerate().any(|(i, line)| {
                let on_string = events
                    .iter()
                    .filter(|e| e.string as usize == i + 1 && e.fret.is_some() && e.x < bar);
                max(on_string.map(|e| e.x)).is_some_and(|last| {
                    curves.iter().any(|c| {
                        c.height() < 0.8 * s
                            && (line.y - 1.2 * s..=line.y).contains(&c.yc())
                            && last < c.x0
                            && c.x0 < bar
                            && bar < c.x1 - 0.3 * s
                    })
                })
            })
        })
        .collect()
}

/// Grace notes become part of the note of the next column on their string. Returns the other
/// events and the x of the grace columns, whose slashed stems are no beats.
fn attach_grace_notes(events: Vec<TabEvent>, spacing: f64) -> (Vec<TabEvent>, Vec<f64>) {
    let (graces, mut normal): (Vec<_>, Vec<_>) = events.into_iter().partition(|e| e.grace);
    for grace in &graces {
        let Some(column) = min(normal.iter().filter(|e| e.x > grace.x).map(|e| e.x)) else {
            continue;
        };
        let main = normal.iter_mut().find(|e| {
            e.string == grace.string && (e.x - column).abs() <= 0.5 * spacing && e.fret.is_some()
        });
        if let Some(main) = main
            && main.technique.grace_fret.is_none()
            && grace.fret.is_some()
        {
            main.technique.grace_fret = grace.fret;
            if matches!(main.link, Some(Link::Hammer | Link::Pull)) {
                main.technique.grace_hammer = true; // the legato comes from the grace note
                main.link = None;
            }
        }
    }
    let columns = graces
        .iter()
        .map(|g| g.x)
        .filter(|x| !normal.iter().any(|e| (e.x - x).abs() <= 0.5 * spacing))
        .collect();
    (normal, columns)
}

/// Staccato dots above the staff mark the notes of the column below them.
fn apply_staccato(page: &Page, f: &Frame, events: &mut [TabEvent]) {
    for c in page.chars.iter().filter(|c| c.text == STACCATO) {
        let zone = f.top - 3. * f.spacing..=f.top + 0.3 * f.spacing;
        if !glyph_ys(c).iter().any(|y| zone.contains(y)) {
            continue;
        }
        let distance = |e: &TabEvent| (e.x - c.xc()).abs();
        let column = events
            .iter()
            .filter(|e| distance(e) <= 0.6 * f.spacing)
            .min_by(|a, b| distance(a).total_cmp(&distance(b)))
            .map(|e| e.x);
        for event in events.iter_mut() {
            if column.is_some_and(|x| (event.x - x).abs() <= 0.3 * f.spacing)
                && distance(event) <= 0.6 * f.spacing
            {
                event.technique.staccato = true;
            }
        }
    }
}

/// Dashed ranges: "let ring" / "P.M." under the staff, "PH" / "AH" / "N.H." over it.
fn apply_effect_ranges(page: &Page, placed: &mut [(TabSystem, Staff)]) {
    const MARKS: [(&str, bool); 5] = [
        ("letring", false),
        ("P.M.", false),
        ("PH", true),
        ("AH", true),
        ("N.H.", true),
    ];
    for line in group_lines(&page.chars) {
        let text: Vec<char> = line.chars.iter().map(|c| c.text).collect();
        let (height, yc) = (line.height(), line.yc());
        for (mark, above) in MARKS {
            let letters: Vec<char> = mark.chars().collect();
            let found = (0..text.len()).filter(|&i| text[i..].starts_with(&letters));
            for start in found {
                let word = &line.chars[start..start + letters.len()];
                let (first, last) = (word[0], word[word.len() - 1]);
                // Letters over two note pairs are no mark; a mark above is a word of its own.
                let spread = word.windows(2).any(|w| w[1].x0 - w[0].x1 > height);
                let touching = |gap: f64| (0.0..0.5 * height).contains(&gap);
                let previous = start.checked_sub(1).map(|i| line.chars[i]);
                let part_of_word = previous
                    .is_some_and(|c| c.text.is_alphabetic() && touching(first.x0 - c.x1))
                    || line
                        .chars
                        .get(start + letters.len())
                        .is_some_and(|c| c.text.is_alphabetic() && touching(c.x0 - last.x1));
                if spread || (above && part_of_word) {
                    continue;
                }
                let distance = |s: &Staff| {
                    if above {
                        s.frame.top - yc
                    } else {
                        yc - s.frame.bottom
                    }
                };
                let owner = placed
                    .iter_mut()
                    .filter(|(_, s)| distance(s) > 0. && distance(s) < 8. * s.frame.spacing)
                    .min_by(|a, b| distance(&a.1).total_cmp(&distance(&b.1)));
                let Some((system, staff)) = owner else {
                    continue;
                };
                let spacing = staff.frame.spacing;
                let mut end = last.x1;
                let mut dashes: Vec<_> = page
                    .segments
                    .iter()
                    .filter(|s| (s.yc() - yc).abs() <= 0.6 * height && s.x0 >= end - 1.)
                    .collect();
                dashes.sort_by(|a, b| a.x0.total_cmp(&b.x0));
                for dash in dashes {
                    if dash.x0 - end > 1.5 * spacing {
                        break;
                    }
                    end = end.max(dash.x1);
                }
                for event in &mut system.events {
                    if !(first.x0 - spacing..=end).contains(&event.x)
                        || (above && event.fret.is_none())
                    {
                        continue;
                    }
                    let technique = &mut event.technique;
                    match mark {
                        "letring" => technique.let_ring = true,
                        "P.M." => technique.palm_mute = true,
                        "PH" => technique.harmonic = Some(Harmonic::Pinch),
                        "AH" => technique.harmonic = Some(Harmonic::Artificial),
                        _ => technique.harmonic = Some(Harmonic::Natural),
                    }
                }
            }
        }
    }
}

/// Vertical arrows and wavy arpeggio lines across the staff, as (x, stroke). An arrow towards
/// the high strings is played from low to high: a downstroke.
fn strum_arrows(page: &Page, f: &Frame) -> Vec<(f64, Direction)> {
    let s = f.spacing;
    let head = |c: &Char| match c.text {
        '\u{eb78}' => Some(Direction::Down),
        '\u{eb7c}' => Some(Direction::Up),
        _ => None,
    };
    let heads: Vec<_> = page
        .chars
        .iter()
        .filter_map(|c| Some((c, head(c)?)))
        .filter(|(c, _)| {
            (f.x0..=f.x1).contains(&c.xc()) && (f.top - 3. * s..=f.bottom + 3. * s).contains(&c.top)
        })
        .collect();
    let mut arrows: Vec<(f64, Direction)> = page
        .segments
        .iter()
        .filter(|l| l.is_vertical() && l.bottom >= f.top && l.top <= f.bottom && l.height() >= s)
        .filter_map(|l| {
            let found = heads
                .iter()
                .find(|(c, _)| (c.xc() - l.xc()).abs() <= 0.6 * s)?;
            Some((l.xc(), found.1))
        })
        .collect();
    let mut wiggles: Vec<_> = page
        .chars
        .iter()
        .filter(|c| {
            ('\u{eaa9}'..='\u{eaae}').contains(&c.text)
                && (f.x0..=f.x1).contains(&c.xc())
                && (f.top - s..=f.bottom + s).contains(&c.yc())
        })
        .collect();
    wiggles.sort_by(|a, b| a.xc().total_cmp(&b.xc()));
    for group in runs(wiggles, |group, c| c.xc() - group[0].xc() <= 0.5 * s) {
        let (arrow, line): (Vec<&Char>, Vec<&Char>) =
            group.iter().partition(|c| c.text >= '\u{eaad}');
        if line.is_empty() {
            continue;
        }
        let middle = line.iter().map(|c| c.yc()).sum::<f64>() / line.len() as f64;
        let up = arrow.first().is_some_and(|a| a.yc() > middle);
        let x = group.iter().map(|c| c.xc()).sum::<f64>() / group.len() as f64;
        arrows.push((x, if up { Direction::Up } else { Direction::Down }));
    }
    arrows
}
/// A strum arrow applies to the chord just right of it.
fn apply_strums(arrows: &[(f64, Direction)], events: &mut [TabEvent], spacing: f64) {
    for (x, stroke) in arrows {
        let following = |e: &TabEvent| e.x > *x && e.x - x <= 2.5 * spacing;
        let Some(nearest) = min(events.iter().filter(|e| following(e)).map(|e| e.x)) else {
            continue;
        };
        for event in events.iter_mut() {
            if following(event) && event.x - nearest <= 0.5 * spacing {
                event.technique.stroke = Some(*stroke);
            }
        }
    }
}

/// The fret number whose edge is next to a point: left of it or right of it.
fn note_beside(events: &[TabEvent], staff: &Staff, x: f64, y: f64, left: bool) -> Option<usize> {
    let s = staff.frame.spacing;
    events
        .iter()
        .enumerate()
        .filter_map(|(i, e)| {
            // Fret digits are about 0.6 to 0.7 spaces wide.
            let half = if e.fret? >= 10 { 0.66 } else { 0.33 } * s;
            let gap = if left {
                x - (e.x + half)
            } else {
                (e.x - half) - x
            };
            ((staff.y(e.string) - y).abs() <= 0.6 * s && (-0.3 * s..=0.8 * s).contains(&gap))
                .then_some((gap, i))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|found| found.1)
}

/// Slides drawn as short oblique strokes beside fret numbers: between two notes a slide
/// (legato when a slur spans both), after one a slide out, before one a slide in.
fn apply_slides(page: &Page, staff: &Staff, events: &mut [TabEvent]) {
    let f = staff.frame;
    let s = f.spacing;
    for stroke in &page.segments {
        let Some(rising) = stroke.rising else {
            continue;
        };
        if !(0.3 * s..=8. * s).contains(&stroke.width())
            || !(0.15 * s..=1.2 * s).contains(&stroke.height())
            || stroke.x0 < f.x0
            || stroke.x1 > f.x1
            || stroke.bottom < f.top - 0.5 * s
            || stroke.top > f.bottom + s
        {
            continue;
        }
        let (left_y, right_y) = if rising {
            (stroke.bottom, stroke.top)
        } else {
            (stroke.top, stroke.bottom)
        };
        let before = note_beside(events, staff, stroke.x0, left_y, true);
        let after = note_beside(events, staff, stroke.x1, right_y, false);
        match (before, after) {
            (Some(a), Some(b)) if events[a].string == events[b].string => {
                let (from, to, y) = (events[a].x, events[b].x, staff.y(events[a].string));
                // The slur may arch over a chord at the target, so only its ends are checked.
                let slurred = page.curves.iter().any(|c| {
                    (c.x0 - from).abs() <= 0.8 * s
                        && (c.x1 - to).abs() <= 0.8 * s
                        && c.top >= f.top - 3. * s
                        && c.bottom <= y
                });
                events[b].link = Some(if slurred {
                    Link::Slide
                } else {
                    Link::ShiftSlide
                });
            }
            (Some(_), Some(_)) => {}
            _ if stroke.width() > 2.5 * s => {} // too long for a slide in or out
            (Some(a), None) => {
                events[a].technique.slide_out = Some(if rising {
                    Direction::Up
                } else {
                    Direction::Down
                })
            }
            (None, Some(b)) => {
                events[b].technique.slide_in = Some(if rising { Side::Below } else { Side::Above })
            }
            (None, None) => {}
        }
    }
}

/// Semitones of the amount printed above a bend arrow; a whole tone when unreadable.
fn bend_amount(page: &Page, head: &Segment, spacing: f64) -> u8 {
    let mut near: Vec<_> = page
        .chars
        .iter()
        .filter(|c| {
            !c.is_music()
                && (c.xc() - head.xc()).abs() <= 0.8 * spacing
                && c.top >= head.top - 2. * spacing
                && c.bottom <= head.top + 0.3 * spacing
        })
        .collect();
    near.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    match text_of(&near).trim().to_lowercase().as_str() {
        "¼" | "1/4" | "½" | "1/2" => 1,
        "1½" | "11/2" => 3,
        "2" => 4,
        _ => 2,
    }
}

/// Bend arrows: a stroke ending in a filled arrowhead. Up from a note: a bend (curved) or
/// pre-bend (straight); down: the release of the bend before it. A curve starting on a stem
/// without a fret bends the note tied over from before.
fn apply_bends(page: &Page, staff: &Staff, events: &mut Vec<TabEvent>, stems: &[f64]) {
    let f = staff.frame;
    let s = f.spacing;
    let small = 0.3 * s..=0.8 * s;
    let heads = page.curves.iter().filter(|c| {
        small.contains(&c.width())
            && small.contains(&c.height())
            && (f.top - 4. * s..=f.bottom).contains(&c.top)
            && (f.x0..=f.x1).contains(&c.x0)
    });
    let strokes: Vec<_> = page
        .curves
        .iter()
        .chain(&page.segments)
        .filter(|l| l.width().max(l.height()) >= 0.8 * s && l.height() >= 0.5 * s)
        .collect();
    let mut releases: Vec<&Segment> = vec![];
    for head in heads {
        let covers = |l: &Segment| (l.x0 - 0.2 * s..=l.x1 + 0.2 * s).contains(&head.xc());
        // The stroke can end at the base of the head or go on into it.
        let starts_in_head = |l: &Segment| {
            (head.top - 0.2 * s..=head.bottom + 0.2 * s).contains(&l.top)
                && l.bottom > head.bottom + 0.5 * s
        };
        let up = strokes
            .iter()
            .find(|l| (l.top - head.bottom).abs() <= 0.2 * s && covers(l))
            .or_else(|| strokes.iter().find(|l| starts_in_head(l) && covers(l)));
        let Some(up) = up else {
            let down = strokes
                .iter()
                .find(|l| (l.bottom - head.top).abs() <= 0.2 * s && covers(l));
            releases.extend(down);
            continue;
        };
        let straight = up.width() < 0.2 * s;
        let origin = if straight { up.xc() } else { up.x0 };
        let from_string = |y: f64| (y - 1.2 * s..=y + 0.5 * s).contains(&up.bottom);
        let note = events
            .iter_mut()
            .filter(|e| {
                let reach = if straight {
                    -0.5 * s..=0.5 * s
                } else {
                    -1.5 * s..=1.8 * s
                };
                e.fret.is_some()
                    && from_string(staff.y(e.string))
                    && reach.contains(&(origin - e.x))
            })
            .min_by(|a, b| (origin - a.x).abs().total_cmp(&(origin - b.x).abs()));
        if let Some(note) = note {
            note.technique.bend_semitones = bend_amount(page, head, s);
            note.technique.bend_pre = straight;
        } else if !straight && let Some(mut tied) = tied_bend(events, stems, staff, up, origin) {
            tied.technique.bend_semitones = bend_amount(page, head, s);
            events.push(tied);
        }
    }
    for down in releases {
        let x = down.x0;
        let bent = |e: &TabEvent| e.technique.bend_semitones > 0;
        let near = (0..events.len())
            .filter(|&i| bent(&events[i]) && (events[i].x - x).abs() <= 1.8 * s)
            .min_by(|&a, &b| (events[a].x - x).abs().total_cmp(&(events[b].x - x).abs()));
        // A release after a held bend: the last bend before it with nothing struck in between.
        let found = near.or_else(|| {
            (0..events.len())
                .filter(|&i| {
                    let e = &events[i];
                    bent(e)
                        && e.x <= x + 0.5 * s
                        && !events
                            .iter()
                            .any(|o| o.string == e.string && o.x > e.x && o.x <= x)
                })
                .max_by(|&a, &b| events[a].x.total_cmp(&events[b].x))
        });
        if let Some(i) = found {
            events[i].technique.bend_release = true;
        }
    }
}
/// The tied note a bend starts on: a stem with no fret just left of the curve, holding the
/// fret struck before it on the string the curve rises from.
fn tied_bend(
    events: &[TabEvent],
    stems: &[f64],
    staff: &Staff,
    up: &Segment,
    origin: f64,
) -> Option<TabEvent> {
    let s = staff.frame.spacing;
    let stem = max(stems.iter().copied().filter(|x| {
        (-0.5 * s..=1.8 * s).contains(&(origin - x))
            && !events.iter().any(|e| (e.x - x).abs() <= 0.6 * s)
    }))?;
    let (string, _) = staff
        .lines
        .iter()
        .enumerate()
        .filter(|(_, l)| (l.y - 1.2 * s..=l.y + 0.5 * s).contains(&up.bottom))
        .min_by(|a, b| {
            (a.1.y - up.bottom)
                .abs()
                .total_cmp(&(b.1.y - up.bottom).abs())
        })?;
    let string = string as u8 + 1;
    let struck = events
        .iter()
        .filter(|e| e.string == string && e.fret.is_some() && e.x < stem)
        .max_by(|a, b| a.x.total_cmp(&b.x))?;
    Some(TabEvent {
        x: stem,
        string,
        fret: struck.fret,
        parenthesized: true,
        ..TabEvent::default()
    })
}

/// Wavy lines above the staff give vibrato to the notes under them; returns their x ranges.
fn apply_vibrato(page: &Page, all: &[f64], f: &Frame, events: &mut [TabEvent]) -> Vec<(f64, f64)> {
    let s = f.spacing;
    let mut wiggles: Vec<_> = page
        .chars
        .iter()
        .filter(|c| ('\u{eaa0}'..='\u{eabf}').contains(&c.text))
        .collect();
    wiggles.sort_by(|a, b| {
        a.top
            .round_ties_even()
            .total_cmp(&b.top.round_ties_even())
            .then(a.x0.total_cmp(&b.x0))
    });
    let mut ranges = vec![];
    for group in runs(wiggles, |g, c| {
        let last = g[g.len() - 1];
        (last.top - c.top).abs() < 1. && c.x0 - last.x1 < s
    }) {
        let y = drawn_y(group[0]);
        let owner = min(all.iter().copied().filter(|top| *top >= y - s));
        if owner != Some(f.top) || !(0.0..=5. * s).contains(&(f.top - y)) {
            continue;
        }
        let range = (group[0].x0 - 0.5 * s, group[group.len() - 1].x1);
        for event in events.iter_mut() {
            event.technique.vibrato |= (range.0..=range.1).contains(&event.x);
        }
        ranges.push(range);
    }
    ranges
}

/// Tuning letters left of the staff, if there is one for every string.
fn labels(page: &Page, staff: &Staff) -> Vec<String> {
    let s = staff.frame.spacing;
    let mut labels = vec![];
    for line in &staff.lines {
        let mut near: Vec<_> = page
            .chars
            .iter()
            .filter(|c| {
                c.x1 <= line.x0 + 1.
                    && line.x0 - c.x0 < 6. * s
                    && (c.yc() - line.y).abs() <= 0.4 * s
            })
            .collect();
        near.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        let text = text_of(&near);
        if !text.starts_with(|c: char| ('A'..='H').contains(&c.to_ascii_uppercase())) {
            return vec![];
        }
        labels.push(text);
    }
    labels
}

/// The bar numbers printed just above the staff at the start of each bar.
fn measure_numbers(page: &Page, f: &Frame, bars: &[f64]) -> Vec<Option<u32>> {
    let s = f.spacing;
    let mut digits: Vec<_> = page
        .chars
        .iter()
        .filter(|c| c.is_digit() && (f.top - 1.5 * s..f.top - 0.2 * s).contains(&c.yc()))
        .collect();
    digits.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    let numbers: Vec<(f64, u32)> = runs(digits, |run, c| {
        let last = run[run.len() - 1];
        c.x0 - last.x1 < 0.3 * c.width() && (c.yc() - last.yc()).abs() < 1.
    })
    .iter()
    .filter_map(|run| Some((run[0].x0, text_of(run).parse().ok()?)))
    .collect();
    bars[..bars.len() - 1]
        .iter()
        .map(|bar| {
            let mut near = numbers.iter().filter(|(x, _)| (x - bar).abs() <= 1.2 * s);
            match (near.next(), near.next()) {
                (Some(n), None) => Some(n.1),
                _ => None,
            }
        })
        .collect()
}

/// Drops the staff margins that are no bars: the space before a repeat opening the line, and
/// a time signature at the end that only announces the next line's.
fn trim_margins(
    bars: &mut Vec<f64>,
    signatures: &mut Vec<(f64, u8, u8)>,
    repeat_starts: &[f64],
    events: &[TabEvent],
    spacing: f64,
) {
    let empty = |start: f64, end: f64| {
        end - start < 6. * spacing && !events.iter().any(|e| (start..end).contains(&e.x))
    };
    // The thick and the thin stroke of the repeat can count as two bar lines.
    let opening = (1..bars.len().saturating_sub(1))
        .take(2)
        .find(|&i| repeat_starts.contains(&bars[i]) && empty(bars[0], bars[i]));
    if let Some(i) = opening {
        bars.drain(..i);
    }
    let last = bars.len() - 1;
    if last >= 2
        && empty(bars[last - 1], bars[last])
        && signatures.iter().any(|s| s.0 >= bars[last - 1])
    {
        signatures.retain(|s| s.0 < bars[last - 1]);
        bars.pop();
    }
}

/// The staff of standard notation printed with a tab staff: five narrower lines of the same
/// length above it. Returns its frame and the lower end of what is printed above it.
fn notation_above(staves: &[Staff], tab: usize) -> Option<(Frame, f64)> {
    let (above, f) = (staves.get(tab.checked_sub(1)?)?, staves[tab].frame);
    let n = above.frame;
    let paired = above.lines.len() == 5
        && n.spacing < 0.9 * f.spacing
        && f.top - n.bottom <= 20. * n.spacing
        && (n.x0 - f.x0).abs() <= n.spacing
        && (n.x1 - f.x1).abs() <= n.spacing;
    let ceiling = tab.checked_sub(2).map_or(0., |i| staves[i].frame.bottom);
    paired.then_some((n, ceiling))
}

fn read_staff(
    page: &Page,
    staff: &Staff,
    notation: Option<(Frame, f64)>,
    tops: &[f64],
    source: Source,
) -> TabSystem {
    let f = staff.frame;
    let s = f.spacing;
    let mut events = numbers_on_staff(page, staff);
    tie_arrivals(&mut events, staff, &page.curves);
    apply_legato_marks(page, staff, &mut events);
    let mut rhythm = rhythm_marks::read(page, &f);
    let stems: Vec<f64> = rhythm.iter().filter(|m| !m.is_rest).map(|m| m.x).collect();
    apply_bends(page, staff, &mut events, &stems);
    apply_slides(page, staff, &mut events);
    apply_slurs(&page.curves, staff, &mut events);
    let vibrato = apply_vibrato(page, tops, &f, &mut events);
    apply_staccato(page, &f, &mut events);
    let (mut events, grace_columns) = attach_grace_notes(events, s);
    let arrows = strum_arrows(page, &f);
    apply_strums(&arrows, &mut events, s);
    rhythm.retain(|m| !grace_columns.iter().any(|g| (m.x - g).abs() <= 0.6 * s));
    for mark in rhythm.iter_mut().filter(|m| !m.is_rest) {
        mark.vibrato = vibrato.iter().any(|(a, b)| (*a..=*b).contains(&mark.x));
    }

    let bar_lines = page
        .segments
        .iter()
        .filter(|v| {
            v.is_vertical()
                && v.top <= f.top + 0.3 * s
                && v.bottom >= f.bottom - 0.3 * s
                && (f.x0 - 1.0..=f.x1 + 1.).contains(&v.x0)
                && !arrows.iter().any(|(x, _)| (v.xc() - x).abs() < 1.)
        })
        .map(Segment::xc)
        .collect();
    let digit_width = 0.6 * s;
    let drawn = shared_bars(&[bar_lines], 0.5 * digit_width);
    let mut bars = drawn.clone();
    if bars.first().is_none_or(|x| x - f.x0 > digit_width) {
        bars.insert(0, f.x0);
    }
    if f.x1 - bars[bars.len() - 1] > digit_width {
        bars.push(f.x1);
    }
    let mut time_signatures = bar_signs::time_signatures(page, &f);
    if let Some((n, ceiling)) = notation {
        if time_signatures.is_empty() {
            time_signatures = bar_signs::time_signatures(page, &n);
        }
        let mut written = notation::read(page, &n, ceiling, f.top - 0.5 * s);
        if !written.is_empty() {
            let columns: Vec<f64> = events.iter().map(|e| e.x).collect();
            notation::align(&mut written, &columns, 1.2 * s);
            rhythm = written;
        }
    }
    let (starts, ends) = bar_signs::repeat_signs(page, &f, &drawn);
    trim_margins(&mut bars, &mut time_signatures, &starts, &events, s);
    let (signs, jumps) = bar_signs::navigation_marks(page, &f);
    let next_top = min(tops.iter().copied().filter(|t| *t > f.bottom)).unwrap_or(page.height);
    let notes: Vec<f64> = events.iter().map(|e| e.x).collect();
    TabSystem {
        page: page.number,
        strings: staff.lines.len(),
        start_x: f.x0,
        end_x: f.x1,
        char_width: digit_width,
        labels: labels(page, staff),
        source,
        bar_numbers: measure_numbers(page, &f, &bars),
        rhythm,
        sections: annotations::section_labels(page, &f),
        lyrics: annotations::lyrics(page, &f),
        dynamics: annotations::dynamics(page, &f),
        hairpins: annotations::hairpins(page, &f, next_top),
        tied_bars: ties_into_empty_bars(&page.curves, staff, &events, &bars),
        time_signatures,
        tempos: bar_signs::tempo_marks(page, &f),
        signs,
        jumps,
        repeat_starts: starts,
        repeat_ends: bar_signs::repeat_counts(page, &f, &ends),
        rest_counts: bar_signs::rest_counts(page, &f, &bars, &notes, &ends),
        endings: bar_signs::voltas(page, &f, &bars),
        bars,
        events,
    }
}

/// Tab staves on the page; staves without fret numbers are kept as rest bars.
pub fn extract(page: &Page, source: Source) -> Vec<TabSystem> {
    let staves = staves(staff_lines(page));
    let tops: Vec<f64> = staves.iter().map(|s| s.frame.top).collect();
    let notation: Vec<Option<(Frame, f64)>> = (0..staves.len())
        .map(|i| notation_above(&staves, i))
        .collect();
    let mut placed: Vec<(TabSystem, Staff)> = staves
        .into_iter()
        .zip(&notation)
        .map(|(staff, above)| (read_staff(page, &staff, *above, &tops, source), staff))
        .collect();
    // Standard notation is no empty bass tab.
    let mut i = 0;
    placed.retain(|(system, _)| {
        i += 1;
        !system.events.is_empty() || notation.get(i).is_none_or(Option::is_none)
    });
    apply_effect_ranges(page, &mut placed);
    let mut systems: Vec<TabSystem> = placed.into_iter().map(|p| p.0).collect();
    // MuseScore draws every tie as an arc and puts ghost notes in parentheses, so there a
    // parenthesised note no arc reaches is a ghost note even when it repeats the fret.
    let musescore = page.fonts.iter().any(|f| {
        ["Leland", "Edwin", "Bravura"]
            .iter()
            .any(|n| f.starts_with(n))
    });
    let draws_arcs = musescore
        || systems
            .iter()
            .flat_map(|s| &s.events)
            .any(|e| e.tie_arc == Some(true));
    if !draws_arcs {
        for event in systems.iter_mut().flat_map(|s| &mut s.events) {
            event.tie_arc = None;
        }
    }
    systems
}
