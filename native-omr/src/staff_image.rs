//! homr's `staff_parsing.prepare_staff_image` and `staff_dewarping.py`: every staff is cut out of
//! the page, straightened (piecewise affine) and placed on the 1280 x 256 canvas of the
//! transformer. Also the order in which `parse_staffs` reads the staffs.

use crate::cv;
use crate::delaunay::Subdiv2D;
use crate::geometry;
use crate::imgproc;
use crate::np;
use crate::staff::{Staff, StaffPoint};
use crate::systems::System;
use image::{GrayImage, Luma};

pub const CANVAS_WIDTH: u32 = 1280;
pub const CANVAS_HEIGHT: u32 = 256;

/// `get_tr_omr_canvas_size((height, width))`: [width, height] of the content on the canvas.
fn canvas_size(height: i64, width: i64) -> (i64, i64) {
    let ratio = CANVAS_HEIGHT as f64 / CANVAS_WIDTH as f64;
    if height as f64 / width as f64 > ratio {
        (
            (width as f64 / height as f64 * CANVAS_HEIGHT as f64) as i64,
            CANVAS_HEIGHT as i64,
        )
    } else {
        (
            CANVAS_WIDTH as i64,
            (height as f64 / width as f64 * CANVAS_WIDTH as f64) as i64,
        )
    }
}

/// `crop_image_and_return_new_top(image, x1, y1, x2, y2)`.
fn crop(image: &GrayImage, r: [f64; 4]) -> (GrayImage, (i64, i64)) {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let limit = |v: f64, size: i64| (np::round(v)).min(size - 1).max(0);
    let (x1, x2) = (limit(r[0].min(r[2]), w), limit(r[0].max(r[2]), w));
    let (y1, y2) = (limit(r[1].min(r[3]), h), limit(r[1].max(r[3]), h));
    let (cw, ch) = ((x2 - x1).max(0) as u32, (y2 - y1).max(0) as u32);
    (
        image::imageops::crop_imm(image, x1 as u32, y1 as u32, cw, ch).to_image(),
        (x1, y1),
    )
}

/// homr's `StaffRegions`: the vertical extent of all staffs on the page.
pub struct StaffRegions(Vec<(f64, f64)>);

impl StaffRegions {
    pub fn new(systems: &[System]) -> Self {
        Self(
            systems
                .iter()
                .flat_map(|s| &s.staffs)
                .map(|s| (s.min_y, s.max_y))
                .collect(),
        )
    }

    fn above(&self, y: f64) -> f64 {
        self.0
            .iter()
            .filter(|c| c.0 < y)
            .map(|c| c.1)
            .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))))
            .unwrap_or(0.)
    }

    fn below(&self, y: f64) -> f64 {
        self.0
            .iter()
            .filter(|c| c.1 > y)
            .map(|c| c.0)
            .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.min(v))))
            .unwrap_or(1e12)
    }
}

/// `StaffPoint.transform_coordinates` for a shift and scale.
fn transform_staff(staff: &Staff, origin: (f64, f64), scale: f64) -> Staff {
    let grid = staff
        .grid
        .iter()
        .map(|p| {
            let x = (p.x - origin.0) * scale;
            let xs = vec![x; p.y.len()];
            let ys = p.y.iter().map(|y| (y - origin.1) * scale).collect();
            StaffPoint::new(np::mean(&xs), ys, p.angle)
        })
        .collect();
    let mut result = Staff::new(grid);
    result.is_grandstaff = staff.is_grandstaff;
    result
}

