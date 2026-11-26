//! The few OpenCV and Pillow operations homr relies on, reimplemented in Rust so that the port
//! needs no native image library (important for Android). Each function documents which
//! original it mirrors; rounding and border handling follow the original where it matters.

use image::{GrayImage, ImageBuffer, Luma, Rgb, RgbImage};
use imageproc::point::Point;

/// A colour image with OpenCV's channel order (blue, green, red) in an `RgbImage` buffer.
pub type BgrImage = RgbImage;

/// Loads an image file the way `cv2.imread` does: three 8-bit channels in BGR order.
pub fn read_bgr(path: &std::path::Path) -> image::ImageResult<BgrImage> {
    let rgb = image::open(path)?.to_rgb8();
    Ok(ImageBuffer::from_fn(rgb.width(), rgb.height(), |x, y| {
        let [r, g, b] = rgb.get_pixel(x, y).0;
        Rgb([b, g, r])
    }))
}

/// `cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)` with OpenCV's 14-bit fixed-point weights.
pub fn bgr_to_gray(image: &BgrImage) -> GrayImage {
    ImageBuffer::from_fn(image.width(), image.height(), |x, y| {
        let [b, g, r] = image.get_pixel(x, y).0;
        let value = (b as u32 * 1868 + g as u32 * 9617 + r as u32 * 4899 + (1 << 13)) >> 14;
        Luma([value.min(255) as u8])
    })
}

/// `cv2.threshold(gray, t, 255, cv2.THRESH_BINARY)`: 255 where the value is above `t`.
pub fn threshold_binary(image: &GrayImage, threshold: i32) -> GrayImage {
    ImageBuffer::from_fn(image.width(), image.height(), |x, y| {
        Luma([if image.get_pixel(x, y)[0] as i32 > threshold {
            255
        } else {
            0
        }])
    })
}

/// Maximum (dilate) or minimum (erode) over a `kw` x `kh` rectangle centred like OpenCV's
/// default anchor. Pixels outside the image are ignored, as with OpenCV's default border.
fn rect_filter(image: &GrayImage, kw: u32, kh: u32, max: bool) -> GrayImage {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let pick = |a: u8, b: u8| if max { a.max(b) } else { a.min(b) };
    let neutral = if max { 0 } else { 255 };
    let (ax, ay) = (kw as i64 / 2, kh as i64 / 2);
    let mut rows = GrayImage::new(image.width(), image.height());
    for y in 0..h {
        for x in 0..w {
            let mut value = neutral;
            for dx in -ax..(kw as i64 - ax) {
                let sx = x + dx;
                if (0..w).contains(&sx) {
                    value = pick(value, image.get_pixel(sx as u32, y as u32)[0]);
                }
            }
            rows.put_pixel(x as u32, y as u32, Luma([value]));
        }
    }
    let mut out = GrayImage::new(image.width(), image.height());
    for y in 0..h {
        for x in 0..w {
            let mut value = neutral;
            for dy in -ay..(kh as i64 - ay) {
                let sy = y + dy;
                if (0..h).contains(&sy) {
                    value = pick(value, rows.get_pixel(x as u32, sy as u32)[0]);
                }
            }
            out.put_pixel(x as u32, y as u32, Luma([value]));
        }
    }
    out
}

/// `cv2.dilate` with `np.ones((kh, kw))`.
pub fn dilate_rect(image: &GrayImage, kw: u32, kh: u32) -> GrayImage {
    rect_filter(image, kw, kh, true)
}

/// `cv2.erode` with `np.ones((kh, kw))`.
pub fn erode_rect(image: &GrayImage, kw: u32, kh: u32) -> GrayImage {
    rect_filter(image, kw, kh, false)
}

/// `cv2.morphologyEx(img, cv2.MORPH_CLOSE, np.ones((k, k)))`.
pub fn close_rect(image: &GrayImage, k: u32) -> GrayImage {
    erode_rect(&dilate_rect(image, k, k), k, k)
}

