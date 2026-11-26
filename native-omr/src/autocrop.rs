//! Port of `homr/autocrop.py`: finds the sheet of paper in a photo, crops to it and paints what
//! lies beside a rotated sheet (e.g. a desk) in the paper colour.

use crate::cv::{
    BgrImage, blur_bgr, bounding_rect, close_rect, contour_area, dilate_rect, erode_rect,
    external_contours, fill_convex_hull, median, threshold_binary,
};
use image::{GrayImage, Luma, Rgb};
use imageproc::point::Point;

/// Light and shadows change the brightness of paper but hardly its colour.
const MAX_CHROMATICITY_DIFFERENCE: f32 = 0.07;

/// Colour without brightness: every channel divided by the sum of the channels.
fn chromaticity(pixel: [u8; 3]) -> [f32; 3] {
    let values = pixel.map(|v| v as f32 + 1.);
    let sum: f32 = values.iter().sum();
    values.map(|v| v / sum)
}

fn median_chromaticity(pixels: &[[u8; 3]]) -> [f32; 3] {
    let chroma: Vec<[f32; 3]> = pixels.iter().map(|&p| chromaticity(p)).collect();
    [0, 1, 2].map(|c| {
        let mut values: Vec<f64> = chroma.iter().map(|v| v[c] as f64).collect();
        median(&mut values) as f32
    })
}

fn region(image: &BgrImage, x0: u32, y0: u32, x1: u32, y1: u32) -> Vec<[u8; 3]> {
    let mut pixels = Vec::new();
    for y in y0..y1.min(image.height()) {
        for x in x0..x1.min(image.width()) {
            pixels.push(image.get_pixel(x, y).0);
        }
    }
    pixels
}

fn is_paper(pixels: &[[u8; 3]], paper: [f32; 3]) -> bool {
    if pixels.is_empty() {
        return true;
    }
    let c = median_chromaticity(pixels);
    (0..3).map(|i| (c[i] - paper[i]).abs()).sum::<f32>() <= MAX_CHROMATICITY_DIFFERENCE
}

/// Extends the box to the image border on every side where the strip beside it is paper.
fn keep_sides_with_paper(
    image: &BgrImage,
    (x, y, w, h): (u32, u32, u32, u32),
    paper: [f32; 3],
) -> (u32, u32, u32, u32) {
    let (width, height) = (image.width(), image.height());
    let keep_left = is_paper(&region(image, 0, y, x, y + h), paper);
    let keep_right = is_paper(&region(image, x + w, y, width, y + h), paper);
    let keep_top = is_paper(&region(image, x, 0, x + w, y), paper);
    let keep_bottom = is_paper(&region(image, x, y + h, x + w, height), paper);
    let left = if keep_left { 0 } else { x };
    let top = if keep_top { 0 } else { y };
    let right = if keep_right { width } else { x + w };
    let bottom = if keep_bottom { height } else { y + h };
    (left, top, right - left, bottom - top)
}

/// Fills what lies beside the sheet (outside the hull of its contour) with the paper colour,
/// where it is bright and has another colour than the paper.
fn remove_surroundings(crop: &BgrImage, sheet: &[Point<i32>], paper: &[[u8; 3]]) -> BgrImage {
    let (w, h) = (crop.width(), crop.height());
    let mut beside = GrayImage::from_pixel(w, h, Luma([1]));
    fill_convex_hull(&mut beside, sheet, 0);
    let medians: [f64; 3] = [0, 1, 2].map(|c| {
        let mut values: Vec<f64> = paper.iter().map(|p| p[c] as f64).collect();
        median(&mut values)
    });
    // numpy keeps the float medians for the brightness check and truncates for painting.
    let paper_colour = medians.map(|v| v as u8);
    let paper_chroma = median_chromaticity(paper);
    let paper_mean = medians.iter().sum::<f64>() / 3.;
    let smooth = blur_bgr(crop, 7);
    let mut background = GrayImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            if beside.get_pixel(x, y)[0] == 0 {
                continue;
            }
            let s = smooth.get_pixel(x, y).0;
            let c = chromaticity(s);
            let difference: f32 = (0..3).map(|i| (c[i] - paper_chroma[i]).abs()).sum();
            let bright = s.iter().map(|&v| v as f64).sum::<f64>() / 3. > 0.25 * paper_mean;
            if bright && difference > MAX_CHROMATICITY_DIFFERENCE {
                background.put_pixel(x, y, Luma([1]));
            }
        }
    }
    let background = dilate_rect(&background, 5, 5);
    let mut result = crop.clone();
    for y in 0..h {
        for x in 0..w {
            if background.get_pixel(x, y)[0] > 0 && beside.get_pixel(x, y)[0] > 0 {
                result.put_pixel(x, y, Rgb(paper_colour));
            }
        }
    }
    result
}

