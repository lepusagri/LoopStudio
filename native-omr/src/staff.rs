//! homr's staff detection (`staff_detection.py`): staff line fragments are connected into lines,
//! five parallel lines at a clef or bar line form an anchor, anchors grow into staffs which are
//! then resampled every 10 pixels.

use crate::boxes::{BoxRect, SymbolBox};
use crate::np;
use image::GrayImage;
use imageproc::point::Point;

const LINES: usize = 5;
/// `constants.staff_line_segment_x_tolerance`.
const SEGMENT_X_TOLERANCE: f64 = 10.;
/// `constants.max_angle_for_lines_to_be_parallel`.
const MAX_PARALLEL_ANGLE: f64 = 10.;
/// `constants.staff_position_tolerance`.
const STAFF_POSITION_TOLERANCE: f64 = 50.;

fn max_line_gap(unit: f64) -> f64 {
    5. * unit
}

fn same_box(a: &SymbolBox, b: &SymbolBox) -> bool {
    a.rect == b.rect
}

fn contains(list: &[SymbolBox], b: &SymbolBox) -> bool {
    list.iter().any(|x| same_box(x, b))
}

fn is_subset(sub: &[SymbolBox], of: &[SymbolBox]) -> bool {
    sub.iter().all(|b| contains(of, b))
}

/// `RotatedBoundingBox.is_overlapping_extrapolated`.
fn overlapping_extrapolated(a: &SymbolBox, b: &SymbolBox, unit: f64) -> bool {
    let (left, right) = if a.rect.cx > b.rect.cx {
        (b, a)
    } else {
        (a, b)
    };
    let center_x = (left.rect.cx + right.rect.cx) * 0.5;
    let tolerance = unit / 3.;
    let max_gap = max_line_gap(unit);
    if center_x - left.rect.cx - (left.rect.width / 2.).floor() > max_gap
        || right.rect.cx - center_x - (right.rect.width / 2.).floor() > max_gap
    {
        return false;
    }
    let left_angle = (left.rect.angle * std::f64::consts::PI / 180.).tan();
    let right_angle = (right.rect.angle * std::f64::consts::PI / 180.).tan();
    let left_y = (center_x - left.rect.cx) * left_angle + left.rect.cy;
    let right_y = (center_x - right.rect.cx) * right_angle + right.rect.cy;
    (left_y - right_y).abs() <= tolerance
}

/// homr's `StaffLineSegment`: fragments of one staff line, left to right.
#[derive(Clone, Debug)]
pub struct LineSegment {
    pub fragments: Vec<SymbolBox>,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

impl LineSegment {
    pub fn new(fragments: Vec<SymbolBox>) -> Self {
        let mut fragments = fragments;
        let fold = |f: &dyn Fn(&SymbolBox) -> f64, min: bool| {
            fragments.iter().map(f).fold(
                if min {
                    f64::INFINITY
                } else {
                    f64::NEG_INFINITY
                },
                |a, v| {
                    if min {
                        if v < a { v } else { a }
                    } else if v > a {
                        v
                    } else {
                        a
                    }
                },
            )
        };
        let min_x = fold(&|l| l.rect.cx - l.rect.width / 2., true);
        let max_x = fold(&|l| l.rect.cx + l.rect.width / 2., false);
        let min_y = fold(&|l| l.rect.cy - l.rect.height / 2., true);
        let max_y = fold(&|l| l.rect.cy + l.rect.height / 2., false);
        fragments.sort_by(|a, b| a.rect.cx.total_cmp(&b.rect.cx));
        Self {
            fragments,
            min_x,
            max_x,
            min_y,
            max_y,
        }
    }

    /// `merge(other)`: this segment's fragments, then the other's that are new.
    fn merge(&self, other: &LineSegment) -> LineSegment {
        let mut lines = self.fragments.clone();
        for f in &other.fragments {
            if !contains(&lines, f) {
                lines.push(f.clone());
            }
        }
        LineSegment::new(lines)
    }

    /// `get_at(x)`: the first fragment covering x (with tolerance).
    pub fn get_at(&self, x: f64) -> Option<&SymbolBox> {
        self.fragments.iter().find(|f| {
            x >= f.rect.cx - f.rect.width / 2. - SEGMENT_X_TOLERANCE
                && x <= f.rect.cx + f.rect.width / 2. + SEGMENT_X_TOLERANCE
        })
    }