/// Index with OpenCV's default border `BORDER_REFLECT_101` (`gfedcb|abcdefgh|gfedcba`).
pub fn reflect101(index: i64, size: i64) -> usize {
    if size == 1 {
        return 0;
    }
    let mut i = index;
    while i < 0 || i >= size {
        if i < 0 {
            i = -i;
        }
        if i >= size {
            i = 2 * size - 2 - i;
        }
    }
    i as usize
}

/// `cv2.blur(img, (k, k))` on a BGR image: normalised box filter, reflect-101 border.
pub fn blur_bgr(image: &BgrImage, k: u32) -> BgrImage {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let r = k as i64 / 2;
    let area = (k * k) as f64;
    // Horizontal sums, then vertical sums of those.
    let mut rows = vec![[0u32; 3]; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0u32; 3];
            for dx in -r..=r {
                let p = image.get_pixel(reflect101(x + dx, w) as u32, y as u32).0;
                for c in 0..3 {
                    sum[c] += p[c] as u32;
                }
            }
            rows[(y * w + x) as usize] = sum;
        }
    }
    ImageBuffer::from_fn(image.width(), image.height(), |x, y| {
        let mut sum = [0u32; 3];
        for dy in -r..=r {
            let row = &rows[(reflect101(y as i64 + dy, h) as i64 * w + x as i64) as usize];
            for c in 0..3 {
                sum[c] += row[c];
            }
        }
        Rgb(sum.map(|s| (s as f64 / area).round_ties_even().min(255.) as u8))
    })
}

/// Outer contours like `cv2.findContours(img, cv2.RETR_EXTERNAL, ...)`; every boundary point is
/// kept (area and bounding box equal those of OpenCV's simplified chain).
pub fn external_contours(image: &GrayImage) -> Vec<Vec<Point<i32>>> {
    imageproc::contours::find_contours::<i32>(image)
        .into_iter()
        .filter(|c| c.border_type == imageproc::contours::BorderType::Outer && c.parent.is_none())
        .map(|c| c.points)
        .collect()
}

/// `cv2.contourArea`: absolute shoelace area of the polygon.
pub fn contour_area(points: &[Point<i32>]) -> f64 {
    if points.len() < 3 {
        return 0.;
    }
    let mut twice = 0i64;
    for (i, p) in points.iter().enumerate() {
        let q = points[(i + 1) % points.len()];
        twice += p.x as i64 * q.y as i64 - q.x as i64 * p.y as i64;
    }
    (twice as f64 / 2.).abs()
}

/// `cv2.boundingRect`: (x, y, width, height) including both end pixels.
pub fn bounding_rect(points: &[Point<i32>]) -> (i32, i32, i32, i32) {
    let min_x = points.iter().map(|p| p.x).min().unwrap_or(0);
    let max_x = points.iter().map(|p| p.x).max().unwrap_or(-1);
    let min_y = points.iter().map(|p| p.y).min().unwrap_or(0);
    let max_y = points.iter().map(|p| p.y).max().unwrap_or(-1);
    (min_x, min_y, max_x - min_x + 1, max_y - min_y + 1)
}

/// `cv2.fillPoly(mask, [cv2.convexHull(points)], value)`.
pub fn fill_convex_hull(mask: &mut GrayImage, points: &[Point<i32>], value: u8) {
    let mut hull = imageproc::geometry::convex_hull(points.to_vec());
    if hull.len() > 1 && hull.first() == hull.last() {
        hull.pop();
    }
    match hull.len() {
        0 => {}
        1 | 2 => {
            for p in &hull {
                if p.x >= 0
                    && p.y >= 0
                    && (p.x as u32) < mask.width()
                    && (p.y as u32) < mask.height()
                {
                    mask.put_pixel(p.x as u32, p.y as u32, Luma([value]));
                }
            }
        }
        _ => imageproc::drawing::draw_polygon_mut(mask, &hull, Luma([value])),
    }
}

