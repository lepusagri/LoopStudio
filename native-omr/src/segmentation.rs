//! Port of `homr/segmentation/inference_segnet.py`: the UNet classifies every pixel of the
//! prepared page in 320 x 320 tiles into background, stems/rests, noteheads, clefs/keys, staff
//! lines and other symbols.

use anyhow::{Context, Result, ensure};
use image::{GrayImage, Luma};
use ort::{environment::Environment, session::Session, value::TensorRef};
use std::path::Path;

pub const WINDOW: usize = 320;
/// homr calls the segmentation with a step of 320, so the tiles do not overlap
/// (except the last row and column, which are moved back into the image).
pub const STEP: usize = 320;
pub const BATCH: usize = 8;
pub const CLASSES: usize = 6;

pub const STEMS_RESTS: u8 = 1;
pub const NOTEHEAD: u8 = 2;
pub const CLEFS_KEYS: u8 = 3;
pub const STAFF: u8 = 4;
pub const SYMBOLS: u8 = 5;

/// File name of the segmentation model in the homr releases (fp32, for the CPU).
pub const MODEL: &str = "segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f.onnx";

pub struct Segnet {
    session: Session,
}

impl Segnet {
    pub fn new(environment: &Environment, model: &Path, threads: usize) -> Result<Self> {
        let session = Session::builder(environment)?
            .with_intra_threads(threads)
            .map_err(|e| anyhow::anyhow!(e.to_string()))?
            .commit_from_file(model)
            .with_context(|| {
                crate::trf!(
                    "The model could not be loaded: {}",
                    "Modell konnte nicht geladen werden: {}",
                    model.display()
                )
            })?;
        Ok(Self { session })
    }

    /// Runs a batch of (3, 320, 320) tiles and returns the class with the highest score per pixel.
    fn run(&mut self, tiles: &[f32], count: usize) -> Result<Vec<Vec<u8>>> {
        let tensor = TensorRef::from_array_view(([count, 3, WINDOW, WINDOW], tiles))?;
        let output = self.session.run(ort::inputs![tensor])?;
        let (shape, data) = output[0].try_extract_tensor::<f32>()?;
        ensure!(
            shape.len() == 4 && shape[0] as usize == count && shape[1] as usize == CLASSES,
            "{}",
            crate::tr!(
                "Unexpected segmentation output.",
                "Unerwartete Segmentierungsausgabe."
            )
        );
        let plane = WINDOW * WINDOW;
        Ok((0..count)
            .map(|b| {
                let scores = &data[b * CLASSES * plane..(b + 1) * CLASSES * plane];
                (0..plane)
                    .map(|i| {
                        // np.argmax: the first of equal maxima wins.
                        let mut best = 0;
                        for c in 1..CLASSES {
                            if scores[c * plane + i] > scores[best * plane + i] {
                                best = c;
                            }
                        }
                        best as u8
                    })
                    .collect()
            })
            .collect())
    }

    /// `inference`: one class (0..5) per pixel of the prepared grey image.
    pub fn classify(&mut self, image: &GrayImage) -> Result<GrayImage> {
        let (w, h) = (image.width() as i64, image.height() as i64);
        let win = WINDOW as i64;
        let mut results: Vec<Vec<u8>> = Vec::new();
        let mut batch: Vec<f32> = Vec::with_capacity(BATCH * 3 * WINDOW * WINDOW);
        let mut count = 0;
        let mut y_loop = 0;
        while y_loop < h.max(win) {
            let y = y_loop.min(h - win);
            let mut x_loop = 0;
            while x_loop < w.max(win) {
                let x = x_loop.min(w - win);
                extract_patch(image, y, x, &mut batch);
                count += 1;
                if count == BATCH {
                    results.extend(self.run(&batch, count)?);
                    batch.clear();
                    count = 0;
                }
                x_loop += STEP as i64;
            }
            y_loop += STEP as i64;
        }
        if count > 0 {
            results.extend(self.run(&batch, count)?);
        }
        Ok(merge_patches(&results, image.width(), image.height()))
    }
}

