//! homr's `brace_dot_detection.py` and `system_repair.py`: staffs connected by braces or
//! brackets form systems, two braced staffs a grand staff, and the grouping is repaired towards
//! the layout most systems share.

use crate::boxes::{self, BoxRect, Limits, SymbolBox};
use crate::cv;
use crate::np;
use crate::staff::Staff;
use image::{GrayImage, Luma};
use std::collections::HashSet;

const LINES: usize = 5;

/// `prepare_brace_dot_image(symbols, staff)`: symbols without staff lines, thin horizontal parts
/// removed, then enlarged.
pub fn brace_dot_image(symbols: &GrayImage, staff: &GrayImage) -> GrayImage {
    let diff = GrayImage::from_fn(symbols.width(), symbols.height(), |x, y| {
        Luma([symbols.get_pixel(x, y)[0].saturating_sub(staff.get_pixel(x, y)[0])])
    });
    let eroded = cv::morph(&diff, &cv::ellipse_kernel(1, 5), 1, false);
    cv::morph(&eroded, &cv::ellipse_kernel(5, 35), 5, true)
}

/// The candidates: `create_rotated_bounding_boxes(img, skip_merging=True, max_size=(100, -1))`.
pub fn brace_dot_boxes(image: &GrayImage) -> Vec<SymbolBox> {
    boxes::rotated_boxes(
        image,
        true,
        Limits {
            min: None,
            max: Some((100., -1.)),
        },
    )
}

/// Rows of the filled contour, as `cv2.drawContours(..., FILLED)` inside its bounding box:
/// the 8-connected component with its holes.
fn filled_row_widths(contour: &[imageproc::point::Point<i32>]) -> Option<(i32, Vec<u32>)> {
    let (x0, x1) = (
        contour.iter().map(|p| p.x).min()?,
        contour.iter().map(|p| p.x).max()?,
    );
    let (y0, y1) = (
        contour.iter().map(|p| p.y).min()?,
        contour.iter().map(|p| p.y).max()?,
    );
    let (w, h) = ((x1 - x0 + 1) as usize, (y1 - y0 + 1) as usize);
    // Polygon fill (closed): even-odd crossing per pixel centre plus the polygon edges.
    let mut mask = vec![false; w * h];
    let n = contour.len();
    for i in 0..n {
        let (a, b) = (contour[i], contour[(i + 1) % n]);
        // edges of a CHAIN_APPROX_SIMPLE contour are horizontal, vertical or diagonal
        let steps = (b.x - a.x).abs().max((b.y - a.y).abs()).max(1);
        for k in 0..=steps {
            let x = a.x + (b.x - a.x) * k / steps;
            let y = a.y + (b.y - a.y) * k / steps;
            mask[(y - y0) as usize * w + (x - x0) as usize] = true;
        }
    }
    for row in 0..h {
        let py = (y0 + row as i32) as f64;
        for col in 0..w {
            if mask[row * w + col] {
                continue;
            }
            let px = (x0 + col as i32) as f64;
            let mut inside = false;
            for i in 0..n {
                let (a, b) = (contour[i], contour[(i + 1) % n]);
                let (ay, by) = (a.y as f64, b.y as f64);
                if (ay > py) != (by > py) {
                    let x = a.x as f64 + (py - ay) * (b.x - a.x) as f64 / (by - ay);
                    if px < x {
                        inside = !inside;
                    }
                }
            }
            mask[row * w + col] = inside;
        }
    }
    Some((
        y0,
        (0..h)
            .map(|r| mask[r * w..(r + 1) * w].iter().filter(|v| **v).count() as u32)
            .collect(),
    ))
}

/// `_trim_symbol_to_core_span`: keeps the rows at least half as wide as the widest row.
fn trim_to_core(symbol: &SymbolBox) -> SymbolBox {
    let Some((y0, widths)) = filled_row_widths(&symbol.contour) else {
        return symbol.clone();
    };
    let max = *widths.iter().max().unwrap_or(&0);
    if max == 0 {
        return symbol.clone();
    }
    let core: Vec<usize> = (0..widths.len())
        .filter(|&r| widths[r] as f64 >= max as f64 * 0.5)
        .collect();
    let (Some(&first), Some(&last)) = (core.first(), core.last()) else {
        return symbol.clone();
    };
    let (min_y, max_y) = (y0 + first as i32, y0 + last as i32 + 1);
    SymbolBox::rectangle_raw(
        BoxRect {
            cy: (min_y + max_y) as f64 / 2.,
            height: (max_y - min_y) as f64,
            ..symbol.rect
        },
        symbol.contour.clone(),
    )
}