/// `cv2.createCLAHE(clipLimit, (tiles, tiles)).apply(gray)`, following OpenCV's 8-bit path:
/// reflect-101 padding to whole tiles, integer clipping with redistribution, float LUTs and
/// bilinear interpolation between tile centres.
pub fn clahe(image: &GrayImage, clip_limit: f64, tiles: u32) -> GrayImage {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let tiles_i = tiles as i64;
    let (ext_w, ext_h) = if w % tiles_i == 0 && h % tiles_i == 0 {
        (w, h)
    } else {
        (w + tiles_i - w % tiles_i, h + tiles_i - h % tiles_i)
    };
    let (tile_w, tile_h) = (ext_w / tiles_i, ext_h / tiles_i);
    let tile_area = tile_w * tile_h;
    let limit = ((clip_limit * tile_area as f64 / 256.) as i64).max(1);
    let lut_scale = 255f32 / tile_area as f32;
    let pixel =
        |x: i64, y: i64| image.get_pixel(reflect101(x, w) as u32, reflect101(y, h) as u32)[0];
    let mut luts = vec![[0u8; 256]; (tiles * tiles) as usize];
    for ty in 0..tiles_i {
        for tx in 0..tiles_i {
            let mut hist = [0i64; 256];
            for y in ty * tile_h..(ty + 1) * tile_h {
                for x in tx * tile_w..(tx + 1) * tile_w {
                    hist[pixel(x, y) as usize] += 1;
                }
            }
            let mut clipped = 0;
            for value in hist.iter_mut() {
                if *value > limit {
                    clipped += *value - limit;
                    *value = limit;
                }
            }
            let batch = clipped / 256;
            let mut residual = clipped - batch * 256;
            for value in hist.iter_mut() {
                *value += batch;
            }
            if residual != 0 {
                let step = (256 / residual).max(1) as usize;
                let mut i = 0;
                while i < 256 && residual > 0 {
                    hist[i] += 1;
                    i += step;
                    residual -= 1;
                }
            }
            let lut = &mut luts[(ty * tiles_i + tx) as usize];
            let mut sum = 0i64;
            for (i, value) in hist.iter().enumerate() {
                sum += value;
                lut[i] = (sum as f32 * lut_scale).round_ties_even().clamp(0., 255.) as u8;
            }
        }
    }
    let inv_tw = 1f32 / tile_w as f32;
    let inv_th = 1f32 / tile_h as f32;
    let columns: Vec<(usize, usize, f32, f32)> = (0..w)
        .map(|x| {
            let txf = x as f32 * inv_tw - 0.5;
            let tx1 = txf.floor() as i64;
            let xa = txf - tx1 as f32;
            (
                tx1.max(0) as usize,
                (tx1 + 1).min(tiles_i - 1) as usize,
                xa,
                1. - xa,
            )
        })
        .collect();
    ImageBuffer::from_fn(image.width(), image.height(), |x, y| {
        let tyf = y as f32 * inv_th - 0.5;
        let ty1 = tyf.floor() as i64;
        let ya = tyf - ty1 as f32;
        let ya1 = 1. - ya;
        let row1 = ty1.max(0) as usize * tiles as usize;
        let row2 = (ty1 + 1).min(tiles_i - 1) as usize * tiles as usize;
        let (tx1, tx2, xa, xa1) = columns[x as usize];
        let v = image.get_pixel(x, y)[0] as usize;
        let res = (luts[row1 + tx1][v] as f32 * xa1 + luts[row1 + tx2][v] as f32 * xa) * ya1
            + (luts[row2 + tx1][v] as f32 * xa1 + luts[row2 + tx2][v] as f32 * xa) * ya;
        Luma([res.round_ties_even().clamp(0., 255.) as u8])
    })
}

/// Pillow's bicubic filter (a = -0.5, support 2).
fn bicubic(x: f64) -> f64 {
    let a = -0.5;
    let x = x.abs();
    if x < 1. {
        ((a + 2.) * x - (a + 3.)) * x * x + 1.
    } else if x < 2. {
        (((x - 5.) * x + 8.) * x - 4.) * a
    } else {
        0.
    }
}

const PRECISION_BITS: u32 = 32 - 8 - 2;

