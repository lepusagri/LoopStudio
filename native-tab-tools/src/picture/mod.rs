//! Tablature in a picture (a screenshot, a photo, a scanned page).
//!
//! The picture becomes the same [`Page`] a printed PDF gives: string and bar lines as segments,
//! fret numbers and marks as characters, slurs and arrows as curves. The reader of engraved
//! tablature then works on both. Lines and marks are found by their shape; numbers and words are
//! read by a small text recognition model.
//!
//! Method and thresholds follow PDF-to-GP5 by F100Pilot (MIT, see `licenses/PDF-to-GP5.txt`).
mod heading;
mod marks;
mod numbers;
pub mod ops;
mod rhythm;
mod signs;
mod skew;
mod staves;

use crate::{
    pdf::reader::{Char, Page, Segment},
    recognition::Ocr,
};
use anyhow::Result;
use image::{DynamicImage, GrayImage, Luma};
use ops::{Mask, Rect, Resize, px, runs};
use staves::Staff;

/// Line spacing the thresholds are made for; a picture is scaled to it.
const SPACING: f64 = 16.;
/// Line spacing of the resulting page, about that of a printed PDF in points.
const PAGE_SPACING: f64 = 7.;
const DARK: u8 = 200; // thin lines are drawn in mid grey
const CORE: u8 = 128; // the cores of strokes
const MAX_SIDE: f64 = 6000.;
const MAX_PIXELS: f64 = 24e6;
/// Width of the first look: a whole page of tablature then has about the right spacing.
const FIRST_WIDTH: f64 = 1300.;

/// A page read from a picture, and the text above its first staff as a page of its own.
pub struct Picture {
    pub page: Page,
    pub heading: Option<Page>,
}

/// A picture at the right scale with its staves.
struct Sheet<'a> {
    gray: &'a GrayImage,
    dark: Mask,
    staves: Vec<Staff>,
    /// Distance between string lines in pixels.
    spacing: f64,
    /// Page units per pixel.
    unit: f64,
}
impl Sheet<'_> {
    /// A character filling a box given in pixels.
    fn char(&self, text: char, x0: f64, x1: f64, top: f64, bottom: f64) -> Char {
        Char {
            text,
            x0: x0 * self.unit,
            x1: x1 * self.unit,
            top: top * self.unit,
            bottom: bottom * self.unit,
            font: 0,
            bold: false,
            baseline: None,
            italic: false,
        }
    }
    /// The characters of a word, sharing its box evenly.
    fn word(&self, text: &str, area: Rect) -> Vec<Char> {
        let step = f64::from(area.w) / text.chars().count().max(1) as f64;
        let x = |i: usize| f64::from(area.x) + i as f64 * step;
        let (top, bottom) = (f64::from(area.y), f64::from(area.bottom()));
        text.chars()
            .enumerate()
            .map(|(i, c)| self.char(c, x(i), x(i + 1), top, bottom))
            .collect()
    }
    fn segment(&self, x0: f64, x1: f64, top: f64, bottom: f64) -> Segment {
        Segment {
            x0: x0 * self.unit,
            x1: x1 * self.unit,
            top: top * self.unit,
            bottom: bottom * self.unit,
            rising: None,
            curved: false,
        }
    }
    fn outline(&self, area: Rect) -> Segment {
        let (x0, y0) = (f64::from(area.x), f64::from(area.y));
        self.segment(x0, f64::from(area.right()), y0, f64::from(area.bottom()))
    }
    /// The pixels a character covers, with a little margin.
    fn pixels(&self, c: &Char) -> Rect {
        let pad = 0.1 * self.spacing;
        Rect::span(
            px(c.x0 / self.unit - pad),
            px(c.x1 / self.unit + pad) + 1,
            px(c.top / self.unit - pad),
            px(c.bottom / self.unit + pad) + 1,
        )
    }
}

