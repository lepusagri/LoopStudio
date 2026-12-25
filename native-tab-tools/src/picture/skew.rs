//! Straightens scans that lie slightly tilted: string lines have to run along the pixel rows.
use super::DARK;
use image::{GrayImage, Luma};

const MAX_TILT: f64 = 4.; // degrees
/// Below this a line stays within a pixel or two across the page.
const MIN_TILT: f64 = 0.04;

/// Tilt of the horizontal lines in degrees, positive when they fall to the right.
pub fn tilt(gray: &GrayImage) -> f64 {
    let (width, height) = (gray.width() as usize, gray.height() as usize);
    // Upper edges of the ink: thick shapes weigh no more than thin lines.
    let dark = |x: usize, y: usize| gray.as_raw()[y * width + x] < DARK;
    let mut points = vec![];
    for y in 1..height {
        for x in 0..width {
            if dark(x, y) && !dark(x, y - 1) {
                points.push((x as f64 - width as f64 / 2., y as f64));
            }
        }
    }
    if points.is_empty() {
        return 0.;
    }
    // Along the right direction the points of a line fall into one row: few rows with many
    // points give the largest sum of squares.
    let margin = (width as f64 / 2. * MAX_TILT.to_radians().tan()).ceil() + 1.;
    let mut rows = vec![0f64; height + 2 * margin as usize + 1];
    let mut sharpness = |degrees: f64| {
        let slope = degrees.to_radians().tan();
        rows.fill(0.);
        for (x, y) in &points {
            rows[(y - x * slope + margin).round() as usize] += 1.;
        }
        rows.iter().map(|n| n * n).sum::<f64>()
    };
    let straight = sharpness(0.);
    let mut best = (0., straight);
    let mut try_around = |centre: f64, step: f64, count: i32, best: &mut (f64, f64)| {
        for i in -count..=count {
            let degrees = centre + f64::from(i) * step;
            if degrees.abs() > MAX_TILT {
                continue;
            }
            let value = sharpness(degrees);
            if value > best.1 {
                *best = (degrees, value);
            }
        }
    };
    try_around(0., 0.1, (MAX_TILT / 0.1) as i32, &mut best);
    let coarse = best.0;
    try_around(coarse, 0.02, 5, &mut best);
    if best.0.abs() < MIN_TILT || best.1 < 1.05 * straight {
        0.
    } else {
        best.0
    }
}

/// The picture turned back by `degrees` around its centre; new corners are white.
pub fn turned(gray: &GrayImage, degrees: f64) -> GrayImage {
    if degrees == 0. {
        return gray.clone();
    }
    let (sin, cos) = degrees.to_radians().sin_cos();
    let (width, height) = (gray.width() as i32, gray.height() as i32);
    let middle = (f64::from(width) / 2., f64::from(height) / 2.);
    let at = |x: i32, y: i32| {
        if (0..width).contains(&x) && (0..height).contains(&y) {
            f64::from(gray.get_pixel(x as u32, y as u32)[0])
        } else {
            255.
        }
    };
    GrayImage::from_fn(gray.width(), gray.height(), |x, y| {
        let (dx, dy) = (f64::from(x) - middle.0, f64::from(y) - middle.1);
        let (sx, sy) = (
            middle.0 + dx * cos - dy * sin,
            middle.1 + dx * sin + dy * cos,
        );
        let (x, y) = (sx.floor(), sy.floor());
        let (right, down) = (sx - x, sy - y);
        let (x, y) = (x as i32, y as i32);
        let upper = at(x, y) * (1. - right) + at(x + 1, y) * right;
        let lower = at(x, y + 1) * (1. - right) + at(x + 1, y + 1) * right;
        Luma([(upper * (1. - down) + lower * down).round() as u8])
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_tilted_staff_is_straightened() {
        let mut page = GrayImage::from_pixel(900, 400, Luma([255]));
        for line in 0..6 {
            for x in 50..850 {
                page.put_pixel(x, 150 + 16 * line, Luma([0]));
                page.put_pixel(x, 151 + 16 * line, Luma([0]));
            }
        }
        assert_eq!(tilt(&page), 0.);
        let tilted = turned(&page, -1.3);
        assert!((tilt(&tilted) - 1.3).abs() < 0.05, "{}", tilt(&tilted));
        assert!(tilt(&turned(&tilted, 1.3)).abs() < 0.05);
        assert_eq!(tilt(&GrayImage::from_pixel(50, 50, Luma([255]))), 0.);
    }
}
