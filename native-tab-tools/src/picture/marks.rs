//! Playing techniques in a picture: words, slides, slurs, vibrato and bends.
use super::Sheet;
use super::numbers::for_model;
use super::ops::{Blob, Blobs, Mask, Rect, bordered, gray_crop, px};
use super::staves::Staff;
use crate::pdf::common::median;
use crate::pdf::reader::{Char, Segment};
use crate::recognition::Ocr;
use anyhow::Result;
use image::{GrayImage, Luma};

/// The part of `ink` around a staff, `above` and `below` it in spaces, with its origin.
fn around(sheet: &Sheet, ink: &Mask, staff: &Staff, above: f64, below: f64) -> (Mask, i32, i32) {
    let y0 = px(staff.top() - above * sheet.spacing).max(0);
    let y1 = px(staff.bottom() + below * sheet.spacing).min(ink.h);
    let x0 = staff.x0();
    (ink.crop(Rect::span(x0, staff.x1() + 1, y0, y1)), x0, y0)
}
/// The pixels of a picture where `ink` says so, the rest white.
fn masked(gray: &GrayImage, area: Rect, ink: &Mask) -> GrayImage {
    let mut picture = gray_crop(gray, area);
    for (x, y, pixel) in picture.enumerate_pixels_mut() {
        if !ink.at(x as i32, y as i32) {
            *pixel = Luma([255]);
        }
    }
    picture
}

type Point = (f64, f64);
/// A straight stroke from left to right.
#[derive(Clone, Copy, Debug)]
struct Stroke {
    left: Point,
    right: Point,
    thickness: f64,
}
/// The blob as a straight thin stroke, `None` for anything else (a digit, an arc).
fn as_stroke(blobs: &Blobs, blob: &Blob, spacing: f64) -> Option<Stroke> {
    let (w, h) = (f64::from(blob.rect.w), f64::from(blob.rect.h));
    if blob.area < 3 || w.max(h) < 0.2 * spacing || w > 8. * spacing || h > 1.5 * spacing {
        return None;
    }
    let points = points(blobs, blob);
    let n = points.len() as f64;
    let sum = points.iter().fold((0., 0.), |s, p| (s.0 + p.0, s.1 + p.1));
    let centre = (sum.0 / n, sum.1 / n);
    let (mut xx, mut yy, mut xy) = (0., 0., 0.);
    for (x, y) in &points {
        let (dx, dy) = (x - centre.0, y - centre.1);
        (xx, yy, xy) = (xx + dx * dx, yy + dy * dy, xy + dx * dy);
    }
    // The long axis, pointing to the right.
    let angle = 0.5 * (2. * xy).atan2(xx - yy);
    let (mut dy, mut dx) = angle.sin_cos();
    if dx < 0. {
        (dx, dy) = (-dx, -dy);
    }
    let (mut from, mut to, mut off) = (0f64, 0f64, 0f64);
    for (x, y) in &points {
        let (x, y) = (x - centre.0, y - centre.1);
        let along = x * dx + y * dy;
        (from, to) = (from.min(along), to.max(along));
        off = off.max((y * dx - x * dy).abs());
    }
    let length = to - from;
    let thickness = n / length.max(1.);
    if length < 0.2 * spacing || thickness > 0.3 * spacing || off > thickness / 2. + 0.1 * spacing {
        return None;
    }
    let at = |along: f64| (centre.0 + along * dx, centre.1 + along * dy);
    Some(Stroke {
        left: at(from),
        right: at(to),
        thickness,
    })
}
fn points(blobs: &Blobs, blob: &Blob) -> Vec<Point> {
    let r = blob.rect;
    (r.y..r.bottom())
        .flat_map(|y| (r.x..r.right()).map(move |x| (x, y)))
        .filter(|(x, y)| blobs.label(*x, *y) == blob.label)
        .map(|(x, y)| (f64::from(x), f64::from(y)))
        .collect()
}
/// Joins strokes that a string line cut: in line with each other, their ends beside the same
/// line. Two slides on neighbouring strings can be nearly in line too.
fn join_strokes(mut strokes: Vec<Stroke>, ys: &[f64], spacing: f64) -> Vec<Stroke> {
    strokes.sort_by(|a, b| a.left.0.total_cmp(&b.left.0));
    let mut used = vec![false; strokes.len()];
    let mut joined = vec![];
    for i in 0..strokes.len() {
        if used[i] {
            continue;
        }
        let mut stroke = strokes[i];
        for j in i + 1..strokes.len() {
            let next = strokes[j];
            let gap = next.left.0 - stroke.right.0;
            if used[j] || !(-0.2 * spacing..=3. * spacing).contains(&gap) {
                continue;
            }
            let (a, b) = (stroke.left, next.right);
            let span = (b.0 - a.0, b.1 - a.1);
            if span.0 <= 0. {
                continue;
            }
            let off = |p: Point| {
                ((p.1 - a.1) * span.0 - (p.0 - a.0) * span.1).abs() / span.0.hypot(span.1)
            };
            let beside = |y: &f64| {
                (stroke.right.1 - y).abs() <= 0.35 * spacing
                    && (next.left.1 - y).abs() <= 0.35 * spacing
            };
            if off(stroke.right).max(off(next.left)) <= 0.15 * spacing + stroke.thickness / 2.
                && ys.iter().any(beside)
            {
                stroke.right = next.right;
                used[j] = true;
            }
        }
        joined.push(stroke);
    }
    joined
}
/// Slides: straight slanted strokes on the staff.
pub fn slides(sheet: &Sheet, lines: &Mask) -> Vec<Segment> {
    let spacing = sheet.spacing;
    let ink = sheet.dark.zip(lines, |dark, line| dark && !line);
    let mut found = vec![];
    for staff in &sheet.staves {
        // From above the staff, so that a bend rising out of it is seen whole (too tall).
        let (region, x0, y0) = around(sheet, &ink, staff, 3., 1.);
        let blobs = region.blobs();
        let strokes = blobs.list.iter();
        let strokes = strokes
            .filter_map(|blob| as_stroke(&blobs, blob, spacing))
            .collect();
        let ys: Vec<f64> = staff.lines.iter().map(|l| l.y - f64::from(y0)).collect();
        for Stroke { left, right, .. } in join_strokes(strokes, &ys, spacing) {
            let (w, h) = (right.0 - left.0, (right.1 - left.1).abs());
            let (top, bottom) = (left.1.min(right.1), left.1.max(right.1));
            if !(0.3 * spacing..=8. * spacing).contains(&w)
                || !(0.15 * spacing..=1.2 * spacing).contains(&h)
                || !(0.05..=1.8).contains(&(h / w))
                || f64::from(y0) + bottom < staff.top() - 0.5 * spacing
            {
                continue;
            }
            let (x0, y0) = (f64::from(x0), f64::from(y0));
            found.push(Segment {
                rising: Some(right.1 < left.1),
                ..sheet.segment(x0 + left.0, x0 + right.0, y0 + top, y0 + bottom)
            });
        }
    }
    found
}

