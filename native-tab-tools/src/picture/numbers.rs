//! Fret numbers in a picture.
use super::ops::{Mask, Rect, Resize, bordered, px, runs, scaled};
use super::staves::Line;
use super::{CORE, Sheet};
use crate::pdf::reader::Char;
use crate::recognition::Ocr;
use anyhow::Result;
use image::{GrayImage, Luma};

/// Fret text only; letters the model takes digits for are mapped back.
pub fn clean(text: &str) -> String {
    text.trim()
        .chars()
        .filter_map(|c| match c {
            'O' | 'o' | '。' | '〇' | '○' => Some('0'),
            'l' | 'I' | '|' => Some('1'),
            '0'..='9' | '(' | ')' | 'x' | 'X' => Some(c),
            _ => None,
        })
        .collect()
}
/// A reading without digits that may still be one: a letter or a character of another script.
/// Not the TAB clef's capitals nor a rest read as "y".
fn may_be_digit(text: &str) -> bool {
    text.chars()
        .any(|c| (c.is_alphabetic() || !c.is_ascii()) && !"TABYy".contains(c))
}

/// Scaled to the 48 rows the recogniser reads.
pub fn for_model(picture: &GrayImage) -> GrayImage {
    scaled(picture, 48. / f64::from(picture.height()), Resize::Area)
}
/// Black on white, with a margin.
pub fn number_picture(ink: &Mask, pad: i32) -> GrayImage {
    let picture = GrayImage::from_fn(ink.w as u32, ink.h as u32, |x, y| {
        Luma([if ink.at(x as i32, y as i32) { 0 } else { 255 }])
    });
    for_model(&bordered(&picture, pad))
}

/// A digit-sized piece of ink on a string line.
#[derive(Clone, Copy, Debug)]
struct Piece {
    area: Rect,
    line: Line,
}
/// A fret number with its parentheses.
#[derive(Clone, Debug)]
struct Number {
    left: Option<Piece>,
    digits: Vec<Piece>,
    right: Option<Piece>,
}

/// A thin blob nearly as tall as the digits beside it: `ratio` of its height, `relative` of the
/// widest digit.
fn is_bracket(piece: &Piece, digits: &[Piece], ratio: f64, relative: f64) -> bool {
    let (w, h) = (f64::from(piece.area.w), f64::from(piece.area.h));
    let widest = digits.iter().map(|d| d.area.w).max().unwrap_or(0);
    let tallest = digits.iter().map(|d| d.area.h).max().unwrap_or(0);
    w <= ratio * h && w <= relative * f64::from(widest) && h >= 0.7 * f64::from(tallest)
}
/// Sets parentheses apart: the model reads them as "1" or "[". A "1" can be nearly as thin, so
/// a somewhat wider blob counts only as one of a pair.
fn split_brackets(pieces: Vec<Piece>) -> Number {
    let strict = |piece: &Piece, rest: &[Piece]| is_bracket(piece, rest, 0.25, 0.4);
    let loose = |piece: &Piece, rest: &[Piece]| is_bracket(piece, rest, 0.35, 0.45);
    if let [first, middle @ .., last] = &pieces[..] {
        if !middle.is_empty() && loose(first, middle) && loose(last, middle) {
            return Number {
                left: Some(*first),
                digits: middle.to_vec(),
                right: Some(*last),
            };
        }
        let left = strict(first, &pieces[1..]);
        let right =
            strict(last, &pieces[..pieces.len() - 1]) && pieces.len() > if left { 2 } else { 1 };
        return Number {
            left: left.then_some(*first),
            right: right.then_some(*last),
            digits: pieces[usize::from(left)..pieces.len() - usize::from(right)].to_vec(),
        };
    }
    Number {
        left: None,
        digits: pieces,
        right: None,
    }
}
/// In a chord whose other notes are in parentheses, a thin blob beside a number is one too: its
/// partner may have been lost.
fn chord_brackets(groups: Vec<Vec<Piece>>, spacing: f64) -> Vec<Number> {
    let middle =
        |group: &[Piece]| f64::from(group[0].area.x + group[group.len() - 1].area.right()) / 2.;
    let columns: Vec<f64> = groups.iter().map(|g| middle(g)).collect();
    let mut numbers: Vec<Number> = groups.into_iter().map(split_brackets).collect();
    let bracketed: Vec<f64> = columns
        .iter()
        .zip(&numbers)
        .filter(|(_, n)| n.left.is_some() && n.right.is_some())
        .map(|(x, _)| *x)
        .collect();
    let thin = |piece: &Piece, rest: &[Piece]| {
        let widest = rest.iter().map(|d| d.area.w).max().unwrap_or(0);
        piece.area.w < widest && is_bracket(piece, rest, 0.45, 1.)
    };
    for (x, number) in columns.iter().zip(&mut numbers) {
        if !bracketed.iter().any(|b| (b - x).abs() <= 0.6 * spacing) {
            continue;
        }
        let digits = &mut number.digits;
        if digits.len() >= 2 {
            if number.left.is_none() && thin(&digits[0], &digits[1..]) {
                number.left = Some(digits.remove(0));
            }
            let last = digits.len() - 1;
            if number.right.is_none() && last >= 1 && thin(&digits[last], &digits[..last]) {
                number.right = digits.pop();
            }
        }
    }
    numbers
}
/// Pieces one above the other are a rest, not a number.
fn is_stacked(pieces: &[Piece]) -> bool {
    pieces.iter().enumerate().any(|(i, a)| {
        pieces[i + 1..].iter().any(|b| {
            let shared = a.area.right().min(b.area.right()) - a.area.x.max(b.area.x);
            f64::from(shared) > 0.5 * f64::from(a.area.w.min(b.area.w))
        })
    })
}

