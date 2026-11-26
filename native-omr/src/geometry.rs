//! OpenCV geometry that homr's symbol detection depends on, reproduced closely enough that the
//! same boxes come out: contours in OpenCV's order and simplification, `minAreaRect` with
//! OpenCV's angle convention, `fitEllipse` and `boxPoints`.

use image::GrayImage;
use imageproc::point::Point;

/// An OpenCV `RotatedRect`: centre, size (width, height) and angle in degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RotatedRect {
    pub cx: f32,
    pub cy: f32,
    pub width: f32,
    pub height: f32,
    pub angle: f32,
}

pub struct Contour {
    pub points: Vec<Point<i32>>,
    /// Index of the enclosing contour in the returned list.
    pub parent: Option<usize>,
}

/// `cv2.findContours(img, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)`: contours in OpenCV's order
/// (depth first; siblings latest-found first) with straight runs reduced to their end points.
pub fn find_contours_tree(mask: &GrayImage) -> Vec<Contour> {
    let found = imageproc::contours::find_contours::<i32>(mask);
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); found.len()];
    let mut roots = Vec::new();
    for (i, contour) in found.iter().enumerate() {
        match contour.parent {
            Some(parent) => children[parent].push(i),
            None => roots.push(i),
        }
    }
    let mut order = Vec::with_capacity(found.len());
    let mut new_index = vec![usize::MAX; found.len()];
    let mut stack: Vec<usize> = roots.clone(); // reversed when popped: latest found first
    while let Some(node) = stack.pop() {
        new_index[node] = order.len();
        order.push(node);
        // Push children so that the latest found child is visited first.
        stack.extend(children[node].iter().copied());
    }
    order
        .iter()
        .map(|&i| Contour {
            points: simplify_chain(&found[i].points),
            parent: found[i].parent.map(|p| new_index[p]),
        })
        .collect()
}

/// `CHAIN_APPROX_SIMPLE`: keeps the points where the direction of the chain changes.
pub fn simplify_chain(points: &[Point<i32>]) -> Vec<Point<i32>> {
    let n = points.len();
    if n <= 2 {
        return points.to_vec();
    }
    let direction = |a: Point<i32>, b: Point<i32>| ((b.x - a.x).signum(), (b.y - a.y).signum());
    (0..n)
        .filter(|&i| {
            let previous = points[(i + n - 1) % n];
            let next = points[(i + 1) % n];
            direction(previous, points[i]) != direction(points[i], next)
        })
        .map(|i| points[i])
        .collect()
}

/// OpenCV's random number generator (`cv::RNG`, multiply with carry). OpenCV perturbs degenerate
/// point sets in `fitEllipse` with it, so the state has to advance exactly as in homr's process.
#[derive(Clone, Debug)]
pub struct Rng {
    state: u64,
}

impl Default for Rng {
    /// The state of `cv::theRNG()` in a fresh thread.
    fn default() -> Self {
        Self { state: 0xffff_ffff }
    }
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 0xffff_ffff } else { seed },
        }
    }

    fn next(&mut self) -> u32 {
        self.state = (self.state as u32 as u64)
            .wrapping_mul(4_164_903_690)
            .wrapping_add(self.state >> 32);
        self.state as u32
    }

    fn uniform(&mut self, a: f32, b: f32) -> f32 {
        let value = self.next() as f32 * (1.0 / 4_294_967_296.0);
        value * (b - a) + a
    }

    /// `getOfs(eps)`: GCC evaluates the two constructor arguments right to left.
    fn offset(&mut self, eps: f32) -> (f32, f32) {
        let y = self.uniform(-eps, eps);
        let x = self.uniform(-eps, eps);
        (x, y)
    }
}

fn sign(v: i64) -> i32 {
    (v > 0) as i32 - (v < 0) as i32
}

