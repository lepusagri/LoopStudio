//! Text tablature such as `e|--0--3h5--|`.
use super::bar_signs::{Navigation, navigation};
use super::common::{
    max, median, min, pattern, phrases, repeat_count, shared_bars, split_fret_number, text_of,
};
use super::metadata::{line_text, tempo_from_text};
use super::model::{Direction, Harmonic, Link, Side, Source, TabEvent, TabSystem};
use super::reader::{Char, Page, TextLine, group_lines};

const BODY_CHARS: &str = "-0123456789|hpbrs/\\~xX()<>.:*^=+tTo";
/// Repeat dots written against a bar line: "|:--" opens a repeat, "--:|" closes it.
const REPEAT_DOTS: &str = ":*o";
/// Share of unknown symbols tolerated in a tab line; they are skipped.
const MAX_UNKNOWN_RATIO: f64 = 0.15;
const MIN_STRINGS: usize = 4;
const MAX_STRINGS: usize = 8;

pattern!(LABEL, r"^[A-Ha-h][#b]?$");
pattern!(PROSE, r"[A-Za-z]{3,}");
pattern!(
    SECTION,
    r"(?i)^\s*\[?\s*((?:intro|verse|strophe|pre-?chorus|chorus|refrain|post-?chorus|bridge|solo|outro|interlude|zwischenspiel|riff|breakdown|instrumental|refr[aã]o|estrofe|ponte)\b[^\]:]*?)\s*\]?\s*:?\s*$"
);
// "PM----|", "P.M. - - -", "let ring---" on a line of their own above the tab.
pattern!(RANGE, r"(?i)P\.?M\.?|let\s*ring|l\.r\.?");

/// One tab string: its label and the characters from the first bar line or dash on.
type Row<'a> = (String, Vec<&'a Char>);
type Marks<T> = Vec<(f64, T)>;

fn is_dashy(text: &str) -> bool {
    let dashes = text.matches('-').count();
    dashes >= 6 && dashes as f64 / text.chars().count() as f64 >= 0.35
}

fn split_tab_line<'a>(line: &TextLine<'a>) -> Option<Row<'a>> {
    let first = line.chars.iter().position(|c| "|-".contains(c.text))?;
    let label = text_of(&line.chars[..first]);
    if !label.is_empty() && !LABEL.is_match(&label) {
        return None;
    }
    let mut body = line.chars[first..].to_vec();
    // Annotations such as "x4" follow after a wide gap.
    let unit = median(body.iter().map(|c| c.width()));
    if let Some(end) = (1..body.len()).find(|&i| body[i].x0 - body[i - 1].x1 > 2. * unit) {
        body.truncate(end);
    }
    let text = text_of(&body);
    if !is_dashy(&text) || PROSE.is_match(&text) {
        return None;
    }
    let unknown = body.iter().filter(|c| !BODY_CHARS.contains(c.text)).count();
    (unknown as f64 / body.len() as f64 <= MAX_UNKNOWN_RATIO).then_some((label, body))
}

/// Events and bar lines read from one tab string.
#[derive(Default)]
struct StringMarks {
    events: Vec<TabEvent>,
    bars: Vec<f64>,
    repeat_starts: Vec<f64>,
    repeat_ends: Vec<f64>,
}

