//! Rhythm drawn with engraved tablature: one stem per beat, beams or flags for eighths and
//! shorter notes, dots, shorter stems for half notes, and rest symbols (SMuFL glyphs).
use super::common::{max, median, min};
use super::model::RhythmMark;
use super::reader::{Char, Page, Segment};
use std::collections::BTreeSet;

pub fn rest_units(c: char) -> Option<u32> {
    Some(match c {
        '\u{e4e3}' => 32,
        '\u{e4e4}' => 16,
        '\u{e4e5}' => 8,
        '\u{e4e6}' => 4,
        '\u{e4e7}' => 2,
        '\u{e4e8}' => 1,
        _ => return None,
    })
}
pub fn flag_units(c: char) -> Option<u32> {
    Some(match c {
        '\u{e240}' | '\u{e241}' => 4,
        '\u{e242}' | '\u{e243}' => 2,
        '\u{e244}' | '\u{e245}' => 1,
        _ => return None,
    })
}
/// The ring a tab book draws around a half note's numbers (from the picture reader).
pub const HALF_RING: char = '\u{e0a3}';
pub const AUGMENTATION_DOT: char = '\u{e1e7}';

/// Position of a tab staff on the page.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub top: f64,
    pub bottom: f64,
    pub x0: f64,
    pub x1: f64,
    /// Distance between two string lines.
    pub spacing: f64,
}

/// Plausible vertical centres of a music glyph: the text box holds the font's full em, and
/// music fonts draw far above their baseline, so the glyph can sit one em above its box.
pub fn glyph_ys(c: &Char) -> [f64; 2] {
    [c.yc(), drawn_y(c)]
}
pub fn drawn_y(c: &Char) -> f64 {
    c.top - 0.9 * c.height()
}
fn near(c: &Char, y: f64, tolerance: f64) -> bool {
    glyph_ys(c).iter().any(|v| (v - y).abs() <= tolerance)
}

struct Stems {
    stems: Vec<Segment>,
    below: bool,
    /// The stems hang from the numbers themselves, as tab books print them.
    hanging: bool,
}

/// Stems below the staff, or above it if that side has more.
///
/// An editor ends every stem on one line; requiring that common end keeps out other ticks. A
/// tab book hangs each stem from the chord's lowest number, so they end where they may.
fn find_stems(page: &Page, f: &Frame) -> Stems {
    let start = |s: &Segment, below: bool| {
        if below {
            s.top - f.bottom
        } else {
            f.top - s.bottom
        }
    };
    let candidates = |below: bool| -> Stems {
        // Guitar Pro draws the stems from the numbers on their strings: only the part beside the
        // staff counts here.
        let outside = |s: &Segment| {
            let mut stem = *s;
            if below && (f.top - 0.6 * f.spacing..=f.bottom).contains(&s.top) {
                stem.top = f.bottom + 0.1 * f.spacing;
            } else if !below && (f.top..=f.bottom + 0.6 * f.spacing).contains(&s.bottom) {
                stem.bottom = f.top - 0.1 * f.spacing;
            }
            stem
        };
        let found: Vec<Segment> = page
            .segments
            .iter()
            .filter(|s| s.is_vertical())
            .map(outside)
            .filter(|s| {
                s.is_vertical()
                    && s.x0 > f.x0
                    && s.x0 < f.x1
                    && (0.5 * f.spacing..=4. * f.spacing).contains(&s.height())
                    && (0.09 * f.spacing..=3. * f.spacing).contains(&start(s, below))
            })
            .collect();
        let close = found
            .iter()
            .filter(|s| start(s, below) <= 0.25 * f.spacing)
            .count();
        let hanging = !found.is_empty() && close as f64 >= 0.3 * found.len() as f64;
        let stems = if hanging {
            found
                .into_iter()
                .filter(|s| start(s, below) <= 0.75 * f.spacing)
                .collect()
        } else {
            let end = |s: &Segment| if below { s.bottom } else { s.top };
            let step = |s: &Segment| (end(s) / (0.25 * f.spacing)).round_ties_even() as i64;
            let mut counts: Vec<(i64, usize)> = vec![];
            for s in &found {
                match counts.iter_mut().find(|c| c.0 == step(s)) {
                    Some(c) => c.1 += 1,
                    None => counts.push((step(s), 1)),
                }
            }
            let most = counts.iter().map(|c| c.1).max().unwrap_or(0);
            let common = counts
                .iter()
                .find(|c| c.1 == most)
                .map_or(0., |c| c.0 as f64 * 0.25 * f.spacing);
            found
                .into_iter()
                .filter(|s| (end(s) - common).abs() <= 0.3 * f.spacing)
                .collect()
        };
        Stems {
            stems,
            below,
            hanging,
        }
    };
    let (below, above) = (candidates(true), candidates(false));
    if !below.stems.is_empty() && !above.stems.is_empty() {
        // Staves close together: stems of the neighbour start two spaces or more away.
        let far = |s: &Stems| median(s.stems.iter().map(|x| start(x, s.below))) >= 2. * f.spacing;
        match (far(&below), far(&above)) {
            (true, false) => return above,
            (false, true) => return below,
            _ => {}
        }
    }
    if below.stems.len() >= above.stems.len() {
        below
    } else {
        above
    }
}

