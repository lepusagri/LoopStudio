//! Time signatures, bar numbers and string names beside the staves of a picture.
use super::Sheet;
use super::numbers::{DIGITS, clean, for_model, number_picture};
use super::ops::{Mask, Rect, bordered, gray_crop, px};
use super::staves::Staff;
use crate::pdf::reader::{Char, Segment};
use crate::recognition::Ocr;
use anyhow::Result;
use image::GrayImage;

/// The picture's own pixels in a box with a white margin, relative to its height. Large digits
/// read better this way than as clean black shapes.
fn with_margin(gray: &GrayImage, area: Rect, margin: f64) -> GrayImage {
    let crop = gray_crop(gray, area);
    let pad = (margin * f64::from(area.h)) as i32;
    for_model(&bordered(&crop, pad))
}
/// The reading most of them agree on; empty for a tie.
fn vote(texts: &[String]) -> String {
    let votes = |text: &String| texts.iter().filter(|t| *t == text).count();
    let mut best: Vec<&String> = texts.iter().filter(|t| !t.is_empty()).collect();
    best.sort_by_key(|t| std::cmp::Reverse(votes(t)));
    match best[..] {
        [] => String::new(),
        [first, ..] if best.iter().any(|t| *t != first && votes(t) == votes(first)) => {
            String::new()
        }
        [first, ..] => first.clone(),
    }
}
/// Digits in each box, read again with other margins where nothing came out.
fn read_boxes(gray: &GrayImage, boxes: &[Rect], ocr: &mut Ocr) -> Result<Vec<String>> {
    let crops: Vec<GrayImage> = boxes.iter().map(|b| with_margin(gray, *b, 0.6)).collect();
    let mut texts = ocr.read_only(&crops, DIGITS)?;
    let empty: Vec<usize> = (0..texts.len()).filter(|i| texts[*i].is_empty()).collect();
    let crops: Vec<GrayImage> = empty
        .iter()
        .flat_map(|i| [0.3, 1.].map(|margin| with_margin(gray, boxes[*i], margin)))
        .collect();
    let again = ocr.read_only(&crops, DIGITS)?;
    for (i, pair) in empty.into_iter().zip(again.chunks(2)) {
        texts[i] = vote(pair);
    }
    Ok(texts)
}

/// A lone digit is read unreliably: each row of a time signature is read with these margins.
const MARGINS: [f64; 3] = [0.3, 0.6, 1.];