struct StringReader<'a> {
    chars: &'a [&'a Char],
    unit: f64,
}
impl StringReader<'_> {
    fn at(&self, i: usize) -> char {
        self.chars.get(i).map_or('\0', |c| c.text)
    }
    fn before(&self, i: usize) -> char {
        i.checked_sub(1).map_or('\0', |i| self.at(i))
    }
    /// Adjacent digits starting at `i`, and the next index.
    fn number(&self, i: usize) -> (String, usize) {
        let mut j = i;
        while self.at(j + 1).is_ascii_digit()
            && self.chars[j + 1].x0 - self.chars[j].x1 < 0.3 * self.unit
        {
            j += 1;
        }
        (text_of(&self.chars[i..=j]), j + 1)
    }
    /// The optional target fret and release after "b"; returns the next index.
    fn bend(&self, mut i: usize, event: &mut TabEvent) -> usize {
        let mut semitones = 2;
        if self.at(i) == '(' {
            i += 1;
        }
        if self.at(i).is_ascii_digit() {
            let (text, next) = self.number(i);
            i = next;
            let delta = text.parse::<i64>().unwrap_or(0) - i64::from(event.fret.unwrap_or(0));
            if (1..=4).contains(&delta) {
                semitones = delta as u8;
            }
        }
        if self.at(i) == ')' {
            i += 1;
        }
        if self.at(i) == 'r' {
            event.technique.bend_release = true;
            i += 1;
            if self.at(i).is_ascii_digit() {
                i = self.number(i).1;
            }
        }
        event.technique.bend_semitones = semitones;
        i
    }
    fn read(&self, string: u8) -> StringMarks {
        let mut out = StringMarks::default();
        let (mut link, mut slide_in, mut tapped) = (None, None, false);
        let ends_note = |c: char| c.is_ascii_digit() || ")>".contains(c);
        let starts_note = |c: char| c.is_ascii_digit() || "(<".contains(c);
        let mut i = 0;
        while i < self.chars.len() {
            let (char, before, after) = (self.chars[i], self.before(i), self.at(i + 1));
            let after_note =
                ends_note(before) && out.events.last().is_some_and(|e| e.fret.is_some());
            match char.text {
                '0'..='9' => {
                    let (text, next) = self.number(i);
                    let frets = split_fret_number(&text);
                    for (k, fret) in frets.iter().enumerate() {
                        let mut event = TabEvent {
                            x: self.chars[if frets.len() > 1 { i + k } else { i }].x0,
                            string,
                            fret: Some(*fret),
                            parenthesized: before == '(' && self.at(next) == ')',
                            link: link.take(),
                            ..TabEvent::default()
                        };
                        event.technique.slide_in = slide_in.take();
                        event.technique.harmonic =
                            (before == '<' && self.at(next) == '>').then_some(Harmonic::Natural);
                        event.technique.tapped = std::mem::take(&mut tapped);
                        out.events.push(event);
                    }
                    i = next;
                    continue;
                }
                'x' | 'X' => {
                    out.events.push(TabEvent {
                        x: char.x0,
                        string,
                        link: link.take(),
                        ..TabEvent::default()
                    });
                    (slide_in, tapped) = (None, false);
                }
                'p' if after_note && after == 'b' => {
                    // "7pb9": bent before picking
                    let event = out.events.last_mut().expect("after a note");
                    i = self.bend(i + 2, event);
                    event.technique.bend_pre = true;
                    continue;
                }
                '/' | '\\' if after_note && !starts_note(after) => {
                    out.events
                        .last_mut()
                        .expect("after a note")
                        .technique
                        .slide_out = Some(if char.text == '/' {
                        Direction::Up
                    } else {
                        Direction::Down
                    });
                }
                '/' | '\\' if !ends_note(before) && starts_note(after) => {
                    slide_in = Some(if char.text == '/' {
                        Side::Below
                    } else {
                        Side::Above
                    });
                }
                'h' => link = Some(Link::Hammer),
                'p' => link = Some(Link::Pull),
                '/' | '\\' | 's' => link = Some(Link::Slide),
                't' | 'T' if after.is_ascii_digit() => tapped = true,
                'b' if after_note && before != '>' => {
                    let event = out.events.last_mut().expect("after a note");
                    i = self.bend(i + 1, event);
                    continue;
                }
                '~' => {
                    if let Some(event) = out.events.last_mut() {
                        event.technique.vibrato = true;
                    }
                }
                '|' => {
                    out.bars.push(char.x0);
                    if REPEAT_DOTS.contains(after) {
                        out.repeat_starts.push(char.x0);
                    }
                    if REPEAT_DOTS.contains(before) {
                        out.repeat_ends.push(char.x0);
                    }
                    (link, slide_in, tapped) = (None, None, false);
                }
                _ => {}
            }
            i += 1;
        }
        out
    }
}

/// The bar lines near the positions `xs`.
fn snap(xs: &[f64], bars: &[f64], tolerance: f64) -> Vec<f64> {
    bars.iter()
        .copied()
        .filter(|b| xs.iter().any(|x| (b - x).abs() <= tolerance))
        .collect()
}