/// OpenCV's `Sklansky_` scan over the x-sorted points between `start` and `end`.
fn sklansky(
    a: &[(i32, i32)],
    start: usize,
    end: usize,
    stack: &mut Vec<usize>,
    nsign: i32,
    sign2: i32,
) {
    stack.clear();
    if start == end || a[start] == a[end] {
        stack.push(start);
        return;
    }
    let incr: isize = if end > start { 1 } else { -1 };
    let (mut pprev, mut pcur) = (start as isize, start as isize + incr);
    let mut pnext = pcur + incr;
    stack.extend([pprev as usize, pcur as usize, pnext as usize]);
    // `stack` may hold one index past the end (like OpenCV's buffer); it is dropped on return.
    let after_end = end as isize + incr;
    let at = |i: isize| a[i as usize];
    while pnext != after_end {
        let (cury, nexty) = (at(pcur).1 as i64, at(pnext).1 as i64);
        let by = nexty - cury;
        if sign(by) != nsign {
            let ax = (at(pcur).0 - at(pprev).0) as i64;
            let bx = (at(pnext).0 - at(pcur).0) as i64;
            let ay = cury - at(pprev).1 as i64;
            let convexity = ay * bx - ax * by;
            if sign(convexity) == sign2 && (ax != 0 || ay != 0) {
                pprev = pcur;
                pcur = pnext;
                pnext += incr;
                stack.push(pnext as usize);
            } else if pprev == start as isize {
                pcur = pnext;
                stack[1] = pcur as usize;
                pnext += incr;
                stack[2] = pnext as usize;
            } else {
                let len = stack.len();
                stack[len - 2] = pnext as usize;
                pcur = pprev;
                pprev = stack[len - 4] as isize;
                stack.pop();
            }
        } else {
            pnext += incr;
            *stack.last_mut().unwrap() = pnext as usize;
        }
    }
    stack.pop();
}

/// `cv2.convexHull(points, clockwise)` for integer points, including OpenCV's choice of the
/// first hull point (which `minAreaRect` depends on when rectangles tie).
pub fn convex_hull(points: &[(i32, i32)], clockwise: bool) -> Vec<(i32, i32)> {
    let total = points.len();
    if total == 0 {
        return Vec::new();
    }
    let mut order: Vec<usize> = (0..total).collect();
    order.sort_by_key(|&i| points[i]);
    let a: Vec<(i32, i32)> = order.iter().map(|&i| points[i]).collect();
    let (mut miny, mut maxy) = (0, 0);
    for i in 1..total {
        let y = a[i].1;
        if a[miny].1 > y {
            miny = i;
        }
        if a[maxy].1 < y {
            maxy = i;
        }
    }
    if a[0] == a[total - 1] {
        return vec![a[0]];
    }
    let mut hull: Vec<usize> = Vec::new();
    let (mut tl, mut tr) = (Vec::new(), Vec::new());
    sklansky(&a, 0, maxy, &mut tl, -1, 1);
    sklansky(&a, total - 1, maxy, &mut tr, -1, -1);
    if !clockwise {
        std::mem::swap(&mut tl, &mut tr);
    }
    hull.extend(&tl[..tl.len() - 1]);
    hull.extend(tr[1..].iter().rev());
    let stop = if tr.len() > 2 {
        Some(tr[1])
    } else if tl.len() > 2 {
        Some(tl[tl.len() - 2])
    } else {
        None
    };
    let (mut bl, mut br) = (Vec::new(), Vec::new());
    sklansky(&a, 0, miny, &mut bl, 1, -1);
    sklansky(&a, total - 1, miny, &mut br, 1, 1);
    if clockwise {
        std::mem::swap(&mut bl, &mut br);
    }
    let (mut bl_count, mut br_count) = (bl.len(), br.len());
    if let Some(stop) = stop {
        let check = if bl_count > 2 {
            Some(bl[1])
        } else if bl_count + br_count > 2 {
            Some(br[2 - bl_count])
        } else {
            None
        };
        if check.is_some_and(|c| c == stop || a[c] == a[stop]) {
            // All points on one line: the lower part mirrors the upper part.
            bl_count = bl_count.min(2);
            br_count = br_count.min(2);
        }
    }
    hull.extend(&bl[..bl_count - 1]);
    hull.extend(br[1..br_count].iter().rev());
    let mut hull: Vec<usize> = hull.into_iter().map(|i| order[i]).collect();
    // OpenCV rotates the hull so that the input indices ascend or descend, where possible.
    let nout = hull.len();
    if nout >= 3 {
        let (mut min_idx, mut max_idx, mut lt) = (0, 0, 0);
        for i in 1..nout {
            let idx = hull[i];
            lt += (hull[i - 1] < idx) as usize;
            if lt > 1 && lt + 2 <= i {
                break;
            }
            if idx < hull[min_idx] {
                min_idx = i;
            }
            if idx > hull[max_idx] {
                max_idx = i;
            }
        }
        let mmdist = min_idx.abs_diff(max_idx);
        if (mmdist == 1 || mmdist == nout - 1) && (lt <= 1 || lt + 2 >= nout) {
            let ascending = (max_idx + 1) % nout == min_idx;
            let i0 = if ascending { min_idx } else { max_idx };
            if i0 > 0 {
                let mut rotated = Vec::with_capacity(nout);
                let mut j = i0;
                let mut complete = true;
                for i in 0..nout {
                    let current = hull[j];
                    rotated.push(current);
                    let next_j = if j + 1 < nout { j + 1 } else { 0 };
                    if i < nout - 1 && ascending != (current < hull[next_j]) {
                        complete = false;
                        break;
                    }
                    j = next_j;
                }
                if complete {
                    hull = rotated;
                }
            }
        }
    }
    hull.into_iter().map(|i| points[i]).collect()
}