/// `_filter_for_tall_elements`.
fn tall_elements(candidates: Vec<SymbolBox>, staffs: &[Staff]) -> Vec<SymbolBox> {
    let rough = staffs[0].average_unit_size;
    candidates
        .into_iter()
        .filter(|s| s.rect.height > 2. * rough && s.rect.width < 3. * rough && s.rect.width >= 5.)
        .filter(|s| {
            let mut closest = &staffs[0];
            for staff in &staffs[1..] {
                if staff.y_distance_to(s.center()) < closest.y_distance_to(s.center()) {
                    closest = staff;
                }
            }
            s.rect.height > 4. * closest.average_unit_size
        })
        .collect()
}

/// `StaffPoint.to_bounding_box()`: a vertical segment through the lines.
fn point_box(x: f64, top: f64, bottom: f64) -> SymbolBox {
    let (x, y1, y2) = (x as i64 as f64, top as i64 as f64, bottom as i64 as f64);
    SymbolBox::rectangle_raw(
        BoxRect {
            cx: x,
            cy: (y1 + y2) / 2.,
            width: 0.,
            height: y2 - y1,
            angle: 0.,
        },
        Vec::new(),
    )
}

/// `_get_connections_between_staffs` (homr adds no bar lines or clefs to staffs, so only the
/// connections at the lines can occur).
fn connections(staff1: &Staff, staff2: &Staff, brace_dot: &[SymbolBox]) -> Vec<SymbolBox> {
    let tolerance = np::round(staff1.average_unit_size * 2.) as f64;
    brace_dot
        .iter()
        .filter(|symbol| {
            let thicker = symbol.thicker(tolerance);
            let (Some(p1), Some(p2)) =
                (staff1.get_at(symbol.rect.cx), staff2.get_at(symbol.rect.cx))
            else {
                return false;
            };
            thicker.is_overlapping(&point_box(p1.x, p1.y[0], p1.y[p1.y.len() - 1]))
                && thicker.is_overlapping(&point_box(p2.x, p2.y[0], p2.y[p2.y.len() - 1]))
        })
        .cloned()
        .collect()
}

/// homr's `MultiStaff`: the staffs of a system, top to bottom.
#[derive(Clone, Debug)]
pub struct System {
    pub staffs: Vec<Staff>,
    pub connections: Vec<SymbolBox>,
}

impl System {
    pub fn new(mut staffs: Vec<Staff>, connections: Vec<SymbolBox>) -> Self {
        staffs.sort_by(|a, b| a.min_y.total_cmp(&b.min_y));
        Self {
            staffs,
            connections,
        }
    }

    fn merge(&self, other: &System) -> System {
        let mut staffs: Vec<Staff> = Vec::new();
        for s in self.staffs.iter().chain(&other.staffs) {
            if !staffs.iter().any(|x| x.id == s.id) {
                staffs.push(s.clone());
            }
        }
        let mut connections: Vec<SymbolBox> = Vec::new();
        for c in self.connections.iter().chain(&other.connections) {
            if !connections.iter().any(|x| x.rect == c.rect) {
                connections.push(c.clone());
            }
        }
        System::new(staffs, connections)
    }

    pub fn layout(&self) -> Vec<bool> {
        self.staffs.iter().map(|s| s.is_grandstaff).collect()
    }

    fn score_pair(
        symbol: &SymbolBox,
        upper: &Staff,
        lower: &Staff,
        above: Option<&Staff>,
        below: Option<&Staff>,
    ) -> f64 {
        let unit = (upper.average_unit_size + lower.average_unit_size) / 2.;
        let x_threshold = 5. * unit;
        let y_threshold = 0.5 * symbol.rect.height;
        let symbol_min_y = symbol.rect.cy - symbol.rect.height / 2.;
        let symbol_max_y = symbol.rect.cy + symbol.rect.height / 2.;
        if let Some(above) = above
            && symbol_min_y < (above.max_y + upper.min_y) / 2.
        {
            return 0.;
        }
        if let Some(below) = below
            && symbol_max_y > (lower.max_y + below.min_y) / 2.
        {
            return 0.;
        }
        let x = symbol.rect.cx;
        let x_distance = (upper.min_x - x).abs().min((lower.min_x - x).abs());
        let y_overlap = symbol_max_y.min(lower.max_y) - symbol_min_y.max(upper.min_y);
        if !(x_distance < x_threshold && y_overlap > y_threshold && y_overlap > x_distance) {
            return 0.;
        }
        let union = symbol_max_y.max(lower.max_y) - symbol_min_y.min(upper.min_y);
        let iou = if union > 0. { y_overlap / union } else { 0. };
        iou - x_distance / x_threshold
    }