    fn extrapolated_y(&self, x: f64) -> f64 {
        self.get_at(x)
            .unwrap_or(&self.fragments[0])
            .center_extrapolated(x)
    }
}

/// `connect_staff_lines`: chains fragments whose extrapolations meet, left to right.
pub fn connect_staff_lines(staff_lines: &[SymbolBox], unit: f64) -> Vec<LineSegment> {
    let mut queue: Vec<SymbolBox> = staff_lines.to_vec();
    // sorted(..., reverse=True) keeps equal elements in order; pop() takes from the end.
    queue.sort_by(|a, b| b.rect.bottom_left().0.total_cmp(&a.rect.bottom_left().0));
    let mut result: Vec<Vec<SymbolBox>> = Vec::new();
    let mut active: Vec<usize> = Vec::new();
    let mut last_cleanup = 0.;
    while let Some(current) = queue.pop() {
        let x = current.rect.bottom_left().0;
        if x - last_cleanup > max_line_gap(unit) {
            active.retain(|&i| {
                x - result[i].last().unwrap().rect.bottom_right().0 < max_line_gap(unit)
            });
            last_cleanup = x;
        }
        if current.rect.width < unit / 5. {
            continue;
        }
        let mut connected = false;
        for &i in &active {
            if overlapping_extrapolated(result[i].last().unwrap(), &current, unit) {
                result[i].push(current.clone());
                connected = true;
            }
        }
        if !connected {
            result.push(vec![current]);
            active.push(result.len() - 1);
        }
    }
    result.sort_by(|a, b| a[0].rect.cy.total_cmp(&b[0].rect.cy));
    result.into_iter().map(LineSegment::new).collect()
}

fn lines_crossing(lines: &[LineSegment]) -> bool {
    for i in 0..lines.len() {
        for j in i + 1..lines.len() {
            let start = lines[i].min_x.max(lines[j].min_x);
            let stop = lines[i].max_x.min(lines[j].max_x);
            if start >= stop {
                continue;
            }
            let d0 = lines[i].extrapolated_y(start) - lines[j].extrapolated_y(start);
            let d1 = lines[i].extrapolated_y(stop) - lines[j].extrapolated_y(stop);
            if d0 == 0. || d1 == 0. || (d0 > 0.) != (d1 > 0.) {
                return true;
            }
        }
    }
    false
}

fn lines_parallel(lines: &[LineSegment], unit: f64) -> bool {
    let fragments: Vec<&SymbolBox> = lines.iter().flat_map(|l| &l.fragments).collect();
    if fragments.is_empty() {
        return false;
    }
    let angles: Vec<f64> = fragments.iter().map(|f| f.rect.angle).collect();
    let average = np::mean(&angles);
    !fragments
        .iter()
        .any(|f| (f.rect.angle - average).abs() > MAX_PARALLEL_ANGLE && f.rect.width > 2. * unit)
}

fn begins_or_ends_on_line(symbol: &SymbolBox, lines: &[LineSegment], unit: f64) -> bool {
    lines.iter().any(|line| {
        line.get_at(symbol.rect.cx)
            .is_some_and(|f| (f.center_extrapolated(symbol.rect.cx) - symbol.rect.cy).abs() < unit)
    })
}

/// homr's `StaffAnchor`: five lines found at a symbol which is always on a staff.
#[derive(Clone, Debug)]
pub struct Anchor {
    pub lines: Vec<LineSegment>,
    pub symbol: SymbolBox,
    pub average_unit_size: f64,
    pub zone: (i64, i64),
}

impl Anchor {
    fn new(lines: Vec<LineSegment>, symbol: SymbolBox) -> Self {
        let mut ys: Vec<f64> = lines
            .iter()
            .map(|l| l.fragments[0].center_extrapolated(symbol.rect.cx))
            .collect();
        ys.sort_by(f64::total_cmp);
        let deltas: Vec<f64> = ys.windows(2).map(|w| (w[1] - w[0]).abs()).collect();
        let average_unit_size = if deltas.is_empty() {
            0.
        } else {
            np::mean(&deltas)
        };
        let max_y = lines
            .iter()
            .map(|l| l.max_y)
            .fold(f64::NEG_INFINITY, f64::max);
        let min_y = lines.iter().map(|l| l.min_y).fold(f64::INFINITY, f64::min);
        let zone = (
            (min_y - 5. * average_unit_size) as i64,
            (max_y + 5. * average_unit_size) as i64,
        );
        Self {
            lines,
            symbol,
            average_unit_size,
            zone,
        }
    }
}

/// `find_staff_anchors`.
pub fn find_staff_anchors(
    staff_lines: &[SymbolBox],
    symbols: &[SymbolBox],
    are_clefs: bool,
) -> Vec<Anchor> {
    let mut result = Vec::new();
    for center in symbols {
        let offsets: &[f64] = if are_clefs {
            &[-10., 0., 10., 30., 60., 80.]
        } else {
            &[-10., -5., 0., 5., 10.]
        };
        for &dx in offsets {
            let symbol = if dx == 0. {
                center.clone()
            } else {
                center.moved_x(dx)
            };
            let estimated = np::round(symbol.rect.height / (LINES - 1) as f64) as f64;
            let taller = symbol.taller(estimated);
            let overlapping: Vec<SymbolBox> = staff_lines
                .iter()
                .filter(|l| l.is_intersecting(&taller))
                .cloned()
                .collect();
            let mut connected = connect_staff_lines(&overlapping, estimated);
            if connected.len() > LINES {
                connected.retain(|l| l.max_x - l.min_x > 2. * estimated);
            }
            if connected.len() != LINES
                || !lines_parallel(&connected, estimated)
                || lines_crossing(&connected)
                || (!are_clefs && !begins_or_ends_on_line(&symbol, &connected, estimated))
            {
                continue;
            }
            result.push(Anchor::new(connected, symbol));
        }
    }
    result
}

/// `filter_unusual_anchors`: drops anchors whose unit size is more than 3σ off.
pub fn filter_unusual_anchors(anchors: Vec<Anchor>) -> Vec<Anchor> {
    if anchors.is_empty() {
        return anchors;
    }
    let units: Vec<f64> = anchors.iter().map(|a| a.average_unit_size).collect();
    let (average, deviation) = (np::mean(&units), np::std(&units));
    anchors
        .into_iter()
        .filter(|a| (a.average_unit_size - average).abs() <= 3. * deviation)
        .collect()
}

/// homr's `RawStaff`: lines as found, with gaps.
#[derive(Clone, Debug)]
pub struct RawStaff {
    pub shape: SymbolBox,
    pub lines: Vec<LineSegment>,
    pub anchors: Vec<Anchor>,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

impl RawStaff {
    fn new(lines: Vec<LineSegment>, anchors: Vec<Anchor>) -> Self {
        let contour: Vec<Point<i32>> = lines
            .iter()
            .flat_map(|l| &l.fragments)
            .flat_map(|f| f.contour.iter().copied())
            .collect();
        let fit = crate::geometry::min_area_rect(&contour);
        let shape = SymbolBox::rectangle(&fit, contour);
        let r = shape.rect;
        Self {
            min_x: r.cx - r.width / 2.,
            max_x: r.cx + r.width / 2.,
            min_y: r.cy - r.height / 2.,
            max_y: r.cy + r.height / 2.,
            shape,
            lines,
            anchors,
        }
    }

