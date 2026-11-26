//! homr's symbol boxes (`bounding_boxes.py`): rotated rectangles and ellipses around the
//! connected parts of a segmentation mask, merged where they overlap.

use crate::geometry::{self, Rng, RotatedRect};
use image::GrayImage;
use imageproc::point::Point;
use std::sync::OnceLock;

/// A box in homr's normalised form (angle within ±45°, width along that angle), in the double
/// precision Python keeps after reading OpenCV's float values.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BoxRect {
    pub cx: f64,
    pub cy: f64,
    pub width: f64,
    pub height: f64,
    pub angle: f64,
}

impl BoxRect {
    /// OpenCV's float rectangle as Python sees it (doubles).
    pub fn raw(r: &RotatedRect) -> Self {
        Self {
            cx: r.cx as f64,
            cy: r.cy as f64,
            width: r.width as f64,
            height: r.height as f64,
            angle: r.angle as f64,
        }
    }

    /// The rectangle OpenCV gets when Python passes this box back (floats).
    pub fn to_f32(&self) -> RotatedRect {
        RotatedRect {
            cx: self.cx as f32,
            cy: self.cy as f32,
            width: self.width as f32,
            height: self.height as f32,
            angle: self.angle as f32,
        }
    }

    /// `AngledBoundingBox.__init__`: turns OpenCV's angle into ±45° and swaps the sides when
    /// the box is turned by 90°.
    pub fn normalised(&self) -> Self {
        let Self {
            cx,
            cy,
            width: w,
            height: h,
            angle,
        } = *self;
        let (width, height, angle) = if angle > 135. {
            (w, h, angle - 180.)
        } else if angle < -135. {
            (w, h, angle + 180.)
        } else if angle > 45. {
            (h, w, angle - 90.)
        } else if angle < -45. {
            (h, w, angle + 90.)
        } else {
            (w, h, angle)
        };
        Self {
            cx,
            cy,
            width,
            height,
            angle,
        }
    }

    /// `calculate_edges_of_rotated_rectangle`: corners of the axis-aligned box of this size.
    pub fn top_left(&self) -> (f64, f64) {
        (self.cx - self.width / 2., self.cy - self.height / 2.)
    }
    pub fn bottom_left(&self) -> (f64, f64) {
        (self.cx - self.width / 2., self.cy + self.height / 2.)
    }
    pub fn top_right(&self) -> (f64, f64) {
        (self.cx + self.width / 2., self.cy - self.height / 2.)
    }
    pub fn bottom_right(&self) -> (f64, f64) {
        (self.cx + self.width / 2., self.cy + self.height / 2.)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    Rectangle,
    Ellipse,
}

/// homr's `RotatedBoundingBox` / `BoundingEllipse`.
#[derive(Clone, Debug)]
pub struct SymbolBox {
    pub shape: Shape,
    pub rect: BoxRect,
    /// The contour points the box was fitted to.
    pub contour: Vec<Point<i32>>,
    /// The integer polygon homr uses for overlap tests.
    pub polygon: Vec<(i64, i64)>,
}

impl SymbolBox {
    /// `RotatedBoundingBox(box)`: polygon from `cv2.boxPoints(box).astype(np.int64)`.
    pub fn rectangle(fit: &RotatedRect, contour: Vec<Point<i32>>) -> Self {
        Self::rectangle_raw(BoxRect::raw(fit), contour)
    }

    pub fn rectangle_raw(raw: BoxRect, contour: Vec<Point<i32>>) -> Self {
        let polygon = geometry::box_points(&raw.to_f32())
            .iter()
            .map(|p| (p.0 as i64, p.1 as i64))
            .collect();
        Self {
            shape: Shape::Rectangle,
            rect: raw.normalised(),
            contour,
            polygon,
        }
    }

    /// `BoundingEllipse(box)`: polygon from `cv2.ellipse2Poly` with integer centre, half axes and
    /// angle (Python's `int()` truncates).
    pub fn ellipse(fit: &RotatedRect, contour: Vec<Point<i32>>) -> Self {
        Self::ellipse_raw(BoxRect::raw(fit), contour)
    }