/// Two rows of large digits in the middle of a staff, at its start or just after a bar line.
fn signature_boxes(sheet: &Sheet, staff: &Staff, bars: &[f64], glyphs: &Mask) -> Vec<[Rect; 2]> {
    let spacing = sheet.spacing;
    let (top, bottom) = (staff.top(), staff.bottom());
    let (x0, x1) = (staff.x0(), staff.x1());
    let y0 = ((top - 0.3 * spacing) as i32).max(0);
    let y1 = (bottom + 0.3 * spacing) as i32 + 1;
    let mut starts = vec![f64::from(x0) + 2.5 * spacing]; // after the clef
    starts.extend(bars);
    // The string lines cut the digits: close the gaps. That also joins the two rows.
    let thickness = staff.lines.iter().map(|l| l.bottom - l.top + 1).max();
    let band = glyphs
        .crop(Rect::span(x0, x1 + 1, y0, y1))
        .close_columns(thickness.unwrap_or(1) + 3);
    let mut tall: Vec<Rect> = band.blobs().list.iter().map(|b| b.rect).collect();
    tall.retain(|r| {
        f64::from(r.h) >= spacing && (0.25 * spacing..=3.5 * spacing).contains(&f64::from(r.w))
    });
    tall.sort();
    let clusters = crate::pdf::common::runs(tall, |run, blob| {
        let right = run.iter().map(Rect::right).max().unwrap_or(0);
        f64::from(blob.x) <= f64::from(right) + 0.3 * spacing
    });
    let mut found = vec![];
    for cluster in clusters {
        let Some(area) = Rect::around(cluster) else {
            continue;
        };
        let (w, h) = (f64::from(area.w), f64::from(area.h));
        let at = |start: &f64| {
            let offset = f64::from(x0 + area.x) - start;
            (-0.5 * spacing..=2.5 * spacing).contains(&offset)
        };
        if h < 2. * spacing
            || h > bottom - top + 0.6 * spacing
            || w > 3.5 * spacing
            || (f64::from(y0) + area.yc() - (top + bottom) / 2.).abs() > 0.6 * spacing
            || !starts.iter().any(at)
        {
            continue;
        }
        // Both rows are the same size; a fret number is only about 0.7 spaces high.
        let cut = (area.y + area.bottom()) / 2;
        let rows = [(area.y, cut), (cut, area.bottom())];
        if rows.iter().any(|(a, b)| f64::from(b - a) < 1.15 * spacing) {
            continue;
        }
        let ink = rows.map(|(a, b)| {
            let row = Rect::span(area.x, area.right(), a, b);
            band.crop(row)
                .ink()
                .map(|ink| ink.moved(x0 + row.x, y0 + row.y))
        });
        if let [Some(upper), Some(lower)] = ink
            && f64::from(upper.h.max(lower.h)) <= 1.4 * f64::from(upper.h.min(lower.h))
            && f64::from(upper.w.min(lower.w)) >= 0.8 * spacing
        {
            found.push([upper, lower]);
        }
    }
    found
}
/// Pairs of round dots beside a bar line, taken out of `glyphs`.
pub fn repeat_dots(sheet: &Sheet, glyphs: &mut Mask, bars: &[Vec<f64>]) -> Vec<Segment> {
    let s = sheet.spacing;
    let mut found = vec![];
    for (staff, bars) in sheet.staves.iter().zip(bars) {
        let middle = (staff.top() + staff.bottom()) / 2.;
        for bar in bars {
            let area = Rect::span(
                (bar - 1.8 * s) as i32,
                (bar + 1.8 * s) as i32,
                px(staff.top()),
                px(staff.bottom()),
            );
            let blobs = glyphs.crop(area).blobs().list;
            let dots: Vec<Rect> = blobs
                .iter()
                .filter(|b| {
                    let (w, h) = (f64::from(b.rect.w), f64::from(b.rect.h));
                    let round = (0.2 * s..=0.55 * s).contains(&w) && (w - h).abs() <= 0.12 * s;
                    round && f64::from(b.area) >= 0.65 * w * h
                })
                .map(|b| b.rect.moved(area.x, area.y))
                .collect();
            let mirrored = |a: &Rect, b: &Rect| {
                (a.xc() - b.xc()).abs() <= 0.12 * s
                    && (a.yc() + b.yc() - 2. * middle).abs() <= 0.3 * s
                    && (0.8 * s..=3.2 * s).contains(&(b.yc() - a.yc()))
            };
            let pair = dots
                .iter()
                .find_map(|a| Some((*a, *dots.iter().find(|b| mirrored(a, b))?)));
            let Some((upper, lower)) = pair else {
                continue;
            };
            let x = (upper.xc() + lower.xc()) / 2.;
            for dot in [upper, lower] {
                let (y, r) = (dot.yc(), 0.2 * s);
                found.push(sheet.segment(x - r, x + r, y - r, y + r));
                glyphs.fill(dot, false);
            }
        }
    }
    found
}