    fn merge(&self, other: &RawStaff) -> RawStaff {
        let lines = self
            .lines
            .iter()
            .zip(&other.lines)
            .map(|(mine, theirs)| theirs.merge(mine))
            .collect();
        let anchors = self.anchors.iter().chain(&other.anchors).cloned().collect();
        RawStaff::new(lines, anchors)
    }

    fn same(&self, other: &RawStaff) -> bool {
        self.shape.rect == other.shape.rect
    }
}

/// `find_raw_staffs_by_connecting_line_fragments`.
pub fn find_raw_staffs(anchors: &[Anchor], fragments: &[SymbolBox]) -> Vec<RawStaff> {
    let mut staffs: Vec<RawStaff> = Vec::new();
    for anchor in anchors {
        let existing = staffs.iter().position(|s| {
            anchor
                .lines
                .iter()
                .enumerate()
                .any(|(i, l)| is_subset(&l.fragments, &s.lines[i].fragments))
        });
        let in_zone: Vec<SymbolBox> = fragments
            .iter()
            .filter(|f| f.rect.cy >= anchor.zone.0 as f64 && f.rect.cy <= anchor.zone.1 as f64)
            .cloned()
            .collect();
        let connected = connect_staff_lines(&in_zone, anchor.average_unit_size);
        let mut lines = Vec::new();
        for anchor_line in &anchor.lines {
            let matching: Vec<&LineSegment> = connected
                .iter()
                .filter(|l| is_subset(&anchor_line.fragments, &l.fragments))
                .collect();
            if matching.len() == 1 {
                lines.push(matching[0].clone());
            } else {
                lines.push(anchor_line.clone());
            }
        }
        let staff = RawStaff::new(lines, vec![anchor.clone()]);
        match existing {
            Some(i) => {
                let old = staffs.remove(i);
                staffs.push(old.merge(&staff));
            }
            None => staffs.push(staff),
        }
    }
    staffs
}

/// `remove_duplicate_staffs`: of overlapping staffs, the one with more anchors stays.
pub fn remove_duplicate_staffs(staffs: Vec<RawStaff>) -> Vec<RawStaff> {
    let mut result: Vec<RawStaff> = Vec::new();
    for staff in staffs {
        let overlapping: Vec<usize> = (0..result.len())
            .filter(|&i| staff.shape.is_overlapping(&result[i].shape))
            .collect();
        match overlapping.len() {
            0 => result.push(staff),
            1 if result[overlapping[0]].anchors.len() < staff.anchors.len() => {
                let old = result[overlapping[0]].clone();
                result.retain(|s| !s.same(&old));
                result.push(staff);
            }
            _ => {}
        }
    }
    result
}

fn gap_has_ink(left: &RawStaff, right: &RawStaff, ink: &GrayImage) -> bool {
    let x0 = (left.max_x as i64).max(0);
    let x1 = right.min_x as i64;
    let y0 = (left.min_y.min(right.min_y) as i64).max(0);
    let y1 = left.max_y.max(right.max_y) as i64;
    if x1 <= x0 {
        return true;
    }
    let (w, h) = (ink.width() as i64, ink.height() as i64);
    // numpy slicing clamps to the array.
    let (x0, x1, y0, y1) = (x0.min(w), x1.min(w), y0.min(h), y1.clamp(0, h));
    if x1 <= x0 {
        return false; // mean of nothing is NaN, which is not >= 0.5
    }
    let with_ink = (x0..x1)
        .filter(|&x| (y0..y1).any(|y| ink.get_pixel(x as u32, y as u32)[0] > 0))
        .count();
    with_ink as f64 / (x1 - x0) as f64 >= 0.5
}

fn continues(left: &RawStaff, right: &RawStaff) -> bool {
    let units: Vec<f64> = left
        .anchors
        .iter()
        .chain(&right.anchors)
        .map(|a| a.average_unit_size)
        .collect();
    let unit = np::mean(&units);
    let gap = right.min_x - left.max_x;
    if unit <= 0. || gap < 0. || gap > 15. * unit {
        return false;
    }
    let lined_up = left
        .lines
        .iter()
        .zip(&right.lines)
        .filter(|(l, r)| {
            let ly = l.fragments.last().unwrap().center_extrapolated(l.max_x);
            let ry = r.fragments[0].center_extrapolated(r.min_x);
            (ly - ry).abs() <= unit / 2.
        })
        .count();
    lined_up >= LINES - 1
}

/// `merge_staffs_in_same_row`.
pub fn merge_staffs_in_same_row(staffs: Vec<RawStaff>, ink: Option<&GrayImage>) -> Vec<RawStaff> {
    let mut result = staffs;
    result.sort_by(|a, b| a.min_x.total_cmp(&b.min_x));
    let mut i = 0;
    while i < result.len() {
        let right = (i + 1..result.len()).find(|&j| {
            continues(&result[i], &result[j])
                && ink.is_none_or(|ink| gap_has_ink(&result[i], &result[j], ink))
        });
        let Some(j) = right else {
            i += 1;
            continue;
        };
        let merged = result[i].merge(&result[j]);
        let removed = result[j].clone();
        // list.remove deletes the first equal staff.
        let k = result.iter().position(|s| s.same(&removed)).unwrap();
        result.remove(k);
        result[i] = merged;
    }
    result
}

/// homr's `StaffPoint`: the y of every line at one x.
#[derive(Clone, Debug)]
pub struct StaffPoint {
    pub x: f64,
    pub y: Vec<f64>,
    pub angle: f64,
    pub average_unit_size: f64,
}

impl StaffPoint {
    pub fn new(x: f64, y: Vec<f64>, angle: f64) -> Self {
        let average_unit_size = np::mean(&np::diff(&y));
        Self {
            x,
            y,
            angle,
            average_unit_size,
        }
    }
}

/// homr's `Staff`: resampled every 10 pixels.
#[derive(Clone, Debug)]
pub struct Staff {
    /// Identity, as homr compares staffs by object identity.
    pub id: usize,
    pub is_grandstaff: bool,
    pub grid: Vec<StaffPoint>,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
    pub average_unit_size: f64,
}

impl Staff {
    pub fn new(grid: Vec<StaffPoint>) -> Self {
        let min_y = grid
            .iter()
            .map(|p| p.y.iter().copied().fold(f64::INFINITY, f64::min))
            .fold(f64::INFINITY, f64::min);
        let max_y = grid
            .iter()
            .map(|p| p.y.iter().copied().fold(f64::NEG_INFINITY, f64::max))
            .fold(f64::NEG_INFINITY, f64::max);
        let units: Vec<f64> = grid.iter().map(|p| p.average_unit_size).collect();
        static NEXT_ID: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
        Self {
            id: NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            is_grandstaff: false,
            min_x: grid[0].x,
            max_x: grid[grid.len() - 1].x,
            min_y,
            max_y,
            average_unit_size: np::median(&units),
            grid,
        }
    }

