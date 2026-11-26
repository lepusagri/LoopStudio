use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use loopstudio_omr::{cv, preprocess, segmentation};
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
