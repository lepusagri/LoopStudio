//! Optical music recognition for LoopStudio: a Rust port of homr
//! (<https://github.com/liebharc/homr>, AGPL-3.0), so that recognising sheet music needs no
//! Python and can run on Android. Like homr, this crate is licensed under AGPL-3.0.
//!
//! The whole homr pipeline is ported; [`transcribe_files`] reads images and PDFs to MusicXML.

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

/// Reads photos, scans and PDFs (rendered with PDFium) to one MusicXML document, like
/// `homr` with several pages. `progress` receives homr's log lines; returning an error from
/// it cancels the recognition.
pub fn transcribe_files(
    files: &[std::path::PathBuf],
    models: &Path,
    environment: &Environment,
    pdfium: Option<&Path>,
    threads: usize,
    args: &musicxml::Arguments,
    progress: &mut dyn FnMut(&str) -> Result<()>,
) -> Result<String> {
    use anyhow::Context;
    // homr renders the pages of a PDF first and reads them like several images
    let mut inputs: Vec<(String, cv::BgrImage)> = Vec::new();
    for file in files {
        let is_pdf = file
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
        if is_pdf {
            let library = pdfium.context("PDFium is needed to read PDFs")?;
            for (i, page) in pdf::render_pages(library, file, 300.)?
                .into_iter()
                .enumerate()
            {
                inputs.push((format!("{} ({})", file.display(), i + 1), page));
            }
        } else {
            inputs.push((
                file.display().to_string(),
                cv::read_bgr(file).with_context(|| format!("image {}", file.display()))?,
            ));
        }
    }
    anyhow::ensure!(!inputs.is_empty(), "No pages");
    let mut segnet =
        segmentation::Segnet::new(environment, &models.join(segmentation::MODEL), threads)?;
    let mut transformer = transformer::Transformer::new(environment, models, threads)?;
    let mut pages = Vec::new();
    for (name, image) in &inputs {
        progress(&format!("Processing {name}"))?;
        let prepared = preprocess::prepare(image);
        progress("Starting Inference")?;
        let classes = segnet.classify(&prepared.preprocessed)?;
        pages.push(pipeline::transcribe(
            &prepared,
            &classes,
            &mut transformer,
            args,
            progress,
        )?);
        progress(&format!("Finished {name}"))?;
    }
    Ok(if pages.len() == 1 {
        pages[0].0.to_string(pages[0].1)
    } else {
        progress(&format!("Starting with {}", inputs[0].0))?;
        musicxml::concat(&pages)
    })
}