    pub fn ellipse_raw(raw: BoxRect, contour: Vec<Point<i32>>) -> Self {
        let polygon = ellipse_polygon(
            (raw.cx as i64, raw.cy as i64),
            ((raw.width / 2.) as i64, (raw.height / 2.) as i64),
            raw.angle as i64,
        );
        Self {
            shape: Shape::Ellipse,
            rect: raw.normalised(),
            contour,
            polygon,
        }
    }

    /// The same kind of box for a changed (normalised) rectangle, as homr's helpers create.
    pub fn with_rect(&self, rect: BoxRect) -> Self {
        match self.shape {
            Shape::Rectangle => Self::rectangle_raw(rect, self.contour.clone()),
            Shape::Ellipse => Self::ellipse_raw(rect, self.contour.clone()),
        }
    }

    pub fn center(&self) -> (f64, f64) {
        (self.rect.cx, self.rect.cy)
    }

    /// `make_box_thicker(thickness)`.
    pub fn thicker(&self, thickness: f64) -> Self {
        if thickness <= 0. && self.shape == Shape::Rectangle {
            return self.clone();
        }
        self.with_rect(BoxRect {
            width: self.rect.width + thickness,
            height: self.rect.height + thickness,
            ..self.rect
        })
    }

    /// `make_box_taller(thickness)`: always a rectangle.
    pub fn taller(&self, thickness: f64) -> Self {
        Self::rectangle_raw(
            BoxRect {
                height: self.rect.height + thickness,
                ..self.rect
            },
            self.contour.clone(),
        )
    }

    /// `move_to_x_horizontal_by(dx)`.
    pub fn moved_x(&self, dx: f64) -> Self {
        Self::rectangle_raw(
            BoxRect {
                cx: self.rect.cx + dx,
                ..self.rect
            },
            self.contour.clone(),
        )
    }

    /// `get_center_extrapolated(x)`.
    pub fn center_extrapolated(&self, x: f64) -> f64 {
        (x - self.rect.cx) * (self.rect.angle / 180. * std::f64::consts::PI).tan() + self.rect.cy
    }

    /// `RotatedBoundingBox.is_intersecting` (`cv2.rotatedRectangleIntersection`).
    pub fn is_intersecting(&self, other: &SymbolBox) -> bool {
        self.can_touch(other)
            && geometry::rotated_rects_intersect(&self.rect.to_f32(), &other.rect.to_f32())
    }

    /// `is_overlapping_with_any`.
    pub fn overlaps_any(&self, others: &[SymbolBox]) -> bool {
        others.iter().any(|o| self.is_overlapping(o))
    }

    /// `_can_shapes_possibly_touch`: centres closer than the sum of the major axes.
    fn can_touch(&self, other: &SymbolBox) -> bool {
        let distance = ((self.rect.cx - other.rect.cx).powi(2)
            + (self.rect.cy - other.rect.cy).powi(2))
        .sqrt();
        distance <= self.rect.width.max(self.rect.height) + other.rect.width.max(other.rect.height)
    }

    /// `AngledBoundingBox.is_overlapping`.
    pub fn is_overlapping(&self, other: &SymbolBox) -> bool {
        self.can_touch(other) && polygons_overlap(&self.polygon, &other.polygon)
    }
}

fn sin_table() -> &'static [f32; 451] {
    static TABLE: OnceLock<[f32; 451]> = OnceLock::new();
    TABLE.get_or_init(|| {
        // OpenCV's SinTable: sin of whole degrees 0..=450, printed with seven decimals.
        std::array::from_fn(|i| {
            format!("{:.7}", (i as f64).to_radians().sin())
                .parse()
                .unwrap()
        })
    })
}