/// `extract_patch` for a grey image converted to three equal channels: a full window, padded
/// with white (255) outside the image, as float values 0..255 in channel-first order.
fn extract_patch(image: &GrayImage, y: i64, x: i64, out: &mut Vec<f32>) {
    let (w, h) = (image.width() as i64, image.height() as i64);
    let start = out.len();
    out.resize(start + 3 * WINDOW * WINDOW, 255.);
    for py in 0..WINDOW as i64 {
        let sy = y + py;
        if !(0..h).contains(&sy) {
            continue;
        }
        for px in 0..WINDOW as i64 {
            let sx = x + px;
            if !(0..w).contains(&sx) {
                continue;
            }
            let value = image.get_pixel(sx as u32, sy as u32)[0] as f32;
            for c in 0..3 {
                out[start + c * WINDOW * WINDOW + (py as usize) * WINDOW + px as usize] = value;
            }
        }
    }
}

/// `merge_patches`: averages the class numbers where tiles overlap and truncates, exactly like
/// homr (which divides class indices, not probabilities).
pub fn merge_patches(patches: &[Vec<u8>], width: u32, height: u32) -> GrayImage {
    let (w, h) = (width as i64, height as i64);
    let win = WINDOW as i64;
    let mut sum = vec![0f32; (w * h) as usize];
    let mut weight = vec![0f32; (w * h) as usize];
    let mut index = 0;
    let mut iy = 0;
    while iy < h {
        let y = iy.min(h - win);
        let (y0, y1) = (y.max(0), (y + win).min(h));
        let mut ix = 0;
        while ix < w {
            let x = ix.min(w - win);
            let (x0, x1) = (x.max(0), (x + win).min(w));
            if let Some(patch) = patches.get(index) {
                // homr copies patch[:ph, :pw] to [y0:y1, x0:x1], i.e. from the patch's top left.
                for py in 0..(y1 - y0) {
                    for px in 0..(x1 - x0) {
                        let target = ((y0 + py) * w + x0 + px) as usize;
                        sum[target] += patch[(py as usize) * WINDOW + px as usize] as f32;
                        weight[target] += 1.;
                    }
                }
            }
            index += 1;
            ix += STEP as i64;
        }
        iy += STEP as i64;
    }
    GrayImage::from_fn(width, height, |x, y| {
        let i = (y as i64 * w + x as i64) as usize;
        let wgt = if weight[i] == 0. { 1. } else { weight[i] };
        Luma([(sum[i] / wgt) as u8])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_cover_the_image_and_overlap_at_the_end() {
        // 400 x 330: columns at 0 and 80, rows at 0 and 10.
        let mut patches = Vec::new();
        for value in [1u8, 2, 3, 4] {
            patches.push(vec![value; WINDOW * WINDOW]);
        }
        let merged = merge_patches(&patches, 400, 330);
        assert_eq!(merged.get_pixel(0, 0)[0], 1);
        assert_eq!(merged.get_pixel(399, 0)[0], 2);
        // Overlap of tiles 1 and 2: (1 + 2) / 2 = 1.5, truncated.
        assert_eq!(merged.get_pixel(100, 0)[0], 1);
        // Overlap of all four tiles: (1 + 2 + 3 + 4) / 4 = 2.5, truncated.
        assert_eq!(merged.get_pixel(100, 100)[0], 2);
        assert_eq!(merged.get_pixel(399, 329)[0], 4);
    }

    #[test]
    fn patches_are_padded_with_white() {
        let image = GrayImage::from_pixel(10, 10, Luma([7]));
        let mut out = Vec::new();
        extract_patch(&image, -5, 0, &mut out);
        assert_eq!(out[0], 255.);
        assert_eq!(out[5 * WINDOW], 7.);
        assert_eq!(out[5 * WINDOW + 10], 255.);
        assert_eq!(out.len(), 3 * WINDOW * WINDOW);
    }
}