/// One tab system; `times` is a repeat count written after the lines ("x4").
fn build_system(page: usize, rows: &[Row], times: Option<u32>) -> TabSystem {
    let chars = || rows.iter().flat_map(|(_, body)| body.iter());
    let dashes: Vec<f64> = chars()
        .filter(|c| c.text == '-')
        .map(|c| c.width())
        .collect();
    let unit = if dashes.is_empty() {
        median(chars().map(|c| c.width()))
    } else {
        median(dashes)
    };
    let mut events = vec![];
    let (mut bar_lists, mut starts, mut ends) = (vec![], vec![], vec![]);
    for (string, (_, body)) in rows.iter().enumerate() {
        let marks = StringReader { chars: body, unit }.read(string as u8 + 1);
        events.extend(marks.events);
        bar_lists.push(marks.bars);
        starts.extend(marks.repeat_starts);
        ends.extend(marks.repeat_ends);
    }
    let bars = shared_bars(&bar_lists, 0.6 * unit);
    // Repeat dots are often written on a few strings only: one is enough.
    let mut repeat_starts = snap(&starts, &bars, 0.6 * unit);
    let mut ends = snap(&ends, &bars, 0.6 * unit);
    if times.is_some() && ends.is_empty() && bars.len() >= 2 {
        // "x4" after a line without repeat signs: the whole line is played that often.
        repeat_starts = vec![bars[0]];
        ends = vec![bars[bars.len() - 1]];
    }
    let last = ends.last().copied();
    let repeat_ends = ends
        .iter()
        .map(|&x| (x, times.filter(|_| Some(x) == last).unwrap_or(2)))
        .collect();
    let labels: Vec<String> = rows.iter().map(|(label, _)| label.clone()).collect();
    TabSystem {
        page,
        strings: rows.len(),
        events,
        start_x: min(chars().map(|c| c.x0)).unwrap_or(0.),
        end_x: max(chars().map(|c| c.x1)).unwrap_or(0.),
        char_width: unit,
        labels: if labels.iter().all(|l| !l.is_empty()) {
            labels
        } else {
            vec![]
        },
        source: Source::Text,
        repeat_starts,
        repeat_ends,
        bars,
        bar_numbers: vec![],
        rhythm: vec![],
        sections: vec![],
        lyrics: vec![],
        dynamics: vec![],
        hairpins: vec![],
        tied_bars: vec![],
        time_signatures: vec![],
        tempos: vec![],
        signs: vec![],
        jumps: vec![],
        rest_counts: vec![],
        endings: vec![],
    }
}

/// Size of the systems printed without a blank line between them, from repeating labels.
fn stacked_size(rows: &[Row]) -> Option<usize> {
    if rows.iter().any(|(label, _)| label.is_empty()) {
        return None;
    }
    (MIN_STRINGS..=MAX_STRINGS).rev().find(|&size| {
        rows.len().is_multiple_of(size)
            && rows
                .iter()
                .enumerate()
                .all(|(i, row)| row.0 == rows[i % size].0)
    })
}

/// Lines just above `lines[index]`, nearest first, up to a gap wider than four line heights.
fn lines_above<'l, 'c>(
    lines: &'l [TextLine<'c>],
    index: usize,
    depth: usize,
) -> Vec<&'l TextLine<'c>> {
    let mut found = vec![];
    for i in (index.saturating_sub(depth)..index).rev() {
        if lines[i + 1].yc() - lines[i].yc() > 4. * lines[i].height() {
            break;
        }
        found.push(&lines[i]);
    }
    found
}

/// A section name ("[Chorus]", "Verse 2:") on one of the two lines above a tab block.
fn section_above(lines: &[TextLine], index: usize) -> Option<String> {
    lines_above(lines, index, 2).iter().find_map(|line| {
        let text = line_text(&line.chars);
        let found = SECTION.captures(&text)?;
        Some(title_case(found[1].trim()))
    })
}
fn title_case(text: &str) -> String {
    let mut start = true;
    text.chars()
        .map(|c| {
            let c = if start {
                c.to_uppercase().next().unwrap_or(c)
            } else {
                c.to_lowercase().next().unwrap_or(c)
            };
            start = !c.is_alphabetic();
            c
        })
        .collect()
}

