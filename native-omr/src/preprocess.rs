//! Port of the image preparation in `homr/main.py` (`load_and_preprocess_predictions`):
//! autocrop, scale to 1920 px width (`homr/resize.py`) and CLAHE (`homr/color_adjust.py`).

use crate::autocrop::autocrop_with_offset;
use crate::cv::{BgrImage, bgr_to_gray, clahe, pil_resize_bicubic};
use image::GrayImage;

pub const TARGET_WIDTH: u32 = 1920;

/// `calc_target_image_size`: fixed width, height scaled and rounded like Python's `round`.
pub fn target_size(width: u32, height: u32) -> (u32, u32) {
    if width == TARGET_WIDTH {
        return (width, height);
    }
    let ratio = TARGET_WIDTH as f64 / width as f64;
    (
        TARGET_WIDTH,
        (height as f64 * ratio).round_ties_even() as u32,
    )
}

/// `resize_image`.
pub fn resize_image(image: &BgrImage) -> BgrImage {
    let (w, h) = target_size(image.width(), image.height());
    if (w, h) == image.dimensions() {
        return image.clone();
    }
    pil_resize_bicubic(image, w, h)
}

/// `apply_clahe`: grey image with local contrast adjustment (clip limit 1, 8 x 8 tiles).
pub fn apply_clahe(image: &BgrImage) -> GrayImage {
    clahe(&bgr_to_gray(image), 1.0, 8)
}

pub struct Prepared {
    /// Top left corner of the crop in the input image.
    pub offset: (u32, u32),
    /// Size after cropping (before scaling), for mapping results back.
    pub cropped: (u32, u32),
    /// Scaled colour image.
    pub resized: BgrImage,
    /// Grey, contrast-adjusted image: the input of the segmentation.
    pub preprocessed: GrayImage,
}

pub fn prepare(image: &BgrImage) -> Prepared {
    let (cropped, offset) = autocrop_with_offset(image);
    let resized = resize_image(&cropped);
    let preprocessed = apply_clahe(&resized);
    Prepared {
        offset,
        cropped: cropped.dimensions(),
        resized,
        preprocessed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_size_rounds_like_python() {
        assert_eq!(target_size(1920, 777), (1920, 777));
        assert_eq!(target_size(1800, 678), (1920, 723));
        assert_eq!(target_size(2080, 1002), (1920, 925));
        // 1000 * 1.92 = 1920.0, 1001 * 0.96 = 960.96
        assert_eq!(target_size(2000, 1001), (1920, 961));
    }
}