/// Pixels of an arc or a piece of one.
type Pixels = Vec<(i32, i32)>;
fn pixel_box(pixels: &Pixels) -> Rect {
    let one = |(x, y): &(i32, i32)| Rect::span(*x, x + 1, *y, y + 1);
    Rect::around(pixels.iter().map(one)).unwrap_or(Rect::span(0, 0, 0, 0))
}
fn pixel_mask(pixels: &Pixels, area: Rect) -> Mask {
    let mut mask = Mask::new(area.w, area.h);
    for (x, y) in pixels {
        mask.set(x - area.x, y - area.y, true);
    }
    mask
}
/// Middle of the ink in each inked column: (column, row).
fn middles(ink: &Mask) -> Vec<Point> {
    (0..ink.w)
        .filter_map(|x| {
            let rows = ink.column_rows(x);
            let sum: i32 = rows.iter().sum();
            (!rows.is_empty()).then(|| (f64::from(x), f64::from(sum) / rows.len() as f64))
        })
        .collect()
}
/// Least squares parabola: values at the points, and its quadratic coefficient.
fn parabola(points: &[Point]) -> (Vec<f64>, f64) {
    let n = points.len() as f64;
    let mean = points.iter().map(|p| p.0).sum::<f64>() / n;
    // Orthogonal polynomials 1, x and x² + bx + c over the given columns.
    let xs: Vec<f64> = points.iter().map(|p| p.0 - mean).collect();
    let second: f64 = xs.iter().map(|x| x * x).sum();
    let third: f64 = xs.iter().map(|x| x * x * x).sum();
    let (b, c) = (-third / second.max(1e-9), -second / n);
    let square = |x: f64| x * x + b * x + c;
    let project = |basis: &dyn Fn(f64) -> f64| {
        let dot: f64 = xs.iter().zip(points).map(|(x, p)| basis(*x) * p.1).sum();
        let norm: f64 = xs.iter().map(|x| basis(*x) * basis(*x)).sum();
        dot / norm.max(1e-9)
    };
    let (k0, k1, k2) = (project(&|_| 1.), project(&|x| x), project(&square));
    let values = xs.iter().map(|x| k0 + k1 * x + k2 * square(*x)).collect();
    (values, k2)
}
fn mean(points: &[Point]) -> f64 {
    points.iter().map(|p| p.1).sum::<f64>() / points.len().max(1) as f64
}
/// A tie or slur: one stroke through every column, curving smoothly one way, both ends at about
/// the same height. Not a slide, a wavy line or letters side by side.
fn is_arc(pixels: &Pixels, spacing: f64) -> bool {
    let area = pixel_box(pixels);
    let (w, h) = (f64::from(area.w), f64::from(area.h));
    if w < spacing || !(0.12 * spacing..=0.8 * spacing).contains(&h) || w < 2.5 * h {
        return false;
    }
    let ink = pixel_mask(pixels, area);
    let middle = middles(&ink);
    if (middle.len() as f64) < 0.95 * w || (0..ink.w).any(|x| ink.crossings(x) > 1) {
        return false;
    }
    let (fitted, bend) = parabola(&middle);
    let sag = bend.abs() * (w / 2.).powi(2); // how far the middle lies above or below the ends
    let residual = fitted
        .iter()
        .zip(&middle)
        .map(|(f, p)| (f - p.1).abs())
        .fold(0., f64::max);
    let edge = (middle.len() / 8).max(1);
    let ends = (mean(&middle[..edge]) - mean(&middle[middle.len() - edge..])).abs();
    sag >= 0.12 * spacing && residual <= (0.15 * spacing).max(1.5) && ends <= (0.5 * sag).max(1.5)
}
/// Arcs drawn one after another meet at the note they share: cut there.
fn cut_chain(pixels: Pixels, spacing: f64) -> Vec<Pixels> {
    let area = pixel_box(&pixels);
    if f64::from(area.w) < 2. * spacing || area.h < 3 {
        return vec![pixels];
    }
    let middle = middles(&pixel_mask(&pixels, area));
    let edge = (middle.len() / 10).max(1);
    let ends = mean(&middle[..edge]) + mean(&middle[middle.len() - edge..]);
    let above = ends > 2. * median(middle.iter().map(|p| p.1)); // ends low: arcs over the notes
    let depth: Vec<f64> = middle
        .iter()
        .map(|p| if above { p.1 } else { -p.1 })
        .collect();
    let reach = px(0.4 * spacing).max(2) as usize;
    let mut cuts: Vec<i32> = vec![];
    let lowest = |values: &[f64]| values.iter().copied().fold(f64::MAX, f64::min);
    for i in reach..depth.len().saturating_sub(reach) {
        let window = &depth[i - reach..=i + reach];
        // The lowest point around, with an arc rising well above it on either side.
        let rise = depth[i] - lowest(&depth[..i]).max(lowest(&depth[i + 1..]));
        let column = middle[i].0 as i32;
        if window.iter().all(|d| *d <= depth[i])
            && rise >= 0.4 * f64::from(area.h - 1)
            && cuts
                .last()
                .is_none_or(|last| f64::from(column - last) > spacing)
        {
            cuts.push(column);
        }
    }
    if cuts.is_empty() {
        return vec![pixels];
    }
    let mut parts: Vec<Pixels> = vec![vec![]; cuts.len() + 1];
    for (x, y) in pixels {
        let part = cuts.iter().filter(|cut| x - area.x > **cut).count();
        parts[part].push((x, y));
    }
    parts.retain(|part| !part.is_empty());
    parts
}
/// Ties and slurs over (or under) the strings.
pub fn arcs(sheet: &Sheet, lines: &Mask, frets: &[Char]) -> Vec<Segment> {
    let spacing = sheet.spacing;
    let mut ink = sheet.dark.zip(lines, |dark, line| dark && !line);
    // A tie often touches the parenthesis of the tied number.
    for c in frets {
        ink.fill(sheet.pixels(c), false);
    }
    let gap = (0.35 * spacing).max(3.);
    let mut found = vec![];
    for staff in &sheet.staves {
        let (region, x0, y0) = around(sheet, &ink, staff, 1.5, 1.5);
        let blobs = region.blobs();
        // Where an arc crosses a bar line it is cut: pieces whose ends meet are joined.
        struct Piece {
            pixels: Pixels,
            left: Point,
            right: Point,
        }
        let mut pieces: Vec<Piece> = vec![];
        for blob in &blobs.list {
            let r = blob.rect;
            if blob.area < 3
                || r.w < 2
                || f64::from(r.h) > 1.2 * spacing
                || f64::from(r.w) > 12. * spacing
            {
                continue;
            }
            let middle = middles(&blobs.mask(blob));
            let end = |p: Point| (f64::from(r.x) + p.0, f64::from(r.y) + p.1);
            let pixels = points(&blobs, blob);
            pieces.push(Piece {
                pixels: pixels.iter().map(|p| (p.0 as i32, p.1 as i32)).collect(),
                left: end(middle[0]),
                right: end(middle[middle.len() - 1]),
            });
        }
        pieces.sort_by(|a, b| a.left.0.total_cmp(&b.left.0));
        let mut group: Vec<usize> = (0..pieces.len()).collect();
        for i in 0..pieces.len() {
            for j in i + 1..pieces.len() {
                let distance = pieces[j].left.0 - pieces[i].right.0;
                if distance > gap {
                    break;
                }
                if distance > 0. && (pieces[j].left.1 - pieces[i].right.1).abs() <= 0.2 * spacing {
                    let (from, to) = (group[j], group[i]);
                    for g in &mut group {
                        if *g == from {
                            *g = to;
                        }
                    }
                }
            }
        }
        for id in 0..pieces.len() {
            let members = pieces.iter().zip(&group).filter(|(_, g)| **g == id);
            let pixels: Pixels = members
                .flat_map(|(p, _)| p.pixels.iter().copied())
                .collect();
            if pixels.is_empty() {
                continue;
            }
            for part in cut_chain(pixels, spacing) {
                if is_arc(&part, spacing) {
                    found.push(sheet.outline(pixel_box(&part).moved(x0, y0)));
                }
            }
        }
    }
    found
}