/// OpenCV's rotating calipers in `CALIPERS_MINAREARECT` mode: corner and the two side vectors.
fn rotating_calipers(points: &[(f32, f32)]) -> [(f32, f32); 3] {
    let n = points.len();
    let mut vect = vec![(0f32, 0f32); n];
    let mut inv_length = vec![0f32; n];
    let (mut left, mut bottom, mut right, mut top) = (0, 0, 0, 0);
    let mut pt0 = points[0];
    let (mut left_x, mut right_x, mut top_y, mut bottom_y) = (pt0.0, pt0.0, pt0.1, pt0.1);
    for i in 0..n {
        if pt0.0 < left_x {
            left_x = pt0.0;
            left = i;
        }
        if pt0.0 > right_x {
            right_x = pt0.0;
            right = i;
        }
        if pt0.1 > top_y {
            top_y = pt0.1;
            top = i;
        }
        if pt0.1 < bottom_y {
            bottom_y = pt0.1;
            bottom = i;
        }
        let pt = points[if i + 1 < n { i + 1 } else { 0 }];
        let dx = pt.0 as f64 - pt0.0 as f64;
        let dy = pt.1 as f64 - pt0.1 as f64;
        vect[i] = (dx as f32, dy as f32);
        inv_length[i] = (1. / (dx * dx + dy * dy).sqrt()) as f32;
        pt0 = pt;
    }
    let mut seq = [bottom, right, top, left];
    let mut minarea = f32::MAX;
    let mut best = (0usize, 0f32, 0f32, 0f32, 0f32, 0usize);
    let is_right = |v1: (f32, f32), v2: (f32, f32)| v1.1 * v2.0 + -v1.0 * v2.1 < 0.;
    for _ in 0..n {
        let rot = [
            vect[seq[0]],
            (vect[seq[1]].1, -vect[seq[1]].0),
            (-vect[seq[2]].0, -vect[seq[2]].1),
            (-vect[seq[3]].1, vect[seq[3]].0),
        ];
        let mut main = 0;
        for i in 1..4 {
            if is_right(rot[i], rot[main]) {
                main = i;
            }
        }
        let p = seq[main];
        let lead = (vect[p].0 * inv_length[p], vect[p].1 * inv_length[p]);
        let (base_a, base_b) = match main {
            0 => (lead.0, lead.1),
            1 => (lead.1, -lead.0),
            2 => (-lead.0, -lead.1),
            _ => (-lead.1, lead.0),
        };
        seq[main] = if seq[main] + 1 == n { 0 } else { seq[main] + 1 };
        let dx = points[seq[1]].0 - points[seq[3]].0;
        let dy = points[seq[1]].1 - points[seq[3]].1;
        let width = dx * base_a + dy * base_b;
        let dx = points[seq[2]].0 - points[seq[0]].0;
        let dy = points[seq[2]].1 - points[seq[0]].1;
        let height = -dx * base_b + dy * base_a;
        let area = width * height;
        if area <= minarea {
            minarea = area;
            best = (seq[3], base_a, width, base_b, height, seq[0]);
        }
    }
    let (left_point, a1, width, b1, height, bottom_point) = best;
    let (a2, b2) = (-b1, a1);
    let c1 = a1 * points[left_point].0 + points[left_point].1 * b1;
    let c2 = a2 * points[bottom_point].0 + points[bottom_point].1 * b2;
    let idet = 1. / (a1 * b2 - a2 * b1);
    let px = (c1 * b2 - c2 * b1) * idet;
    let py = (a1 * c2 - a2 * c1) * idet;
    [
        (px, py),
        (a1 * width, b1 * width),
        (a2 * height, b2 * height),
    ]
}