/// Time signatures as the music font digits of a printed PDF.
pub fn time_signatures(
    sheet: &Sheet,
    glyphs: &Mask,
    bars: &[Vec<f64>],
    ocr: &mut Ocr,
) -> Result<Vec<Char>> {
    let staves = sheet.staves.iter().zip(bars);
    let pairs: Vec<[Rect; 2]> = staves
        .flat_map(|(staff, bars)| signature_boxes(sheet, staff, bars, glyphs))
        .collect();
    let crops: Vec<GrayImage> = pairs
        .iter()
        .flatten()
        .flat_map(|area| MARGINS.map(|margin| with_margin(sheet.gray, *area, margin)))
        .collect();
    let digits = ocr.read_only(&crops, DIGITS)?;
    // Allowed only digits the model makes one of anything (a column of parentheses): a real one
    // is a digit when read freely too.
    let first: Vec<GrayImage> = crops.iter().step_by(MARGINS.len()).cloned().collect();
    let free = ocr.read_all(&first)?;
    let texts: Vec<Option<u32>> = digits
        .chunks(MARGINS.len())
        .zip(free)
        .map(|(readings, free)| {
            let digit = clean(&free.text).contains(|c: char| c.is_ascii_digit());
            vote(readings).parse().ok().filter(|_| digit)
        })
        .collect();
    let mut chars = vec![];
    for (areas, values) in pairs.iter().zip(texts.chunks(2)) {
        let [
            Some(numerator @ 1..=32),
            Some(denominator @ (2 | 4 | 8 | 16)),
        ] = *values
        else {
            continue;
        };
        for (value, area) in [numerator, denominator].into_iter().zip(areas) {
            let text: String = value
                .to_string()
                .bytes()
                .filter_map(|digit| char::from_u32(0xe080 + u32::from(digit - b'0')))
                .collect();
            // Music fonts report a glyph's box about one em below the glyph.
            let (size, middle) = (f64::from(area.h), area.yc());
            for c in sheet.word(&text, *area) {
                chars.push(Char {
                    top: (middle + 0.9 * size) * sheet.unit,
                    bottom: (middle + 1.9 * size) * sheet.unit,
                    ..c
                });
            }
        }
    }
    Ok(chars)
}

/// Pieces of ink in a box given in pixels.
fn pieces(dark: &Mask, x: (f64, f64), y: (f64, f64)) -> Vec<Rect> {
    let area = Rect::span(
        (x.0 as i32).max(0),
        x.1 as i32,
        (y.0 as i32).max(0),
        y.1 as i32,
    );
    if area.w < 3 || area.h < 3 {
        return vec![];
    }
    let blobs = dark.crop(area).blobs().list;
    let mut found: Vec<Rect> = blobs
        .iter()
        .filter(|b| b.area >= 4)
        .map(|b| b.rect.moved(area.x, area.y))
        .collect();
    found.sort();
    found
}
/// The first small number just above a staff, between two columns.
fn small_number(sheet: &Sheet, top: f64, left: f64, right: f64) -> Option<Rect> {
    let spacing = sheet.spacing;
    let rows = (top - 1.5 * spacing, top - 0.2 * spacing);
    let mut digits = pieces(&sheet.dark, (left, right), rows);
    digits.retain(|r| {
        // Italic digits can touch, hence the width.
        let h = f64::from(r.h);
        (0.35 * spacing..=spacing).contains(&h) && f64::from(r.w) <= 2.5 * h
    });
    let mut run = vec![*digits.first()?];
    for digit in &digits[1..] {
        let last = run[run.len() - 1];
        let reach = 0.3 * f64::from(digit.h);
        if f64::from(digit.x - last.right()) <= reach
            && f64::from((digit.y - last.y).abs()) <= reach
        {
            run.push(*digit);
        }
    }
    Rect::around(run)
}
/// The large number in the middle over a multi-bar rest.
fn rest_count(sheet: &Sheet, top: f64, start: f64, end: f64) -> Option<Rect> {
    let spacing = sheet.spacing;
    let rows = (top - 2.2 * spacing, top - 0.1 * spacing);
    let columns = (start + 0.5 * spacing, end - 0.5 * spacing);
    let mut digits = pieces(&sheet.dark, columns, rows);
    digits.retain(|r| {
        let h = f64::from(r.h);
        (0.85 * spacing..=2. * spacing).contains(&h)
            && f64::from(r.w) <= 1.5 * h
            && (r.xc() - (start + end) / 2.).abs() <= 1.5 * spacing
    });
    if digits.len() > 2 {
        return None;
    }
    Rect::around(digits)
}