/// Columns of the stems hanging under the staves, first and last.
fn stem_columns(sheet: &Sheet) -> Vec<(i32, i32)> {
    let (dark, spacing) = (&sheet.dark, sheet.spacing);
    let width = px(0.3 * spacing).max(3);
    let mut stems = vec![];
    for staff in &sheet.staves {
        let bottom = px(staff.bottom());
        let (a, b) = (bottom + px(0.55 * spacing), bottom + px(0.95 * spacing));
        if b > dark.h {
            continue;
        }
        // Inked from the last line through most of the space where a number would end.
        let share = |x: i32, y0: i32, y1: i32| {
            f64::from(dark.column_count(x, y0, y1)) / f64::from((y1 - y0).max(1))
        };
        let inked = (0..dark.w).map(|x| share(x, a, b) >= 0.8 && share(x, bottom + 1, a) >= 0.9);
        let found = runs(inked).into_iter().filter(|(a, b)| b - a <= width);
        stems.extend(found.map(|(a, b)| (a, b - 1)));
    }
    stems
}

/// Cuts apart the digits of a chord that touch, halfway between their strings, and leaves out a
/// stem stuck to the lowest one.
fn split_chord(
    area: Rect,
    ys: &[f64],
    spacing: f64,
    glyphs: &Mask,
    stems: &[(i32, i32)],
) -> Vec<Rect> {
    let between = |area: &Rect| {
        let (top, bottom) = (f64::from(area.y), f64::from(area.bottom()));
        let inside = ys.iter().copied().filter(move |y| top < *y && *y < bottom);
        inside.collect::<Vec<f64>>()
    };
    let columns = |area: Rect| {
        let ink = glyphs.crop(area).ink();
        ink.map(|ink| (area.x + ink.x, area.x + ink.right() - 1))
    };
    let mut area = area;
    let mut inside = between(&area);
    let mut stem = None;
    if let Some(lowest) = inside.last() {
        // What reaches further than half a space under the lowest string, only a stem wide.
        let edge = px(lowest + 0.5 * spacing);
        let below = Rect::span(area.x, area.right(), edge, area.bottom());
        if edge < area.bottom() && below.h > 0 {
            let ink = glyphs.crop(below);
            let inked = (0..ink.w).filter(|x| ink.column_any(*x)).count() as f64;
            if inked > 0. && inked <= (0.3 * spacing).max(3.) {
                stem = columns(below);
                area.h = edge - area.y;
                inside = between(&area);
            }
        }
    }
    let stem = stem.or_else(|| {
        let crosses = |s: &&(i32, i32)| s.0 < area.right() && s.1 >= area.x;
        stems.iter().find(crosses).copied()
    });
    let height = f64::from(area.h);
    let mut cuts = vec![area.y, area.bottom()];
    if inside.len() >= 2
        && height > 1.25 * spacing
        && height <= (inside.len() as f64 + 0.6) * spacing
        && inside.windows(2).all(|w| w[1] - w[0] < 1.3 * spacing)
        && (inside.len() == 2 || f64::from(area.w) >= 0.3 * spacing)
    {
        let middles = inside.windows(2).map(|w| px((w[0] + w[1]) / 2.));
        cuts.splice(1..1, middles);
    }
    let pieces: Vec<Rect> = cuts
        .windows(2)
        .map(|w| Rect::span(area.x, area.right(), w[0], w[1]))
        .collect();
    let split = pieces.len() > 1;
    let mut kept = vec![];
    for piece in pieces.into_iter().rev() {
        // The stem's pieces are the lowest ones: a stem crossing a string without a digit, or
        // with the tip of its flag (ink to its right only, in the lower half).
        if let Some((first, last)) = stem.filter(|_| kept.is_empty())
            && let Some((a, b)) = columns(piece)
        {
            let ink = |x0: i32, x1: i32, y1: i32| {
                let part = Rect::span(x0.max(piece.x), x1, piece.y, y1);
                part.w > 0 && glyphs.crop(part).any()
            };
            let (left, right) = (first - 1, last + 2);
            let only_flag = !ink(piece.x, left, piece.bottom())
                && ink(right, piece.right(), piece.bottom())
                && !ink(right, piece.right(), piece.y + piece.h / 2);
            if (left <= a && b < right) || only_flag {
                continue;
            }
        }
        kept.push(piece);
    }
    kept.reverse();
    if split {
        // Each digit's own width, not that of the stem or a flag.
        let own = |p: Rect| columns(p).map(|(a, b)| Rect::span(a, b + 1, p.y, p.bottom()));
        kept = kept.into_iter().filter_map(own).collect();
    }
    kept
}