/// A wavy line in music fonts.
const WIGGLE: char = '\u{eab0}';
/// One stroke rising and falling at an even pace. Letters leave gaps, have ink at two heights
/// or long stems.
fn is_wave(ink: &Mask, spacing: f64) -> bool {
    let (w, h) = (f64::from(ink.w), f64::from(ink.h));
    let middle = middles(ink);
    if w < 3. * h || (middle.len() as f64) < 0.9 * w || (0..ink.w).any(|x| ink.crossings(x) > 1) {
        return false;
    }
    // Stems: columns inked over nearly the whole height, far longer than the stroke is thick.
    let lengths: Vec<i32> = middle
        .iter()
        .map(|p| ink.column_count(p.0 as i32, 0, ink.h))
        .collect();
    let tenth = lengths.len() / 10;
    let inner = &lengths[tenth..lengths.len() - tenth];
    let thin = f64::from(inner.iter().copied().min().unwrap_or(1));
    let stem = |length: &&i32| f64::from(**length) >= (0.8 * h).max(2.5 * thin);
    if lengths.iter().filter(stem).count() as f64 > 0.2 * w {
        return false;
    }
    let (mut turns, mut last, mut going): (Vec<f64>, usize, f64) = (vec![], 0, 0.);
    for i in 1..middle.len() {
        let step = middle[i].1 - middle[last].1;
        if step.abs() < (0.25 * (h - 1.)).max(1.) {
            continue; // a turn needs a real swing, not a pixel of noise
        }
        if going != 0. && step.signum() != going {
            turns.push(last as f64);
        }
        (going, last) = (step.signum(), i);
    }
    if turns.len() < 3 {
        return false;
    }
    let halves: Vec<f64> = turns.windows(2).map(|t| t[1] - t[0]).collect();
    let n = halves.len() as f64;
    let mean = halves.iter().sum::<f64>() / n;
    let spread = (halves.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n).sqrt();
    let range = 0.1 * spacing..=1.2 * spacing;
    halves.iter().all(|half| range.contains(half)) && spread <= 0.5 * mean
}
/// Vibrato: wavy lines over the staff.
pub fn vibratos(sheet: &Sheet) -> Vec<Char> {
    let spacing = sheet.spacing;
    let mut found = vec![];
    for staff in &sheet.staves {
        let y0 = px(staff.top() - 4. * spacing).max(0);
        let y1 = px(staff.top() - 0.3 * spacing).max(0);
        let (x0, x1) = (staff.x0(), staff.x1() + 1);
        let blobs = sheet.dark.crop(Rect::span(x0, x1, y0, y1)).blobs();
        for blob in &blobs.list {
            let (w, h) = (f64::from(blob.rect.w), f64::from(blob.rect.h));
            if w < 0.8 * spacing
                || !(0.12 * spacing..=0.7 * spacing).contains(&h)
                || !is_wave(&blobs.mask(blob), spacing)
            {
                continue;
            }
            // Music fonts draw this glyph about one em above its box.
            let area = blob.rect.moved(x0, y0);
            let (left, right) = (f64::from(area.x), f64::from(area.right()));
            let (top, bottom) = (area.yc() + 0.9 * h, area.yc() + 1.9 * h);
            found.push(sheet.char(WIGGLE, left, right, top, bottom));
        }
    }
    found
}

