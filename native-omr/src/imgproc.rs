//! More OpenCV image operations, bit exact: `resize` (linear), `getAffineTransform`,
//! `warpAffine` (linear, constant border), `fillConvexPoly` and float `boundingRect`.

use image::{GrayImage, Luma};

/// `cv2.resize(img, (width, height))` with `INTER_LINEAR` on 8-bit gray images.
pub fn resize_linear(src: &GrayImage, width: u32, height: u32) -> GrayImage {
    let (sw, sh) = (src.width() as i64, src.height() as i64);
    let inv_x = width as f64 / sw as f64;
    let inv_y = height as f64 / sh as f64;
    let (scale_x, scale_y) = (1. / inv_x, 1. / inv_y);
    let (ix, iy) = (scale_x.round_ties_even(), scale_y.round_ties_even());
    if (scale_x - ix).abs() < f64::EPSILON
        && (scale_y - iy).abs() < f64::EPSILON
        && ix == 2.
        && iy == 2.
    {
        // OpenCV switches to INTER_AREA, the mean of 2 x 2 pixels.
        return GrayImage::from_fn(width, height, |x, y| {
            let p = |dx: u32, dy: u32| src.get_pixel(2 * x + dx, 2 * y + dy)[0] as u32;
            Luma([((p(0, 0) + p(1, 0) + p(0, 1) + p(1, 1) + 2) >> 2) as u8])
        });
    }
    let coeff = |f: f32| -> (i64, i64) {
        let a0 = ((1. - f) * 2048.).round_ties_even() as i64;
        let a1 = (f * 2048.).round_ties_even() as i64;
        (a0, a1)
    };
    let xs: Vec<(i64, i64, i64)> = (0..width as i64)
        .map(|dx| {
            let f = ((dx as f64 + 0.5) * scale_x - 0.5) as f32;
            let mut sx = f.floor() as i64;
            let mut f = f - sx as f32;
            if sx < 0 {
                f = 0.;
                sx = 0;
            }
            if sx + 1 >= sw && sx >= sw - 1 {
                f = 0.;
                sx = sw - 1;
            }
            let (a0, a1) = coeff(f);
            (sx, a0, a1)
        })
        .collect();
    let horizontal = |y: i64| -> Vec<i64> {
        let y = y.clamp(0, sh - 1) as u32;
        xs.iter()
            .map(|&(sx, a0, a1)| {
                let p = |x: i64| src.get_pixel(x as u32, y)[0] as i64;
                if sx + 1 < sw {
                    p(sx) * a0 + p(sx + 1) * a1
                } else {
                    p(sx) * 2048
                }
            })
            .collect()
    };
    let mut out = GrayImage::new(width, height);
    for dy in 0..height as i64 {
        let f = ((dy as f64 + 0.5) * scale_y - 0.5) as f32;
        let sy = f.floor() as i64;
        let (b0, b1) = coeff(f - sy as f32);
        let (r0, r1) = (horizontal(sy), horizontal(sy + 1));
        for (dx, (v0, v1)) in r0.iter().zip(&r1).enumerate() {
            let v = (((b0 * (v0 >> 4)) >> 16) + ((b1 * (v1 >> 4)) >> 16) + 2) >> 2;
            out.put_pixel(dx as u32, dy as u32, Luma([v.clamp(0, 255) as u8]));
        }
    }
    out
}

#[allow(clippy::needless_range_loop)] // follows OpenCV's index loops
/// OpenCV's `LU` decomposition solve (partial pivoting); None when singular.
fn lu_solve(mut a: Vec<[f64; 6]>, mut b: [f64; 6]) -> Option<[f64; 6]> {
    let m = 6;
    for i in 0..m {
        let mut k = i;
        for j in i + 1..m {
            if a[j][i].abs() > a[k][i].abs() {
                k = j;
            }
        }
        if a[k][i].abs() < f64::EPSILON * 100. {
            return None;
        }
        if k != i {
            a.swap(i, k);
            b.swap(i, k);
        }
        let d = -1. / a[i][i];
        for j in i + 1..m {
            let alpha = a[j][i] * d;
            for c in i + 1..m {
                a[j][c] += alpha * a[i][c];
            }
            b[j] += alpha * b[i];
        }
    }
    for i in (0..m).rev() {
        let mut s = b[i];
        for k in i + 1..m {
            s -= a[i][k] * b[k];
        }
        b[i] = s / a[i][i];
    }
    Some(b)
}