/// `autocrop_with_offset`: the cropped image and the top left corner of the crop.
pub fn autocrop_with_offset(image: &BgrImage) -> (BgrImage, (u32, u32)) {
    let unchanged = || (image.clone(), (0, 0));
    let gray = crate::cv::bgr_to_gray(image);
    // homr takes the histogram of the first (blue) channel, not of the grey image.
    let mut hist = [0u32; 256];
    for p in image.pixels() {
        hist[p[0] as usize] += 1;
    }
    let dominant = hist
        .iter()
        .enumerate()
        .fold(
            (0usize, 0u32),
            |best, (i, &n)| if n > best.1 { (i, n) } else { best },
        )
        .0 as i32;
    let thresh = threshold_binary(&gray, dominant - 30);
    let morph = erode_rect(&close_rect(&thresh, 7), 9, 9);

    let mut best: Option<(f64, Vec<Point<i32>>)> = None;
    for contour in external_contours(&morph) {
        let area = contour_area(&contour);
        if area > best.as_ref().map_or(0., |b| b.0) {
            best = Some((area, contour));
        }
    }
    let Some((_, big)) = best else {
        return unchanged();
    };
    let (x, y, w, h) = bounding_rect(&big);
    let (page_w, page_h) = (image.width() as i32, image.height() as i32);
    // Without a large contour the picture is assumed to show a full page.
    if (w as f64) < page_w as f64 * 0.25 || (h as f64) < page_h as f64 * 0.25 {
        return unchanged();
    }
    // A sample of the paper (every tenth bright pixel in the box) is enough to know its colour.
    let mut paper = Vec::new();
    let mut index = 0usize;
    for py in y..y + h {
        for px in x..x + w {
            if thresh.get_pixel(px as u32, py as u32)[0] > 0 {
                if index.is_multiple_of(10) {
                    paper.push(image.get_pixel(px as u32, py as u32).0);
                }
                index += 1;
            }
        }
    }
    if paper.is_empty() {
        return unchanged();
    }
    let paper_chroma = median_chromaticity(&paper);
    // The contour was eroded; keep a margin so that staffs at the edge of the paper stay.
    let margin = 5.max(page_w.max(page_h) / 100);
    let (x0, y0) = ((x - margin).max(0), (y - margin).max(0));
    let (x1, y1) = ((x + w + margin).min(page_w), (y + h + margin).min(page_h));
    let (cx, cy, cw, ch) = keep_sides_with_paper(
        image,
        (x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32),
        paper_chroma,
    );
    if (cx, cy, cw, ch) == (0, 0, page_w as u32, page_h as u32) {
        return unchanged();
    }
    let crop = image::imageops::crop_imm(image, cx, cy, cw, ch).to_image();
    let sheet: Vec<Point<i32>> = big
        .iter()
        .map(|p| Point::new(p.x - cx as i32, p.y - cy as i32))
        .collect();
    (remove_surroundings(&crop, &sheet, &paper), (cx, cy))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_page_scan_stays_as_it_is() {
        let image = BgrImage::from_pixel(200, 100, Rgb([250, 250, 250]));
        let (cropped, offset) = autocrop_with_offset(&image);
        assert_eq!(offset, (0, 0));
        assert_eq!(cropped.dimensions(), (200, 100));
    }

    #[test]
    fn paper_on_a_dark_desk_is_cut_out() {
        // The paper has to cover most of the picture: homr thresholds at its dominant colour.
        let mut image = BgrImage::from_pixel(300, 200, Rgb([40, 70, 110]));
        for y in 15..185 {
            for x in 20..280 {
                image.put_pixel(x, y, Rgb([235, 238, 240]));
            }
        }
        let (cropped, (x, y)) = autocrop_with_offset(&image);
        // The eroded paper box (4 px inside) plus the margin of five pixels.
        assert_eq!((x, y), (19, 14));
        assert!(cropped.width() < 300 && cropped.height() < 200);
    }
}