/// An arrowhead: pointing up or down, and its rows.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Head {
    up: bool,
    first: i32,
    last: i32,
}
/// The arrowhead in `ink` around a solid blob: `centre` is the middle column, `solid` its rows.
/// Each row is measured through the middle. The widest is the base; on one side the triangle
/// narrows row by row to a point, on the other there is nothing or a thin stroke.
fn arrowhead(ink: &Mask, centre: i32, solid: (i32, i32), spacing: f64) -> Option<Head> {
    let width = |y: i32| {
        let start = [centre, centre - 1, centre + 1]
            .into_iter()
            .find(|x| ink.at(*x, y));
        start.map_or(0, |start| {
            let (mut left, mut right) = (start, start);
            while ink.at(left - 1, y) {
                left -= 1;
            }
            while ink.at(right + 1, y) {
                right += 1;
            }
            right - left + 1
        })
    };
    let widths: Vec<i32> = (0..ink.h).map(width).collect();
    let rows = solid.0..solid.1.min(ink.h);
    let widest = rows.clone().map(|y| widths[y as usize]).max()?;
    let wide = f64::from(widest);
    if !(0.3 * spacing..=0.8 * spacing).contains(&wide) {
        return None;
    }
    let base: Vec<i32> = rows
        .filter(|y| f64::from(widths[*y as usize]) >= 0.8 * wide)
        .collect();
    let base = px(f64::from(base.iter().sum::<i32>()) / base.len() as f64);
    // How many rows narrow to a point, and its width; `None` for a stroke of even width.
    let taper = |rows: &mut dyn Iterator<Item = i32>| -> Option<(i32, i32)> {
        let mut narrowing: Vec<i32> = vec![];
        for y in rows {
            let width = widths[y as usize];
            if width == 0 || width > narrowing.last().unwrap_or(&widest) + 1 {
                break;
            }
            narrowing.push(width);
        }
        let tip = *narrowing.last()?;
        let thin: Vec<i32> = narrowing
            .iter()
            .copied()
            .filter(|w| f64::from(*w) <= 0.6 * wide)
            .collect();
        let even = thin.windows(3).any(|w| w[0] == w[1] && w[1] == w[2]);
        (f64::from(tip) <= (wide / 3.).max(3.) && !even).then_some((narrowing.len() as i32, tip))
    };
    let up = taper(&mut (0..base).rev());
    let down = taper(&mut (base + 1..ink.h));
    // A slanting stroke can look like a point for a few rows: the sharper side wins.
    let (up, length) = match (up, down) {
        (Some(a), Some(b)) if a.1 == b.1 => return None,
        (Some(a), Some(b)) if a.1 < b.1 => (true, a.0),
        (_, Some(b)) => (false, b.0),
        (Some(a), None) => (true, a.0),
        (None, None) => return None,
    };
    if !(0.2 * spacing..=0.8 * spacing).contains(&f64::from(length + 1)) {
        return None;
    }
    let (first, last) = if up {
        (base - length, base)
    } else {
        (base, base + length)
    };
    let head = ink.crop(Rect::span(0, ink.w, first, last + 1));
    let filled = head.crop(head.ink()?);
    let filled = head.count() as f64 / f64::from(filled.w * head.h);
    (0.35..=0.8)
        .contains(&filled)
        .then_some(Head { up, first, last })
}