    /// `create_grandstaffs(brace_dot)`.
    fn create_grandstaffs(&self, brace_dot: &[SymbolBox]) -> System {
        if self.staffs.len() < 2 {
            return self.clone();
        }
        let n = self.staffs.len();
        let mut scores: Vec<(usize, f64)> = Vec::new();
        for i in 0..n - 1 {
            let above = if i > 0 {
                Some(&self.staffs[i - 1])
            } else {
                None
            };
            let below = self.staffs.get(i + 2);
            let best = brace_dot
                .iter()
                .map(|s| Self::score_pair(s, &self.staffs[i], &self.staffs[i + 1], above, below))
                .fold(f64::NEG_INFINITY, |a, b| if b > a { b } else { a });
            if best > 0. {
                scores.push((i, best));
            }
        }
        scores.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut used: HashSet<usize> = HashSet::new();
        let mut pairs = Vec::new();
        for (i, _) in scores {
            if used.contains(&i) || used.contains(&(i + 1)) {
                continue;
            }
            pairs.push(i);
            used.insert(i);
            used.insert(i + 1);
        }
        if pairs.is_empty() {
            return self.clone();
        }
        let mut merged = Vec::new();
        let mut i = 0;
        while i < n {
            if used.contains(&i) {
                merged.push(self.staffs[i].merge(&self.staffs[i + 1]));
                i += 2;
            } else {
                merged.push(self.staffs[i].clone());
                i += 1;
            }
        }
        System::new(merged, self.connections.clone())
    }
}

/// `find_braces_brackets_and_grand_staff_lines(staffs, brace_dot)`.
pub fn find_systems(staffs: &[Staff], brace_dot: &[SymbolBox]) -> Vec<System> {
    if staffs.is_empty() {
        return Vec::new();
    }
    let trimmed: Vec<SymbolBox> = brace_dot.iter().map(trim_to_core).collect();
    let brace_dot = tall_elements(trimmed, staffs);
    let mut result: Vec<System> = Vec::new();
    for (i, staff) in staffs.iter().enumerate() {
        let mut neighbours = Vec::new();
        if i > 0 {
            neighbours.push(&staffs[i - 1]);
        }
        if i + 1 < staffs.len() {
            neighbours.push(&staffs[i + 1]);
        }
        let mut connected = false;
        for neighbour in neighbours {
            let found = connections(staff, neighbour, &brace_dot);
            if !found.is_empty() {
                result.push(System::new(vec![staff.clone(), neighbour.clone()], found));
                connected = true;
            }
        }
        if !connected {
            result.push(System::new(vec![staff.clone()], Vec::new()));
        }
    }
    // _merge_multi_staff_if_they_share_a_staff
    let mut merged: Vec<System> = Vec::new();
    for system in result {
        let shared = merged.iter().position(|e| {
            e.staffs
                .iter()
                .any(|s| system.staffs.iter().any(|t| t.id == s.id))
        });
        match shared {
            Some(k) => {
                let existing = merged.remove(k);
                merged.push(existing.merge(&system));
            }
            None => merged.push(system),
        }
    }
    merged
        .iter()
        .map(|s| s.create_grandstaffs(&brace_dot))
        .collect()
}

// ---- system_repair.py ----

fn flatten(systems: &[System]) -> Vec<&Staff> {
    systems.iter().flat_map(|s| &s.staffs).collect()
}

fn is_uniform(systems: &[System]) -> bool {
    let mut layouts: Vec<Vec<bool>> = systems.iter().map(System::layout).collect();
    layouts.sort();
    layouts.dedup();
    layouts.len() == 1
}

/// A `collections.Counter` keeping insertion order (for `most_common` ties).
#[derive(Default, Clone)]
struct Counter(Vec<(Vec<bool>, usize)>);

impl Counter {
    fn add(&mut self, key: Vec<bool>) {
        match self.0.iter_mut().find(|e| e.0 == key) {
            Some(e) => e.1 += 1,
            None => self.0.push((key, 1)),
        }
    }
    fn get(&self, key: &[bool]) -> usize {
        self.0.iter().find(|e| e.0 == key).map_or(0, |e| e.1)
    }
    /// `_most_common`: None if empty or the two most common are equally common.
    fn most_common(&self) -> Option<Vec<bool>> {
        let mut sorted = self.0.clone();
        sorted.sort_by_key(|e| std::cmp::Reverse(e.1)); // stable, like Counter.most_common
        match sorted.as_slice() {
            [] => None,
            [(layout, _)] => Some(layout.clone()),
            [(layout, count), (_, other), ..] => (other != count).then(|| layout.clone()),
        }
    }
}

