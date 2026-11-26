use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use loopstudio_omr::{cv, musicxml, pdf, pipeline, preprocess, segmentation, transformer};
use std::{path::PathBuf, time::Instant};

/// Optical music recognition (Rust port of homr). During the port, single stages can be run.
#[derive(Parser)]
struct Args {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Crops, scales and contrast-adjusts a photo or scan.
    Prepare {
        image: PathBuf,
        /// Folder for `preprocessed.png` and `meta.json`.
        #[arg(long)]
        out: PathBuf,
    },
    /// Prepares the image and classifies every pixel with the segmentation model.
    Segment {
        image: PathBuf,
        #[arg(long)]
        out: PathBuf,
        /// Folder with the homr segmentation model.
        #[arg(long)]
        models: PathBuf,
        /// ONNX Runtime library.
        #[arg(long)]
        onnxruntime: PathBuf,
        #[arg(long, default_value_t = 4)]
        threads: usize,
    },
    /// Reads the notes of photos or scans and writes MusicXML (what homr does); several pages
    /// are joined into one score.
    Transcribe {
        #[arg(required = true)]
        images: Vec<PathBuf>,
        /// MusicXML file to write.
        #[arg(long)]
        out: PathBuf,
        /// Folder with the homr models (segmentation, encoder, decoder).
        #[arg(long)]
        models: PathBuf,
        #[arg(long)]
        onnxruntime: PathBuf,
        #[arg(long, default_value_t = 4)]
        threads: usize,
        /// Tempo mark for the first part (quarter notes per minute).
        #[arg(long)]
        metronome: Option<u32>,
        /// PDFium library (pdfium.dll / libpdfium.so), needed for PDFs.
        #[arg(long)]
        pdfium: Option<PathBuf>,
    },
    /// Segments the image, finds the staffs and writes the straightened staff images that the
    /// transformer reads (`staff-N.png`) and `staffs.json`.
    Staffs {
        image: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        models: PathBuf,
        #[arg(long)]
        onnxruntime: PathBuf,
        #[arg(long, default_value_t = 4)]
        threads: usize,
    },
}

fn main() -> Result<()> {
    match Args::parse().command {
        Command::Prepare { image, out } => {
            let started = Instant::now();
            let prepared = preprocess::prepare(&cv::read_bgr(&image).context("image")?);
            std::fs::create_dir_all(&out)?;
            prepared.preprocessed.save(out.join("preprocessed.png"))?;
            write_meta(&out, &prepared, started.elapsed().as_secs_f64(), None)?;
        }
        Command::Segment {
            image,
            out,
            models,
            onnxruntime,
            threads,
        } => {
            let started = Instant::now();
            let prepared = preprocess::prepare(&cv::read_bgr(&image).context("image")?);
            let prepared_at = started.elapsed().as_secs_f64();
            let environment = loopstudio_omr::environment(&onnxruntime)?;
            let mut segnet = segmentation::Segnet::new(
                &environment,
                &models.join(segmentation::MODEL),
                threads,
            )?;
            let classes = segnet.classify(&prepared.preprocessed)?;
            std::fs::create_dir_all(&out)?;
            prepared.preprocessed.save(out.join("preprocessed.png"))?;
            classes.save(out.join("classes.png"))?;
            write_meta(
                &out,
                &prepared,
                prepared_at,
                Some(started.elapsed().as_secs_f64() - prepared_at),
            )?;
        }
        Command::Transcribe {
            images,
            out,
            models,
            onnxruntime,
            threads,
            metronome,
            pdfium,
        } => {
            let started = Instant::now();
            // homr renders the pages of a PDF first and reads them like several images
            let mut inputs: Vec<(String, cv::BgrImage)> = Vec::new();
            for image in &images {
                let is_pdf = image
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
                if is_pdf {
                    let library = pdfium.as_ref().context("--pdfium")?;
                    for (i, page) in pdf::render_pages(library, image, 300.)?
                        .into_iter()
                        .enumerate()
                    {
                        inputs.push((format!("{} ({})", image.display(), i + 1), page));
                    }
                } else {
                    inputs.push((
                        image.display().to_string(),
                        cv::read_bgr(image).context("image")?,
                    ));
                }
            }
            anyhow::ensure!(!inputs.is_empty(), "No pages");
            let environment = loopstudio_omr::environment(&onnxruntime)?;
            let mut segnet = segmentation::Segnet::new(
                &environment,
                &models.join(segmentation::MODEL),
                threads,
            )?;
            let mut transformer = transformer::Transformer::new(&environment, &models, threads)?;
            let args = musicxml::Arguments {
                metronome,
                ..Default::default()
            };
            let mut pages = Vec::new();
            for (name, image) in &inputs {
                eprintln!("Processing {name}");
                let prepared = preprocess::prepare(image);
                eprintln!("Starting Inference");
                let classes = segnet.classify(&prepared.preprocessed)?;
                let mut log = |line: &str| eprintln!("{line}");
                pages.push(pipeline::transcribe(
                    &prepared,
                    &classes,
                    &mut transformer,
                    &args,
                    &mut log,
                )?);
                eprintln!("Finished {name}");
            }
            let xml = if pages.len() == 1 {
                pages[0].0.to_string(pages[0].1)
            } else {
                eprintln!("Starting with {}", inputs[0].0);
                musicxml::concat(&pages)
            };
            std::fs::write(&out, xml)?;
            eprintln!("Done in {:.1} s", started.elapsed().as_secs_f64());
        }
        Command::Staffs {
            image,
            out,
            models,
            onnxruntime,
            threads,
        } => {
            let started = Instant::now();
            let prepared = preprocess::prepare(&cv::read_bgr(&image).context("image")?);
            let environment = loopstudio_omr::environment(&onnxruntime)?;
            let mut segnet = segmentation::Segnet::new(
                &environment,
                &models.join(segmentation::MODEL),
                threads,
            )?;
            let classes = segnet.classify(&prepared.preprocessed)?;
            let segmented_at = started.elapsed().as_secs_f64();
            let page = pipeline::read_page(&prepared.preprocessed, &classes)?;
            let staffs_seconds = started.elapsed().as_secs_f64() - segmented_at;
            std::fs::create_dir_all(&out)?;
            let mut list = Vec::new();
            for (i, staff) in page.staffs.iter().enumerate() {
                let file = format!("staff-{i}.png");
                staff.image.image.save(out.join(&file))?;
                list.push(serde_json::json!({
                    "file": file, "system": staff.system, "voice": staff.voice, "grandStaff": staff.is_grandstaff,
                }));
            }
            let meta = serde_json::json!({
                "staffs": list,
                "systems": page.systems,
                "segmentSeconds": segmented_at,
                "staffSeconds": staffs_seconds,
            });
            std::fs::write(out.join("staffs.json"), serde_json::to_vec_pretty(&meta)?)?;
        }
    }
    Ok(())
}

fn write_meta(
    out: &std::path::Path,
    prepared: &preprocess::Prepared,
    prepare_seconds: f64,
    segment_seconds: Option<f64>,
) -> Result<()> {
    let meta = serde_json::json!({
        "offset": [prepared.offset.0, prepared.offset.1],
        "cropped": [prepared.cropped.0, prepared.cropped.1],
        "resized": [prepared.resized.width(), prepared.resized.height()],
        "prepareSeconds": prepare_seconds,
        "segmentSeconds": segment_seconds,
    });
    std::fs::write(out.join("meta.json"), serde_json::to_vec_pretty(&meta)?)?;
    Ok(())
}