/// `cv2.ellipse2Poly(center, axes, angle, 0, 360, 1)` (integer version).
pub fn ellipse_polygon(center: (i64, i64), axes: (i64, i64), angle: i64) -> Vec<(i64, i64)> {
    let table = sin_table();
    let mut angle = angle;
    while angle < 0 {
        angle += 360;
    }
    while angle > 360 {
        angle -= 360;
    }
    let (alpha, beta) = (
        table[450 - angle as usize] as f64,
        table[angle as usize] as f64,
    );
    let mut points: Vec<(i64, i64)> = Vec::with_capacity(361);
    for i in 0..=360usize {
        let x = axes.0 as f64 * table[450 - i] as f64;
        let y = axes.1 as f64 * table[i] as f64;
        let px = center.0 as f64 + x * alpha - y * beta;
        let py = center.1 as f64 + x * beta + y * alpha;
        let point = (px.round_ties_even() as i64, py.round_ties_even() as i64);
        if points.last() != Some(&point) {
            points.push(point);
        }
    }
    points
}

fn cross(o: (i64, i64), a: (i64, i64), b: (i64, i64)) -> i128 {
    (a.0 - o.0) as i128 * (b.1 - o.1) as i128 - (a.1 - o.1) as i128 * (b.0 - o.0) as i128
}

fn on_segment(p: (i64, i64), a: (i64, i64), b: (i64, i64)) -> bool {
    cross(a, b, p) == 0
        && p.0 >= a.0.min(b.0)
        && p.0 <= a.0.max(b.0)
        && p.1 >= a.1.min(b.1)
        && p.1 <= a.1.max(b.1)
}

/// `cv2.pointPolygonTest(polygon, p, False) >= 0`: inside or on the boundary (crossing rule).
fn point_in_polygon(p: (i64, i64), polygon: &[(i64, i64)]) -> bool {
    let n = polygon.len();
    if n == 0 {
        return false;
    }
    let mut inside = false;
    for i in 0..n {
        let (a, b) = (polygon[i], polygon[(i + 1) % n]);
        if on_segment(p, a, b) {
            return true;
        }
        if (a.1 > p.1) != (b.1 > p.1) {
            // x of the edge at height p.y, compared exactly: p.x < a.x + (p.y-a.y)(b.x-a.x)/(b.y-a.y)
            let lhs = (p.0 - a.0) as i128 * (b.1 - a.1) as i128;
            let rhs = (p.1 - a.1) as i128 * (b.0 - a.0) as i128;
            if (b.1 > a.1 && lhs < rhs) || (b.1 < a.1 && lhs > rhs) {
                inside = !inside;
            }
        }
    }
    inside
}

fn hull(points: &[(i64, i64)]) -> Vec<(i64, i64)> {
    let mut p = points.to_vec();
    p.sort();
    p.dedup();
    if p.len() < 3 {
        return p;
    }
    let mut lower: Vec<(i64, i64)> = Vec::new();
    for &q in &p {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], q) <= 0 {
            lower.pop();
        }
        lower.push(q);
    }
    let mut upper: Vec<(i64, i64)> = Vec::new();
    for &q in p.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], q) <= 0 {
            upper.pop();
        }
        upper.push(q);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// `cv2.intersectConvexConvex(a, b)[0] > 0`: the interiors of the convex polygons meet.
fn interiors_intersect(a: &[(i64, i64)], b: &[(i64, i64)]) -> bool {
    let (ha, hb) = (hull(a), hull(b));
    if ha.len() < 3 || hb.len() < 3 {
        return false; // no area
    }
    for poly in [&ha, &hb] {
        for i in 0..poly.len() {
            let (p, q) = (poly[i], poly[(i + 1) % poly.len()]);
            let normal = (-(q.1 - p.1) as i128, (q.0 - p.0) as i128);
            let project = |h: &[(i64, i64)]| {
                h.iter().fold((i128::MAX, i128::MIN), |(lo, hi), v| {
                    let d = normal.0 * v.0 as i128 + normal.1 * v.1 as i128;
                    (lo.min(d), hi.max(d))
                })
            };
            let (pa, pb) = (project(&ha), project(&hb));
            if pa.0.max(pb.0) >= pa.1.min(pb.1) {
                return false;
            }
        }
    }
    true
}