/// Pillow's `precompute_coeffs` + `normalize_coeffs_8bpc` for one axis.
fn coefficients(in_size: u32, out_size: u32) -> (Vec<(usize, usize)>, Vec<Vec<i32>>) {
    let scale = in_size as f64 / out_size as f64;
    let filter_scale = scale.max(1.);
    let support = 2. * filter_scale;
    let mut bounds = Vec::with_capacity(out_size as usize);
    let mut weights = Vec::with_capacity(out_size as usize);
    for xx in 0..out_size {
        let center = (xx as f64 + 0.5) * scale;
        let ss = 1. / filter_scale;
        let xmin = ((center - support + 0.5) as i64).max(0);
        let xmax = ((center + support + 0.5) as i64).min(in_size as i64) - xmin;
        let mut k: Vec<f64> = (0..xmax)
            .map(|x| bicubic((x as f64 + xmin as f64 - center + 0.5) * ss))
            .collect();
        let ww: f64 = k.iter().sum();
        if ww != 0. {
            for value in k.iter_mut() {
                *value /= ww;
            }
        }
        let one = (1u64 << PRECISION_BITS) as f64;
        weights.push(
            k.iter()
                .map(|&v| {
                    if v < 0. {
                        (-0.5 + v * one) as i32
                    } else {
                        (0.5 + v * one) as i32
                    }
                })
                .collect(),
        );
        bounds.push((xmin as usize, xmax.max(0) as usize));
    }
    (bounds, weights)
}

fn clip8(value: i64) -> u8 {
    (value >> PRECISION_BITS).clamp(0, 255) as u8
}

/// `Image.fromarray(arr).resize((w, h))` with Pillow's default bicubic filter: horizontal pass,
/// then vertical, in 22-bit fixed point. Channel order does not matter.
pub fn pil_resize_bicubic(image: &RgbImage, width: u32, height: u32) -> RgbImage {
    let horizontal = if width != image.width() {
        let (bounds, weights) = coefficients(image.width(), width);
        ImageBuffer::from_fn(width, image.height(), |x, y| {
            let (xmin, count) = bounds[x as usize];
            let k = &weights[x as usize];
            let mut sum = [1i64 << (PRECISION_BITS - 1); 3];
            for (i, &weight) in k.iter().enumerate().take(count) {
                let p = image.get_pixel((xmin + i) as u32, y).0;
                for c in 0..3 {
                    sum[c] += p[c] as i64 * weight as i64;
                }
            }
            Rgb(sum.map(clip8))
        })
    } else {
        image.clone()
    };
    if height == horizontal.height() {
        return horizontal;
    }
    let (bounds, weights) = coefficients(horizontal.height(), height);
    ImageBuffer::from_fn(width, height, |x, y| {
        let (ymin, count) = bounds[y as usize];
        let k = &weights[y as usize];
        let mut sum = [1i64 << (PRECISION_BITS - 1); 3];
        for (i, &weight) in k.iter().enumerate().take(count) {
            let p = horizontal.get_pixel(x, (ymin + i) as u32).0;
            for c in 0..3 {
                sum[c] += p[c] as i64 * weight as i64;
            }
        }
        Rgb(sum.map(clip8))
    })
}

/// Median like `np.median` (mean of the two middle values for an even count).
pub fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    let n = values.len();
    if n % 2 == 1 {
        values[n / 2]
    } else {
        (values[n / 2 - 1] + values[n / 2]) / 2.
    }
}

/// `cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (width, height))` as rows of [start, end).
pub fn ellipse_kernel(width: u32, height: u32) -> Vec<(i64, i64)> {
    let (r, c) = ((height / 2) as i64, (width / 2) as i64);
    let inv_r2 = if r > 0 { 1. / (r * r) as f64 } else { 0. };
    (0..height as i64)
        .map(|i| {
            let dy = i - r;
            if dy.abs() <= r {
                let dx = (c as f64 * (((r * r - dy * dy) as f64) * inv_r2).sqrt()).round_ties_even()
                    as i64;
                ((c - dx).max(0), (c + dx + 1).min(width as i64))
            } else {
                (0, 0)
            }
        })
        .collect()
}