/// Between numbers close together the string line is too short to count as one and joins them.
/// In such a wide piece the columns that hold nothing but the line are taken out.
fn cut_bridges(glyphs: &mut Mask, lines: &[(Line, i32, i32)], spacing: f64) {
    for blob in glyphs.blobs().list {
        let area = blob.rect;
        let (w, h) = (f64::from(area.w), f64::from(area.h));
        if w <= h.max(spacing) || !(0.45 * spacing..=1.25 * spacing).contains(&h) {
            continue;
        }
        let Some((line, ..)) = lines
            .iter()
            .find(|l| (l.0.y - area.yc()).abs() <= 0.3 * spacing)
        else {
            continue;
        };
        let bridge: Vec<bool> = (area.x..area.right())
            .map(|x| {
                let on_line = glyphs.column_count(x, line.top - 1, line.bottom + 2);
                on_line > 0 && glyphs.column_count(x, area.y, area.bottom()) == on_line
            })
            .collect();
        for (a, b) in runs(bridge) {
            if b - a >= px(0.12 * spacing).max(2) {
                let gap = Rect::span(area.x + a, area.x + b, line.top - 1, line.bottom + 2);
                glyphs.fill(gap, false);
            }
        }
    }
}

/// Digit-sized pieces on the string lines, grouped into numbers.
fn groups(sheet: &Sheet, glyphs: &Mask) -> Vec<Vec<Piece>> {
    let spacing = sheet.spacing;
    // Stems and beams under a staff would join a chord's digits to its neighbours'.
    let mut glyphs = glyphs.clone();
    for staff in &sheet.staves {
        let start = px(staff.bottom() + 0.75 * spacing);
        let next = sheet.staves.iter().map(super::Staff::top);
        let stop = next
            .filter(|top| *top > staff.bottom())
            .map(|top| px(top - 3. * spacing))
            .fold(px(f64::from(start) + 4.5 * spacing), i32::min);
        glyphs.fill(Rect::span(0, glyphs.w, start, stop.max(start)), false);
    }
    let stems = stem_columns(sheet);
    let lines: Vec<(Line, i32, i32)> = sheet
        .staves
        .iter()
        .flat_map(|s| s.lines.iter().map(|l| (*l, s.x0(), s.x1())))
        .collect();
    let ys: Vec<f64> = lines.iter().map(|l| l.0.y).collect();
    cut_bridges(&mut glyphs, &lines, spacing);
    let mut pieces: Vec<Piece> = vec![];
    for blob in glyphs.blobs().list {
        if blob.area < 4 {
            continue;
        }
        for area in split_chord(blob.rect, &ys, spacing, &glyphs, &stems) {
            let (w, h) = (f64::from(area.w), f64::from(area.h));
            // Taller than wide: a wide blob is a rest or a beam.
            if h < 0.45 * spacing || h > 1.25 * spacing || w > 1.6 * spacing || w > h {
                continue;
            }
            let distance = |line: &Line| (line.y - area.yc()).abs();
            let nearest = lines
                .iter()
                .min_by(|a, b| distance(&a.0).total_cmp(&distance(&b.0)));
            if let Some((line, x0, x1)) = nearest
                && distance(line) <= 0.4 * spacing
                && area.right() > *x0
                && area.x < *x1
            {
                pieces.push(Piece { area, line: *line });
            }
        }
    }
    pieces.sort_by(|a, b| a.line.y.total_cmp(&b.line.y).then(a.area.cmp(&b.area)));
    let mut groups = crate::pdf::common::runs(pieces, |run, piece| {
        let last = &run[run.len() - 1];
        last.line == piece.line && f64::from(piece.area.x - last.area.right()) <= 0.35 * spacing
    });
    // A short sliver on its own is a piece of a dashed tie.
    groups.retain(|group| match &group[..] {
        [only] => {
            f64::from(only.area.w) > (0.15 * spacing).max(2.)
                || f64::from(only.area.h) >= 0.7 * spacing
        }
        _ => !is_stacked(group),
    });
    groups
}