/// `cv2.minAreaRect` (OpenCV 4.5+): the smallest enclosing rectangle, angle in [-90, 0).
pub fn min_area_rect(points: &[Point<i32>]) -> RotatedRect {
    let input: Vec<(i32, i32)> = points.iter().map(|p| (p.x, p.y)).collect();
    let hull: Vec<(f32, f32)> = convex_hull(&input, false)
        .into_iter()
        .map(|(x, y)| (x as f32, y as f32))
        .collect();
    let mut angle = -std::f64::consts::FRAC_PI_2;
    let mut rect = RotatedRect {
        cx: 0.,
        cy: 0.,
        width: 0.,
        height: 0.,
        angle: 0.,
    };
    match hull.len() {
        0 => {}
        1 => (rect.cx, rect.cy) = hull[0],
        2 => {
            rect.cx = (hull[0].0 + hull[1].0) * 0.5;
            rect.cy = (hull[0].1 + hull[1].1) * 0.5;
            let dx = hull[0].0 as f64 - hull[1].0 as f64;
            let dy = hull[0].1 as f64 - hull[1].1 as f64;
            rect.height = (dx * dx + dy * dy).sqrt() as f32;
            if dx == 0. {
                std::mem::swap(&mut rect.width, &mut rect.height);
            } else if dy < 0. {
                angle = dy.atan2(dx);
                std::mem::swap(&mut rect.width, &mut rect.height);
            } else if dy > 0. {
                angle = -dx.atan2(dy);
            }
        }
        _ => {
            let out = rotating_calipers(&hull);
            rect.cx = out[0].0 + (out[1].0 + out[2].0) * 0.5;
            rect.cy = out[0].1 + (out[1].1 + out[2].1) * 0.5;
            let length =
                |v: (f32, f32)| ((v.0 as f64).powi(2) + (v.1 as f64).powi(2)).sqrt() as f32;
            rect.width = length(out[2]);
            rect.height = length(out[1]);
            if out[1].0 == 0. && out[1].1 > 0. {
                std::mem::swap(&mut rect.width, &mut rect.height);
            } else {
                angle = -(out[1].0 as f64).atan2(out[1].1 as f64);
            }
        }
    }
    rect.angle = (angle * 180. / std::f64::consts::PI) as f32;
    rect
}

/// `cv2.boxPoints`: the four corners (bottom left, top left, top right, bottom right in
/// OpenCV's terms).
pub fn box_points(rect: &RotatedRect) -> [(f32, f32); 4] {
    let angle = (rect.angle as f64).to_radians();
    let b = angle.cos() as f32 * 0.5;
    let a = angle.sin() as f32 * 0.5;
    let p0 = (
        rect.cx - a * rect.height - b * rect.width,
        rect.cy + b * rect.height - a * rect.width,
    );
    let p1 = (
        rect.cx + a * rect.height - b * rect.width,
        rect.cy - b * rect.height - a * rect.width,
    );
    let p2 = (2. * rect.cx - p0.0, 2. * rect.cy - p0.1);
    let p3 = (2. * rect.cx - p1.0, 2. * rect.cy - p1.1);
    [p0, p1, p2, p3]
}