fn vertical_gap(upper: &Staff, lower: &Staff) -> Option<f64> {
    let mut points: Vec<(i64, &crate::staff::StaffPoint)> = Vec::new();
    for p in &upper.grid {
        let key = np::round(p.x);
        match points.iter_mut().find(|e| e.0 == key) {
            Some(e) => e.1 = p,
            None => points.push((key, p)),
        }
    }
    let gaps: Vec<f64> = lower
        .grid
        .iter()
        .filter_map(|p| {
            let key = np::round(p.x);
            points
                .iter()
                .find(|e| e.0 == key)
                .map(|e| p.y[0] - e.1.y[e.1.y.len() - 1])
        })
        .collect();
    (!gaps.is_empty()).then(|| np::median(&gaps))
}

fn possible_grandstaffs(
    systems: &[System],
    strict: bool,
    guess_lone: bool,
) -> HashSet<(usize, usize)> {
    let flat = flatten(systems);
    let system_of = |id: usize| {
        systems
            .iter()
            .position(|s| s.staffs.iter().any(|t| t.id == id))
            .unwrap()
    };
    let gaps_in_grand: Vec<f64> = flat
        .iter()
        .filter(|s| s.is_grandstaff)
        .flat_map(|s| &s.grid)
        .filter(|p| p.y.len() == 2 * LINES)
        .map(|p| (p.y[LINES] - p.y[LINES - 1]) * (LINES - 1) as f64 / (p.y[LINES - 1] - p.y[0]))
        .collect();
    let max_gap = if gaps_in_grand.is_empty() {
        f64::INFINITY
    } else {
        1.5 * np::median(&gaps_in_grand)
    };
    let pairs: Vec<(&Staff, &Staff)> = flat.windows(2).map(|w| (w[0], w[1])).collect();
    let measured: Vec<Option<f64>> = pairs.iter().map(|(u, l)| vertical_gap(u, l)).collect();
    let gaps: Vec<f64> = measured
        .iter()
        .zip(&pairs)
        .map(|(g, (u, l))| g.unwrap_or(l.min_y - u.max_y))
        .collect();
    let mut result = HashSet::new();
    for (i, (upper, lower)) in pairs.iter().enumerate() {
        let unit = upper.average_unit_size.min(lower.average_unit_size);
        let Some(gap) = measured[i] else { continue };
        if upper.is_grandstaff || lower.is_grandstaff || gap > max_gap * unit {
            continue;
        }
        let neighbours: Vec<f64> = [i as i64 - 1, i as i64 + 1]
            .iter()
            .filter(|&&j| {
                j >= 0
                    && (j as usize) < gaps.len()
                    && !flat[j as usize].is_grandstaff
                    && !flat[j as usize + 1].is_grandstaff
            })
            .map(|&j| gaps[j as usize])
            .collect();
        let connected = system_of(upper.id) == system_of(lower.id);
        let lone = [upper, lower]
            .iter()
            .all(|s| systems[system_of(s.id)].staffs.len() == 1);
        let guess = !strict && (guess_lone || !lone);
        if guess || connected || neighbours.iter().all(|n| gap < 0.8 * n) {
            result.insert((upper.id, lower.id));
        }
    }
    result
}

fn fit_to_layout(
    staffs: &[&Staff],
    layout: &[bool],
    grand: &HashSet<(usize, usize)>,
) -> Option<Vec<Staff>> {
    let mut result = Vec::new();
    let mut i = 0;
    for &is_grand in layout {
        if i < staffs.len() && staffs[i].is_grandstaff == is_grand {
            result.push(staffs[i].clone());
            i += 1;
        } else if is_grand
            && i + 1 < staffs.len()
            && !staffs[i].is_grandstaff
            && !staffs[i + 1].is_grandstaff
            && grand.contains(&(staffs[i].id, staffs[i + 1].id))
        {
            result.push(staffs[i].merge(staffs[i + 1]));
            i += 2;
        } else {
            return None;
        }
    }
    (i == staffs.len()).then_some(result)
}