/// The digits' own pixels. Where the gap behind a number is a pixel or two, the end of the
/// string line sticks to it: in the line's rows only what lies under the number stays.
fn number_ink(number: &Number, glyphs: &Mask) -> (Mask, Rect) {
    let area = Rect::around(number.digits.iter().map(|d| d.area)).expect("a digit");
    let line = number.digits[0].line;
    let ink = glyphs.crop(area);
    let rows = Rect::span(
        0,
        ink.w,
        (line.top - 1 - area.y).max(0),
        (line.bottom + 2 - area.y).max(0),
    );
    let mut outside = ink.clone();
    outside.fill(rows, false);
    let Some(own) = outside.ink() else {
        return (ink, area);
    };
    let (x0, x1) = (own.x, own.right());
    let cut = Rect::span(x0, x1, 0, ink.h);
    (
        ink.crop(cut),
        Rect::span(area.x + x0, area.x + x1, area.y, area.bottom()),
    )
}

/// The fret numbers on the string lines, one character per digit.
pub fn frets(sheet: &Sheet, glyphs: &Mask, ocr: &mut Ocr) -> Result<Vec<Char>> {
    let numbers = chord_brackets(groups(sheet, glyphs), sheet.spacing);
    let pad = (0.4 * sheet.spacing) as i32;
    let inks: Vec<(Mask, Rect)> = numbers.iter().map(|n| number_ink(n, glyphs)).collect();
    let pictures: Vec<GrayImage> = inks
        .iter()
        .map(|(ink, _)| number_picture(ink, pad))
        .collect();
    // Reading freely is more reliable than allowing digits only, except for what then comes out
    // as a letter or a Chinese character.
    let mut texts: Vec<String> = ocr
        .read_all(&pictures)?
        .into_iter()
        .map(|line| line.text)
        .collect();
    let again: Vec<usize> = (0..texts.len())
        .filter(|i| clean(&texts[*i]).is_empty() && may_be_digit(&texts[*i]))
        .collect();
    let crops: Vec<GrayImage> = again.iter().map(|i| pictures[*i].clone()).collect();
    for (i, text) in again.into_iter().zip(ocr.read_only(&crops, DIGITS)?) {
        texts[i] = text;
    }
    bold_zeros(sheet, &mut texts, &inks, pad, ocr)?;
    let mut chars = vec![];
    for ((number, (_, area)), text) in numbers.iter().zip(&inks).zip(texts) {
        let mut text = clean(&text);
        if number.left.is_some() || number.right.is_some() {
            text = text.trim_matches(['(', ')']).to_owned();
        }
        if text.is_empty() {
            continue;
        }
        chars.extend(sheet.word(&text, *area));
        for (bracket, symbol) in [(number.left, '('), (number.right, ')')] {
            if let Some(b) = bracket {
                let (x0, x1) = (f64::from(b.area.x), f64::from(b.area.right()));
                let (top, bottom) = (f64::from(area.y), f64::from(area.bottom()));
                chars.push(sheet.char(symbol, x0, x1, top, bottom));
            }
        }
    }
    Ok(chars)
}
pub const DIGITS: &str = "0123456789";