/// `calculate_span_and_optimal_points`: points on the staff (span) and where they belong
/// (optimal: the same height across the staff), in rows above and below the middle line.
#[allow(clippy::type_complexity)]
fn span_and_optimal_points(
    staff: &Staff,
    width: i64,
    height: i64,
) -> (Vec<Vec<(i64, i64)>>, Vec<Vec<(i64, i64)>>) {
    let (mut span, mut optimal) = (Vec::new(), Vec::new());
    let step = height / 6;
    if step == 0 {
        return (span, optimal);
    }
    let mut first: Option<f64> = None;
    let mut y = 2;
    while y < height - 2 {
        let mut line = Vec::new();
        let mut x = 2;
        while x < width {
            if let Some(p) = staff.get_at(x as f64) {
                let offset = p.y[2];
                let delta = match first {
                    Some(f) if f != 0. => (offset - f) as i64,
                    _ => {
                        first = Some(offset);
                        0
                    }
                };
                let point = (x, y + delta);
                if point.0 >= 10 && point.0 <= width - 10 && point.1 >= 10 && point.1 <= height - 10
                {
                    line.push(point);
                }
            }
            x += 80;
        }
        if line.len() > 2 {
            let average = line.iter().map(|p| p.1).sum::<i64>() as f64 / line.len() as f64;
            optimal.push(line.iter().map(|p| (p.0, average as i64)).collect());
            span.push(line);
        }
        y += step;
    }
    (span, optimal)
}

fn degenerate(t: &[(f32, f32); 3]) -> bool {
    let v1 = (t[1].0 - t[0].0, t[1].1 - t[0].1);
    let v2 = (t[2].0 - t[0].0, t[2].1 - t[0].1);
    ((v1.0 * v2.1 - v1.1 * v2.0).abs() / 2.) < 1e-6
}

/// `calculate_dewarp_transformation(...).dewarp(image)` with the triangulation of homr's
/// `PiecewiseAffineTransform` (fill value 1, linear interpolation).
fn dewarp(
    image: &GrayImage,
    span: Vec<Vec<(i64, i64)>>,
    optimal: Vec<Vec<(i64, i64)>>,
) -> (GrayImage, Vec<Piece>) {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let complete = |mut lines: Vec<Vec<(i64, i64)>>| -> Vec<(f32, f32)> {
        for line in lines.iter_mut() {
            line.insert(0, (0, line[0].1));
            let last = line[line.len() - 1].1;
            line.push((w, last));
        }
        lines.insert(0, vec![(0, 0), (w, 0)]);
        lines.push(vec![(0, h), (w, h)]);
        lines
            .into_iter()
            .flatten()
            .map(|(x, y)| (x as f32, y as f32))
            .collect()
    };
    let src = complete(span);
    let dst = complete(optimal);
    if src.len() < 3 {
        return (image.clone(), Vec::new());
    }
    let rect = imgproc::bounding_rect_f32(&src);
    let mut subdiv = Subdiv2D::new((rect.0 - 10, rect.1 - 10, rect.2 + 20, rect.3 + 20));
    for &p in &src {
        subdiv.insert(p);
    }
    let index = |p: (f32, f32)| -> Option<usize> {
        let mut best: Option<(usize, f32)> = None;
        for (i, q) in src.iter().enumerate() {
            let d = ((q.0 - p.0) * (q.0 - p.0) + (q.1 - p.1) * (q.1 - p.1)).sqrt();
            if best.is_none_or(|b| d < b.1) {
                best = Some((i, d));
            }
        }
        best.filter(|b| b.1 < 1e-3).map(|b| b.0)
    };
    let mut output = GrayImage::from_pixel(w as u32, h as u32, Luma([1]));
    let mut pieces = Vec::new();
    for t in subdiv.triangles() {
        let (Some(a), Some(b), Some(c)) = (index(t[0]), index(t[1]), index(t[2])) else {
            continue;
        };
        let src_tri = [src[a], src[b], src[c]];
        let dst_tri = [dst[a], dst[b], dst[c]];
        let matrix = if degenerate(&src_tri) || degenerate(&dst_tri) {
            None
        } else {
            imgproc::affine_transform(&src_tri, &dst_tri)
        };
        pieces.push(Piece {
            dst: dst_tri,
            matrix,
        });
        if matrix.is_none() {
            continue;
        }
        let sr = imgproc::bounding_rect_f32(&src_tri);
        let dr = imgproc::bounding_rect_f32(&dst_tri);
        if sr.2 <= 0 || sr.3 <= 0 || dr.2 <= 0 || dr.3 <= 0 {
            continue;
        }
        let shift = |t: &[(f32, f32); 3], r: (i64, i64, i64, i64)| {
            t.map(|p| (p.0 - r.0 as f32, p.1 - r.1 as f32))
        };
        let (src_c, dst_c) = (shift(&src_tri, sr), shift(&dst_tri, dr));
        if degenerate(&src_c) || degenerate(&dst_c) {
            continue;
        }
        let Some(m) = imgproc::affine_transform(&src_c, &dst_c) else {
            continue;
        };
        // numpy slicing of the source, clamped to the image
        let (x0, y0) = (sr.0.clamp(0, w), sr.1.clamp(0, h));
        let (x1, y1) = ((sr.0 + sr.2).clamp(0, w), (sr.1 + sr.3).clamp(0, h));
        if x1 <= x0 || y1 <= y0 {
            continue;
        }
        let part = image::imageops::crop_imm(
            image,
            x0 as u32,
            y0 as u32,
            (x1 - x0) as u32,
            (y1 - y0) as u32,
        )
        .to_image();
        let warped = imgproc::warp_affine(&part, &m, dr.2 as u32, dr.3 as u32, 1);
        let mut mask = GrayImage::new(dr.2 as u32, dr.3 as u32);
        let corners: Vec<(i64, i64)> = dst_c
            .iter()
            .map(|p| (p.0 as i32 as i64, p.1 as i32 as i64))
            .collect();
        imgproc::fill_convex_poly(&mut mask, &corners, 255);
        for my in 0..dr.3 {
            for mx in 0..dr.2 {
                let (x, y) = (dr.0 + mx, dr.1 + my);
                if x < 0 || y < 0 || x >= w || y >= h {
                    continue;
                }
                if mask.get_pixel(mx as u32, my as u32)[0] > 0 {
                    output.put_pixel(x as u32, y as u32, *warped.get_pixel(mx as u32, my as u32));
                }
            }
        }
    }
    (output, pieces)
}