/// homr's `do_polygons_overlap`: the polygons share area, or a corner of one lies in or on the
/// other.
pub fn polygons_overlap(a: &[(i64, i64)], b: &[(i64, i64)]) -> bool {
    let bounds = |p: &[(i64, i64)]| {
        p.iter().fold(
            (i64::MAX, i64::MAX, i64::MIN, i64::MIN),
            |(x0, y0, x1, y1), q| (x0.min(q.0), y0.min(q.1), x1.max(q.0), y1.max(q.1)),
        )
    };
    let (ba, bb) = (bounds(a), bounds(b));
    if ba.2 < bb.0 || bb.2 < ba.0 || ba.3 < bb.1 || bb.3 < ba.1 {
        return false;
    }
    interiors_intersect(a, b)
        || a.iter().any(|&p| point_in_polygon(p, b))
        || b.iter().any(|&p| point_in_polygon(p, a))
}

fn valid_size(r: &RotatedRect) -> bool {
    !r.width.is_nan() && !r.height.is_nan() && r.width > 0. && r.height > 0.
}

/// `merge_overlaying_bounding_boxes` + `_get_box_for_whole_group`/`_get_ellipse_for_whole_group`:
/// overlapping boxes form groups (ordered by their first member), each group gets the minimum
/// area rectangle around all its contour points.
fn merge(boxes: Vec<SymbolBox>, shape: Shape) -> Vec<SymbolBox> {
    let n = boxes.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], x: usize) -> usize {
        let mut root = x;
        while parent[root] != root {
            root = parent[root];
        }
        let mut node = x;
        while parent[node] != root {
            let next = parent[node];
            parent[node] = root;
            node = next;
        }
        root
    }
    for i in 0..n {
        for j in i + 1..n {
            if boxes[i].is_overlapping(&boxes[j]) {
                let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                if ri != rj {
                    parent[rj.max(ri)] = ri.min(rj);
                }
            }
        }
    }
    let mut groups: Vec<(usize, Vec<Point<i32>>)> = Vec::new();
    for (i, b) in boxes.iter().enumerate() {
        let root = find(&mut parent, i);
        match groups.iter_mut().find(|g| g.0 == root) {
            Some(group) => group.1.extend_from_slice(&b.contour),
            None => groups.push((root, b.contour.clone())),
        }
    }
    groups
        .into_iter()
        .map(|(_, contour)| {
            let fit = geometry::min_area_rect(&contour);
            match shape {
                Shape::Rectangle => SymbolBox::rectangle(&fit, contour),
                Shape::Ellipse => SymbolBox::ellipse(&fit, contour),
            }
        })
        .collect()
}

/// Size limits of `create_rotated_bounding_boxes`/`create_bounding_ellipses` (normalised sides).
#[derive(Clone, Copy, Debug, Default)]
pub struct Limits {
    pub min: Option<(f64, f64)>,
    pub max: Option<(f64, f64)>,
}

/// `create_rotated_bounding_boxes(img, skip_merging, min_size, max_size)`.
pub fn rotated_boxes(mask: &GrayImage, skip_merging: bool, limits: Limits) -> Vec<SymbolBox> {
    let mut boxes = Vec::new();
    for contour in geometry::find_contours_tree(mask) {
        let fit = geometry::min_area_rect(&contour.points);
        if !valid_size(&fit) {
            continue;
        }
        let b = SymbolBox::rectangle(&fit, contour.points);
        if let Some((w, h)) = limits.min
            && (b.rect.width < w || b.rect.height < h)
        {
            continue;
        }
        if let Some((w, h)) = limits.max
            && ((w > 0. && b.rect.width > w) || (h > 0. && b.rect.height > h))
        {
            continue;
        }
        boxes.push(b);
    }
    if skip_merging {
        boxes
    } else {
        merge(boxes, Shape::Rectangle)
    }
}