    /// `merge(other)`: a grand staff of the points both staffs have.
    pub fn merge(&self, other: &Staff) -> Staff {
        let key = |p: &StaffPoint| np::round(p.x);
        let mut a: Vec<(i64, &StaffPoint)> = Vec::new();
        for p in &self.grid {
            match a.iter_mut().find(|e| e.0 == key(p)) {
                Some(e) => e.1 = p,
                None => a.push((key(p), p)),
            }
        }
        let mut b: Vec<(i64, &StaffPoint)> = Vec::new();
        for p in &other.grid {
            match b.iter_mut().find(|e| e.0 == key(p)) {
                Some(e) => e.1 = p,
                None => b.push((key(p), p)),
            }
        }
        let mut xs: Vec<i64> = a
            .iter()
            .map(|e| e.0)
            .filter(|x| b.iter().any(|e| e.0 == *x))
            .collect();
        xs.sort();
        let grid = xs
            .iter()
            .map(|x| {
                let pa = a.iter().find(|e| e.0 == *x).unwrap().1;
                let pb = b.iter().find(|e| e.0 == *x).unwrap().1;
                let mut y: Vec<f64> = pa.y.iter().chain(&pb.y).copied().collect();
                y.sort_by(f64::total_cmp);
                StaffPoint::new(pa.x, y, (pa.angle + pb.angle) / 2.)
            })
            .collect();
        let mut result = Staff::new(grid);
        result.is_grandstaff = true;
        result
    }