/// A triangle of the dewarping: its corners in the straightened image and the affine
/// transformation into it (None for degenerate triangles).
#[derive(Clone, Debug)]
pub struct Piece {
    dst: [(f32, f32); 3],
    matrix: Option<[f64; 6]>,
}

/// `PiecewiseAffineTransform.inverse_transform_point`.
fn undewarp(pieces: &[Piece], p: (f64, f64)) -> (f64, f64) {
    let (px, py) = (p.0 as f32, p.1 as f32);
    for piece in pieces {
        let Some(m) = piece.matrix else { continue };
        let t = piece.dst;
        let cross =
            |a: (f32, f32), b: (f32, f32)| (b.0 - a.0) * (py - a.1) - (b.1 - a.1) * (px - a.0);
        let (d1, d2, d3) = (cross(t[0], t[1]), cross(t[1], t[2]), cross(t[2], t[0]));
        let negative = d1 < 0. || d2 < 0. || d3 < 0.;
        let positive = d1 > 0. || d2 > 0. || d3 > 0.;
        if negative && positive {
            continue;
        }
        // cv2.invertAffineTransform
        let d = m[0] * m[4] - m[1] * m[3];
        let d = if d != 0. { 1. / d } else { 0. };
        let (a11, a22, a12, a21) = (m[4] * d, m[0] * d, -m[1] * d, -m[3] * d);
        let b1 = -a11 * m[2] - a12 * m[5];
        let b2 = -a21 * m[2] - a22 * m[5];
        let (x, y) = (px as f64, py as f64);
        return (a11 * x + a12 * y + b1, a21 * x + a22 * y + b2);
    }
    p
}

/// The way back from the transformer canvas to the page (homr's `to_page` mapping).
#[derive(Clone, Debug)]
pub struct ToPage {
    y_offset: f64,
    canvas_scale: (f64, f64),
    crop2: (f64, f64),
    pieces: Vec<Piece>,
    crop1: (f64, f64),
    page_scale: (f64, f64),
}

impl ToPage {
    /// A point of the canvas (e.g. the transformer's attention) on the preprocessed page.
    pub fn map(&self, p: (f64, f64)) -> (f64, f64) {
        let p = (p.0, p.1 - self.y_offset);
        let p = (p.0 / self.canvas_scale.0, p.1 / self.canvas_scale.1);
        let p = (p.0 + self.crop2.0, p.1 + self.crop2.1);
        let p = undewarp(&self.pieces, p);
        let p = (p.0 + self.crop1.0, p.1 + self.crop1.1);
        (p.0 / self.page_scale.0, p.1 / self.page_scale.1)
    }
}