/// `cv2.dilate`/`cv2.erode` with a kernel given as rows of [start, end), anchor at the centre;
/// pixels outside the image are ignored.
pub fn morph(image: &GrayImage, kernel: &[(i64, i64)], width: u32, dilate: bool) -> GrayImage {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let (ax, ay) = ((width / 2) as i64, (kernel.len() / 2) as i64);
    // Horizontal pass per distinct row span, then combine the rows.
    let mut spans: Vec<(i64, i64)> = kernel.iter().copied().filter(|s| s.1 > s.0).collect();
    spans.sort();
    spans.dedup();
    let pick = |a: u8, b: u8| if dilate { a.max(b) } else { a.min(b) };
    let neutral = if dilate { 0u8 } else { 255u8 };
    let rows: Vec<Vec<u8>> = spans
        .iter()
        .map(|&(s, e)| {
            let mut out = vec![neutral; (w * h) as usize];
            for y in 0..h {
                for x in 0..w {
                    let mut v = neutral;
                    for k in s..e {
                        let sx = x + k - ax;
                        if (0..w).contains(&sx) {
                            v = pick(v, image.get_pixel(sx as u32, y as u32)[0]);
                        }
                    }
                    out[(y * w + x) as usize] = v;
                }
            }
            out
        })
        .collect();
    GrayImage::from_fn(w as u32, h as u32, |x, y| {
        let mut v = neutral;
        for (ky, span) in kernel.iter().enumerate() {
            if span.1 <= span.0 {
                continue;
            }
            let sy = y as i64 + ky as i64 - ay;
            if (0..h).contains(&sy) {
                let row = &rows[spans.iter().position(|s| s == span).unwrap()];
                v = pick(v, row[(sy * w + x as i64) as usize]);
            }
        }
        image::Luma([v])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reflect101_mirrors_without_repeating_the_edge() {
        let got: Vec<usize> = (-3..8).map(|i| reflect101(i, 5)).collect();
        assert_eq!(got, vec![3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1]);
    }

    #[test]
    fn gray_uses_opencv_weights() {
        let mut image = BgrImage::new(3, 1);
        image.put_pixel(0, 0, Rgb([255, 0, 0])); // blue
        image.put_pixel(1, 0, Rgb([0, 255, 0])); // green
        image.put_pixel(2, 0, Rgb([0, 0, 255])); // red
        let gray = bgr_to_gray(&image);
        assert_eq!(gray.as_raw(), &vec![29, 150, 76]);
    }

    #[test]
    fn morphology_closes_small_gaps() {
        let mut image = GrayImage::new(9, 3);
        for x in [0, 1, 2, 3, 5, 6, 7, 8] {
            image.put_pixel(x, 1, Luma([255]));
        }
        let closed = close_rect(&image, 3);
        assert_eq!(closed.get_pixel(4, 1)[0], 255);
        assert_eq!(erode_rect(&image, 3, 1).get_pixel(3, 1)[0], 0);
        assert_eq!(dilate_rect(&image, 1, 3).get_pixel(0, 0)[0], 255);
    }

    #[test]
    fn contours_area_and_box() {
        let mut image = GrayImage::new(10, 8);
        for y in 2..6 {
            for x in 3..8 {
                image.put_pixel(x, y, Luma([255]));
            }
        }
        let contours = external_contours(&image);
        assert_eq!(contours.len(), 1);
        assert_eq!(bounding_rect(&contours[0]), (3, 2, 5, 4));
        // OpenCV measures the polygon through the pixel centres: 4 x 3.
        assert_eq!(contour_area(&contours[0]), 12.);
    }

    #[test]
    fn pillow_resize_keeps_flat_colours() {
        let image = RgbImage::from_pixel(100, 40, Rgb([10, 128, 250]));
        let small = pil_resize_bicubic(&image, 37, 15);
        assert!(small.pixels().all(|p| p.0 == [10, 128, 250]));
        let large = pil_resize_bicubic(&image, 211, 83);
        assert!(large.pixels().all(|p| p.0 == [10, 128, 250]));
    }

    #[test]
    fn median_matches_numpy() {
        assert_eq!(median(&mut [3., 1., 2.]), 2.);
        assert_eq!(median(&mut [4., 1., 3., 2.]), 2.5);
    }
}