/// Reads a picture of `size` that `render` draws at any scale. It is first looked at in the
/// usual size, then in others if no staff shows there (a crop of one staff, a huge photo). A
/// tilted scan is straightened.
pub fn read(
    render: impl Fn(f64) -> Result<GrayImage>,
    size: (f64, f64),
    number: usize,
    heading: bool,
    ocr: &mut Ocr,
) -> Result<Picture> {
    let limit = MAX_SIDE / size.0.max(size.1).max(1.);
    let limit = limit.min((MAX_PIXELS / (size.0 * size.1).max(1.)).sqrt());
    let mut tried: Vec<f64> = vec![];
    let mut tilt = None;
    for width in [FIRST_WIDTH, size.0, FIRST_WIDTH / 2., FIRST_WIDTH * 2.] {
        let scale = (width / size.0.max(1.)).min(limit);
        if tried.iter().any(|t| (scale / t - 1.).abs() < 0.1) {
            continue;
        }
        tried.push(scale);
        let mut gray = render(scale)?;
        let tilt = *tilt.get_or_insert_with(|| skew::tilt(&gray));
        gray = skew::turned(&gray, tilt);
        let (staves, spacing) = staves::find(&Mask::darker(&gray, DARK));
        if staves.is_empty() {
            continue;
        }
        let factor = SPACING / spacing;
        if !(0.85..=1.2).contains(&factor) {
            let better = (scale * factor).min(limit);
            if (better / scale - 1.).abs() > 0.05 {
                gray = skew::turned(&render(better)?, tilt);
            }
        }
        return read_sheet(&gray, number, heading, ocr);
    }
    let page = Page {
        number,
        width: size.0,
        height: size.1,
        ..Page::default()
    };
    Ok(Picture {
        page,
        heading: None,
    })
}
/// Shades of grey as the thresholds expect them.
pub fn to_gray(image: &DynamicImage) -> GrayImage {
    let rgb = image.to_rgb8();
    GrayImage::from_fn(rgb.width(), rgb.height(), |x, y| {
        let [r, g, b] = rgb.get_pixel(x, y).0.map(u32::from);
        Luma([((r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16) as u8])
    })
}
/// Reads a photo or screenshot.
pub fn read_image(image: &GrayImage, ocr: &mut Ocr) -> Result<Picture> {
    let render = |scale: f64| {
        Ok(if (scale - 1.).abs() < 0.01 {
            image.clone()
        } else if scale < 1. {
            ops::scaled(image, scale, Resize::Area)
        } else {
            ops::scaled(image, scale, Resize::Cubic)
        })
    };
    let size = (f64::from(image.width()), f64::from(image.height()));
    read(render, size, 1, true, ocr)
}

/// Bar lines per staff (their middle, in pixels), with every pixel that belongs to a line.
struct Lines {
    ink: Mask,
    bars: Vec<Vec<f64>>,
    segments: Vec<Segment>,
}

fn read_sheet(gray: &GrayImage, number: usize, heading: bool, ocr: &mut Ocr) -> Result<Picture> {
    let dark = Mask::darker(gray, DARK);
    let (staves, spacing) = staves::find(&dark);
    let mut page = Page {
        number,
        width: f64::from(gray.width()),
        height: f64::from(gray.height()),
        fonts: vec![String::new()],
        ..Page::default()
    };
    if staves.is_empty() {
        return Ok(Picture {
            page,
            heading: None,
        });
    }
    let sheet = Sheet {
        gray,
        dark,
        staves,
        spacing,
        unit: PAGE_SPACING / spacing,
    };
    page.width *= sheet.unit;
    page.height *= sheet.unit;
    let Lines {
        ink,
        bars,
        segments,
    } = lines(&sheet);
    page.segments = segments;
    let mut glyphs = sheet.dark.zip(&ink, |dark, line| dark && !line);
    page.curves
        .extend(signs::repeat_dots(&sheet, &mut glyphs, &bars));
    let rings = numbers::rings(&sheet, &mut glyphs); // also takes the rings out of the glyphs
    let frets = numbers::frets(&sheet, &glyphs, ocr)?;
    let signatures = signs::time_signatures(&sheet, &glyphs, &bars, ocr)?;

    let rhythm = rhythm::drawn(&sheet);
    let rests = rhythm::rests(&sheet, &glyphs, &frets);
    let kept = frets.iter().enumerate();
    let kept = kept.filter(|(i, _)| !rests.misread.contains(i));
    page.chars.extend(kept.map(|(_, c)| c.clone()));
    page.chars.extend(signatures.iter().cloned());
    page.chars.extend(signs::bar_numbers(&sheet, &bars, ocr)?);
    page.chars.extend(signs::tuning_labels(&sheet, ocr)?);
    page.chars.extend(rings);
    page.chars.extend(rhythm.flags);
    page.chars.extend(rests.glyphs);
    page.segments.extend(rhythm.stems);
    page.curves.extend(rhythm.shapes);
    page.curves.extend(rests.dots);

    let (words, dashes) = marks::technique_words(&sheet, ocr)?;
    page.chars.extend(words);
    page.segments.extend(dashes);
    page.segments.extend(marks::slides(&sheet, &ink));
    page.chars.extend(marks::vibratos(&sheet));
    page.curves.extend(marks::arcs(&sheet, &ink, &frets));
    let (arrows, amounts) = marks::bends(&sheet, &page.chars, ocr)?;
    page.curves.extend(arrows);
    page.chars.extend(amounts);

    let heading = if heading {
        let mut text = heading::read(&sheet, number, ocr)?;
        // The time signature at the start belongs to the song's description too.
        if let Some(first) = sheet
            .staves
            .iter()
            .min_by(|a, b| a.top().total_cmp(&b.top()))
        {
            let inside = (first.top() * sheet.unit)..=(first.bottom() * sheet.unit);
            let glyph_y = |c: &Char| c.top - 0.9 * c.height();
            text.chars.extend(
                signatures
                    .into_iter()
                    .filter(|c| inside.contains(&glyph_y(c))),
            );
        }
        Some(text)
    } else {
        None
    };
    Ok(Picture { page, heading })
}

/// The staves' lines and bar lines, and which pixels they cover.
fn lines(sheet: &Sheet) -> Lines {
    let Sheet { dark, spacing, .. } = sheet;
    // A line's own pixels are its long runs, so a digit's stroke crossing the line stays. In a
    // small print the gap behind a number is one faint pixel; among the darkest pixels that gap
    // still ends the run, and a short dark run is the digit's.
    let length = ((0.9 * spacing) as i32).max(8);
    let core = Mask::darker(sheet.gray, CORE);
    let core_line = core.zip(&core.long_rows(length), |core, long| !core || long);
    let long = dark.long_rows(length).zip(&core_line, |a, b| a && b);
    let mut result = Lines {
        ink: Mask::new(dark.w, dark.h),
        bars: vec![],
        segments: vec![],
    };
    for staff in &sheet.staves {
        let (x0, x1) = (staff.x0(), staff.x1());
        for line in &staff.lines {
            result
                .segments
                .push(sheet.segment(f64::from(x0), f64::from(x1), line.y, line.y));
            for y in line.top - 1..=line.bottom + 1 {
                for x in line.x0..=line.x1 {
                    if long.at(x, y) {
                        result.ink.set(x, y, true);
                    }
                }
            }
        }
        // Bar lines: thin columns dark over the whole height.
        let (top, bottom) = (px(staff.top()), px(staff.bottom()));
        let height = f64::from(bottom - top + 1);
        let full =
            (x0..x1).map(|x| f64::from(dark.column_count(x, top, bottom + 1)) >= 0.92 * height);
        let mut bars: Vec<f64> = vec![];
        for (a, b) in runs(full) {
            // The thick stroke of a repeat or of the end is solid from top to bottom.
            let thick = f64::from(b - a) > (0.35 * spacing).max(3.);
            let solid = || {
                let area = Rect::span(x0 + a, x0 + b, top, bottom + 1);
                f64::from(dark.crop(area).count()) >= 0.96 * f64::from(area.w * area.h)
            };
            if thick && (f64::from(b - a) > 0.9 * spacing || !solid()) {
                continue;
            }
            let Some(kind) = column_kind(sheet, staff, x0 + a, x0 + b - 1) else {
                continue;
            };
            result
                .ink
                .fill(Rect::span(x0 + a, x0 + b, top, bottom + 1), true);
            let x = f64::from(x0) + f64::from(a + b - 1) / 2.;
            // The second stroke of a double bar line is no further bar.
            if kind == Column::Stem || bars.last().is_some_and(|last| x - last < 0.6 * spacing) {
                continue;
            }
            bars.push(x);
            result
                .segments
                .push(sheet.segment(x, x, staff.top(), staff.bottom()));
        }
        result.bars.push(bars);
    }
    result
}

#[derive(PartialEq)]
enum Column {
    Bar,
    Stem,
}
/// What a column (`c0..=c1`) dark over the whole staff is. A stem drawn through the staff goes
/// on below it. The touching digits of a chord are wider than the column between the lines.
fn column_kind(sheet: &Sheet, staff: &Staff, c0: i32, c1: i32) -> Option<Column> {
    let dark = &sheet.dark;
    let (top, bottom) = (px(staff.top()), px(staff.bottom()));
    let on_line = |y: i32| {
        staff
            .lines
            .iter()
            .any(|l| (l.top - 1..=l.bottom + 1).contains(&y))
    };
    let widths = (top..=bottom).filter(|y| !on_line(*y)).map(|y| {
        let (mut a, mut b) = (c0, c1);
        while dark.at(a - 1, y) {
            a -= 1;
        }
        while dark.at(b + 1, y) {
            b += 1;
        }
        f64::from(b - a + 1)
    });
    if crate::pdf::common::median(widths) > f64::from(c1 - c0 + 2) {
        return None;
    }
    let gap = f64::from(bottom - top) / (staff.lines.len() - 1) as f64;
    let end = (bottom + 2 + px(0.6 * gap)).min(dark.h);
    let below = bottom + 2..end;
    let goes_on = !below.is_empty() && below.into_iter().all(|y| (c0..=c1).any(|x| dark.at(x, y)));
    Some(if goes_on { Column::Stem } else { Column::Bar })
}