/// `cv2.getAffineTransform(src, dst)` (float points), row-major 2 x 3.
pub fn affine_transform(src: &[(f32, f32); 3], dst: &[(f32, f32); 3]) -> Option<[f64; 6]> {
    let mut a = vec![[0f64; 6]; 6];
    let mut b = [0f64; 6];
    for i in 0..3 {
        let (x, y) = (src[i].0 as f64, src[i].1 as f64);
        a[2 * i] = [x, y, 1., 0., 0., 0.];
        a[2 * i + 1] = [0., 0., 0., x, y, 1.];
        b[2 * i] = dst[i].0 as f64;
        b[2 * i + 1] = dst[i].1 as f64;
    }
    lu_solve(a, b)
}

/// `cv2.warpAffine(src, m, (width, height), INTER_LINEAR, BORDER_CONSTANT, border)`.
pub fn warp_affine(
    src: &GrayImage,
    m: &[f64; 6],
    width: u32,
    height: u32,
    border: u8,
) -> GrayImage {
    let mut m = *m;
    let d = m[0] * m[4] - m[1] * m[3];
    let d = if d != 0. { 1. / d } else { 0. };
    let (a11, a22) = (m[4] * d, m[0] * d);
    m[0] = a11;
    m[1] *= -d;
    m[3] *= -d;
    m[4] = a22;
    let b1 = -m[0] * m[2] - m[1] * m[5];
    let b2 = -m[3] * m[2] - m[4] * m[5];
    m[2] = b1;
    m[5] = b2;
    let round = |v: f64| v.round_ties_even() as i64;
    let adelta: Vec<i64> = (0..width).map(|x| round(m[0] * x as f64 * 1024.)).collect();
    let bdelta: Vec<i64> = (0..width).map(|x| round(m[3] * x as f64 * 1024.)).collect();
    let (sw, sh) = (src.width() as i64, src.height() as i64);
    let pixel = |x: i64, y: i64| -> i64 {
        if (0..sw).contains(&x) && (0..sh).contains(&y) {
            src.get_pixel(x as u32, y as u32)[0] as i64
        } else {
            border as i64
        }
    };
    let mut out = GrayImage::new(width, height);
    for y in 0..height {
        let x0 = round((m[1] * y as f64 + m[2]) * 1024.) + 16;
        let y0 = round((m[4] * y as f64 + m[5]) * 1024.) + 16;
        for x in 0..width {
            let xx = (x0 + adelta[x as usize]) >> 5;
            let yy = (y0 + bdelta[x as usize]) >> 5;
            let (sx, sy, ax, ay) = (xx >> 5, yy >> 5, xx & 31, yy & 31);
            let v = if sx >= sw || sx + 1 < 0 || sy >= sh || sy + 1 < 0 {
                border as i64
            } else {
                let w00 = (32 - ay) * (32 - ax) * 32;
                let w01 = (32 - ay) * ax * 32;
                let w10 = ay * (32 - ax) * 32;
                let w11 = ay * ax * 32;
                (pixel(sx, sy) * w00
                    + pixel(sx + 1, sy) * w01
                    + pixel(sx, sy + 1) * w10
                    + pixel(sx + 1, sy + 1) * w11
                    + (1 << 14))
                    >> 15
            };
            out.put_pixel(x, y, Luma([v.clamp(0, 255) as u8]));
        }
    }
    out
}