/// A bold 0 in a blurred print is nearly filled in and read as another digit. It is read again
/// from its darkest pixels only, and becomes a 0 only if that says so.
fn bold_zeros(
    sheet: &Sheet,
    texts: &mut [String],
    inks: &[(Mask, Rect)],
    pad: i32,
    ocr: &mut Ocr,
) -> Result<()> {
    let suspects: Vec<usize> = (0..texts.len())
        .filter(|i| {
            let text = clean(&texts[*i]);
            ["", "4", "5", "6", "8", "9"].contains(&text.as_str()) && inks[*i].0.mean() >= 0.7
        })
        .collect();
    let thin = |i: &usize| {
        let (ink, area) = &inks[*i];
        let core = |x: i32, y: i32| {
            let (x, y) = (area.x + x, area.y + y);
            sheet.gray.get_pixel(x as u32, y as u32)[0] < CORE
        };
        number_picture(
            &Mask::from_fn(ink.w, ink.h, |x, y| ink.at(x, y) && core(x, y)),
            pad,
        )
    };
    let crops: Vec<GrayImage> = suspects.iter().map(thin).collect();
    for (i, text) in suspects.into_iter().zip(ocr.read_only(&crops, DIGITS)?) {
        if text == "0" {
            texts[i] = text;
        }
    }
    Ok(())
}