/// Number of a tuplet, as text or in a music font.
pub fn tuplet_number(c: char) -> Option<u32> {
    c.to_digit(10).or_else(|| {
        ('\u{e880}'..='\u{e889}')
            .contains(&c)
            .then(|| c as u32 - 0xe880)
    })
}
/// The span of a triplet / sextuplet bracket: a "3" or "6" between two strokes, straight or
/// with a hook at the end.
pub fn tuplet_span(page: &Page, digit: &Char, spacing: f64) -> Option<(f64, f64)> {
    if !matches!(tuplet_number(digit.text), Some(3 | 6)) {
        return None;
    }
    // The box of a music glyph is taller than what is drawn, near its top.
    let level = |y: f64| {
        if digit.is_music() {
            (digit.top - spacing..=digit.yc() + spacing).contains(&y)
        } else {
            (y - digit.yc()).abs() <= 0.6 * spacing
        }
    };
    let arms = || {
        let hooks = page
            .curves
            .iter()
            .filter(|s| s.height() <= spacing && s.width() >= 0.5 * spacing);
        let straight = page.segments.iter().filter(|s| s.is_horizontal());
        straight
            .chain(hooks)
            .filter(|s| level(s.yc()) && s.width() <= 8. * spacing)
    };
    let gap = 1.5 * spacing;
    let left = min(arms()
        .filter(|s| (digit.x0 - gap..=digit.x0 + 1.).contains(&s.x1))
        .map(|s| s.x0))?;
    let right = max(arms()
        .filter(|s| (digit.x1 - 1.0..=digit.x1 + gap).contains(&s.x0))
        .map(|s| s.x1))?;
    Some((left, right))
}

/// Without a bracket the number stands at the middle of a beam over exactly that many stems.
fn beamed_tuplet(
    beams: &[&Segment],
    stems: &[Segment],
    digit: &Char,
    spacing: f64,
) -> Option<(f64, f64)> {
    let number = tuplet_number(digit.text).filter(|n| matches!(n, 3 | 6))?;
    beams
        .iter()
        .filter(|b| (b.xc() - digit.xc()).abs() <= spacing)
        .map(|b| (b.x0, b.x1))
        .find(|(x0, x1)| {
            let covered = stems
                .iter()
                .filter(|s| (x0 - 2.0..=x1 + 2.).contains(&s.xc()));
            covered.count() == number as usize
        })
}

/// Dot glyphs and small filled shapes.
struct Dots<'a> {
    glyphs: Vec<&'a Char>,
    shapes: Vec<&'a Segment>,
}
impl<'a> Dots<'a> {
    fn new(page: &'a Page, spacing: f64) -> Self {
        let small = 0.1 * spacing..=0.35 * spacing;
        Self {
            glyphs: page
                .chars
                .iter()
                .filter(|c| c.text == AUGMENTATION_DOT)
                .collect(),
            shapes: page
                .curves
                .iter()
                .filter(|s| small.contains(&s.width()) && small.contains(&s.height()))
                .collect(),
        }
    }
    /// A dot just right of a stem or rest.
    fn beside(&self, x: f64, low: f64, high: f64, spacing: f64) -> bool {
        self.glyphs.iter().any(|c| {
            c.x0 > x
                && c.x0 <= x + 1.5 * spacing
                && glyph_ys(c)
                    .iter()
                    .any(|y| (low - spacing..=high + spacing).contains(y))
        }) || self.shapes.iter().any(|s| {
            s.x0 > x
                && s.x0 <= x + 1.2 * spacing
                && (low - 0.6 * spacing..=high + 0.6 * spacing).contains(&s.yc())
        })
    }
}
pub fn with_dot(units: Option<u32>, dotted: bool) -> Option<u32> {
    match units {
        Some(1) if dotted => None,
        Some(u) if dotted => Some(u * 3 / 2),
        u => u,
    }
}