#[derive(Clone, Copy, PartialEq)]
enum RangeEffect {
    PalmMute,
    LetRing,
}
/// (effect, x0, x1) for a line holding only "PM---" / "let ring---" marks.
fn effect_ranges(line: &TextLine) -> Vec<(RangeEffect, f64, f64)> {
    let (text, chars) = (line.text(), &line.chars);
    // Character positions of the matches (the pattern is ASCII, the line may not be).
    let matches: Vec<(usize, usize, bool)> = RANGE
        .find_iter(&text)
        .map(|m| {
            let start = text[..m.start()].chars().count();
            let palm = m.as_str().to_lowercase().starts_with('p');
            (start, start + m.as_str().chars().count(), palm)
        })
        .collect();
    let covered = |i: usize| matches.iter().any(|m| (m.0..m.1).contains(&i));
    if matches.is_empty()
        || chars
            .iter()
            .enumerate()
            .any(|(i, c)| !covered(i) && !"-._|".contains(c.text))
    {
        return vec![];
    }
    let unit = median(chars.iter().map(|c| c.width()));
    matches
        .iter()
        .map(|&(start, stop, palm)| {
            let mut end = stop - 1;
            // Dashes (possibly spaced "- - -") continue the range up to an optional "|".
            while end + 1 < chars.len()
                && !covered(end + 1)
                && chars[end + 1].x0 - chars[end].x1 <= 1.5 * unit
            {
                end += 1;
                if chars[end].text == '|' {
                    break;
                }
            }
            let effect = if palm {
                RangeEffect::PalmMute
            } else {
                RangeEffect::LetRing
            };
            (effect, chars[start].x0, chars[end].x1)
        })
        .collect()
}
fn ranges_above(lines: &[TextLine], index: usize) -> Vec<(RangeEffect, f64, f64)> {
    let mut ranges = vec![];
    for line in lines_above(lines, index, 3) {
        let found = effect_ranges(line);
        if found.is_empty() && !SECTION.is_match(&line_text(&line.chars)) {
            break;
        }
        ranges.extend(found);
    }
    ranges
}

#[derive(Default)]
struct TextMarks {
    tempos: Marks<u16>,
    signs: Marks<&'static str>,
    jumps: Marks<&'static str>,
}
/// Tempo and navigation marks in a run of text (jumps and signs at the end of their text).
fn text_marks(chars: &[&Char], out: &mut TextMarks) {
    for phrase in phrases(chars, 1.) {
        let text = line_text(&phrase);
        let end = phrase[phrase.len() - 1].x1;
        match navigation(&text) {
            Some(Navigation::Jump(name)) => out.jumps.push((end, name)),
            Some(Navigation::Sign(name)) => out.signs.push((end, name)),
            None => out
                .tempos
                .extend(tempo_from_text(&text).map(|bpm| (phrase[0].x0, bpm))),
        }
    }
}

/// Consecutive tab lines and what is written around them.
#[derive(Default)]
struct Block<'a> {
    rows: Vec<Row<'a>>,
    ys: Vec<f64>,
    section: Option<String>,
    ranges: Vec<(RangeEffect, f64, f64)>,
    times: Vec<u32>,
    marks: TextMarks,
}
impl Block<'_> {
    fn finish(self, page: usize, systems: &mut Vec<TabSystem>, ignored: &mut usize) {
        let first = systems.len();
        let rows = &self.rows;
        if (MIN_STRINGS..=MAX_STRINGS).contains(&rows.len()) {
            systems.push(build_system(page, rows, self.times.iter().max().copied()));
        } else if let Some(size) = (rows.len() > MAX_STRINGS)
            .then(|| stacked_size(rows))
            .flatten()
        {
            systems.extend(rows.chunks(size).map(|part| build_system(page, part, None)));
        } else if rows.len() >= 2 {
            *ignored += rows.len();
        }
        let Some(system) = systems.get_mut(first) else {
            return;
        };
        system.sections = self
            .section
            .map(|s| (system.start_x, s))
            .into_iter()
            .collect();
        let by_x = |a: f64, b: f64| a.total_cmp(&b);
        system.tempos = self.marks.tempos;
        system.tempos.sort_by(|a, b| by_x(a.0, b.0));
        system.signs = self.marks.signs;
        system.signs.sort_by(|a, b| by_x(a.0, b.0));
        system.jumps = self.marks.jumps;
        system.jumps.sort_by(|a, b| by_x(a.0, b.0));
        for (effect, start, end) in self.ranges {
            for event in &mut system.events {
                if (start - 0.5 * system.char_width..=end).contains(&event.x) {
                    match effect {
                        RangeEffect::PalmMute => event.technique.palm_mute = true,
                        RangeEffect::LetRing => event.technique.let_ring = true,
                    }
                }
            }
        }
    }
}