/// Bend amounts as printed and as they are read. The thin slash of a small "1/2" gets lost.
const AMOUNTS: [(&str, &str); 12] = [
    ("full", "full"),
    ("1/2", "1/2"),
    ("12", "1/2"),
    ("½", "½"),
    ("1/4", "¼"),
    ("14", "¼"),
    ("¼", "¼"),
    ("11/2", "11/2"),
    ("112", "11/2"),
    ("1½", "1½"),
    ("1", "1"),
    ("2", "2"),
];

/// Arrowheads with their strokes as curves, and the amounts over them as characters.
pub fn bends(sheet: &Sheet, chars: &[Char], ocr: &mut Ocr) -> Result<(Vec<Segment>, Vec<Char>)> {
    let spacing = sheet.spacing;
    let mut ink = sheet.dark.clone();
    // What was read as text is no arrow. Music glyphs stay: a bend's stroke can pass for a stem.
    for c in chars.iter().filter(|c| !c.is_music()) {
        ink.fill(sheet.pixels(c), false);
    }
    let mut curves = vec![];
    let mut labels: Vec<Rect> = vec![];
    for staff in &sheet.staves {
        let (mut region, x0, y0) = around(sheet, &ink, staff, 4., 1.);
        // On a string line's rows only what is drawn on either side of it stays.
        for line in &staff.lines {
            let (above, below) = (line.top - 1 - y0, line.bottom + 1 - y0);
            if above < 0 || below >= region.h {
                continue;
            }
            for x in 0..region.w {
                let through = region.at(x, above) || region.at(x, below);
                region.fill(Rect::span(x, x + 1, above + 1, below), through);
            }
        }
        // A small square fits into an arrowhead, not into a stroke or a letter.
        let size = px(0.25 * spacing).max(4);
        let mut heads: Vec<(bool, Rect)> = vec![];
        for blob in region.solid(size).blobs().list {
            let r = blob.rect;
            if f64::from(r.w.max(r.h)) > 0.8 * spacing {
                continue;
            }
            let reach = px(0.8 * spacing);
            let around = Rect::span(
                (r.x - size).max(0),
                (r.right() + size).min(region.w),
                (r.y - reach).max(0),
                (r.bottom() + reach).min(region.h),
            );
            let near = region.crop(around);
            let rows = (r.y - around.y, r.bottom() - around.y);
            let Some(head) = arrowhead(&near, r.x + r.w / 2 - around.x, rows, spacing) else {
                continue;
            };
            let columns = Rect::span(
                r.x - 2,
                r.right() + 2,
                around.y + head.first,
                around.y + head.last + 1,
            );
            if let Some(own) = region.crop(columns).ink() {
                let own = Rect {
                    y: 0,
                    h: columns.h,
                    ..own
                };
                heads.push((head.up, own.moved(columns.x.max(0), columns.y)));
            }
        }
        // The stroke of an arrow touches the base of its head.
        let mut strokes = region;
        for (_, r) in &heads {
            strokes.fill(
                Rect::span(r.x - 1, r.right() + 1, r.y - 1, r.bottom() + 1),
                false,
            );
        }
        let blobs = strokes.blobs();
        let mut bent: Vec<i32> = vec![];
        heads.sort_by_key(|(up, _)| !up);
        for (up, head) in heads {
            let row = if up { head.bottom() + 1 } else { head.y - 2 };
            if !(0..strokes.h).contains(&row) {
                continue;
            }
            let touching = ((head.x - 1).max(0)..(head.right() + 1).min(strokes.w))
                .map(|x| blobs.label(x, row))
                .filter(|label| *label > 0);
            let touching: Vec<u32> = touching.collect();
            let shared = |label: &u32| touching.iter().filter(|l| *l == label).count();
            let Some(label) = touching.iter().copied().max_by_key(shared) else {
                continue;
            };
            let stroke = blobs.list[label as usize - 1].rect;
            if !(0.5 * spacing..=7. * spacing).contains(&f64::from(stroke.h))
                || f64::from(stroke.w) > 6. * spacing
            {
                continue;
            }
            // A bend rises from a note on the staff; a release comes back down after one.
            let from_staff = f64::from(y0 + stroke.bottom()) >= staff.top() - 0.5 * spacing;
            let after_bend = bent
                .iter()
                .any(|x| (0.0..=4. * spacing).contains(&f64::from(head.x - x)));
            if (up && !from_staff) || (!up && !after_bend) {
                continue;
            }
            let on_page = head.moved(x0, y0);
            curves.push(sheet.outline(on_page));
            curves.push(sheet.outline(stroke.moved(x0, y0)));
            if up {
                bent.push(head.x);
                let area = Rect::span(
                    px(on_page.xc() - 0.8 * spacing).max(0),
                    px(on_page.xc() + 0.8 * spacing),
                    px(f64::from(on_page.y) - 2. * spacing).max(0),
                    on_page.y - 1,
                );
                labels.extend(ink.crop(area).ink().map(|own| own.moved(area.x, area.y)));
            }
        }
    }
    let crop = |area: &Rect| {
        let picture = masked(sheet.gray, *area, &ink.crop(*area));
        for_model(&bordered(&picture, (area.h / 3).max(2)))
    };
    let crops: Vec<GrayImage> = labels.iter().map(crop).collect();
    let mut amounts = vec![];
    for (area, read) in labels.into_iter().zip(ocr.read_all(&crops)?) {
        let read = read.text.replace(' ', "").to_lowercase();
        if let Some((_, amount)) = AMOUNTS.iter().find(|(printed, _)| *printed == read) {
            amounts.extend(sheet.word(amount, area));
        }
    }
    Ok((curves, amounts))
}