struct Bar {
    x: f64,
    top: f64,
    number: Option<Rect>,
    count: Option<Rect>,
    /// First of its line.
    first: bool,
}
/// The bar numbers above the staves. The reader counts multi-bar rests from them. A missing one
/// is filled in from a neighbour and the rest's count: before a "40" with a "4" over it comes 36.
pub fn bar_numbers(sheet: &Sheet, bars: &[Vec<f64>], ocr: &mut Ocr) -> Result<Vec<Char>> {
    let spacing = sheet.spacing;
    let mut entries: Vec<Bar> = vec![];
    for (staff, lines) in sheet.staves.iter().zip(bars) {
        let (x0, x1) = (f64::from(staff.x0()), f64::from(staff.x1()));
        let mut bounds = vec![x0];
        for x in lines.iter().copied().chain([x1]) {
            if x - bounds[bounds.len() - 1] >= 0.6 * spacing {
                bounds.push(x);
            }
        }
        for bar in bounds.windows(2) {
            let (start, end) = (bar[0], bar[1]);
            let first = start - x0 < spacing;
            // The first number of a line can start further to the left.
            let left = start - if first { 2. } else { 0.8 } * spacing;
            entries.push(Bar {
                x: start,
                top: staff.top(),
                number: small_number(sheet, staff.top(), left, start + 1.6 * spacing),
                count: rest_count(sheet, staff.top(), start, end),
                first,
            });
        }
    }
    let read = |boxes: Vec<Option<Rect>>, ocr: &mut Ocr| -> Result<Vec<Option<u32>>> {
        let found: Vec<Rect> = boxes.iter().flatten().copied().collect();
        let mut texts = read_boxes(sheet.gray, &found, ocr)?.into_iter();
        let parse = |area: Option<Rect>| {
            let text = area.and_then(|_| texts.next())?;
            text.parse().ok().filter(|_| text.len() <= 3)
        };
        Ok(boxes.into_iter().map(parse).collect())
    };
    let mut numbers = read(entries.iter().map(|e| e.number).collect(), ocr)?;
    let mut counts = read(entries.iter().map(|e| e.count).collect(), ocr)?;
    for count in &mut counts {
        *count = count.filter(|n| (2..=64).contains(n));
    }
    fill_numbers(&mut numbers, &counts, |i| entries[i].first);
    let mut chars = vec![];
    for (entry, number) in entries.iter().zip(numbers) {
        let Some(number) = number else { continue };
        // One filled in goes just after the bar line.
        let place = entry.number.unwrap_or_else(|| {
            let rows = (px(entry.top - spacing), px(entry.top - 0.4 * spacing));
            Rect::span(px(entry.x), px(entry.x + 0.6 * spacing), rows.0, rows.1)
        });
        chars.extend(sheet.word(&number.to_string(), place));
    }
    Ok(chars)
}
/// Drops misread numbers and fills gaps. `first`: the bar starts a line.
fn fill_numbers(
    numbers: &mut [Option<u32>],
    counts: &[Option<u32>],
    first: impl Fn(usize) -> bool,
) {
    let kept = increasing(numbers);
    for (i, number) in numbers.iter_mut().enumerate() {
        *number = number.filter(|_| kept.contains(&i));
    }
    for i in 1..numbers.len() {
        // A line's first number cut at the edge ("5" for 55) can still fit the order: a jump
        // after it has to be backed by a rest's count.
        if let (Some(a), Some(b)) = (numbers[i - 1], numbers[i])
            && first(i - 1)
            && b - a > 1
            && counts[i - 1] != Some(b - a)
        {
            numbers[i - 1] = None;
        }
    }
    for _ in 0..2 {
        for i in 1..numbers.len() {
            let Some(count) = counts[i - 1] else { continue };
            match (numbers[i - 1], numbers[i]) {
                (Some(a), None) => numbers[i] = Some(a + count),
                (None, Some(b)) => numbers[i - 1] = b.checked_sub(count).filter(|n| *n > 0),
                _ => {}
            }
        }
    }
}
/// Indices of the longest rising sequence: a misread number in between would look like a rest
/// of many bars.
fn increasing(numbers: &[Option<u32>]) -> Vec<usize> {
    let read: Vec<(usize, u32)> = numbers
        .iter()
        .enumerate()
        .filter_map(|(i, n)| Some((i, (*n)?)))
        .collect();
    let mut chains: Vec<Vec<usize>> = vec![];
    let mut best: Vec<usize> = vec![];
    for (i, (index, number)) in read.iter().enumerate() {
        let mut chain: Vec<usize> = vec![];
        for j in 0..i {
            if read[j].1 < *number && chains[j].len() > chain.len() {
                chain.clone_from(&chains[j]);
            }
        }
        chain.push(*index);
        if chain.len() > best.len() {
            best.clone_from(&chain);
        }
        chains.push(chain);
    }
    best
}