/// `create_bounding_ellipses(img, min_size=...)`: ellipses fitted to contours of five or more
/// points. `rng` is OpenCV's `theRNG()` that `fitEllipse` draws from.
pub fn bounding_ellipses(mask: &GrayImage, limits: Limits, rng: &mut Rng) -> Vec<SymbolBox> {
    let mut boxes = Vec::new();
    for contour in geometry::find_contours_tree(mask) {
        let Some(fit) = geometry::fit_ellipse(&contour.points, rng) else {
            continue;
        };
        if !valid_size(&fit) {
            continue;
        }
        let b = SymbolBox::ellipse(&fit, contour.points);
        if let Some((w, h)) = limits.min
            && (b.rect.width < w || b.rect.height < h)
        {
            continue;
        }
        if let Some((w, h)) = limits.max
            && (b.rect.width > w || b.rect.height > h)
        {
            continue;
        }
        boxes.push(b);
    }
    merge(boxes, Shape::Ellipse)
}

/// `break_wide_fragments(fragments, limit=100)`: splits wide staff fragments into pieces of at
/// most `limit` pixels so that curved lines are followed more closely.
pub fn break_wide_fragments(fragments: &[SymbolBox], limit: f64) -> Vec<SymbolBox> {
    let mut result = Vec::new();
    for fragment in fragments {
        let mut remaining = fragment.clone();
        while remaining.rect.width > limit {
            let min_x = remaining.contour.iter().map(|p| p.x).min().unwrap_or(0) as f64;
            let mut left: Vec<Point<i32>> = remaining
                .contour
                .iter()
                .copied()
                .filter(|p| (p.x as f64) < min_x + limit)
                .collect();
            let mut right: Vec<Point<i32>> = remaining
                .contour
                .iter()
                .copied()
                .filter(|p| p.x as f64 >= min_x + limit)
                .collect();
            left.sort_by_key(|p| p.x);
            right.sort_by_key(|p| p.x);
            if left.is_empty() || right.is_empty() {
                break;
            }
            // homr appends the first right point to the left side and then the (new) last left
            // point, i.e. that same point, to the right side.
            left.push(right[0]);
            right.push(*left.last().unwrap());
            result.push(SymbolBox::rectangle(&geometry::min_area_rect(&left), left));
            remaining = SymbolBox::rectangle(&geometry::min_area_rect(&right), right);
        }
        result.push(remaining);
    }
    result
}

/// homr's `PredictedSymbols`.
pub struct Symbols {
    pub noteheads: Vec<SymbolBox>,
    pub staff_fragments: Vec<SymbolBox>,
    pub clefs_keys: Vec<SymbolBox>,
    pub stems_rest: Vec<SymbolBox>,
    pub bar_lines: Vec<SymbolBox>,
}

/// Binary masks (0/1) of the segmentation classes after noise filtering.
pub struct Masks {
    pub staff: GrayImage,
    pub notehead: GrayImage,
    pub clefs_keys: GrayImage,
    pub stems_rest: GrayImage,
}

/// `predict_symbols` (after `make_lines_stronger(staff, (1, 2))`, which the caller applies).
pub fn predict_symbols(masks: &Masks, rng: &mut Rng) -> Symbols {
    let noteheads = bounding_ellipses(
        &masks.notehead,
        Limits {
            min: Some((4., 4.)),
            max: None,
        },
        rng,
    );
    let staff_fragments = rotated_boxes(
        &masks.staff,
        true,
        Limits {
            min: Some((5., 1.)),
            max: Some((10000., 100.)),
        },
    );
    let clefs_keys = rotated_boxes(
        &masks.clefs_keys,
        false,
        Limits {
            min: Some((20., 40.)),
            max: Some((1000., 1000.)),
        },
    );
    let stems_rest = rotated_boxes(&masks.stems_rest, false, Limits::default());
    // prepare_bar_line_image: dilate with np.ones((5, 3)).
    let bar_line_image = crate::cv::dilate_rect(&masks.stems_rest, 3, 5);
    let bar_lines = rotated_boxes(
        &bar_line_image,
        true,
        Limits {
            min: Some((1., 5.)),
            max: None,
        },
    );
    Symbols {
        noteheads,
        staff_fragments,
        clefs_keys,
        stems_rest,
        bar_lines,
    }
}
