//! Positioned characters, lines and curves of each PDF page, read through PDFium.
use anyhow::{Result, ensure};
use pdfium_render::prelude::*;
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq)]
pub struct Char {
    pub text: char,
    pub x0: f64,
    pub x1: f64,
    pub top: f64,
    pub bottom: f64,
    /// Height of the baseline on the page; not known in pictures.
    pub baseline: Option<f64>,
    /// Font name without the subset prefix, shared index into `Page::fonts`.
    pub font: usize,
    pub bold: bool,
    pub italic: bool,
}
impl Char {
    pub fn xc(&self) -> f64 {
        (self.x0 + self.x1) / 2.
    }
    pub fn yc(&self) -> f64 {
        (self.top + self.bottom) / 2.
    }
    pub fn width(&self) -> f64 {
        self.x1 - self.x0
    }
    pub fn height(&self) -> f64 {
        self.bottom - self.top
    }
    pub fn is_digit(&self) -> bool {
        self.text.is_ascii_digit()
    }
    /// A glyph of a music font (SMuFL uses the private use area).
    pub fn is_music(&self) -> bool {
        is_music(self.text)
    }
}
pub fn is_music(c: char) -> bool {
    ('\u{e000}'..='\u{f8ff}').contains(&c)
}

/// Bounding box of a drawn line, rectangle or curve.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Segment {
    pub x0: f64,
    pub x1: f64,
    pub top: f64,
    pub bottom: f64,
    /// Straight oblique stroke: `Some(true)` when it goes up from left to right.
    pub rising: Option<bool>,
    /// Drawn with a round outline (slurs, arcs), not with straight edges.
    pub curved: bool,
}
impl Segment {
    pub fn width(&self) -> f64 {
        self.x1 - self.x0
    }
    pub fn height(&self) -> f64 {
        self.bottom - self.top
    }
    pub fn yc(&self) -> f64 {
        (self.top + self.bottom) / 2.
    }
    pub fn xc(&self) -> f64 {
        (self.x0 + self.x1) / 2.
    }
    pub fn is_horizontal(&self) -> bool {
        self.height() <= 1.5 && self.width() > 3. * (self.height() + 0.1)
    }
    pub fn is_vertical(&self) -> bool {
        self.width() <= 1.5 && self.height() > 3. * (self.width() + 0.1)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Page {
    pub number: usize,
    pub width: f64,
    pub height: f64,
    pub chars: Vec<Char>,
    pub fonts: Vec<String>,
    /// Straight lines and rectangles.
    pub segments: Vec<Segment>,
    /// Bounding boxes of curved or many-sided paths.
    pub curves: Vec<Segment>,
    pub images: usize,
}
impl Page {
    /// The page has enough lines drawn across it for a staff.
    pub fn has_drawn_lines(&self) -> bool {
        self.segments.iter().filter(|s| s.is_horizontal()).count() >= 4
    }
}

/// Title and author from the document properties, without producers' placeholders.
#[derive(Clone, Debug, Default)]
pub struct DocumentInfo {
    pub title: Option<String>,
    pub author: Option<String>,
}

pub fn read_document(
    document: &PdfDocument,
    max_pages: usize,
) -> Result<(Vec<Page>, DocumentInfo)> {
    let count = document.pages().len() as usize;
    ensure!(
        count > 0 && count <= max_pages,
        "{}",
        crate::trf!(
            "At most {max_pages} PDF pages.",
            "Maximal {max_pages} PDF-Seiten."
        )
    );
    let pages = document
        .pages()
        .iter()
        .enumerate()
        .map(|(i, page)| read_page(&page, i + 1))
        .collect::<Result<_>>()?;
    let property = |tag| {
        document
            .metadata()
            .get(tag)
            .and_then(|t| clean_property(t.value()))
    };
    let info = DocumentInfo {
        title: property(PdfDocumentMetadataTagType::Title),
        author: property(PdfDocumentMetadataTagType::Author),
    };
    Ok((pages, info))
}

fn clean_property(value: &str) -> Option<String> {
    let mut value = value.trim();
    let lower = value.to_lowercase();
    if lower.starts_with("microsoft ")
        && let Some((program, rest)) = value.split_once('-')
        && ["word", "excel", "powerpoint"].contains(&program[10..].trim().to_lowercase().as_str())
    {
        value = rest.trim();
    }
    const PLACEHOLDERS: [&str; 8] = [
        "untitled",
        "anonymous",
        "unknown",
        "author",
        "title",
        "user",
        "admin",
        "none",
    ];
    (!value.is_empty() && !PLACEHOLDERS.contains(&value.to_lowercase().as_str()))
        .then(|| value.chars().take(200).collect())
}

/// Maps PDF user space to the page as it is shown: x from the left, y from the top.
#[derive(Clone, Copy)]
struct Placement {
    media: (f64, f64, f64, f64),
    rotation: i32,
}
impl Placement {
    fn point(&self, x: f64, y: f64) -> (f64, f64) {
        let (x0, y0, x1, y1) = self.media;
        match self.rotation {
            90 => (y - y0, x - x0),
            180 => (x1 - x, y - y0),
            270 => (y1 - y, x1 - x),
            _ => (x - x0, y1 - y),
        }
    }
    /// Box around points as (x0, x1, top, bottom).
    fn bounds(&self, points: impl IntoIterator<Item = (f64, f64)>) -> (f64, f64, f64, f64) {
        let mut b = (f64::MAX, f64::MIN, f64::MAX, f64::MIN);
        for (x, y) in points {
            let (x, y) = self.point(x, y);
            b = (b.0.min(x), b.1.max(x), b.2.min(y), b.3.max(y));
        }
        b
    }
}

fn read_page(page: &PdfPage, number: usize) -> Result<Page> {
    let media = page
        .boundaries()
        .media()
        .map(|b| b.bounds)
        .unwrap_or_else(|_| page.page_size());
    let rotation = match page.rotation().unwrap_or(PdfPageRenderRotation::None) {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 90,
        PdfPageRenderRotation::Degrees180 => 180,
        PdfPageRenderRotation::Degrees270 => 270,
    };
    let v = |p: PdfPoints| f64::from(p.value);
    let place = Placement {
        media: (
            v(media.left()),
            v(media.bottom()),
            v(media.right()),
            v(media.top()),
        ),
        rotation,
    };
    let (x0, y0, x1, y1) = place.media;
    let (mut width, mut height) = (x1 - x0, y1 - y0);
    if rotation % 180 != 0 {
        std::mem::swap(&mut width, &mut height);
    }
    ensure!(
        width > 0. && height > 0. && width.is_finite() && height.is_finite(),
        "{}",
        crate::trf!("Invalid PDF page size.", "Ungültige PDF-Seitengröße.")
    );
    let mut result = Page {
        number,
        width,
        height,
        ..Page::default()
    };
    read_chars(page, place, &mut result)?;
    for object in page.objects().iter() {
        read_object(&object, PdfMatrix::IDENTITY, place, &mut result, 0);
    }
    Ok(result)
}

fn read_chars(page: &PdfPage, place: Placement, result: &mut Page) -> Result<()> {
    let text = page.text()?;
    // Descent of each font per unit of size; asking PDFium for every character is slow.
    let mut fonts: HashMap<String, (usize, f64)> = HashMap::new();
    for char in text.chars().iter() {
        let Some(symbol) = char.unicode_char() else {
            continue;
        };
        // LilyPond's music font names no characters; its dots are recognised by their shape.
        if symbol.is_control()
            && !char.is_generated().unwrap_or(false)
            && let Ok(b) = char.tight_bounds()
        {
            let point = |x: PdfPoints, y: PdfPoints| (f64::from(x.value), f64::from(y.value));
            let (x0, x1, top, bottom) =
                place.bounds([point(b.left(), b.bottom()), point(b.right(), b.top())]);
            let (w, h) = (x1 - x0, bottom - top);
            if w > 0. && (w - h).abs() <= 0.1 * w {
                result.curves.push(Segment {
                    x0,
                    x1,
                    top,
                    bottom,
                    rising: None,
                    curved: true,
                });
            }
        }
        if symbol.is_whitespace() || symbol.is_control() || char.is_generated().unwrap_or(false) {
            continue;
        }
        let (Ok(bounds), Ok((ox, oy)), Ok(matrix)) =
            (char.loose_bounds(), char.origin(), char.matrix())
        else {
            continue;
        };
        let name = char.font_name();
        let (font, descent) = *fonts.entry(name.clone()).or_insert_with(|| {
            let descent = char
                .text_object()
                .ok()
                .and_then(|o| o.font().descent(PdfPoints::new(1000.)).ok())
                .map_or(-0.2, |d| f64::from(d.value) / 1000.);
            result
                .fonts
                .push(name.rsplit('+').next().unwrap_or_default().to_owned());
            (
                result.fonts.len() - 1,
                if descent > 0. { -descent } else { descent },
            )
        });
        let (ox, oy) = (f64::from(ox.value), f64::from(oy.value));
        let (a, b, c, d) = (
            f64::from(matrix.a()),
            f64::from(matrix.b()),
            f64::from(matrix.c()),
            f64::from(matrix.d()),
        );
        let size = f64::from(char.unscaled_font_size().value);
        // Direction of the baseline; the advance is the size of PDFium's box along it.
        let length = a.hypot(b).max(1e-9);
        let (ux, uy) = (a / length, b / length);
        let (w, h) = (
            f64::from((bounds.right() - bounds.left()).value),
            f64::from((bounds.top() - bounds.bottom()).value),
        );
        let advance = if ux.abs() >= uy.abs() { w } else { h };
        let corner = |along: f64, across: f64| {
            (
                ox + ux * along + c * size * across,
                oy + uy * along + d * size * across,
            )
        };
        let (mut x0, mut x1, top, bottom) = place.bounds([
            corner(0., descent),
            corner(advance, descent),
            corner(0., descent + 1.),
            corner(advance, descent + 1.),
        ]);
        if ![x0, x1, top, bottom].iter().all(|v| v.is_finite()) {
            continue;
        }
        // A music glyph turned on its side (a wavy arpeggio line) stands centred on its origin.
        if is_music(symbol) && uy.abs() > ux.abs() {
            let centre = place.point(ox, oy).0;
            let half = (bottom - top) / 2.;
            (x0, x1) = (centre - half, centre + half);
        }
        let lower = result.fonts[font].to_lowercase();
        let baseline = Some(place.point(ox, oy).1);
        result.chars.push(Char {
            baseline,
            text: normalize(symbol),
            x0,
            x1,
            top,
            bottom,
            font,
            bold: lower.contains("bold"),
            italic: lower.contains("italic") || lower.contains("oblique"),
        });
    }
    Ok(())
}

/// Typographic dashes some PDF producers put in place of hyphens.
fn normalize(c: char) -> char {
    match c {
        '×' => 'x',
        '‐' | '‑' | '‒' | '–' | '—' | '―' | '−' | '─' | '\u{2}' => '-',
        // Circled string numbers of music fonts.
        '\u{e834}'..='\u{e83a}' => char::from_u32('①' as u32 + c as u32 - 0xe834).unwrap_or(c),
        c => c,
    }
}

fn read_object(
    object: &PdfPageObject,
    outer: PdfMatrix,
    place: Placement,
    page: &mut Page,
    depth: u8,
) {
    match object {
        PdfPageObject::Path(path) => read_path(path, outer, place, page),
        PdfPageObject::Image(_) => page.images += 1,
        PdfPageObject::XObjectForm(form) if depth < 8 => {
            let matrix = form.matrix().map_or(outer, |inner| inner.multiply(outer));
            for child in form.iter() {
                read_object(&child, matrix, place, page, depth + 1);
            }
        }
        _ => {}
    }
}

fn read_path(path: &PdfPagePathObject, outer: PdfMatrix, place: Placement, page: &mut Page) {
    let filled = !matches!(path.fill_mode(), Ok(PdfPathFillMode::None) | Err(_));
    if !filled && !path.is_stroked().unwrap_or(false) {
        return;
    }
    let matrix = path.matrix().map_or(outer, |m| m.multiply(outer));
    let mut run: Vec<(f64, f64)> = vec![];
    let (mut curved, mut closed) = (false, false);
    // Bézier segments arrive as three points; only the last one lies on the curve.
    let mut bezier = 0;
    for segment in path.segments().iter() {
        let (x, y) = segment.point();
        let (x, y) = matrix.apply_to_points(x, y);
        let point = place.point(f64::from(x.value), f64::from(y.value));
        match segment.segment_type() {
            PdfPathSegmentType::MoveTo => {
                add_path(&run, curved, closed, page);
                run = vec![point];
                (curved, closed, bezier) = (false, false, 0);
            }
            PdfPathSegmentType::BezierTo => {
                curved = true;
                bezier += 1;
                if bezier % 3 == 0 {
                    run.push(point);
                }
            }
            _ => run.push(point),
        }
        closed |= segment.is_close();
    }
    add_path(&run, curved, closed, page);
}

fn add_path(points: &[(f64, f64)], curved: bool, closed: bool, page: &mut Page) {
    let same = |a: (f64, f64), b: (f64, f64)| (a.0 - b.0).abs() < 1e-3 && (a.1 - b.1).abs() < 1e-3;
    let mut points = points.to_vec();
    if points.len() < 2 || !points.iter().all(|p| p.0.is_finite() && p.1.is_finite()) {
        return;
    }
    let closed = closed || (points.len() > 2 && same(points[0], points[points.len() - 1]));
    if closed && points.len() > 2 && same(points[0], points[points.len() - 1]) {
        points.pop();
    }
    let mut segment = Segment {
        x0: f64::MAX,
        x1: f64::MIN,
        top: f64::MAX,
        bottom: f64::MIN,
        rising: None,
        curved,
    };
    for (x, y) in &points {
        segment.x0 = segment.x0.min(*x);
        segment.x1 = segment.x1.max(*x);
        segment.top = segment.top.min(*y);
        segment.bottom = segment.bottom.max(*y);
    }
    if !curved && points.len() == 2 {
        let (mut a, mut b) = (points[0], points[1]);
        if a.0 > b.0 {
            std::mem::swap(&mut a, &mut b);
        }
        if (b.0 - a.0).abs() >= 0.5 && (b.1 - a.1).abs() >= 0.5 {
            segment.rising = Some(b.1 < a.1);
        }
        page.segments.push(segment);
        return;
    }
    let straight =
        |a: (f64, f64), b: (f64, f64)| (a.0 - b.0).abs() < 0.01 || (a.1 - b.1).abs() < 0.01;
    let rectangle = !curved
        && points.len() == 4
        && closed
        && (0..4).all(|i| straight(points[i], points[(i + 1) % 4]));
    if rectangle {
        page.segments.push(segment);
    } else {
        page.curves.push(segment);
    }
}

/// Characters of one text line, from left to right.
#[derive(Clone, Debug)]
pub struct TextLine<'a> {
    pub chars: Vec<&'a Char>,
}
impl TextLine<'_> {
    pub fn text(&self) -> String {
        self.chars.iter().map(|c| c.text).collect()
    }
    pub fn top(&self) -> f64 {
        self.chars.iter().map(|c| c.top).fold(f64::MAX, f64::min)
    }
    pub fn bottom(&self) -> f64 {
        self.chars.iter().map(|c| c.bottom).fold(f64::MIN, f64::max)
    }
    pub fn yc(&self) -> f64 {
        (self.top() + self.bottom()) / 2.
    }
    pub fn height(&self) -> f64 {
        self.bottom() - self.top()
    }
}

/// Text lines by vertical overlap, from top to bottom.
pub fn group_lines<'a>(chars: impl IntoIterator<Item = &'a Char>) -> Vec<TextLine<'a>> {
    let mut sorted: Vec<_> = chars.into_iter().collect();
    sorted.sort_by(|a, b| a.yc().total_cmp(&b.yc()).then(a.x0.total_cmp(&b.x0)));
    let mut lines: Vec<Vec<&Char>> = vec![];
    for char in sorted {
        match lines.last_mut() {
            Some(last) if (char.yc() - last[0].yc()).abs() <= (0.35 * last[0].height()).max(1.) => {
                last.push(char)
            }
            _ => lines.push(vec![char]),
        }
    }
    lines
        .into_iter()
        .map(|mut chars| {
            chars.sort_by(|a, b| a.x0.total_cmp(&b.x0));
            TextLine { chars }
        })
        .collect()
}