/// Rhythm marks of one tab staff; empty when it has no stems.
pub fn read(page: &Page, f: &Frame) -> Vec<RhythmMark> {
    let Stems {
        stems,
        below,
        hanging,
    } = find_stems(page, f);
    if stems.is_empty() {
        return vec![];
    }
    let spacing = f.spacing;
    let end = |s: &Segment| if below { s.bottom } else { s.top };
    // Half notes have shorter stems (about two staff spaces are usual).
    let typical = median(stems.iter().map(|s| s.height())).max(1.5 * spacing);
    let usual_end = median(stems.iter().map(|s| end(s)));
    let beams: Vec<_> = page
        .curves
        .iter()
        .chain(&page.segments)
        .filter(|s| {
            (0.15 * spacing..=0.45 * spacing).contains(&s.height()) && s.width() >= 0.5 * spacing
        })
        .collect();
    let flags: Vec<_> = page
        .chars
        .iter()
        .filter_map(|c| Some((c, flag_units(c.text)?)))
        .collect();
    let rings: Vec<_> = page
        .chars
        .iter()
        .filter(|c| c.text == HALF_RING && c.top <= f.bottom && c.bottom >= f.top)
        .collect();
    let dots = Dots::new(page, spacing);
    let zone_low = min(stems.iter().map(|s| s.top)).unwrap_or(0.);
    let zone_high = max(stems.iter().map(|s| s.bottom)).unwrap_or(0.);
    // Tuplet numbers sit just beyond the beams. A bracketed "3" or "6" is read; any other
    // digit there makes the durations around it unreliable.
    let (zone_top, zone_bottom) = if below {
        (zone_high, zone_high + 1.2 * spacing)
    } else {
        (zone_low - 1.2 * spacing, zone_low)
    };
    let mut spans = vec![];
    let mut unknown = vec![];
    for c in &page.chars {
        if tuplet_number(c.text).is_some()
            && c.xc() > f.x0
            && c.xc() < f.x1
            && c.bottom >= zone_top
            && c.top <= zone_bottom
        {
            match tuplet_span(page, c, spacing)
                .or_else(|| beamed_tuplet(&beams, &stems, c, spacing))
            {
                Some(span) => spans.push(span),
                None => unknown.push(c.xc()),
            }
        }
    }
    let in_triplet = |x: f64| {
        spans
            .iter()
            .any(|(a, b)| (a - 0.3 * spacing..=b + 0.3 * spacing).contains(&x))
    };

    let mut marks = vec![];
    for stem in &stems {
        let x = stem.xc();
        let covering: BTreeSet<i64> = beams
            .iter()
            .filter(|b| {
                (b.x0 - 2.0..=b.x1 + 2.).contains(&x)
                    && b.bottom >= stem.top - 0.2 * spacing
                    && b.top <= stem.bottom + 0.2 * spacing
            })
            .map(|b| b.top.round_ties_even() as i64)
            .collect();
        let mut units = match covering.len() {
            0 => {
                let flag = flags
                    .iter()
                    .filter(|(c, _)| {
                        (-0.5 * spacing..=spacing).contains(&(c.x0 - x))
                            && near(c, end(stem), 1.5 * spacing)
                    })
                    .map(|f| f.1)
                    .min();
                let half = || {
                    rings
                        .iter()
                        .any(|c| (c.x0 - 0.3 * spacing..=c.x1 + 0.3 * spacing).contains(&x))
                        || (stem.height() <= 0.7 * typical
                            && !hanging
                            && (end(stem) - usual_end).abs() <= 0.5 * spacing)
                };
                Some(flag.unwrap_or_else(|| if half() { 16 } else { 8 }))
            }
            1 => Some(4),
            2 => Some(2),
            3 => Some(1),
            _ => None,
        };
        units = with_dot(units, dots.beside(x, stem.top, stem.bottom, spacing));
        if unknown.iter().any(|t| (t - x).abs() <= 1.5 * spacing) {
            units = None;
        }
        marks.push(RhythmMark {
            x,
            units,
            tuplet: in_triplet(x),
            is_rest: false,
            vibrato: false,
        });
    }
    let centre = (f.top + f.bottom) / 2.;
    for c in &page.chars {
        let Some(units) = rest_units(c.text) else {
            continue;
        };
        if c.xc() <= f.x0 || c.xc() >= f.x1 || !near(c, centre, 4. * spacing) {
            continue;
        }
        let [box_y, drawn] = glyph_ys(c);
        let dotted = dots.beside(
            c.x1,
            drawn.min(box_y) - spacing,
            drawn.max(box_y) + spacing,
            spacing,
        );
        marks.push(RhythmMark {
            x: c.xc(),
            units: with_dot(Some(units), dotted),
            tuplet: in_triplet(c.xc()),
            is_rest: true,
            vibrato: false,
        });
    }
    marks.sort_by(|a, b| a.x.total_cmp(&b.x));
    marks
}