/// The spelling the tablature reader looks for, `None` for any other word. "H" and "P" count
/// only as capitals: a small "p" is a dynamic mark.
fn technique(read: &str) -> Option<&'static str> {
    let word: String = read.split_whitespace().collect();
    match word.as_str() {
        "H" => return Some("H"),
        "P" => return Some("P"),
        _ => {}
    }
    match word.replace('.', "").to_uppercase().as_str() {
        "PM" => Some("P.M."),
        "LETRING" => Some("letring"),
        "PH" => Some("PH"),
        "AH" => Some("AH"),
        "NH" => Some("N.H."),
        _ => None,
    }
}
/// The strips above and below the staves where techniques are written, joined where they meet.
fn strips(sheet: &Sheet) -> Vec<Rect> {
    let spacing = sheet.spacing;
    let mut strips = vec![];
    for staff in &sheet.staves {
        let above = (staff.top() - 5. * spacing, staff.top() - 0.35 * spacing);
        let below = (
            staff.bottom() + 0.35 * spacing,
            staff.bottom() + 5. * spacing,
        );
        for (from, to) in [above, below] {
            let (y0, y1) = (px(from).max(0), px(to).min(sheet.dark.h));
            if y1 > y0 {
                strips.push(Rect::span(staff.x0(), staff.x1(), y0, y1));
            }
        }
    }
    strips.sort_by_key(|r| (r.y, r.bottom()));
    let mut joined: Vec<Rect> = vec![];
    for strip in strips {
        match joined.last_mut() {
            Some(last) if strip.y <= last.bottom() => *last = last.union(strip),
            _ => joined.push(strip),
        }
    }
    joined
}
/// Words (their letters' boxes and labels) and the flat dashes of a range line.
fn words(blobs: &Blobs, spacing: f64) -> (Vec<(Rect, Vec<u32>)>, Vec<Rect>) {
    let (mut letters, mut dashes) = (vec![], vec![]);
    for blob in blobs.list.iter().filter(|b| b.area >= 2) {
        let (w, h) = (f64::from(blob.rect.w), f64::from(blob.rect.h));
        if h <= 0.25 * spacing && w >= (2. * h).max(0.25 * spacing) {
            dashes.push(blob.rect);
        } else if h <= 1.6 * spacing && w <= 3. * spacing {
            letters.push((blob.rect, blob.label));
        }
    }
    letters.sort();
    let mut words: Vec<(Rect, Vec<u32>)> = vec![];
    for (letter, label) in letters {
        // The word the letter stands beside: the gap includes a space ("let ring" is one).
        let shared = |word: &Rect| word.bottom().min(letter.bottom()) - word.y.max(letter.y);
        let beside = |word: &Rect| {
            f64::from(letter.x - word.right()) <= 0.6 * f64::from(word.h.max(letter.h))
                && f64::from(shared(word)) >= 0.3 * f64::from(word.h.min(letter.h))
        };
        let mut best: Option<usize> = None;
        for (i, (word, _)) in words.iter().enumerate() {
            if beside(word) && best.is_none_or(|b| shared(word) > shared(&words[b].0)) {
                best = Some(i);
            }
        }
        match best {
            Some(i) => {
                words[i].0 = words[i].0.union(letter);
                words[i].1.push(label);
            }
            None => words.push((letter, vec![label])),
        }
    }
    (words, dashes)
}
/// Technique words near the staves, and the dashes after a range mark ("P.M. - - -").
pub fn technique_words(sheet: &Sheet, ocr: &mut Ocr) -> Result<(Vec<Char>, Vec<Segment>)> {
    let spacing = sheet.spacing;
    let (mut found, mut crops, mut dashes) = (vec![], vec![], vec![]);
    for strip in strips(sheet) {
        let blobs = sheet.dark.crop(strip).blobs();
        let (words, lines) = words(&blobs, spacing);
        dashes.extend(lines.into_iter().map(|r| r.moved(strip.x, strip.y)));
        for (area, labels) in words {
            let h = f64::from(area.h);
            if !(0.35 * spacing..=1.8 * spacing).contains(&h) || f64::from(area.w) > 10. * spacing {
                continue;
            }
            // The word's own grey pixels with their soft edges, nothing else in its box.
            let own = Mask::from_fn(area.w, area.h, |x, y| {
                labels.contains(&blobs.label(area.x + x, area.y + y))
            });
            let on_page = area.moved(strip.x, strip.y);
            let picture = masked(sheet.gray, on_page, &own.grown());
            crops.push(for_model(&bordered(&picture, px(0.3 * h).max(2))));
            found.push(on_page);
        }
    }
    dashes.sort();
    let (mut chars, mut segments) = (vec![], vec![]);
    for (area, read) in found.into_iter().zip(ocr.read_all(&crops)?) {
        let Some(text) = technique(&read.text) else {
            continue;
        };
        if text == "H" || text == "P" {
            // Only just above a staff: elsewhere it would be read as something else.
            let over = |s: &Staff| (s.top() - 3. * spacing..s.top()).contains(&area.yc());
            if sheet.staves.iter().any(over) {
                chars.extend(sheet.word(text, area));
            }
            continue;
        }
        chars.extend(sheet.word(text, area));
        let mut end = area.right();
        for dash in &dashes {
            let inside = (f64::from(area.y)..=f64::from(area.bottom())).contains(&dash.yc());
            if !inside || dash.right() <= end {
                continue;
            }
            if f64::from(dash.x - end) > 1.5 * spacing {
                break;
            }
            // Soft edges make a dash longer than drawn. In pieces, as a long line would pass for
            // a string.
            let soft = f64::from(dash.h) / 4.;
            let stop = f64::from(dash.right()) - soft;
            let mut from = f64::from(dash.x) + soft;
            while from < stop {
                let to = (from + spacing).min(stop);
                segments.push(sheet.segment(from, to, dash.yc(), dash.yc()));
                from += spacing;
            }
            end = dash.right();
        }
    }
    Ok((chars, segments))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::picture::ops::art;
    #[test]
    fn only_technique_words_count() {
        let read = ["P.M.", "PM", "let ring", "H", "p", "N.H.", "Am7", "12"];
        let kept: Vec<_> = read.iter().filter_map(|t| technique(t)).collect();
        assert_eq!(kept, ["P.M.", "P.M.", "letring", "H", "N.H."]);
    }
    /// A two pixel thick line through `f`.
    fn curve(width: i32, f: impl Fn(f64) -> f64) -> Pixels {
        let row = |x: i32| px(f(f64::from(x)));
        (0..width)
            .flat_map(|x| [(x, row(x)), (x, row(x) + 1)])
            .collect()
    }
    fn hump(x: f64, w: f64) -> f64 {
        12. - 8. * (1. - (2. * x / w - 1.).powi(2))
    }
    #[test]
    fn arcs_curve_one_way() {
        assert!(is_arc(&curve(60, |x| hump(x, 60.)), 16.));
        assert!(!is_arc(&curve(60, |x| 12. - x / 8.), 16.)); // a slide
        assert!(!is_arc(&curve(60, |x| 6. + 4. * (x / 5.).sin()), 16.)); // a vibrato
    }
    #[test]
    fn arcs_that_meet_are_cut() {
        let chain = curve(120, |x| hump(x % 60., 60.));
        let parts = cut_chain(chain, 16.);
        assert_eq!(parts.len(), 2);
        assert!(parts.iter().all(|p| is_arc(p, 16.)));
    }
    #[test]
    fn waves_rise_and_fall() {
        let wave = curve(80, |x| 4. + 3. * (x / 4.).sin());
        assert!(is_wave(&pixel_mask(&wave, pixel_box(&wave)), 16.));
        let arc = curve(60, |x| hump(x, 60.));
        assert!(!is_wave(&pixel_mask(&arc, pixel_box(&arc)), 16.));
    }
    #[test]
    fn arrowheads_narrow_to_a_point() {
        let up = art(
            "...#...\n..###..\n..###..\n.#####.\n.#####.\n#######\n...#...\n...#...\n...#...\n...#...",
        );
        let head = arrowhead(&up, 3, (1, 6), 16.);
        assert_eq!(
            head,
            Some(Head {
                up: true,
                first: 0,
                last: 5
            })
        );
        let block = art("#######\n#######\n#######\n#######\n#######\n#######");
        assert_eq!(arrowhead(&block, 3, (0, 6), 16.), None);
    }
    #[test]
    fn slides_cut_by_a_line_are_joined() {
        let stroke = |x0: f64, y0: f64, x1: f64, y1: f64| Stroke {
            left: (x0, y0),
            right: (x1, y1),
            thickness: 2.,
        };
        let pieces = vec![stroke(0., 8., 10., 2.), stroke(14., -1., 24., -7.)];
        assert_eq!(join_strokes(pieces.clone(), &[0.], 16.).len(), 1);
        assert_eq!(join_strokes(pieces, &[40.], 16.).len(), 2);
    }
}