/// The ring a tab book draws around the numbers of a half note (SMuFL noteheadHalf).
const HALF_RING: char = '\u{e0a3}';
/// Finds those rings (around nothing for a chord tied over) and takes their stroke out of
/// `glyphs`. A ring encloses a blank area; parentheses around a chord do not.
pub fn rings(sheet: &Sheet, glyphs: &mut Mask) -> Vec<Char> {
    let spacing = sheet.spacing;
    let mut found = vec![];
    // The ring's sides went with the string lines where they cross: put upright strokes back.
    let upright = sheet.dark.long_columns(px(0.5 * spacing).max(3));
    for staff in &sheet.staves {
        let y0 = (px(staff.top()) - px(spacing)).max(0);
        let y1 = (px(staff.bottom()) + px(spacing) + 1).min(glyphs.h);
        let area = Rect::span(0, glyphs.w, y0, y1);
        let band = glyphs.crop(area).zip(&upright.crop(area), |a, b| a || b);
        let holes: Vec<Rect> = band
            .holes()
            .into_iter()
            .map(|hole| Rect::span(hole.x - 1, hole.right() + 1, hole.y - 1, hole.bottom() + 1))
            .filter(|hole| {
                (0.5 * spacing..=3. * spacing).contains(&f64::from(hole.w))
                    && f64::from(hole.h) >= 2.5 * spacing
            })
            .collect();
        if holes.is_empty() {
            continue;
        }
        let blobs = band.blobs();
        for hole in holes {
            // The blob around the hole is the one its top edge belongs to.
            let ring = (hole.x..hole.right())
                .map(|x| blobs.label(x, hole.y))
                .find(|label| {
                    *label > 0 && {
                        let r = blobs.list[*label as usize - 1].rect;
                        r.x <= hole.x && r.right() >= hole.right() && r.bottom() >= hole.bottom()
                    }
                });
            let Some(ring) = ring else { continue };
            let ring = blobs.list[ring as usize - 1];
            // The stroke lies within 0.4 spaces of the outside; a number touching it from inside
            // keeps the rest.
            let whole = blobs.mask(&ring).filled();
            let whole = Mask::from_fn(whole.w + 2, whole.h + 2, |x, y| whole.at(x - 1, y - 1));
            let inner = whole.eroded(px(0.4 * spacing));
            for y in 0..whole.h {
                for x in 0..whole.w {
                    if whole.at(x, y) && !inner.at(x, y) {
                        glyphs.set(ring.rect.x + x - 1, y0 + ring.rect.y + y - 1, false);
                    }
                }
            }
            found.push(sheet.char(
                HALF_RING,
                f64::from(hole.x - 2),
                f64::from(hole.right() + 2),
                f64::from(y0 + hole.y),
                f64::from(y0 + hole.bottom()),
            ));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    fn piece(x: i32, w: i32, h: i32) -> Piece {
        let line = Line {
            y: 100.,
            top: 100,
            bottom: 100,
            x0: 0,
            x1: 500,
        };
        Piece {
            area: Rect { x, y: 94, w, h },
            line,
        }
    }
    #[test]
    fn only_digits_and_fret_signs_remain() {
        assert_eq!(clean(" 1O"), "10");
        assert_eq!(clean("l2。"), "120");
        assert_eq!(clean("(x)"), "(x)");
        assert!(
            may_be_digit("的") && may_be_digit("d") && !may_be_digit("T") && !may_be_digit("/")
        );
    }
    #[test]
    fn parentheses_are_set_apart() {
        let number = split_brackets(vec![piece(10, 3, 14), piece(15, 8, 12), piece(25, 3, 14)]);
        assert!(number.left.is_some() && number.right.is_some() && number.digits.len() == 1);
        let twelve = split_brackets(vec![piece(10, 5, 12), piece(17, 8, 12)]);
        assert!(twelve.left.is_none() && twelve.right.is_none() && twelve.digits.len() == 2);
    }
    #[test]
    fn touching_digits_of_a_chord_are_cut_apart() {
        let mut glyphs = Mask::new(60, 90);
        glyphs.fill(Rect::span(20, 29, 10, 56), true);
        let area = Rect::span(20, 29, 10, 56);
        let pieces = split_chord(area, &[16., 32., 48.], 16., &glyphs, &[]);
        let rows: Vec<(i32, i32)> = pieces.iter().map(|p| (p.y, p.bottom())).collect();
        assert_eq!(rows, [(10, 24), (24, 40), (40, 56)]);
    }
    #[test]
    fn a_stem_below_a_digit_is_left_out() {
        let mut glyphs = Mask::new(60, 90);
        glyphs.fill(Rect::span(20, 29, 10, 22), true);
        glyphs.fill(Rect::span(24, 26, 22, 70), true);
        let pieces = split_chord(
            Rect::span(20, 29, 10, 70),
            &[16., 32., 48.],
            16.,
            &glyphs,
            &[],
        );
        assert_eq!(pieces.len(), 1);
        assert!(pieces[0].bottom() <= 24 && pieces[0].w == 9);
    }
}