/// Singular value decomposition of a tall matrix by one-sided Jacobi rotations:
/// `a = u · diag(w) · vᵀ`, singular values in descending order.
fn svd(a: &[Vec<f64>]) -> (Vec<Vec<f64>>, Vec<f64>, Vec<Vec<f64>>) {
    let m = a.len();
    let n = a[0].len();
    // Columns of `u` start as the columns of `a`; `v` accumulates the rotations.
    let mut u: Vec<Vec<f64>> = (0..n).map(|j| (0..m).map(|i| a[i][j]).collect()).collect();
    let mut v: Vec<Vec<f64>> = (0..n)
        .map(|j| (0..n).map(|i| (i == j) as u8 as f64).collect())
        .collect();
    for _ in 0..60 {
        let mut rotated = false;
        for p in 0..n {
            for q in p + 1..n {
                let alpha: f64 = u[p].iter().map(|x| x * x).sum();
                let beta: f64 = u[q].iter().map(|x| x * x).sum();
                let gamma: f64 = u[p].iter().zip(&u[q]).map(|(x, y)| x * y).sum();
                if gamma == 0. || gamma.abs() <= f64::EPSILON * (alpha * beta).sqrt() {
                    continue;
                }
                rotated = true;
                let zeta = (beta - alpha) / (2. * gamma);
                let t = zeta.signum() / (zeta.abs() + (1. + zeta * zeta).sqrt());
                let t = if zeta == 0. { 1. } else { t };
                let c = 1. / (1. + t * t).sqrt();
                let s = c * t;
                for col in [&mut u, &mut v] {
                    let (lo, hi) = col.split_at_mut(q);
                    for (x, y) in lo[p].iter_mut().zip(hi[0].iter_mut()) {
                        let (xp, yq) = (*x, *y);
                        *x = c * xp - s * yq;
                        *y = s * xp + c * yq;
                    }
                }
            }
        }
        if !rotated {
            break;
        }
    }
    let mut w: Vec<f64> = u
        .iter()
        .map(|col| col.iter().map(|x| x * x).sum::<f64>().sqrt())
        .collect();
    for (col, &wi) in u.iter_mut().zip(&w) {
        if wi > 0. {
            col.iter_mut().for_each(|x| *x /= wi);
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&i, &j| w[j].total_cmp(&w[i]));
    let u = order.iter().map(|&i| u[i].clone()).collect();
    let v = order.iter().map(|&i| v[i].clone()).collect();
    w = order.iter().map(|&i| w[i]).collect();
    (u, w, v)
}

/// `cv::solve(a, b, DECOMP_SVD)`: least squares with OpenCV's pseudo-inverse threshold
/// (singular values up to `2·ε·Σw` are dropped), the minimum norm solution when singular.
fn solve_svd(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let (u, w, v) = svd(a);
    let threshold = w.iter().sum::<f64>() * f64::EPSILON * 2.;
    let mut x = vec![0.; a[0].len()];
    for i in 0..w.len() {
        if w[i].abs() <= threshold {
            continue;
        }
        let s = u[i].iter().zip(b).map(|(ui, bi)| ui * bi).sum::<f64>() / w[i];
        for (xj, vj) in x.iter_mut().zip(&v[i]) {
            *xj += s * vj;
        }
    }
    x
}

/// `cv2.fitEllipse`: OpenCV's direct fit for exactly five points, its general conic fit
/// otherwise. Needs at least five points; `rng` is OpenCV's `theRNG()`.
pub fn fit_ellipse(points: &[Point<i32>], rng: &mut Rng) -> Option<RotatedRect> {
    match points.len() {
        0..=4 => None,
        5 => Some(fit_ellipse_direct(points, rng)),
        _ => Some(fit_ellipse_no_direct(points, rng)),
    }
}

fn fit_ellipse_no_direct(points: &[Point<i32>], rng: &mut Rng) -> RotatedRect {
    let n = points.len();
    let mut pts: Vec<(f32, f32)> = points.iter().map(|p| (p.x as f32, p.y as f32)).collect();
    let mut c = (0f32, 0f32);
    for p in &pts {
        c.0 += p.0;
        c.1 += p.1;
    }
    c.0 /= n as f32;
    c.1 /= n as f32;
    let s: f64 = pts
        .iter()
        .map(|p| (p.0 - c.0).abs() as f64 + (p.1 - c.1).abs() as f64)
        .sum();
    let scale = 100.
        / if s > f32::EPSILON as f64 {
            s
        } else {
            f32::EPSILON as f64
        };
    let centred = |p: (f32, f32)| ((p.0 - c.0) as f64 * scale, (p.1 - c.1) as f64 * scale);
    let design = |pts: &[(f32, f32)]| -> Vec<Vec<f64>> {
        pts.iter()
            .map(|&p| {
                let (px, py) = centred(p);
                vec![-px * px, -py * py, -px * py, px, py]
            })
            .collect()
    };
    let mut rows = design(&pts);
    let (_, w, _) = svd(&rows);
    if w[0] * f32::EPSILON as f64 > w[4] {
        // Degenerate (e.g. collinear) points: OpenCV shifts them randomly by a tiny amount.
        let eps = (s / (n * 2) as f64 * 1e-3) as f32;
        for p in pts.iter_mut() {
            let (ox, oy) = rng.offset(eps);
            *p = (p.0 + ox, p.1 + oy);
        }
        rows = design(&pts);
    }
    let gfp = solve_svd(&rows, &vec![10000.; n]);
    // Centre from the derivatives of the general form.
    let rp = solve_svd(
        &[vec![2. * gfp[0], gfp[2]], vec![gfp[2], 2. * gfp[1]]],
        &[gfp[3], gfp[4]],
    );
    let refit: Vec<Vec<f64>> = pts
        .iter()
        .map(|&p| {
            let (px, py) = centred(p);
            let (px, py) = (px - rp[0], py - rp[1]);
            vec![px * px, py * py, px * py]
        })
        .collect();
    let g = solve_svd(&refit, &vec![1.; n]);
    let angle = -0.5 * g[2].atan2(g[1] - g[0]);
    let t = if g[2].abs() > 1e-8 {
        g[2] / (-2. * angle).sin()
    } else {
        g[1] - g[0]
    };
    let mut r1 = (g[0] + g[1] - t).abs();
    if r1 > 1e-8 {
        r1 = (2. / r1).sqrt();
    }
    let mut r2 = (g[0] + g[1] + t).abs();
    if r2 > 1e-8 {
        r2 = (2. / r2).sqrt();
    }
    let mut rect = RotatedRect {
        cx: (rp[0] / scale) as f32 + c.0,
        cy: (rp[1] / scale) as f32 + c.1,
        width: (r1 * 2. / scale) as f32,
        height: (r2 * 2. / scale) as f32,
        angle: 0., // OpenCV leaves the default angle unless the sides are swapped
    };
    if rect.width > rect.height {
        std::mem::swap(&mut rect.width, &mut rect.height);
        rect.angle = (90. + angle * 180. / std::f64::consts::PI) as f32;
    }
    if rect.angle < -180. {
        rect.angle += 360.;
    }
    if rect.angle > 360. {
        rect.angle -= 360.;
    }
    rect
}

/// Unit eigenvectors of a 3 × 3 matrix for its real eigenvalues (complex pairs give `None`).
fn eigenvectors3(m: &[[f64; 3]; 3]) -> [Option<[f64; 3]>; 3] {
    // Characteristic polynomial λ³ + a λ² + b λ + c.
    let tr = m[0][0] + m[1][1] + m[2][2];
    let minors = m[0][0] * m[1][1] - m[0][1] * m[1][0] + m[0][0] * m[2][2] - m[0][2] * m[2][0]
        + m[1][1] * m[2][2]
        - m[1][2] * m[2][1];
    let det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    let (a, b, c) = (-tr, minors, -det);
    let p = b - a * a / 3.;
    let q = 2. * a * a * a / 27. - a * b / 3. + c;
    let disc = q * q / 4. + p * p * p / 27.;
    let shift = -a / 3.;
    let mut lambdas: Vec<Option<f64>> = if disc > 0. {
        let s = disc.sqrt();
        vec![
            Some((-q / 2. + s).cbrt() + (-q / 2. - s).cbrt() + shift),
            None,
            None,
        ]
    } else if p == 0. {
        vec![Some(shift); 3]
    } else {
        let r = (-p / 3.).sqrt();
        let phi = (3. * q / (2. * p) / r).clamp(-1., 1.).acos() / 3.;
        (0..3)
            .map(|k| Some(2. * r * (phi - 2. * std::f64::consts::PI * k as f64 / 3.).cos() + shift))
            .collect()
    };
    // Polish each real root with Newton steps on the cubic.
    for l in lambdas.iter_mut().flatten() {
        for _ in 0..3 {
            let f = ((*l + a) * *l + b) * *l + c;
            let d = (3. * *l + 2. * a) * *l + b;
            if d != 0. {
                *l -= f / d;
            }
        }
    }
    let vector = |l: f64| -> Option<[f64; 3]> {
        let r: Vec<[f64; 3]> = (0..3)
            .map(|i| {
                let mut row = m[i];
                row[i] -= l;
                row
            })
            .collect();
        let cross = |u: [f64; 3], v: [f64; 3]| {
            [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ]
        };
        let candidates = [cross(r[0], r[1]), cross(r[0], r[2]), cross(r[1], r[2])];
        let best = candidates
            .into_iter()
            .max_by(|x, y| {
                let nx: f64 = x.iter().map(|v| v * v).sum();
                let ny: f64 = y.iter().map(|v| v * v).sum();
                nx.total_cmp(&ny)
            })
            .unwrap();
        let norm = best.iter().map(|v| v * v).sum::<f64>().sqrt();
        (norm > 0.).then(|| [best[0] / norm, best[1] / norm, best[2] / norm])
    };
    [
        lambdas[0].and_then(vector),
        lambdas[1].and_then(vector),
        lambdas[2].and_then(vector),
    ]
}

#[allow(clippy::needless_range_loop)] // index formulas copied from OpenCV
fn fit_ellipse_direct(points: &[Point<i32>], rng: &mut Rng) -> RotatedRect {
    let n = points.len();
    let pts: Vec<(f32, f32)> = points.iter().map(|p| (p.x as f32, p.y as f32)).collect();
    let cx = pts.iter().map(|p| p.0 as f64).sum::<f64>() / n as f64;
    let cy = pts.iter().map(|p| p.1 as f64).sum::<f64>() / n as f64;
    let s: f64 = pts
        .iter()
        .map(|p| (p.0 as f64 - cx).abs() + (p.1 as f64 - cy).abs())
        .sum();
    let scale = 100.
        / if s > f32::EPSILON as f64 {
            s
        } else {
            f32::EPSILON as f64
        };
    let mut eps = 0f32;
    let mut found: Option<([f64; 3], [[f64; 3]; 3], f64)> = None;
    for _ in 0..2 {
        let mut dm = [[0f64; 6]; 6];
        for p in &pts {
            let (dx, dy) = rng.offset(eps);
            let px = ((p.0 + dx) as f64 - cx) * scale;
            let py = ((p.1 + dy) as f64 - cy) * scale;
            let row = [px * px, px * py, py * py, px, py, 1.];
            for i in 0..6 {
                for j in 0..6 {
                    dm[i][j] += row[i] * row[j];
                }
            }
        }
        for row in dm.iter_mut() {
            row.iter_mut().for_each(|v| *v *= 1. / n as f64);
        }
        let d = |i: usize, j: usize| dm[i][j];
        let mut tm = [[0f64; 3]; 3];
        for k in 0..3 {
            tm[0][k] = d(k, 5) * d(3, 5) * d(4, 4)
                - d(k, 5) * d(3, 4) * d(4, 5)
                - d(k, 4) * d(3, 5) * d(5, 4)
                + d(k, 3) * d(4, 5) * d(5, 4)
                + d(k, 4) * d(3, 4) * d(5, 5)
                - d(k, 3) * d(4, 4) * d(5, 5);
            tm[1][k] = d(k, 5) * d(3, 3) * d(4, 5) - d(k, 5) * d(3, 5) * d(4, 3)
                + d(k, 4) * d(3, 5) * d(5, 3)
                - d(k, 3) * d(4, 5) * d(5, 3)
                - d(k, 4) * d(3, 3) * d(5, 5)
                + d(k, 3) * d(4, 3) * d(5, 5);
            tm[2][k] = d(k, 5) * d(3, 4) * d(4, 3)
                - d(k, 5) * d(3, 3) * d(4, 4)
                - d(k, 4) * d(3, 4) * d(5, 3)
                + d(k, 3) * d(4, 4) * d(5, 3)
                + d(k, 4) * d(3, 3) * d(5, 4)
                - d(k, 3) * d(4, 3) * d(5, 4);
        }
        let ts = -(d(3, 5) * d(4, 4) * d(5, 3))
            + d(3, 4) * d(4, 5) * d(5, 3)
            + d(3, 5) * d(4, 3) * d(5, 4)
            - d(3, 3) * d(4, 5) * d(5, 4)
            - d(3, 4) * d(4, 3) * d(5, 5)
            + d(3, 3) * d(4, 4) * d(5, 5);
        if ts.abs() < f64::EPSILON {
            eps = (s / (n * 2) as f64 * 1e-2) as f32;
            continue;
        }
        let mut m = [[0f64; 3]; 3];
        for k in 0..3 {
            m[0][k] = (d(2, k)
                + (d(2, 3) * tm[0][k] + d(2, 4) * tm[1][k] + d(2, 5) * tm[2][k]) / ts)
                / 2.;
            m[1][k] =
                -d(1, k) - (d(1, 3) * tm[0][k] + d(1, 4) * tm[1][k] + d(1, 5) * tm[2][k]) / ts;
            m[2][k] = (d(0, k)
                + (d(0, 3) * tm[0][k] + d(0, 4) * tm[1][k] + d(0, 5) * tm[2][k]) / ts)
                / 2.;
        }
        let vectors = eigenvectors3(&m);
        let cond: Vec<f64> = vectors
            .iter()
            .map(|v| v.map_or(f64::NEG_INFINITY, |v| 4. * v[0] * v[2] - v[1] * v[1]))
            .collect();
        let i = if cond[0] < cond[1] {
            if cond[1] < cond[2] { 2 } else { 1 }
        } else if cond[0] < cond[2] {
            2
        } else {
            0
        };
        if let Some(v) = vectors[i]
            && cond[i] > 1e-6 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
        {
            found = Some((v, tm, ts));
            break;
        }
        eps = (s / (n * 2) as f64 * 1e-2) as f32;
    }
    let Some((v, tm, ts)) = found else {
        return fit_ellipse_no_direct(points, rng);
    };
    let mut norm = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    let sgn = |x: f64| if x < 0. { -1. } else { 1. };
    if sgn(v[0]) * sgn(v[1]) * sgn(v[2]) <= 0. {
        norm = -norm;
    }
    let p = [v[0] / norm, v[1] / norm, v[2] / norm];
    let q = [
        (tm[0][0] * p[0] + tm[0][1] * p[1] + tm[0][2] * p[2]) / ts,
        (tm[1][0] * p[0] + tm[1][1] * p[1] + tm[1][2] * p[2]) / ts,
        (tm[2][0] * p[0] + tm[2][1] * p[1] + tm[2][2] * p[2]) / ts,
    ];
    let u1 = p[2] * q[0] * q[0] - p[1] * q[0] * q[1] + p[0] * q[1] * q[1] + p[1] * p[1] * q[2];
    let u2 = p[0] * p[2] * q[2];
    let l1 = (p[1] * p[1] + (p[0] - p[2]) * (p[0] - p[2])).sqrt();
    let l2 = p[0] + p[2];
    let l3 = p[1] * p[1] - 4. * p[0] * p[2];
    let p1 = 2. * p[2] * q[0] - p[1] * q[1];
    let p2 = 2. * p[0] * q[1] - p[1] * q[0];
    let x0 = p1 / l3 / scale + cx;
    let y0 = p2 / l3 / scale + cy;
    let a = 2f64.sqrt() * ((u1 - 4. * u2) / ((l1 - l2) * l3)).sqrt() / scale;
    let b = 2f64.sqrt() * (-((u1 - 4. * u2) / ((l1 + l2) * l3))).sqrt() / scale;
    let theta = if p[1] == 0. {
        if p[0] < p[2] {
            0.
        } else {
            std::f64::consts::FRAC_PI_2
        }
    } else {
        std::f64::consts::FRAC_PI_2 + 0.5 * p[1].atan2(p[0] - p[2])
    };
    let mut rect = RotatedRect {
        cx: x0 as f32,
        cy: y0 as f32,
        width: (2. * a) as f32,
        height: (2. * b) as f32,
        angle: 0.,
    };
    let degrees = theta * 180. / std::f64::consts::PI;
    if rect.width > rect.height {
        std::mem::swap(&mut rect.width, &mut rect.height);
        rect.angle = ((90. + degrees) % 180.) as f32;
    } else {
        rect.angle = (degrees % 180.) as f32;
    }
    rect
}

/// `cv2.rotatedRectangleIntersection(a, b)[0] != INTERSECT_NONE`, with OpenCV's float steps.
pub fn rotated_rects_intersect(a: &RotatedRect, b: &RotatedRect) -> bool {
    if a.width <= 0. || a.height <= 0. || b.width <= 0. || b.height <= 0. {
        return false;
    }
    // OpenCV moves both rectangles so that their average centre is the origin.
    let (mx, my) = ((a.cx + b.cx) / 2., (a.cy + b.cy) / 2.);
    let a = RotatedRect {
        cx: a.cx - mx,
        cy: a.cy - my,
        ..*a
    };
    let b = RotatedRect {
        cx: b.cx - mx,
        cy: b.cy - my,
        ..*b
    };
    let (p1, p2) = (box_points(&a), box_points(&b));
    let eps = 1e-6f32 * (a.width * a.height).max(b.width * b.height);
    if (0..4).all(|i| (p1[i].0 - p2[i].0).abs() <= eps && (p1[i].1 - p2[i].1).abs() <= eps) {
        return true;
    }
    let vec =
        |p: &[(f32, f32); 4], i: usize| (p[(i + 1) % 4].0 - p[i].0, p[(i + 1) % 4].1 - p[i].1);
    for i in 0..4 {
        for j in 0..4 {
            let x21 = p2[j].0 - p1[i].0;
            let y21 = p2[j].1 - p1[i].1;
            let (vx1, vy1) = vec(&p1, i);
            let (vx2, vy2) = vec(&p2, j);
            let det = vx2 * vy1 - vx1 * vy2;
            if (det.abs() as f64) < 1e-12 {
                continue;
            }
            let inv = 1. / det;
            let t1 = (vx2 * y21 - vy2 * x21) * inv;
            let t2 = (vx1 * y21 - vy1 * x21) * inv;
            if !t1.is_finite() || !t2.is_finite() {
                continue;
            }
            if (0. ..=1.).contains(&t1) && (0. ..=1.).contains(&t2) {
                return true;
            }
        }
    }
    let positive =
        |v: (f32, f32), at: (f32, f32), p: (f32, f32)| v.1 * (at.0 - p.0) >= v.0 * (at.1 - p.1);
    let inside = |p: (f32, f32), poly: &[(f32, f32); 4]| {
        let count = (0..4)
            .filter(|&j| positive(vec(poly, j), poly[j], p))
            .count();
        count == 4 || count == 0
    };
    p1.iter().any(|&p| inside(p, &p2)) || p2.iter().any(|&p| inside(p, &p1))
}