/// The note names left of a staff, one per string ("E A D G B E").
pub fn tuning_labels(sheet: &Sheet, ocr: &mut Ocr) -> Result<Vec<Char>> {
    let (dark, spacing) = (&sheet.dark, sheet.spacing);
    let mut chars = vec![];
    for staff in &sheet.staves {
        let x0 = staff.x0();
        let left = (x0 - px(5. * spacing)).max(0);
        if f64::from(x0 - left) < spacing {
            continue;
        }
        let boxes: Option<Vec<Rect>> = staff
            .lines
            .iter()
            .map(|line| {
                let top = px(line.y - 0.5 * spacing).max(0);
                let area = Rect::span(left, x0 - 2, top, px(line.y + 0.5 * spacing));
                let ink = dark.crop(area).ink()?;
                (f64::from(ink.h) >= 0.3 * spacing).then(|| ink.moved(area.x, area.y))
            })
            .collect();
        let Some(boxes) = boxes else { continue };
        let pad = px(0.3 * spacing);
        let crops: Vec<GrayImage> = boxes
            .iter()
            .map(|area| number_picture(&dark.crop(*area), pad))
            .collect();
        let texts = ocr.read_only(&crops, "ABCDEFGabcdefg#")?;
        let names: Option<Vec<String>> = texts.iter().map(|text| note_name(text)).collect();
        for (name, area) in names.unwrap_or_default().iter().zip(boxes) {
            chars.extend(sheet.word(name, area));
        }
    }
    Ok(chars)
}
/// "d#" as "D#", "BB" as "Bb".
fn note_name(text: &str) -> Option<String> {
    let mut letters = text.chars();
    let name = letters.next()?.to_ascii_uppercase();
    let sign = letters.next().map(|c| if c == 'B' { 'b' } else { c });
    let sign = sign.filter(|c| matches!(c, 'b' | '#'));
    ('A'..='G')
        .contains(&name)
        .then(|| std::iter::once(name).chain(sign).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn misread_bar_numbers_are_dropped_and_gaps_filled() {
        let mut numbers = [Some(52), Some(63), Some(54), None, Some(60)];
        let counts = [None, None, None, Some(5), None];
        fill_numbers(&mut numbers, &counts, |_| false);
        assert_eq!(numbers, [Some(52), None, Some(54), Some(55), Some(60)]);
        let mut cut = [Some(5), Some(56)];
        fill_numbers(&mut cut, &[None, None], |i| i == 0);
        assert_eq!(cut, [None, Some(56)]);
    }
    #[test]
    fn readings_are_voted_on() {
        let texts = |list: &[&str]| list.iter().map(|t| (*t).to_owned()).collect::<Vec<_>>();
        assert_eq!(vote(&texts(&["12", "42", "12"])), "12");
        assert_eq!(vote(&texts(&["3", "8", ""])), "");
        assert_eq!(vote(&texts(&["", "", "7"])), "7");
    }
    #[test]
    fn names_of_strings() {
        assert_eq!(note_name("d#").as_deref(), Some("D#"));
        assert_eq!(note_name("BB").as_deref(), Some("Bb"));
        assert_eq!(note_name("#"), None);
    }
}
