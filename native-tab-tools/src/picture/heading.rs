//! Title, artist and tempo above the first staff of a picture.
use super::Sheet;
use super::ops::{Mask, Rect, gray_crop, runs};
use super::staves::Staff;
use crate::pdf::common::pattern;
use crate::pdf::reader::Page;
use crate::recognition::{Line, Ocr};
use anyhow::Result;
use image::GrayImage;

// The note of a tempo mark is lost or read as a letter: "♩ = 97" comes out as "：97" or "J=97".
pattern!(TEMPO, r"^\s*[^\w\s]?[Jjd」]?\s*[=：:＝﹦]\s*(\d{2,3})\b");
const INK: u8 = 160;

/// Lines of text: letters side by side, up to a gap wider than between words.
fn text_lines(ink: &Mask, spacing: f64) -> Vec<Rect> {
    let mut letters: Vec<Rect> = ink.blobs().list.iter().map(|b| b.rect).collect();
    // Without rules, frames and pictures. Dots and hyphens stay for now.
    letters.retain(|r| {
        f64::from(r.h) <= 4. * spacing && f64::from(r.w) <= 8. * spacing && (r.h > 1 || r.w > 1)
    });
    letters.sort();
    let mut lines: Vec<Rect> = vec![];
    // Larger letters first: a dot or an accent then joins the line it belongs to.
    letters.sort_by_key(|r| std::cmp::Reverse(r.h));
    for letter in letters {
        lines.push(letter);
        // Join as long as the new or grown line touches another one.
        let mut grown = lines.len() - 1;
        while let Some(other) =
            (0..lines.len()).find(|i| *i != grown && beside(&lines[*i], &lines[grown]))
        {
            let joined = lines[other].union(lines[grown]);
            let (a, b) = (other.min(grown), other.max(grown));
            lines.remove(b);
            lines[a] = joined;
            grown = a;
        }
    }
    lines.retain(|r| f64::from(r.h) >= 0.35 * spacing && f64::from(r.w) >= 0.35 * spacing);
    lines.sort_by_key(|r| (r.y, r.x));
    lines
}
fn beside(a: &Rect, b: &Rect) -> bool {
    let shared = f64::from(a.bottom().min(b.bottom()) - a.y.max(b.y));
    let gap = f64::from(a.x.max(b.x) - a.right().min(b.right()));
    let (small, large) = (f64::from(a.h.min(b.h)), f64::from(a.h.max(b.h)));
    shared > 0.5 * small && gap <= 0.9 * large
}

/// The spaces between words, which the model often leaves out: one at each wide gap in the
/// picture, between the characters on either side of it. The digits of a number stand close
/// together, but a gap between two digits has to be wider.
fn with_spaces(line: &Line, picture: &GrayImage) -> String {
    let ink = Mask::darker(picture, INK);
    let characters: Vec<char> = line.text.chars().collect();
    let Some(area) = ink.ink().filter(|_| line.columns.len() == characters.len()) else {
        return line.text.clone();
    };
    let width = f64::from(ink.w);
    let blank = runs((area.x..area.right()).map(|x| !ink.column_any(x)));
    let mut cuts = vec![];
    for (a, b) in blank {
        let share = f64::from(b - a) / f64::from(area.h);
        let middle = f64::from(area.x) + f64::from(a + b) / 2.;
        let cut = (1..characters.len())
            .find(|i| line.columns[i - 1] * width < middle && middle < line.columns[*i] * width);
        let Some(cut) = cut else { continue };
        let (left, right) = (characters[cut - 1], characters[cut]);
        let digits = left.is_ascii_digit() && right.is_ascii_digit();
        if share > if digits { 0.3 } else { 0.25 } && left != ' ' && right != ' ' {
            cuts.push(cut);
        }
    }
    let mut text = String::new();
    for (i, c) in characters.into_iter().enumerate() {
        if cuts.contains(&i) {
            text.push(' ');
        }
        text.push(c);
    }
    text
}

/// The text above the first staff as a page of characters in the units of the tablature page.
pub fn read(sheet: &Sheet, number: usize, ocr: &mut Ocr) -> Result<Page> {
    let (gray, spacing) = (sheet.gray, sheet.spacing);
    let mut page = Page {
        number,
        width: f64::from(gray.width()) * sheet.unit,
        height: f64::from(gray.height()) * sheet.unit,
        fonts: vec![String::new()],
        ..Page::default()
    };
    let first = sheet.staves.iter().map(Staff::top).fold(f64::MAX, f64::min);
    let bottom = (first - 0.6 * spacing) as i32;
    if bottom <= 4 {
        return Ok(page);
    }
    let region = gray_crop(gray, Rect::span(0, gray.width() as i32, 0, bottom));
    let ink = Mask::darker(&region, INK);
    let mut lines = text_lines(&ink, spacing);
    // Usually a handful; a picture in the background can leave hundreds of specks.
    lines.sort_by_key(|r| std::cmp::Reverse(r.w * r.h));
    lines.truncate(40);
    lines.sort_by_key(|r| (r.y, r.x));
    let crops: Vec<GrayImage> = lines
        .iter()
        .map(|r| {
            let pad = (r.h / 6).max(2);
            let area = Rect::span(r.x - pad, r.right() + pad, r.y - pad, r.bottom() + pad);
            let crop = gray_crop(&region, area);
            // Smoothly, if it has to become smaller.
            if crop.height() > 48 {
                super::numbers::for_model(&crop)
            } else {
                crop
            }
        })
        .collect();
    let read = ocr.read_all(&crops)?;
    for ((area, crop), line) in lines.iter().zip(&crops).zip(read) {
        let text = with_spaces(&line, crop);
        let tempo = TEMPO.captures(&text).map(|c| c[1].to_owned());
        let text = tempo
            .as_ref()
            .map_or(text.trim().to_owned(), |bpm| format!("= {bpm}"));
        if text.is_empty() || line.score < 0.5 {
            continue;
        }
        // A tempo mark is measured on its number: the note's stem would make it as tall as a
        // title.
        let left = if tempo.is_some() {
            area.x + area.w / 2
        } else {
            area.x
        };
        let own = ink.crop(Rect::span(left, area.right(), area.y, area.bottom()));
        let Some(own) = own.ink() else { continue };
        let row = Rect::span(area.x, area.right(), area.y + own.y, area.y + own.bottom());
        let chars = sheet.word(&text, row);
        page.chars
            .extend(chars.into_iter().filter(|c| !c.text.is_whitespace()));
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tempo_marks_as_they_are_read() {
        for text in ["J=97", "：97", "= 120", "♩=88"] {
            assert!(TEMPO.is_match(text), "{text}");
        }
        assert!(!TEMPO.is_match("Song 97") && !TEMPO.is_match("Takt: 3"));
    }
    #[test]
    fn letters_become_lines() {
        let mut ink = Mask::new(400, 80);
        for x in [100, 112, 124, 142, 154] {
            ink.fill(Rect::span(x, x + 8, 10, 24), true); // two words
        }
        ink.fill(Rect::span(112, 115, 4, 6), true); // the dot of an "i"
        ink.fill(Rect::span(350, 358, 10, 24), true); // far to the right
        ink.fill(Rect::span(300, 308, 10, 24), true);
        ink.fill(Rect::span(0, 390, 60, 61), true); // a rule
        let lines = text_lines(&ink, 16.);
        assert_eq!(lines.len(), 3);
        assert_eq!((lines[0].x, lines[0].right()), (100, 162));
    }
}
