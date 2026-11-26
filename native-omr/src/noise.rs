//! homr's `noise_filtering.py`: blanks out areas where the staff prediction is noisy (e.g. text
//! or texture misread as staff lines), unless that would remove more than half of the image.

use crate::cv::reflect101;
use image::GrayImage;

/// homr's `constants.image_noise_limit`.
const NOISE_LIMIT: u8 = 50;

/// `estimate_noise`: mean absolute response of the Laplacian-like kernel
/// [[1, -2, 1], [-2, 4, -2], [1, -2, 1]] (`cv2.filter2D`, reflect-101 border).
fn estimate_noise(gray: &GrayImage, x0: u32, y0: u32, w: u32, h: u32) -> f64 {
    const KERNEL: [[f64; 3]; 3] = [[1., -2., 1.], [-2., 4., -2.], [1., -2., 1.]];
    let mut total = 0.;
    for y in 0..h as i64 {
        for x in 0..w as i64 {
            let mut sum = 0.;
            for (ky, row) in KERNEL.iter().enumerate() {
                let sy = reflect101(y + ky as i64 - 1, h as i64) as u32;
                for (kx, k) in row.iter().enumerate() {
                    let sx = reflect101(x + kx as i64 - 1, w as i64) as u32;
                    sum += k * gray.get_pixel(x0 + sx, y0 + sy)[0] as f64;
                }
            }
            total += sum.abs();
        }
    }
    total / (w as f64 * h as f64)
}

/// `create_noise_grid(255 * staff)`: the mask (255 keep, 0 drop) or `None` when nothing (or more
/// than half of the cells) would be filtered.
pub fn noise_mask(staff: &GrayImage) -> Option<GrayImage> {
    let (width, height) = staff.dimensions();
    let gray = GrayImage::from_fn(width, height, |x, y| {
        image::Luma([staff.get_pixel(x, y)[0].wrapping_mul(255)])
    });
    let (m, n) = ((height / 20).max(1), (width / 20).max(1));
    let rows = height.div_ceil(m) as usize;
    let cols = width.div_ceil(n) as usize;
    let mut grid = vec![vec![0u8; cols]; rows];
    for (i, y1) in (0..height).step_by(m as usize).enumerate() {
        for (j, x1) in (0..width).step_by(n as usize).enumerate() {
            let (h, w) = (m.min(height - y1), n.min(width - x1));
            // numpy stores the float in a uint8 grid: truncation (wrapping when too large).
            grid[i][j] = estimate_noise(&gray, x1, y1, w, h) as i64 as u8;
        }
    }
    let mut mask = GrayImage::new(width, height);
    let (mut filtered, mut total) = (0usize, 0usize);
    for (i, y1) in (0..height).step_by(m as usize).enumerate() {
        for (j, x1) in (0..width).step_by(n as usize).enumerate() {
            let mut neighbours = Vec::with_capacity(4);
            if i > 0 {
                neighbours.push(grid[i - 1][j]);
            }
            if j > 0 {
                neighbours.push(grid[i][j - 1]);
            }
            if i + 1 < rows {
                neighbours.push(grid[i + 1][j]);
            }
            if j + 1 < cols {
                neighbours.push(grid[i][j + 1]);
            }
            if grid[i][j] > NOISE_LIMIT && neighbours.iter().any(|&v| v > NOISE_LIMIT) {
                filtered += 1;
            } else {
                for y in y1..(y1 + m).min(height) {
                    for x in x1..(x1 + n).min(width) {
                        mask.put_pixel(x, y, image::Luma([255]));
                    }
                }
            }
            total += 1;
        }
    }
    if filtered * 2 > total || filtered == 0 {
        None
    } else {
        Some(mask)
    }
}

/// `cv2.bitwise_and(img, img, mask=mask)`.
pub fn apply_mask(image: &GrayImage, mask: &GrayImage) -> GrayImage {
    GrayImage::from_fn(image.width(), image.height(), |x, y| {
        if mask.get_pixel(x, y)[0] != 0 {
            *image.get_pixel(x, y)
        } else {
            image::Luma([0])
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_staff_lines_are_not_filtered() {
        let staff = GrayImage::from_fn(400, 200, |_, y| image::Luma([(y % 12 == 0) as u8]));
        assert!(noise_mask(&staff).is_none());
    }

    #[test]
    fn noisy_patch_is_removed() {
        // A checkerboard patch in one corner is noise; the rest of the image is clean.
        let staff = GrayImage::from_fn(400, 200, |x, y| {
            image::Luma([(x < 80 && y < 40 && (x + y) % 2 == 0) as u8 | (y % 12 == 0) as u8])
        });
        let mask = noise_mask(&staff).expect("noise filtered");
        assert_eq!(mask.get_pixel(5, 5)[0], 0);
        assert_eq!(mask.get_pixel(300, 150)[0], 255);
    }
}