/// `cv2.boundingRect` of float points: (x, y, width, height).
pub fn bounding_rect_f32(points: &[(f32, f32)]) -> (i64, i64, i64, i64) {
    let fl = |v: f32| v.floor() as i64;
    let x0 = points.iter().map(|p| fl(p.0)).min().unwrap();
    let x1 = points.iter().map(|p| fl(p.0)).max().unwrap();
    let y0 = points.iter().map(|p| fl(p.1)).min().unwrap();
    let y1 = points.iter().map(|p| fl(p.1)).max().unwrap();
    (x0, y0, x1 - x0 + 1, y1 - y0 + 1)
}

/// OpenCV's `clipLine` for an image of the given size.
fn clip_line(w: i64, h: i64, p1: &mut (i64, i64), p2: &mut (i64, i64)) -> bool {
    let (right, bottom) = (w - 1, h - 1);
    if w <= 0 || h <= 0 {
        return false;
    }
    let code = |p: (i64, i64)| {
        (p.0 < 0) as i32
            + (p.0 > right) as i32 * 2
            + (p.1 < 0) as i32 * 4
            + (p.1 > bottom) as i32 * 8
    };
    let (mut c1, mut c2) = (code(*p1), code(*p2));
    if (c1 & c2) == 0 && (c1 | c2) != 0 {
        if c1 & 12 != 0 {
            let a = if c1 < 8 { 0 } else { bottom };
            p1.0 += ((a - p1.1) as f64 * (p2.0 - p1.0) as f64 / (p2.1 - p1.1) as f64) as i64;
            p1.1 = a;
            c1 = (p1.0 < 0) as i32 + (p1.0 > right) as i32 * 2;
        }
        if c2 & 12 != 0 {
            let a = if c2 < 8 { 0 } else { bottom };
            p2.0 += ((a - p2.1) as f64 * (p2.0 - p1.0) as f64 / (p2.1 - p1.1) as f64) as i64;
            p2.1 = a;
            c2 = (p2.0 < 0) as i32 + (p2.0 > right) as i32 * 2;
        }
        if (c1 & c2) == 0 && (c1 | c2) != 0 {
            if c1 != 0 {
                let a = if c1 == 1 { 0 } else { right };
                p1.1 += ((a - p1.0) as f64 * (p2.1 - p1.1) as f64 / (p2.0 - p1.0) as f64) as i64;
                p1.0 = a;
                c1 = 0;
            }
            if c2 != 0 {
                let a = if c2 == 1 { 0 } else { right };
                p2.1 += ((a - p2.0) as f64 * (p2.1 - p1.1) as f64 / (p2.0 - p1.0) as f64) as i64;
                p2.0 = a;
                c2 = 0;
            }
        }
    }
    (c1 | c2) == 0
}

/// `cv2.line` (8-connected, thickness 1).
fn line(img: &mut GrayImage, p1: (i64, i64), p2: (i64, i64), value: u8) {
    let (w, h) = (img.width() as i64, img.height() as i64);
    let (mut a, mut b) = (p1, p2);
    let outside = |p: (i64, i64)| p.0 < 0 || p.0 >= w || p.1 < 0 || p.1 >= h;
    if (outside(a) || outside(b)) && !clip_line(w, h, &mut a, &mut b) {
        return;
    }
    let (mut dx, mut dy) = (b.0 - a.0, b.1 - a.1);
    let (mut delta_x, mut delta_y) = (1i64, 1i64);
    if dx < 0 {
        dx = -dx;
        dy = -dy;
        a = b;
    }
    if dy < 0 {
        dy = -dy;
        delta_y = -1;
    }
    let vert = dy > dx;
    if vert {
        std::mem::swap(&mut dx, &mut dy);
        std::mem::swap(&mut delta_x, &mut delta_y);
    }
    let mut err = dx - (dy + dy);
    let plus_delta = dx + dx;
    let minus_delta = -(dy + dy);
    // (minus_shift, plus_shift) move x, (minus_step, plus_step) move y
    let (mut minus_shift, mut plus_shift, mut minus_step, mut plus_step) = (delta_x, 0, 0, delta_y);
    if vert {
        std::mem::swap(&mut plus_step, &mut plus_shift);
        std::mem::swap(&mut minus_step, &mut minus_shift);
    }
    let mut p = a;
    for _ in 0..=dx {
        if !outside(p) {
            img.put_pixel(p.0 as u32, p.1 as u32, Luma([value]));
        }
        let mask = if err < 0 { -1i64 } else { 0 };
        err += minus_delta + (plus_delta & mask);
        p.0 += minus_shift + (plus_shift & mask);
        p.1 += minus_step + (plus_step & mask);
    }
}