/// `remove_black_contours_at_edges_of_image`: blanks larger shapes touching the image border
/// (e.g. the edge of the paper), unless they are mostly dark.
fn remove_black_contours_at_edges(gray: &mut GrayImage, unit_size: f64) {
    let thresh = GrayImage::from_fn(gray.width(), gray.height(), |x, y| {
        Luma([if gray.get_pixel(x, y)[0] > 97 { 0 } else { 255 }])
    });
    let threshold = 2. * unit_size;
    let (w, h) = (gray.width() as i64, gray.height() as i64);
    for contour in geometry::find_contours_tree(&thresh) {
        let (x, y, cw, ch) = cv::bounding_rect(&contour.points);
        let (x, y, cw, ch) = (x as i64, y as i64, cw as i64, ch as i64);
        if (cw as f64) < threshold || (ch as f64) < threshold {
            continue;
        }
        if !(x == 0 || y == 0 || x + cw == w || y + ch == h) {
            continue;
        }
        let mut sum = 0f64;
        for yy in y..y + ch {
            for xx in x..x + cw {
                sum += thresh.get_pixel(xx as u32, yy as u32)[0] as f64;
            }
        }
        if sum / ((cw * ch) as f64) < 127. {
            continue;
        }
        for yy in y..y + ch {
            for xx in x..x + cw {
                gray.put_pixel(xx as u32, yy as u32, Luma([255]));
            }
        }
    }
}

/// The input of the transformer for one staff.
pub struct StaffImage {
    /// 1280 x 256, the staff centred vertically and aligned left.
    pub image: GrayImage,
    /// The staff in the coordinates of `image` before it was placed on the canvas.
    pub staff: Staff,
    pub to_page: ToPage,
}

/// `prepare_staff_image(staff, page, regions)` on the preprocessed (CLAHE) page.
pub fn prepare_staff_image(staff: &Staff, page: &GrayImage, regions: &StaffRegions) -> StaffImage {
    let unit = staff.average_unit_size;
    let region = [
        (staff.min_x - 2. * unit) as i64,
        (staff.min_y - 4. * unit).max(regions.above(staff.min_y)) as i64,
        (staff.max_x + 2. * unit) as i64,
        (staff.max_y + 4. * unit).min(regions.below(staff.max_y)) as i64,
    ];
    let (content_w, content_h) = canvas_size(region[3] - region[1], region[2] - region[0]);
    let scale = content_h as f64 / (region[3] - region[1]) as f64;
    let resized = imgproc::resize_linear(
        page,
        (page.width() as f64 * scale) as u32,
        (page.height() as f64 * scale) as u32,
    );
    let region = region.map(|v| (v as f64 * scale).round_ties_even());
    let step1 = [
        region[0] - 10.,
        region[1] - 50.,
        region[2] + 10.,
        region[3] + 50.,
    ];
    let (cropped, top) = crop(&resized, step1);
    let step2 = [
        region[0] - top.0 as f64,
        region[1] - top.1 as f64,
        region[2] - top.0 as f64,
        region[3] - top.1 as f64,
    ];
    let origin = (top.0 as f64 / scale, top.1 as f64 / scale);
    let moved = transform_staff(staff, origin, scale);
    let (span, optimal) =
        span_and_optimal_points(&moved, cropped.width() as i64, cropped.height() as i64);
    let (straight, pieces) = dewarp(&cropped, span, optimal);
    let (mut cut, top2) = crop(&straight, step2);
    remove_black_contours_at_edges(&mut cut, moved.average_unit_size);
    let mut canvas = GrayImage::from_pixel(CANVAS_WIDTH, CANVAS_HEIGHT, Luma([255]));
    if cut.width() > 0 && cut.height() > 0 {
        let content = imgproc::resize_linear(&cut, content_w as u32, content_h as u32);
        let y_offset = (CANVAS_HEIGHT as i64 - content_h) / 2;
        for y in 0..content.height() {
            for x in 0..content.width() {
                let (cx, cy) = (x as i64, y as i64 + y_offset);
                if cx < CANVAS_WIDTH as i64 && (0..CANVAS_HEIGHT as i64).contains(&cy) {
                    canvas.put_pixel(cx as u32, cy as u32, *content.get_pixel(x, y));
                }
            }
        }
    }
    let to_page = ToPage {
        y_offset: ((CANVAS_HEIGHT as i64 - content_h).div_euclid(2)) as f64,
        canvas_scale: (
            content_w as f64 / cut.width() as f64,
            content_h as f64 / cut.height() as f64,
        ),
        crop2: (top2.0 as f64, top2.1 as f64),
        pieces,
        crop1: (top.0 as f64, top.1 as f64),
        page_scale: (
            resized.width() as f64 / page.width() as f64,
            resized.height() as f64 / page.height() as f64,
        ),
    };
    StaffImage {
        image: canvas,
        staff: moved,
        to_page,
    }
}