fn fit_neighbours(
    systems: &[System],
    start: usize,
    layout: &[bool],
    grand: &HashSet<(usize, usize)>,
) -> Option<(Vec<Staff>, usize)> {
    for end in start + 1..=systems.len() {
        let group = flatten(&systems[start..end]);
        if group.len() > 2 * layout.len() {
            return None;
        }
        if !layout.iter().any(|&g| g) && group.len() == end - start && end - start > 1 {
            continue;
        }
        if let Some(fitted) = fit_to_layout(&group, layout, grand) {
            return Some((fitted, end));
        }
    }
    None
}

fn repair_towards(
    systems: &[System],
    layout: &[bool],
    strict: bool,
    guess_lone: bool,
) -> Vec<System> {
    let grand = possible_grandstaffs(systems, strict, guess_lone);
    let mut result = Vec::new();
    let mut i = 0;
    while i < systems.len() {
        let current = systems[i].layout();
        if current == layout {
            result.push(systems[i].clone());
            i += 1;
            continue;
        }
        let row = &systems[i].staffs;
        let repeats = row.len() / layout.len();
        if repeats > 1 && current == layout.repeat(repeats) {
            for chunk in row.chunks(layout.len()) {
                result.push(System::new(chunk.to_vec(), Vec::new()));
            }
            i += 1;
            continue;
        }
        match fit_neighbours(systems, i, layout, &grand) {
            None => {
                result.push(systems[i].clone());
                i += 1;
            }
            Some((fitted, end)) => {
                result.push(System::new(fitted, Vec::new()));
                i = end;
            }
        }
    }
    result
}

fn repair_score(systems: &[System], layout: &[bool]) -> f64 {
    let source_of = |id: usize| systems.iter().find(|s| s.staffs.iter().any(|t| t.id == id));
    let mut score = 0.;
    for row in repair_towards(systems, layout, true, true) {
        if row.layout() != layout {
            continue;
        }
        let ids: HashSet<usize> = row.staffs.iter().map(|s| s.id).collect();
        let contradicts = row.staffs.iter().any(|s| match source_of(s.id) {
            None => true,
            Some(source) => !source.staffs.iter().all(|t| ids.contains(&t.id)),
        });
        let grand = layout.iter().filter(|&&g| g).count();
        score += (row.staffs.len() + grand) as f64 * if contradicts { 0.5 } else { 1. };
    }
    score
}

fn mixed_layouts(systems: &[System]) -> Counter {
    let mut mixed = Counter::default();
    for row in systems {
        let layout = row.layout();
        if layout.iter().any(|&g| g) && layout.iter().any(|&g| !g) {
            mixed.add(layout);
        }
    }
    for w in systems.windows(2) {
        let pair: Vec<bool> = w[0].layout().into_iter().chain(w[1].layout()).collect();
        if pair == [false, true] || pair == [true, false] {
            mixed.add(pair);
        }
    }
    mixed
}

fn common_layout(systems: &[System]) -> Option<Vec<bool>> {
    let mixed = mixed_layouts(systems);
    if let Some(layout) = mixed.most_common()
        && mixed.get(&layout) > 1
    {
        return Some(layout);
    }
    let mut counts = Counter::default();
    for row in systems {
        counts.add(row.layout());
    }
    let mut all: Vec<Vec<bool>> = counts
        .0
        .iter()
        .chain(&mixed.0)
        .map(|e| e.0.clone())
        .collect();
    all.sort();
    all.dedup();
    let candidates: Vec<Vec<bool>> = all
        .into_iter()
        .filter(|l| !(l.len() > 1 && l.iter().all(|&g| g) && counts.get(l) < 2))
        .collect();
    let mut best: Option<(f64, usize, Vec<bool>)> = None;
    for layout in candidates {
        let key = (repair_score(systems, &layout), counts.get(&layout));
        if best
            .as_ref()
            .is_none_or(|b| key.0 > b.0 || (key.0 == b.0 && key.1 > b.1))
        {
            best = Some((key.0, key.1, layout));
        }
    }
    best.map(|b| b.2)
}

fn drop_single_staff_at_end(systems: Vec<System>, layout: &[bool]) -> Vec<System> {
    let single: Vec<usize> = (0..systems.len())
        .filter(|&i| systems[i].layout() == [false])
        .collect();
    let only_grand = !layout.contains(&false);
    if !only_grand || single != [systems.len() - 1] || systems.len() < 3 {
        return systems;
    }
    let mut systems = systems;
    systems.pop();
    systems
}