/// `cv2.fillConvexPoly(img, points, value)` (8-connected edges, no sub-pixel shift).
pub fn fill_convex_poly(img: &mut GrayImage, v: &[(i64, i64)], value: u8) {
    const SHIFT: i64 = 16;
    const ONE: i64 = 1 << SHIFT;
    let npts = v.len();
    if npts == 0 {
        return;
    }
    let (w, h) = (img.width() as i64, img.height() as i64);
    let (mut xmin, mut xmax, mut ymin, mut ymax) = (v[0].0, v[0].0, v[0].1, v[0].1);
    let mut imin = 0;
    let mut p0 = v[npts - 1];
    for (i, &p) in v.iter().enumerate() {
        if p.1 < ymin {
            ymin = p.1;
            imin = i;
        }
        ymax = ymax.max(p.1);
        xmax = xmax.max(p.0);
        xmin = xmin.min(p.0);
        line(img, p0, p, value);
        p0 = p;
    }
    if npts < 3 || xmax < 0 || ymax < 0 || xmin >= w || ymin >= h {
        return;
    }
    let ymax = ymax.min(h - 1);
    #[derive(Clone, Copy)]
    struct Edge {
        idx: usize,
        di: usize,
        x: i64,
        dx: i64,
        ye: i64,
    }
    let mut edge = [
        Edge {
            idx: imin,
            di: 1,
            x: -ONE,
            dx: 0,
            ye: ymin,
        },
        Edge {
            idx: imin,
            di: npts - 1,
            x: -ONE,
            dx: 0,
            ye: ymin,
        },
    ];
    let mut edges = npts as i64;
    let mut y = ymin;
    loop {
        for e in edge.iter_mut() {
            if y >= e.ye {
                let mut idx0 = e.idx;
                let mut idx = (idx0 + e.di) % npts;
                loop {
                    let go = edges > 0;
                    edges -= 1;
                    if !go {
                        break;
                    }
                    let ty = v[idx].1;
                    if ty > y {
                        let xs = v[idx0].0 << SHIFT;
                        let xe = v[idx].0 << SHIFT;
                        e.ye = ty;
                        // C++ integer division truncates towards zero
                        let num = (xe - xs) * 2 + (ty - y);
                        e.dx = num / (2 * (ty - y));
                        e.x = xs;
                        e.idx = idx;
                        break;
                    }
                    idx0 = idx;
                    idx = (idx + e.di) % npts;
                }
            }
        }
        if edges < 0 {
            break;
        }
        if y >= 0 {
            let (left, right) = if edge[0].x > edge[1].x {
                (1, 0)
            } else {
                (0, 1)
            };
            let mut x1 = (edge[left].x + ONE / 2) >> SHIFT;
            let mut x2 = (edge[right].x + ONE / 2) >> SHIFT;
            if x2 >= 0 && x1 < w {
                x1 = x1.max(0);
                x2 = x2.min(w - 1);
                for x in x1..=x2 {
                    img.put_pixel(x as u32, y as u32, Luma([value]));
                }
            }
        }
        edge[0].x += edge[0].dx;
        edge[1].x += edge[1].dx;
        y += 1;
        if y > ymax {
            break;
        }
    }
}