/// One staff to read, as `parse_staffs` orders them: voice by voice, system by system.
pub struct StaffJob<'a> {
    pub system: usize,
    pub voice: usize,
    pub staff: &'a Staff,
}

/// `_slots_in_layout`: the one way to place the row's staffs into the layout, if unique.
fn slots_in_layout(row: &[bool], layout: &[bool]) -> Option<Vec<usize>> {
    fn combinations(
        n: usize,
        k: usize,
        start: usize,
        current: &mut Vec<usize>,
        out: &mut Vec<Vec<usize>>,
    ) {
        if current.len() == k {
            out.push(current.clone());
            return;
        }
        for i in start..n {
            current.push(i);
            combinations(n, k, i + 1, current, out);
            current.pop();
        }
    }
    let mut all = Vec::new();
    combinations(layout.len(), row.len(), 0, &mut Vec::new(), &mut all);
    let mut matches: Vec<Vec<usize>> = all
        .into_iter()
        .filter(|slots| slots.iter().zip(row).all(|(&s, &g)| layout[s] == g))
        .collect();
    if matches.len() == 1 {
        matches.pop()
    } else {
        None
    }
}

/// The systems and part assignment `parse_staffs` reads: when systems have different numbers of
/// staffs, the parts of the largest system, or every staff on its own if that is ambiguous.
pub fn reading_plan(systems: &[System]) -> (Vec<System>, Vec<Vec<usize>>) {
    let counts: Vec<usize> = systems.iter().map(|s| s.staffs.len()).collect();
    let mut distinct = counts.clone();
    distinct.sort();
    distinct.dedup();
    let default_parts = || {
        systems
            .iter()
            .map(|s| (0..s.staffs.len()).collect())
            .collect()
    };
    if distinct.len() <= 1 {
        return (systems.to_vec(), default_parts());
    }
    let mut layouts: Vec<Vec<bool>> = systems.iter().map(System::layout).collect();
    layouts.sort();
    layouts.dedup();
    // max(layouts, key=len) on a set: the first longest in Python's set order is not defined;
    // all longest must be equal anyway, else the assignment fails.
    let longest = layouts.iter().map(Vec::len).max().unwrap_or(0);
    let largest: Vec<&Vec<bool>> = layouts.iter().filter(|l| l.len() == longest).collect();
    let assigned = if largest.len() == 1 {
        systems
            .iter()
            .map(|row| slots_in_layout(&row.layout(), largest[0]))
            .collect::<Option<Vec<_>>>()
    } else {
        None
    };
    match assigned {
        Some(parts) => (systems.to_vec(), parts),
        None => {
            let singles: Vec<System> = systems
                .iter()
                .flat_map(|s| {
                    s.staffs
                        .iter()
                        .map(|t| System::new(vec![t.clone()], Vec::new()))
                })
                .collect();
            let parts = vec![vec![0]; singles.len()];
            (singles, parts)
        }
    }
}

/// The staffs in the order `parse_staffs` reads them.
pub fn staff_jobs<'a>(systems: &'a [System], parts: &[Vec<usize>]) -> Vec<StaffJob<'a>> {
    let voices = systems.iter().map(|s| s.staffs.len()).max().unwrap_or(0);
    let mut jobs = Vec::new();
    for voice in 0..voices {
        for (index, row) in systems.iter().enumerate() {
            if let Some(slot) = parts[index].iter().position(|&v| v == voice) {
                jobs.push(StaffJob {
                    system: index,
                    voice,
                    staff: &row.staffs[slot],
                });
            }
        }
    }
    jobs
}