fn periodic_core(flat: &[&Staff]) -> Option<(usize, usize, usize)> {
    let layout: Vec<bool> = flat.iter().map(|s| s.is_grandstaff).collect();
    let n = layout.len();
    let mut best: Option<(usize, usize, usize, usize)> = None;
    for period in 1..=n / 2 {
        for front in 0..=period {
            for back in 0..=period {
                if front + back > n {
                    continue;
                }
                let core = &layout[front..n - back];
                if core.len() < 2 * period || !core.len().is_multiple_of(period) {
                    continue;
                }
                if !core.chunks(period).all(|row| row == &core[..period]) {
                    continue;
                }
                let candidate = (front + back, period, front, back);
                if best.is_none_or(|b| (candidate.0, candidate.1) < (b.0, b.1)) {
                    best = Some(candidate);
                }
            }
        }
    }
    best.map(|b| (b.1, b.2, b.3))
}

fn regroup_by_pattern(systems: &[System]) -> Option<Vec<System>> {
    let flat = flatten(systems);
    let (period, front, back) = periodic_core(&flat)?;
    let end = flat.len() - back;
    let pattern = &flat[front..front + period];
    let mixes = pattern.iter().any(|s| s.is_grandstaff) && pattern.iter().any(|s| !s.is_grandstaff);
    let trimmed = front > 0 || back > 0;
    let nothing_grouped = systems.iter().all(|s| s.staffs.len() == 1);
    if !mixes || (trimmed && !nothing_grouped) {
        return None;
    }
    let mut result: Vec<System> = flat[..front]
        .iter()
        .map(|s| System::new(vec![(*s).clone()], Vec::new()))
        .collect();
    let mut i = front;
    while i < end {
        result.push(System::new(
            flat[i..i + period].iter().map(|s| (*s).clone()).collect(),
            Vec::new(),
        ));
        i += period;
    }
    result.extend(
        flat[end..]
            .iter()
            .map(|s| System::new(vec![(*s).clone()], Vec::new())),
    );
    Some(result)
}

fn convert_to_layout(row: &System, layout: &[bool]) -> Option<System> {
    if row.layout() == layout {
        return Some(row.clone());
    }
    let mut singles: Vec<Staff> = Vec::new();
    for staff in &row.staffs {
        if staff.is_grandstaff {
            let (upper, lower) = staff.split()?;
            singles.push(upper);
            singles.push(lower);
        } else {
            singles.push(staff.clone());
        }
    }
    let mut remaining = singles.into_iter();
    let mut staffs = Vec::new();
    for &is_grand in layout {
        let mut staff = remaining.next()?;
        if is_grand {
            let lower = remaining.next()?;
            vertical_gap(&staff, &lower)?;
            staff = staff.merge(&lower);
        }
        staffs.push(staff);
    }
    Some(System::new(staffs, row.connections.clone()))
}

fn unify_grand_staffs(systems: Vec<System>) -> Vec<System> {
    let mut per_system: Vec<usize> = systems
        .iter()
        .map(|r| {
            r.staffs
                .iter()
                .map(|s| if s.is_grandstaff { 2 } else { 1 })
                .sum()
        })
        .collect();
    per_system.sort();
    per_system.dedup();
    if per_system.len() != 1 {
        return systems;
    }
    let mut counts = Counter::default();
    for row in &systems {
        counts.add(row.layout());
    }
    let Some(layout) = counts.most_common() else {
        return systems;
    };
    let mut result = Vec::new();
    for row in &systems {
        match convert_to_layout(row, &layout) {
            Some(converted) => result.push(converted),
            None => return systems,
        }
    }
    result
}

/// `repair_systems`: repairs the grouping of staffs into systems towards the common layout.
pub fn repair_systems(systems: Vec<System>) -> Vec<System> {
    if systems.is_empty() {
        return systems;
    }
    let systems = unify_grand_staffs(systems);
    if is_uniform(&systems) && systems[0].staffs.len() > 1 {
        return systems;
    }
    let layout = common_layout(&systems);
    let repaired = match &layout {
        None => systems.clone(),
        Some(layout) => {
            let mixed = mixed_layouts(&systems);
            let guess_lone = mixed.most_common().as_ref() == Some(layout) && mixed.get(layout) > 1;
            repair_towards(&systems, layout, false, guess_lone)
        }
    };
    if !is_uniform(&repaired)
        && let Some(regrouped) = regroup_by_pattern(&systems)
    {
        return regrouped;
    }
    match layout {
        None => repaired,
        Some(layout) => drop_single_staff_at_end(repaired, &layout),
    }
}
