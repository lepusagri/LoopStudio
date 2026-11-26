//! Compares the port with reference data written by homr 0.7.1 (`tooling/homr_golden.py`).
//! The segmentation comparison needs the model and ONNX Runtime:
//! `LOOPSTUDIO_OMR_MODELS=<folder with the homr models> ORT_DYLIB_PATH=<onnxruntime library>`.

use image::GrayImage;
use loopstudio_omr::{cv, preprocess, segmentation};
use std::path::{Path, PathBuf};

const FIXTURES: [&str; 4] = ["synth.png", "photo.jpg", "desk.png", "piano.png"];

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn golden(name: &str) -> PathBuf {
    fixture(name).with_extension("golden")
}

fn meta(name: &str) -> serde_json::Value {
    serde_json::from_slice(&std::fs::read(golden(name).join("meta.json")).unwrap()).unwrap()
}

fn pair(value: &serde_json::Value) -> (u32, u32) {
    (
        value[0].as_u64().unwrap() as u32,
        value[1].as_u64().unwrap() as u32,
    )
}

/// Mean absolute difference and share of pixels that differ by more than `tolerance`.
fn difference(a: &GrayImage, b: &GrayImage, tolerance: u8) -> (f64, f64) {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum = 0u64;
    let mut off = 0u64;
    for (p, q) in a.pixels().zip(b.pixels()) {
        let d = p[0].abs_diff(q[0]);
        sum += d as u64;
        if d > tolerance {
            off += 1;
        }
    }
    let n = (a.width() * a.height()) as f64;
    (sum as f64 / n, off as f64 / n)
}

#[test]
fn preparation_matches_homr() {
    for name in FIXTURES {
        let expected = meta(name);
        let image = cv::read_bgr(&fixture(name)).unwrap();
        let prepared = preprocess::prepare(&image);
        assert_eq!(
            prepared.offset,
            pair(&expected["offset"]),
            "{name}: crop offset"
        );
        assert_eq!(
            prepared.cropped,
            pair(&expected["cropped"]),
            "{name}: crop size"
        );
        assert_eq!(
            prepared.resized.dimensions(),
            pair(&expected["resized"]),
            "{name}: size"
        );
        let reference = image::open(golden(name).join("clahe.png"))
            .unwrap()
            .to_luma8();
        let (mean, off) = difference(&prepared.preprocessed, &reference, 2);
        println!(
            "{name}: preprocessed mean difference {mean:.3}, {:.3} % off by more than 2",
            off * 100.
        );
        assert!(
            mean < 0.5 && off < 0.005,
            "{name}: preprocessing differs ({mean}, {off})"
        );
    }
}

#[test]
fn segmentation_matches_homr() {
    let (Ok(models), Ok(library)) = (
        std::env::var("LOOPSTUDIO_OMR_MODELS"),
        std::env::var("ORT_DYLIB_PATH"),
    ) else {
        eprintln!("skipped: LOOPSTUDIO_OMR_MODELS and ORT_DYLIB_PATH are not set");
        return;
    };
    let environment = loopstudio_omr::environment(Path::new(&library)).unwrap();
    let mut segnet = segmentation::Segnet::new(
        &environment,
        &Path::new(&models).join(segmentation::MODEL),
        2,
    )
    .unwrap();
    for name in FIXTURES {
        let prepared = preprocess::prepare(&cv::read_bgr(&fixture(name)).unwrap());
        let classes = segnet.classify(&prepared.preprocessed).unwrap();
        let reference = image::open(golden(name).join("classes.png"))
            .unwrap()
            .to_luma8();
        assert_eq!(classes.dimensions(), reference.dimensions());
        // Agreement among pixels that either side marks as part of the music.
        let (mut marked, mut same) = (0u64, 0u64);
        for (p, q) in classes.pixels().zip(reference.pixels()) {
            if p[0] != 0 || q[0] != 0 {
                marked += 1;
                if p[0] == q[0] {
                    same += 1;
                }
            }
        }
        let agreement = same as f64 / marked.max(1) as f64;
        println!(
            "{name}: segmentation agrees on {:.2} % of {marked} marked pixels",
            agreement * 100.
        );
        assert!(
            agreement > 0.995,
            "{name}: segmentation differs ({agreement})"
        );
    }
}
