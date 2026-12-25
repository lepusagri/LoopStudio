//! Native staff/number extraction. Geometry is kept separate from OCR so that
//! uncertain rhythm and unrecognised symbols can be reported explicitly.
use crate::{
    recognition::Ocr,
    score::{Bar, Beat, Note, Score},
};
use anyhow::{Result, ensure};
use image::{DynamicImage, GrayImage, Luma};

#[derive(Clone, Debug)]
struct Line {
    y: u32,
    top: u32,
    bottom: u32,
    left: u32,
    right: u32,
}
fn lines(image: &GrayImage) -> Vec<Line> {
    let (w, h) = image.dimensions();
    let minimum = (w / 300).max(5);
    let mut result: Vec<Line> = vec![];
    for y in 0..h {
        let mut start = 0;
        let mut coverage = 0;
        let mut left = w;
        let mut right = 0;
        for x in 0..=w {
            if x < w && image.get_pixel(x, y)[0] < 200 {
                if x == 0 || image.get_pixel(x - 1, y)[0] >= 200 {
                    start = x;
                }
            } else if x > start && x - start >= minimum {
                coverage += x - start;
                left = left.min(start);
                right = right.max(x - 1);
                start = x + 1;
            } else {
                start = x + 1;
            }
        }
        if right <= left
            || coverage < (w / 10)
            || coverage as f64 / ((right - left + 1) as f64) < 0.55
        {
            continue;
        }
        if let Some(previous) = result.last_mut().filter(|l| y <= l.bottom + 1) {
            previous.bottom = y;
            previous.y = (previous.top + y) / 2;
            previous.left = previous.left.min(left);
            previous.right = previous.right.max(right);
        } else {
            result.push(Line {
                y,
                top: y,
                bottom: y,
                left,
                right,
            });
        }
    }
    result.retain(|l| l.bottom - l.top <= 4);
    result
}
/// Groups of evenly spaced lines (at least four). Five-line music staves are found as well; which
/// line count is the tablature is decided later for the whole job (`score::choose_strings`).
fn systems(image: &GrayImage) -> Vec<Vec<Line>> {
    let candidates = lines(image);
    let mut result = vec![];
    let mut i = 0;
    while i + 1 < candidates.len() {
        let first = (candidates[i + 1].y - candidates[i].y) as f64;
        let mut end = i + 1;
        if first >= 5. {
            // Extend while the gaps stay close to the running mean spacing.
            while end + 1 < candidates.len() {
                let spacing = (candidates[end].y - candidates[i].y) as f64 / (end - i) as f64;
                let gap = (candidates[end + 1].y - candidates[end].y) as f64;
                if (gap - spacing).abs() > spacing * 0.22 {
                    break;
                }
                end += 1;
            }
        }
        let group = &candidates[i..=end];
        let spacing = (group[group.len() - 1].y - group[0].y) as f64 / (group.len() - 1) as f64;
        if group.len() >= 4
            && spacing >= 5.
            && (1..group.len())
                .all(|j| ((group[j].y - group[j - 1].y) as f64 - spacing).abs() <= spacing * 0.22)
        {
            result.push(group.to_vec());
            i = end + 1;
        } else {
            i += 1;
        }
    }
    result
}
fn clusters(xs: &[u32], gap: u32) -> Vec<(u32, u32)> {
    let mut groups: Vec<(u32, u32)> = vec![];
    for &x in xs {
        if let Some(last) = groups.last_mut().filter(|last| x - last.1 <= gap) {
            last.1 = x;
        } else {
            groups.push((x, x));
        }
    }
    groups
}
const DARK: u8 = 180;
fn dark(image: &GrayImage, x: u32, y: u32) -> bool {
    image.get_pixel(x, y)[0] < DARK
}
/// Runs of consecutive `true` values as inclusive (start, end) indices.
fn runs(values: &[bool]) -> Vec<(usize, usize)> {
    let mut result = vec![];
    let mut start = None;
    for (i, &v) in values.iter().enumerate() {
        match (v, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                result.push((s, i - 1));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        result.push((s, values.len() - 1));
    }
    result
}
fn longest_run(image: &GrayImage, x: u32, top: u32, bottom: u32) -> usize {
    let column: Vec<_> = (top..=bottom).map(|y| dark(image, x, y)).collect();
    runs(&column)
        .iter()
        .map(|(a, b)| b - a + 1)
        .max()
        .unwrap_or(0)
}
/// A column that belongs to a written symbol: more than a thin flat stroke (tie arcs) next to the line.
fn strong_column(image: &GrayImage, x: u32, line: &Line, top: u32, bottom: u32) -> bool {
    let marks: Vec<_> = (top..=bottom)
        .filter(|&y| y + 1 < line.top || y > line.bottom + 1)
        .map(|y| dark(image, x, y))
        .collect();
    if marks.iter().filter(|m| **m).count() < 2 {
        return false;
    }
    let found = runs(&marks);
    found.len() > 1 || found.iter().any(|(a, b)| b - a + 1 > 3)
}
/// A narrow vertical stroke through the string that is longer than any fret digit.
fn is_stem(image: &GrayImage, a: u32, b: u32, line: &Line, spacing: f64) -> bool {
    if (b - a) as f64 > 0.25 * spacing {
        return false;
    }
    let (w, h) = image.dimensions();
    (a..=b).any(|x| {
        let near = |y: u32| (x.saturating_sub(1)..=(x + 1).min(w - 1)).any(|cx| dark(image, cx, y));
        let mut up = line.y;
        let mut gaps = 0;
        while up > 0
            && (near(up - 1) || {
                gaps += 1;
                gaps <= 1
            })
        {
            up -= 1;
        }
        let mut down = line.y;
        gaps = 0;
        while down + 1 < h
            && (near(down + 1) || {
                gaps += 1;
                gaps <= 1
            })
        {
            down += 1;
        }
        (down - up + 1) as f64 >= 1.05 * spacing
    })
}
#[derive(Clone)]
struct Symbol {
    string: u8,
    note: Option<Note>,
}
struct Event {
    x: f64,
    strings: Vec<u8>,
    notes: Vec<Note>,
}
/// Stem below the last string near `x`: (column, lower end).
fn stem_below(image: &GrayImage, x: f64, staff: &[Line], spacing: f64) -> Option<(u32, u32)> {
    let (w, h) = image.dimensions();
    let last = &staff[staff.len() - 1];
    let y0 = last.bottom + 3;
    let y1 = (last.y as f64 + 0.8 * spacing) as u32;
    if w < 3 || y1 >= h || y1 <= y0 {
        return None;
    }
    let from = ((x - 0.35 * spacing).max(1.)) as u32;
    let to = ((x + 0.35 * spacing) as u32).min(w - 2);
    let mut best: Option<u32> = None;
    for sx in from..=to {
        let count = (y0..=y1).filter(|&y| dark(image, sx, y)).count();
        if count as f64 >= 0.9 * (y1 - y0 + 1) as f64
            && best.is_none_or(|b| (sx as f64 - x).abs() < (b as f64 - x).abs())
        {
            best = Some(sx);
        }
    }
    let sx = best?;
    let mut y = y1;
    while y + 1 < h && (sx - 1..=sx + 1).any(|cx| dark(image, cx, y + 1)) {
        y += 1;
    }
    Some((sx, y))
}
/// Beams leaving the stem near its end, counted as separate horizontal levels.
fn beam_levels(image: &GrayImage, sx: u32, end: u32, spacing: f64) -> usize {
    let (w, h) = image.dimensions();
    let reach = (0.6 * spacing) as u32;
    let start = (end as f64 - 1.2 * spacing).max(0.) as u32;
    let rows: Vec<_> = (start..=(end + 1).min(h - 1))
        .map(|y| {
            let left = sx >= reach && (2..reach).all(|k| dark(image, sx - k, y));
            let right = sx + reach < w && (2..reach).all(|k| dark(image, sx + k, y));
            left || right
        })
        .collect();
    runs(&rows).len()
}
/// Flags to the right of a stem without beams.
fn flag_count(image: &GrayImage, sx: u32, end: u32, spacing: f64) -> usize {
    let x = sx + (0.3 * spacing) as u32;
    if x >= image.width() {
        return 0;
    }
    let start = (end as f64 - 1.8 * spacing).max(0.) as u32;
    let column: Vec<_> = (start..=end).map(|y| dark(image, x, y)).collect();
    runs(&column).len()
}
/// Augmentation dot: a small separate blob right of the stem end.
fn has_dot(image: &GrayImage, sx: u32, end: u32, spacing: f64) -> bool {
    let (w, h) = image.dimensions();
    let x0 = sx + (0.25 * spacing) as u32;
    let x1 = (sx + spacing as u32).min(w - 1);
    let y0 = (end as f64 - 0.4 * spacing).max(0.) as u32;
    let y1 = ((end as f64 + 0.25 * spacing) as u32).min(h - 1);
    if x0 >= x1 || y0 >= y1 {
        return false;
    }
    let small = (0.3 * spacing) as usize;
    let columns: Vec<_> = (x0..=x1)
        .map(|x| (y0..=y1).any(|y| dark(image, x, y)))
        .collect();
    runs(&columns).into_iter().any(|(a, b)| {
        if a == 0 {
            return false;
        }
        let xs = x0 + a as u32..=x0 + b as u32;
        let rows: Vec<_> = (y0..=y1)
            .map(|y| xs.clone().any(|x| dark(image, x, y)))
            .collect();
        let found = runs(&rows);
        let count = xs
            .clone()
            .flat_map(|x| (y0..=y1).map(move |y| (x, y)))
            .filter(|&(x, y)| dark(image, x, y))
            .count();
        found.len() == 1 && b - a < small && found[0].1 - found[0].0 < small && count >= 3
    })
}
fn note_value(quarters: f64) -> Option<(u8, bool)> {
    for value in [1u8, 2, 4, 8, 16, 32] {
        let base = 4. / value as f64;
        if (quarters - base).abs() < 1e-6 {
            return Some((value, false));
        }
        if (quarters - base * 1.5).abs() < 1e-6 {
            return Some((value, true));
        }
    }
    None
}
/// Note values from stems, beams, flags and dots under the tablature. Events without a stem are
/// rests and share the rest of the bar. Returns None unless the bar adds up exactly.
fn drawn_rhythm(
    image: &GrayImage,
    staff: &[Line],
    spacing: f64,
    events: &[Event],
    n: u8,
    d: u8,
) -> Option<Vec<Beat>> {
    let with_notes = events.iter().filter(|e| !e.notes.is_empty()).count();
    if with_notes == 0 {
        return None;
    }
    let mut stems = 0;
    let mut parts: Vec<(Option<f64>, Vec<Note>)> = vec![];
    for event in events {
        match stem_below(image, event.x, staff, spacing) {
            Some((sx, end)) if !event.notes.is_empty() => {
                stems += 1;
                let beams = beam_levels(image, sx, end, spacing);
                let level = if beams > 0 {
                    beams
                } else {
                    flag_count(image, sx, end, spacing)
                };
                if level > 4 {
                    return None;
                }
                let dotted = has_dot(image, sx, end, spacing);
                let quarters = 0.5f64.powi(level as i32) * if dotted { 1.5 } else { 1. };
                parts.push((Some(quarters), event.notes.clone()));
            }
            Some(_) => {}
            None => parts.push((None, vec![])),
        }
    }
    if (stems as f64) < 0.6 * with_notes as f64 {
        return None;
    }
    let length = n as f64 * 4. / d as f64;
    let used: f64 = parts.iter().filter_map(|p| p.0).sum();
    let rests = parts.iter().filter(|p| p.0.is_none()).count();
    let rest = if rests > 0 {
        (length - used) / rests as f64
    } else {
        0.
    };
    if rests == 0 && (used - length).abs() > 1e-6 {
        return None;
    }
    parts
        .into_iter()
        .map(|(quarters, notes)| {
            let (value, dotted) = note_value(quarters.unwrap_or(rest))?;
            Some(Beat {
                value,
                dotted,
                tuplet: None,
                notes,
            })
        })
        .collect()
}
pub(crate) fn inferred_duration(count: usize, n: u8, d: u8) -> (u8, Option<(u8, u8)>) {
    let ticks = n as f64 * 3840. / d as f64 / count.max(1) as f64;
    for v in [1, 2, 4, 8, 16, 32, 64] {
        if (3840. / v as f64 - ticks).abs() < 0.1 {
            return (v, None);
        }
    }
    for (a, b) in [(3, 2), (5, 4), (6, 4), (7, 4), (9, 8)] {
        for v in [1, 2, 4, 8, 16, 32, 64] {
            if (3840. / v as f64 * b as f64 / a as f64 - ticks).abs() < 0.1 {
                return (v, Some((a, b)));
            }
        }
    }
    (8, None)
}
pub fn recognize(
    images: &[DynamicImage],
    ocr: &mut Ocr,
    title: &str,
    bpm: u16,
    meter: Option<(u8, u8)>,
    strings: Option<u8>,
    mut progress: impl FnMut(u32),
) -> Result<Score> {
    let mut score = Score::new(title, bpm)?;
    let (n, d) = meter.unwrap_or((4, 4));
    crate::score::validate_meter(n, d)?;
    // Find all systems first: the string count is chosen once for the whole job.
    let pages: Vec<_> = images
        .iter()
        .map(|image| {
            let gray = image.to_luma8();
            let found = systems(&gray);
            (gray, found)
        })
        .collect();
    let counts: Vec<_> = pages
        .iter()
        .flat_map(|(_, s)| s.iter().map(Vec::len))
        .collect();
    let (chosen, ignored) = crate::score::choose_strings(&counts, strings)?;
    score.strings = chosen;
    score
        .warnings
        .extend(crate::score::ignored_warning(chosen, ignored));
    let mut rejected = 0;
    let (mut drawn, mut estimated) = (0, 0);
    for (page, (gray, found)) in pages.iter().enumerate() {
        for staff in found.iter().filter(|s| s.len() == chosen as usize) {
            let last = staff.len() - 1;
            let spacing = (staff[last].y - staff[0].y) as f64 / last as f64;
            let left = staff.iter().map(|l| l.left).max().unwrap();
            let right = staff.iter().map(|l| l.right).min().unwrap();
            let vertical: Vec<_> = (left..=right)
                .filter(|&x| {
                    let total = staff[last].y - staff[0].y + 1;
                    let dark = (staff[0].y..=staff[last].y)
                        .filter(|&y| gray.get_pixel(x, y)[0] < 180)
                        .count();
                    dark as f64 / total as f64 > 0.85
                })
                .collect();
            let mut bars: Vec<_> = clusters(&vertical, 3)
                .into_iter()
                .map(|(a, b)| (a + b) / 2)
                .collect();
            if bars.first().is_none_or(|&x| x > left + spacing as u32) {
                bars.insert(0, left);
            }
            if bars.last().is_none_or(|&x| x + (spacing as u32) < right) {
                bars.push(right);
            }
            // Every symbol on a string: fret numbers and, in tabs with drawn rhythm, rest marks.
            let mut symbols: Vec<(f64, Symbol)> = vec![];
            for (string, line) in staff.iter().enumerate() {
                let top = line.y.saturating_sub((spacing * 0.47) as u32);
                let bottom = (line.y + (spacing * 0.47) as u32).min(gray.height() - 1);
                let occupied: Vec<_> = (left + 2..right.saturating_sub(2))
                    .filter(|&x| {
                        !bars.iter().any(|&b| x.abs_diff(b) <= 2)
                            && strong_column(gray, x, line, top, bottom)
                    })
                    .collect();
                for (a, b) in clusters(&occupied, (spacing * 0.42).max(2.) as u32) {
                    if b - a > spacing as u32 * 3 || b - a < 1 {
                        continue;
                    }
                    // Stems drawn through empty strings look like a "1" but are longer than any digit.
                    if is_stem(gray, a, b, line, spacing) {
                        continue;
                    }
                    let pad = (spacing * 0.28).max(3.) as u32;
                    let mut crop = GrayImage::from_pixel(
                        b - a + 1 + pad * 2,
                        bottom - top + 1 + pad * 2,
                        Luma([255]),
                    );
                    for y in top..=bottom {
                        for x in a..=b {
                            crop.put_pixel(x - a + pad, y - top + pad, *gray.get_pixel(x, y));
                        }
                    }
                    let (text, confidence) = ocr.read(&crop)?;
                    let text = text.trim();
                    let dead = text.eq_ignore_ascii_case("x");
                    // "(13)" continues the note of the previous beat.
                    let tied = text.len() > 2 && text.starts_with('(') && text.ends_with(')');
                    let digits = if tied { &text[1..text.len() - 1] } else { text };
                    let fret = if dead {
                        Some(0)
                    } else if !digits.is_empty()
                        && digits.len() <= 2
                        && digits.chars().all(|c| c.is_ascii_digit())
                    {
                        digits.parse::<u8>().ok().filter(|n| *n <= 36)
                    } else {
                        None
                    }
                    .filter(|_| confidence >= 0.5);
                    // Rest marks have a tall stroke; thin flat pieces (tie arcs) are ignored.
                    let tall = (a..=b)
                        .map(|x| longest_run(gray, x, top, bottom))
                        .max()
                        .unwrap_or(0) as f64
                        >= spacing * 0.4;
                    if fret.is_none() && !tall {
                        rejected += 1;
                        continue;
                    }
                    symbols.push((
                        (a + b) as f64 / 2.,
                        Symbol {
                            string: string as u8 + 1,
                            note: fret.map(|fret| Note {
                                string: string as u8 + 1,
                                fret,
                                dead,
                                tied: tied && !dead,
                            }),
                        },
                    ));
                }
            }
            for window in bars.windows(2) {
                if window[1] - window[0] < (spacing * 2.) as u32 {
                    continue;
                }
                let mut events: Vec<Event> = vec![];
                let mut selected: Vec<_> = symbols
                    .iter()
                    .filter(|(x, _)| *x > window[0] as f64 && *x < window[1] as f64)
                    .cloned()
                    .collect();
                selected.sort_by(|a, b| a.0.total_cmp(&b.0));
                for (x, symbol) in selected {
                    let joins = events.last().is_some_and(|e| {
                        (x - e.x).abs() < spacing * 0.45 && !e.strings.contains(&symbol.string)
                    });
                    if !joins {
                        events.push(Event {
                            x,
                            strings: vec![],
                            notes: vec![],
                        });
                    }
                    let event = events.last_mut().expect("event");
                    event.strings.push(symbol.string);
                    event.notes.extend(symbol.note);
                }
                let beats = match drawn_rhythm(gray, staff, spacing, &events, n, d) {
                    Some(beats) => {
                        drawn += 1;
                        beats
                    }
                    None => {
                        let events: Vec<_> =
                            events.into_iter().filter(|e| !e.notes.is_empty()).collect();
                        if events.is_empty() {
                            continue;
                        }
                        estimated += 1;
                        let (value, tuplet) = inferred_duration(events.len(), n, d);
                        events
                            .into_iter()
                            .map(|e| Beat {
                                value,
                                tuplet,
                                notes: e.notes,
                                dotted: false,
                            })
                            .collect()
                    }
                };
                if beats.iter().all(|b| b.notes.is_empty()) {
                    continue;
                }
                score.bars.push(Bar {
                    numerator: n,
                    denominator: d,
                    beats,
                });
                ensure!(
                    score.bars.len() <= 500 && score.note_count() <= 10000,
                    "{}",
                    crate::trf!("Too many bars or notes.", "Zu viele Takte oder Noten.")
                );
            }
        }
        progress(15 + ((page + 1) * 70 / pages.len()) as u32);
    }
    if estimated > 0 {
        score.warnings.push(crate::tr!("Native OCR: note values were estimated evenly within the recognised bars. Rests, drawn rhythm symbols, playing techniques and repeats must be checked against the original and added in the editor if needed.", "Native OCR: Notenwerte wurden gleichmäßig innerhalb der erkannten Takte geschätzt. Pausen, gezeichnete Rhythmuszeichen, Spieltechniken und Wiederholungen müssen gegen die Vorlage geprüft und bei Bedarf im Editor ergänzt werden.").into());
    }
    if drawn > 0 {
        score.warnings.push(crate::trf!("Rhythm read from the drawn notation in {drawn} bars (stems, beams, flags, dots and rests). Please compare ties and playing techniques with the original.", "Rhythmus in {drawn} Takten aus den gezeichneten Notenhälsen, Balken, Fähnchen, Punkten und Pausen gelesen. Haltebögen und Spieltechniken bitte mit der Vorlage vergleichen."));
    }
    if rejected > 0 {
        score.warnings.push(crate::trf!("{rejected} image symbols could not be read reliably as fret numbers and were left out.", "{rejected} Bildzeichen konnten nicht sicher als Bundzahl gelesen werden und wurden ausgelassen."));
    }
    score.validate().map_err(|_|anyhow::anyhow!(crate::tr!("No sufficiently reliable tablature recognised. Please crop all string lines including the numbers and a little free margin.", "Keine ausreichend sichere Tabulatur erkannt. Bitte alle Saitenlinien einschließlich Zahlen und etwas freien Randes ausschneiden.")))?;
    Ok(score)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_two_systems_and_ignores_five_line_staff() {
        let mut image = GrayImage::from_pixel(600, 300, Luma([255]));
        for top in [20, 130] {
            for string in 0..6 {
                for x in 30..570 {
                    image.put_pixel(x, top + string * 12, Luma([0]));
                }
            }
        }
        for string in 0..5 {
            for x in 30..570 {
                image.put_pixel(x, 230 + string * 10, Luma([0]));
            }
        }
        let found = systems(&image);
        assert_eq!(
            found.iter().map(Vec::len).collect::<Vec<_>>(),
            vec![6, 6, 5]
        );
        assert_eq!(
            crate::score::choose_strings(&[6, 6, 5], Some(6)).unwrap(),
            (6, 1)
        );
    }
    fn staff(image: &mut GrayImage, top: u32, lines: u32, gap: u32) {
        for string in 0..lines {
            for x in 30..570 {
                image.put_pixel(x, top + string * gap, Luma([0]));
            }
        }
    }
    #[test]
    fn finds_bass_and_seven_string_systems() {
        let mut image = GrayImage::from_pixel(600, 420, Luma([255]));
        staff(&mut image, 20, 4, 14);
        staff(&mut image, 120, 5, 12);
        staff(&mut image, 230, 7, 11);
        let found = systems(&image);
        assert_eq!(
            found.iter().map(Vec::len).collect::<Vec<_>>(),
            vec![4, 5, 7]
        );
    }
    #[test]
    fn staff_directly_above_tab_stays_separate() {
        // A five-line staff (gap 10) followed by a six-line tab (gap 13) with a 30-pixel gap.
        let mut image = GrayImage::from_pixel(600, 200, Luma([255]));
        staff(&mut image, 20, 5, 10);
        staff(&mut image, 90, 6, 13);
        let found = systems(&image);
        assert_eq!(found.iter().map(Vec::len).collect::<Vec<_>>(), vec![5, 6]);
    }
}