/// Text tab systems of a page, and a warning for lines that look like tab but were not read.
pub fn extract(page: &Page) -> (Vec<TabSystem>, Option<String>) {
    let mut systems = vec![];
    let mut ignored = 0;
    let mut block = Block::default();
    let lines = group_lines(&page.chars);
    for (index, line) in lines.iter().enumerate() {
        let parsed = split_tab_line(line);
        let adjacent = parsed.is_some()
            && match block.ys.as_slice() {
                [] => false,
                [only] => {
                    let previous = &lines[index - 1];
                    previous.yc() == *only && line.yc() - only <= 2.6 * previous.height()
                }
                [first, second, ..] => {
                    let expected = second - first;
                    let gap = line.yc() - block.ys[block.ys.len() - 1];
                    (gap - expected).abs() <= 0.3 * expected
                }
            };
        if !adjacent {
            std::mem::take(&mut block).finish(page.number, &mut systems, &mut ignored);
            if parsed.is_some() {
                block.section = section_above(&lines, index);
                block.ranges = ranges_above(&lines, index);
                for above in lines_above(&lines, index, 2) {
                    text_marks(&above.chars, &mut block.marks);
                }
            } else if line.chars.len() >= 12
                && is_dashy(&line.text())
                && effect_ranges(line).is_empty()
            {
                ignored += 1;
            }
        }
        if let Some(row) = parsed {
            let end = row.1[row.1.len() - 1].x1;
            let trailing: Vec<_> = line.chars.iter().copied().filter(|c| c.x0 > end).collect();
            block.times.extend(repeat_count(&text_of(&trailing)));
            // "D.S. al Coda" written after a tab line: after its last bar
            let mut marks = TextMarks::default();
            text_marks(&trailing, &mut marks);
            block.marks.signs.extend(marks.signs);
            block.marks.jumps.extend(marks.jumps);
            block.rows.push(row);
            block.ys.push(line.yc());
        }
    }
    block.finish(page.number, &mut systems, &mut ignored);
    let number = page.number;
    let warning = (ignored > 0).then(|| crate::trf!(
        "Page {number}: {ignored} lines that look like tablature left out (unknown symbols or incomplete tab lines).",
        "Seite {number}: {ignored} Zeilen, die wie Tabulatur aussehen, ausgelassen (unbekannte Zeichen oder unvollständige Tabzeilen)."
    ));
    (systems, warning)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// A page of monospaced text, 6 wide and 10 high per character.
    fn page(text: &str) -> Page {
        let mut page = Page {
            number: 1,
            width: 600.,
            height: 800.,
            ..Page::default()
        };
        for (row, line) in text.lines().enumerate() {
            for (column, c) in line.chars().enumerate().filter(|(_, c)| *c != ' ') {
                let (x0, top) = (50. + 6. * column as f64, 50. + 10. * row as f64);
                page.chars.push(Char {
                    text: c,
                    x0,
                    x1: x0 + 6.,
                    top,
                    bottom: top + 10.,
                    font: 0,
                    bold: false,
                    baseline: None,
                    italic: false,
                });
            }
        }
        page
    }
    fn system(first: &str) -> TabSystem {
        let empty: String = first
            .chars()
            .skip(1)
            .map(|c| if c == '|' { '|' } else { '-' })
            .collect();
        let text = format!("{first}\nB{empty}\nG{empty}\nD{empty}\nA{empty}\nE{empty}");
        extract(&page(&text)).0.remove(0)
    }
    #[test]
    fn reads_techniques() {
        let s = system("e|-3h5---7b9r7---x---(5)---/7~----<12>----t9-----|");
        assert_eq!((s.strings, s.bars.len()), (6, 2));
        assert_eq!(s.labels.join(""), "eBGDAE");
        let e = &s.events;
        assert_eq!(
            e.iter().map(|e| e.fret).collect::<Vec<_>>(),
            [
                Some(3),
                Some(5),
                Some(7),
                None,
                Some(5),
                Some(7),
                Some(12),
                Some(9)
            ]
        );
        assert_eq!(e[1].link, Some(Link::Hammer));
        assert!(e[2].technique.bend_semitones == 2 && e[2].technique.bend_release);
        assert!(e[4].parenthesized);
        assert_eq!(e[5].technique.slide_in, Some(Side::Below));
        assert!(e[5].technique.vibrato && e[7].technique.tapped);
        assert_eq!(e[6].technique.harmonic, Some(Harmonic::Natural));
    }
    #[test]
    fn reads_repeats_sections_and_ranges() {
        let text = "[Chorus]\n    PM---|\ne|:-0-0-0-----0-:|   x3\nB|:-------------:|\nG|:-------------:|\nD|:-------------:|";
        let (systems, warning) = extract(&page(text));
        let s = &systems[0];
        assert_eq!((systems.len(), s.strings, warning), (1, 4, None));
        assert_eq!(s.sections[0].1, "Chorus");
        assert_eq!((s.repeat_starts.len(), s.repeat_ends[0].1), (1, 3));
        assert_eq!(s.events.iter().filter(|e| e.technique.palm_mute).count(), 3);
    }
    #[test]
    fn prose_is_no_tab() {
        assert!(
            extract(&page("some text - with dashes ------ in it"))
                .0
                .is_empty()
        );
    }
}