    /// `split()`: the upper and lower staff of a grand staff.
    pub fn split(&self) -> Option<(Staff, Staff)> {
        let grid: Vec<&StaffPoint> = self
            .grid
            .iter()
            .filter(|p| p.y.len() == 2 * LINES)
            .collect();
        if grid.is_empty() {
            return None;
        }
        let upper = Staff::new(
            grid.iter()
                .map(|p| StaffPoint::new(p.x, p.y[..LINES].to_vec(), p.angle))
                .collect(),
        );
        let lower = Staff::new(
            grid.iter()
                .map(|p| StaffPoint::new(p.x, p.y[LINES..].to_vec(), p.angle))
                .collect(),
        );
        Some((upper, lower))
    }

    /// `y_distance_to(point)`.
    pub fn y_distance_to(&self, point: (f64, f64)) -> f64 {
        match self.get_at(point.0) {
            None => 1e10,
            Some(p) => {
                p.y.iter()
                    .map(|y| (y - point.1).abs())
                    .fold(f64::INFINITY, f64::min)
            }
        }
    }

    /// `get_at(x)`: the closest grid point, if within 50 pixels.
    pub fn get_at(&self, x: f64) -> Option<&StaffPoint> {
        let mut best = &self.grid[0];
        for p in &self.grid[1..] {
            if (p.x - x).abs() < (best.x - x).abs() {
                best = p;
            }
        }
        ((best.x - x).abs() <= STAFF_POSITION_TOLERANCE).then_some(best)
    }
}

/// `resample_staff_segment`.
fn resample_segment(
    anchor: &Anchor,
    staff: &RawStaff,
    xs: impl Iterator<Item = i64>,
) -> Vec<StaffPoint> {
    let x = anchor.symbol.rect.cx;
    let firsts: Vec<&SymbolBox> = anchor.lines.iter().map(|l| &l.fragments[0]).collect();
    let centers: Vec<f64> = firsts.iter().map(|f| f.center_extrapolated(x)).collect();
    let angles: Vec<f64> = firsts.iter().map(|f| f.rect.angle).collect();
    let mut previous = StaffPoint::new(x, centers, np::mean(&angles));
    let unit = anchor.average_unit_size;
    let mut result = Vec::new();
    for x in xs {
        let x = x as f64;
        let lines: Vec<Option<&SymbolBox>> = staff.lines.iter().map(|l| l.get_at(x)).collect();
        let mut axis: Vec<Option<f64>> = lines
            .iter()
            .map(|l| l.map(|f| f.center_extrapolated(x)))
            .collect();
        let values: Vec<f64> = axis.iter().flatten().copied().collect();
        if values.is_empty() {
            continue;
        }
        let deltas = np::diff(&values);
        for (i, d) in deltas.iter().enumerate() {
            if *d < 0.5 * unit {
                axis[i] = None;
                axis[i + 1] = None;
            }
        }
        for (i, py) in previous.y.iter().enumerate() {
            if let Some(Some(c)) = axis.get(i)
                && (c - py).abs() > 0.5 * unit
            {
                axis[i] = None;
            }
        }
        let n = axis.len();
        let mut prev: i64 = -1;
        for i in (0..n).chain((0..n).rev()) {
            if axis[i].is_some() {
                prev = i as i64;
            } else if prev >= 0
                && let Some(v) = axis[prev as usize]
            {
                axis[i] = Some(v + unit * (i as i64 - prev) as f64);
            }
        }
        if axis.iter().any(|c| c.is_none()) {
            continue;
        }
        let angles: Vec<f64> = lines.iter().flatten().map(|f| f.rect.angle).collect();
        previous = StaffPoint::new(x, axis.into_iter().flatten().collect(), np::mean(&angles));
        result.push(previous.clone());
    }
    result
}

/// Python's `range(start, stop, step)` for a positive step.
fn range(start: i64, stop: i64, step: i64) -> Vec<i64> {
    (0..)
        .map(|k| start + k * step)
        .take_while(|&v| v < stop)
        .collect()
}

fn resample_staff(staff: &RawStaff) -> Option<Staff> {
    let mut anchors: Vec<&Anchor> = staff.anchors.iter().collect();
    anchors.sort_by(|a, b| a.symbol.rect.cx.total_cmp(&b.symbol.rect.cx));
    const DENSITY: f64 = 10.;
    let round_to_density = |x: f64| np::round(x / DENSITY) * DENSITY as i64;
    let start = (staff.min_x / DENSITY).floor() * DENSITY;
    let stop = ((staff.max_x / DENSITY).floor() + 1.) * DENSITY;
    let mut grid = Vec::new();
    let mut x = start;
    for (i, anchor) in anchors.iter().enumerate() {
        let cx = anchor.symbol.rect.cx;
        let to_left = range(round_to_density(x), round_to_density(cx), DENSITY as i64);
        let to_right = if i + 1 < anchors.len() {
            let next = anchors[i + 1].symbol.rect.cx;
            (cx as i64, ((cx + next) / 2.) as i64)
        } else {
            (round_to_density(cx), round_to_density(stop))
        };
        let right = range(to_right.0, to_right.1, DENSITY as i64);
        // Python: x = to_right.stop
        x = to_right.1 as f64;
        let mut left = resample_segment(anchor, staff, to_left.into_iter().rev());
        left.reverse();
        grid.extend(left);
        grid.extend(resample_segment(anchor, staff, right.into_iter()));
    }
    (!grid.is_empty()).then(|| Staff::new(grid))
}

fn filter_edge_of_vision(staffs: Vec<Staff>, height: f64, width: f64) -> Vec<Staff> {
    let widths: Vec<f64> = staffs.iter().map(|s| s.max_x - s.min_x).collect();
    let usual = np::mean(&widths);
    staffs
        .into_iter()
        .filter(|s| {
            if s.max_y >= height || s.min_y < 0. {
                return false;
            }
            let shorter = s.max_x - s.min_x < usual / 2.;
            let beyond = s.min_x < 0.01 * width || s.max_x > 0.99 * width;
            !(beyond && shorter)
        })
        .collect()
}

fn main_column(extents: &[(f64, f64)]) -> (f64, f64) {
    let longest = extents
        .iter()
        .map(|(l, r)| r - l)
        .fold(f64::NEG_INFINITY, f64::max);
    let long: Vec<&(f64, f64)> = extents
        .iter()
        .filter(|(l, r)| r - l >= 0.75 * longest)
        .collect();
    let lefts: Vec<f64> = long.iter().map(|e| e.0).collect();
    let rights: Vec<f64> = long.iter().map(|e| e.1).collect();
    (np::median(&lefts), np::median(&rights))
}

fn share_in_column(left: f64, right: f64, column: (f64, f64)) -> f64 {
    let inside = right.min(column.1) - left.max(column.0);
    if right > left {
        inside / (right - left)
    } else {
        0.
    }
}

fn filter_neighbor_page(staffs: Vec<Staff>) -> Vec<Staff> {
    if staffs.is_empty() {
        return staffs;
    }
    let column = main_column(
        &staffs
            .iter()
            .map(|s| (s.min_x, s.max_x))
            .collect::<Vec<_>>(),
    );
    let min_width = (column.1 - column.0) / 2.;
    staffs
        .into_iter()
        .filter(|s| {
            s.max_x - s.min_x >= min_width || share_in_column(s.min_x, s.max_x, column) >= 0.5
        })
        .collect()
}

/// homr's `find_peaks` (scipy-like, without scipy).
fn find_peaks(x: &[f64], height: f64, distance: f64, prominence: f64) -> Vec<usize> {
    let n = x.len();
    if n < 3 {
        return Vec::new();
    }
    let mut peaks = Vec::new();
    let mut i = 1;
    while i < n - 1 {
        if x[i] >= x[i - 1] {
            let mut j = i;
            while j < n - 1 && x[j] == x[j + 1] {
                j += 1;
            }
            if j < n - 1 && x[j] > x[j + 1] {
                peaks.push((i + j) / 2);
            }
            i = j + 1;
        } else {
            i += 1;
        }
    }
    peaks.retain(|&p| x[p] >= height);
    peaks.retain(|&p| {
        let mut left_min = x[p];
        for k in (0..p).rev() {
            if x[k] > x[p] {
                break;
            }
            left_min = left_min.min(x[k]);
        }
        let mut right_min = x[p];
        for &v in &x[p + 1..] {
            if v > x[p] {
                break;
            }
            right_min = right_min.min(v);
        }
        x[p] - left_min.max(right_min) >= prominence
    });
    if peaks.len() > 1 {
        // np.argsort (quicksort, not stable) then reversed; ties between equal heights are rare.
        let mut order = peaks.clone();
        order.sort_by(|&a, &b| x[a].total_cmp(&x[b]));
        order.reverse();
        let mut keep: Vec<usize> = Vec::new();
        for p in order {
            if keep
                .iter()
                .all(|&k| (k as f64 - p as f64).abs() >= distance)
            {
                keep.push(p);
            }
        }
        keep.sort();
        peaks = keep;
    }
    peaks
}

/// `filter_line_peaks`: only the grouping is used by homr.
fn line_peak_groups(peaks: &[i64]) -> Vec<i64> {
    let gaps: Vec<i64> = peaks.windows(2).map(|w| w[1] - w[0]).collect();
    let count = 5usize.max(np::round(peaks.len() as f64 * 0.2) as usize);
    let mut sorted = gaps.clone();
    sorted.sort();
    let smallest: Vec<f64> = sorted.iter().take(count).map(|&g| g as f64).collect();
    let max_gap = np::mean(&smallest) * 1.5;
    let mut groups = Vec::new();
    let mut group = -1;
    let mut previous = peaks[0] as f64 - max_gap - 1.;
    for &p in peaks {
        if p as f64 - previous > max_gap {
            group += 1;
        }
        groups.push(group);
        previous = p as f64;
    }
    groups
}

/// `find_horizontal_lines`: groups of five rows with many line pixels in the image columns.
fn find_horizontal_lines(image: &GrayImage, columns: (u32, u32), unit: f64) -> Vec<Vec<i64>> {
    let h = image.height() as usize;
    let mut count = vec![0f64; h + 2];
    for y in 0..h {
        count[y + 1] = (columns.0..columns.1)
            .filter(|&x| image.get_pixel(x, y as u32)[0] > 0)
            .count() as u16 as f64;
    }
    let std = np::std(&count);
    if std == 0. {
        return Vec::new();
    }
    let mean = np::mean(&count);
    let norm: Vec<f64> = count.iter().map(|c| (c - mean) / std).collect();
    let centers: Vec<i64> = find_peaks(&norm, 0., 0.7 * unit, 1.)
        .into_iter()
        .map(|c| c as i64 - 1)
        .collect();
    if centers.len() < LINES {
        return Vec::new();
    }
    let groups = line_peak_groups(&centers);
    let mut grouped: Vec<(i64, Vec<i64>)> = Vec::new();
    for (c, g) in centers.iter().zip(&groups) {
        match grouped.iter_mut().find(|e| e.0 == *g) {
            Some(e) => e.1.push(*c),
            None => grouped.push((*g, vec![*c])),
        }
    }
    grouped
        .into_iter()
        .map(|(_, mut v)| {
            v.sort();
            v
        })
        .filter(|v| v.len() == LINES)
        .collect()
}

pub fn five_line_groups(image: &GrayImage, zones: &[(i64, i64)], unit: f64) -> Vec<SymbolBox> {
    let mut result = Vec::new();
    for &(start, stop) in zones {
        if stop <= start {
            continue;
        }
        for group in find_horizontal_lines(image, (start as u32, stop as u32), unit) {
            let (min_y, max_y) = (group[0] as f64, group[LINES - 1] as f64);
            let cy = (min_y + max_y) / 2.;
            let cx = start as f64 + (stop - start) as f64 / 2.;
            let rect = BoxRect {
                cx: cx as i64 as f64,
                cy: cy as i64 as f64,
                width: (stop - start) as f64,
                height: (max_y - min_y) as i64 as f64,
                angle: 0.,
            };
            result.push(SymbolBox::rectangle_raw(rect, Vec::new()));
        }
    }
    result
}

fn init_zone(clef_anchors: &[Anchor], width: i64) -> Vec<(i64, i64)> {
    let mut ranges: Vec<(i64, i64)> = clef_anchors
        .iter()
        .map(|c| {
            (
                (c.symbol.rect.bottom_left().0 as i64).max(0),
                ((c.symbol.rect.top_right().0 + 10.) as i64).min(width),
            )
        })
        .collect();
    ranges.sort_by_key(|r| r.0);
    let mut result: Vec<(i64, i64)> = Vec::new();
    for r in ranges {
        match result.last_mut() {
            Some(last) if r.0 < last.1 => last.1 = r.1,
            _ => result.push(r),
        }
    }
    result
}

/// `predict_other_anchors_from_clefs`.
pub fn predict_other_anchors_from_clefs(
    clef_anchors: &[Anchor],
    image: &GrayImage,
) -> Vec<SymbolBox> {
    if clef_anchors.is_empty() {
        return Vec::new();
    }
    let units: Vec<f64> = clef_anchors.iter().map(|a| a.average_unit_size).collect();
    let symbols: Vec<SymbolBox> = clef_anchors.iter().map(|a| a.symbol.clone()).collect();
    let zones = init_zone(clef_anchors, image.width() as i64);
    five_line_groups(image, &zones, np::mean(&units))
        .into_iter()
        .filter(|r| !r.overlaps_any(&symbols))
        .collect()
}

fn find_staffs_without_clef(
    raw: &[RawStaff],
    clef_anchors: &[Anchor],
    fragments: &[SymbolBox],
    image: &GrayImage,
) -> Vec<RawStaff> {
    if raw.is_empty() || clef_anchors.is_empty() {
        return Vec::new();
    }
    let units: Vec<f64> = clef_anchors.iter().map(|a| a.average_unit_size).collect();
    let unit = np::mean(&units);
    let width = image.width() as i64;
    let slice = 10i64.max((2. * unit) as i64);
    let zones: Vec<(i64, i64)> = [0.2, 0.35, 0.5, 0.65, 0.8]
        .iter()
        .map(|f| {
            let s = (f * width as f64) as i64;
            (s, width.min(s + slice))
        })
        .collect();
    let boxes = five_line_groups(image, &zones, unit);
    let anchors = filter_unusual_anchors(find_staff_anchors(fragments, &boxes, true));
    let candidates = remove_duplicate_staffs(find_raw_staffs(&anchors, fragments));
    let column = main_column(&raw.iter().map(|s| (s.min_x, s.max_x)).collect::<Vec<_>>());
    let min_width = (column.1 - column.0) / 2.;
    candidates
        .into_iter()
        .filter(|c| {
            c.max_x - c.min_x >= min_width
                && share_in_column(c.min_x, c.max_x, column) >= 0.9
                && !raw.iter().any(|s| c.shape.is_overlapping(&s.shape))
        })
        .collect()
}

/// `detect_staff(debug, staff_image, fragments, clefs_keys, bar_lines, symbols)`.
pub fn detect_staff(
    image: &GrayImage,
    fragments: &[SymbolBox],
    clefs_keys: &[SymbolBox],
    bar_lines: &[SymbolBox],
    symbols: &GrayImage,
) -> Vec<Staff> {
    let clef_anchors = find_staff_anchors(fragments, clefs_keys, true);
    let mut anchors = clef_anchors.clone();
    let other_clefs = predict_other_anchors_from_clefs(&clef_anchors, image);
    anchors.extend(find_staff_anchors(fragments, &other_clefs, true));
    anchors.extend(find_staff_anchors(fragments, bar_lines, false));
    let anchors = filter_unusual_anchors(anchors);
    let raw = remove_duplicate_staffs(find_raw_staffs(&anchors, fragments));
    let ink = GrayImage::from_fn(image.width(), image.height(), |x, y| {
        image::Luma([(image.get_pixel(x, y)[0] > 0 || symbols.get_pixel(x, y)[0] > 0) as u8])
    });
    let mut raw = merge_staffs_in_same_row(raw, Some(&ink));
    let without_clef = find_staffs_without_clef(&raw, &clef_anchors, fragments, image);
    raw.extend(without_clef);
    // homr fails on a staff without any resampled point; such a staff is left out here.
    let staffs: Vec<Staff> = raw.iter().filter_map(resample_staff).collect();
    let staffs = filter_edge_of_vision(staffs, image.height() as f64, image.width() as f64);
    let mut staffs = filter_neighbor_page(staffs);
    staffs.sort_by(|a, b| a.min_y.total_cmp(&b.min_y));
    staffs
}
