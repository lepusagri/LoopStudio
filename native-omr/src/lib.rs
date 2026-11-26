//! Optical music recognition for LoopStudio: a Rust port of homr
//! (<https://github.com/liebharc/homr>, AGPL-3.0), so that recognising sheet music needs no
//! Python and can run on Android. Like homr, this crate is licensed under AGPL-3.0.
//!
//! Ported so far: image preparation (autocrop, scaling, CLAHE) and the segmentation.

#[macro_use]
pub mod lang;
pub mod autocrop;
pub mod boxes;
pub mod cv;
pub mod delaunay;
pub mod fraction;
pub mod geometry;
pub mod imgproc;
pub mod musicxml;
pub mod noise;
pub mod notes;
pub mod np;
pub mod pdf;
pub mod pipeline;
pub mod preprocess;
pub mod score;
pub mod segmentation;
pub mod staff;
pub mod staff_image;
pub mod symbols;
pub mod systems;
pub mod transformer;
pub mod xml;

use anyhow::Result;
use ort::environment::Environment;
use std::path::Path;

/// Loads the ONNX Runtime library (e.g. `onnxruntime.dll` or `libonnxruntime.so`).
pub fn environment(library: &Path) -> Result<Environment> {
    Ok(ort::init_from(library)?
        .with_name("loopstudio-omr")
        .with_telemetry(false)
        .build()?)
}
