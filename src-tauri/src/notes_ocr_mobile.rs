//! The three homr models for sheet music recognition (about 140 MB), downloaded once from
//! homr's releases and verified: on Android and in the light desktop installation. On Android
//! `loopstudio-omr` also runs in-process, because Android allows no helper programs from the
//! app's writable folders.
use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
#[cfg(any(target_os = "android", test))]
use std::path::PathBuf;
use std::{fs, io::Read, path::Path};

/// A homr model: the release archive and the SHA-256 of the archive itself.
pub struct Model {
    pub name: &'static str,
    pub zip_sha256: &'static str,
    pub zip_bytes: u64,
}

const RELEASE: &str = "https://github.com/liebharc/homr/releases/download/onnx_checkpoints";

/// The models of homr 0.7.1 that `loopstudio-omr` reads (fp32), as published by homr.
pub const MODELS: [Model; 3] = [
    Model {
        name: "segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f",
        zip_sha256: "1d4277354a8397a6830ef1279232e6d989c2d254b7451525e53ff3d3754b1f70",
        zip_bytes: 53_214_519,
    },
    Model {
        name: "encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31",
        zip_sha256: "d1c89a93a83a85a7a6980da624b60eb58c18ad453e7d72714b87d1265ea17d5b",
        zip_bytes: 48_281_161,
    },
    Model {
        name: "decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31",
        zip_sha256: "3875da31b68c8f4a8a0c875760a6476bf96a7b5bc25d3c020a05610c709dcf64",
        zip_bytes: 37_824_782,
    },
];

/// Written after all models were verified; its absence means "not set up".
const MARKER: &str = "ready.txt";

pub fn download_megabytes(models: &[Model]) -> u64 {
    models
        .iter()
        .map(|m| m.zip_bytes)
        .sum::<u64>()
        .div_ceil(1_000_000)
}

#[cfg(any(target_os = "android", test))]
pub fn ready(dir: &Path, models: &[Model]) -> bool {
    dir.join(MARKER).is_file()
        && models
            .iter()
            .all(|m| dir.join(format!("{}.onnx", m.name)).is_file())
}

pub fn url(model: &Model) -> String {
    format!("{RELEASE}/{}.zip", model.name)
}

/// Downloads (via `fetch`), verifies and unpacks the models into `dir`. `progress` gets the
/// bytes received so far and the total; returning an error from it cancels.
pub fn install(
    dir: &Path,
    models: &[Model],
    fetch: &dyn Fn(&Model) -> Result<Box<dyn Read>>,
    progress: &mut dyn FnMut(u64, u64) -> Result<()>,
) -> Result<()> {
    fs::create_dir_all(dir)?;
    let _ = fs::remove_file(dir.join(MARKER));
    let total: u64 = models.iter().map(|m| m.zip_bytes).sum();
    let mut received = 0u64;
    for model in models {
        let target = dir.join(format!("{}.onnx", model.name));
        if target.is_file() && dir.join(format!("{}.verified", model.name)).is_file() {
            received += model.zip_bytes;
            progress(received, total)?;
            continue;
        }
        let mut archive = tempfile::tempfile_in(dir)?;
        let mut hasher = Sha256::new();
        let mut reader = fetch(model)?.take(model.zip_bytes + 1);
        let mut buffer = vec![0; 1 << 16];
        let mut written = 0u64;
        loop {
            let read = reader.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            std::io::Write::write_all(&mut archive, &buffer[..read])?;
            written += read as u64;
            progress(received + written.min(model.zip_bytes), total)?;
        }
        ensure!(
            written == model.zip_bytes && format!("{:x}", hasher.finalize()) == model.zip_sha256,
            "{}",
            crate::tr!(
                "The downloaded recognition model is incomplete or altered.",
                "Das heruntergeladene Erkennungsmodell ist unvollständig oder verändert."
            )
        );
        received += model.zip_bytes;
        let mut zip = zip::ZipArchive::new(archive)?;
        let mut entry = zip
            .by_name(&format!("{}.onnx", model.name))
            .context("model missing in archive")?;
        let mut unpacked = tempfile::NamedTempFile::new_in(dir)?;
        std::io::copy(&mut entry, &mut unpacked)?;
        unpacked.persist(&target).map_err(|e| e.error)?;
        fs::write(
            dir.join(format!("{}.verified", model.name)),
            model.zip_sha256,
        )?;
    }
    fs::write(dir.join(MARKER), "loopstudio-omr models\n")?;
    Ok(())
}

/// Reads the pages to MusicXML in this process. `log` receives homr's log lines (used for
/// progress); returning an error from it cancels between steps.
#[cfg(any(target_os = "android", test))]
pub fn transcribe(
    pages: &[PathBuf],
    models: &Path,
    onnxruntime: &Path,
    pdfium: Option<&Path>,
    log: &mut dyn FnMut(&str) -> Result<()>,
) -> Result<String> {
    let environment = crate::fingering_command::onnx_environment(onnxruntime)?;
    // Phones get hot quickly; leave a core for the interface.
    let threads =
        std::thread::available_parallelism().map_or(2, |n| n.get().saturating_sub(1).clamp(1, 4));
    loopstudio_omr::transcribe_files(
        pages,
        models,
        &environment,
        pdfium,
        threads,
        &loopstudio_omr::musicxml::Arguments::default(),
        log,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn archive(name: &str, content: &[u8]) -> Vec<u8> {
        let mut buffer = std::io::Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut buffer);
        zip.start_file(
            format!("{name}.onnx"),
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(content).unwrap();
        zip.finish().unwrap();
        buffer.into_inner()
    }

    fn model(name: &'static str, data: &[u8]) -> Model {
        Model {
            name,
            zip_sha256: Box::leak(format!("{:x}", Sha256::digest(data)).into_boxed_str()),
            zip_bytes: data.len() as u64,
        }
    }

    #[test]
    fn models_are_verified_unpacked_and_marked_ready() {
        let a = archive("a", b"first model");
        let b = archive("b", b"second model");
        let models = [model("a", &a), model("b", &b)];
        let dir = tempfile::tempdir().unwrap();
        assert!(!ready(dir.path(), &models));
        let fetch = |m: &Model| -> Result<Box<dyn Read>> {
            Ok(Box::new(std::io::Cursor::new(if m.name == "a" {
                a.clone()
            } else {
                b.clone()
            })))
        };
        let mut last = (0, 0);
        install(dir.path(), &models, &fetch, &mut |done, total| {
            assert!(done >= last.0 && done <= total);
            last = (done, total);
            Ok(())
        })
        .unwrap();
        assert_eq!(last.0, last.1);
        assert!(ready(dir.path(), &models));
        assert_eq!(
            fs::read(dir.path().join("b.onnx")).unwrap(),
            b"second model"
        );
        // A second run reuses verified models without downloading.
        let refuse = |_: &Model| -> Result<Box<dyn Read>> { anyhow::bail!("no network") };
        install(dir.path(), &models, &refuse, &mut |_, _| Ok(())).unwrap();
    }

    #[test]
    fn altered_downloads_are_rejected_and_cancel_stops() {
        let a = archive("a", b"first model");
        let models = [model("a", &a)];
        let dir = tempfile::tempdir().unwrap();
        let mut altered = a.clone();
        let last = altered.len() - 1;
        altered[last] ^= 1;
        let fetch = move |_: &Model| -> Result<Box<dyn Read>> {
            Ok(Box::new(std::io::Cursor::new(altered.clone())))
        };
        assert!(install(dir.path(), &models, &fetch, &mut |_, _| Ok(())).is_err());
        assert!(!ready(dir.path(), &models));
        assert!(!dir.path().join("a.onnx").exists());
        let fetch = move |_: &Model| -> Result<Box<dyn Read>> {
            Ok(Box::new(std::io::Cursor::new(a.clone())))
        };
        assert!(
            install(dir.path(), &models, &fetch, &mut |_, _| anyhow::bail!(
                "cancel"
            ))
            .is_err()
        );
        assert!(!ready(dir.path(), &models));
    }

    #[test]
    fn pinned_models_match_the_rust_port() {
        assert_eq!(download_megabytes(&MODELS), 140);
        assert!(MODELS[0].name.starts_with("segnet_308"));
        assert_eq!(url(&MODELS[1]), format!("{RELEASE}/{}.zip", MODELS[1].name));
    }

    /// Unpacks the real homr archives (downloaded beforehand into LOOPSTUDIO_OMR_ZIPS).
    #[test]
    #[ignore = "Requires LOOPSTUDIO_OMR_ZIPS with the three homr model archives"]
    fn real_archives_match_the_pinned_checksums() {
        let zips = PathBuf::from(std::env::var("LOOPSTUDIO_OMR_ZIPS").unwrap());
        let dir = tempfile::tempdir().unwrap();
        let fetch = |m: &Model| -> Result<Box<dyn Read>> {
            Ok(Box::new(fs::File::open(
                zips.join(format!("{}.zip", m.name)),
            )?))
        };
        install(dir.path(), &MODELS, &fetch, &mut |_, _| Ok(())).unwrap();
        assert!(ready(dir.path(), &MODELS));
    }

    /// Needs the models and ONNX Runtime; reads a page in-process like the Android app.
    #[test]
    #[ignore = "Requires LOOPSTUDIO_OMR_MODELS and ORT_DYLIB_PATH"]
    fn recognises_a_page_in_process() {
        let models = PathBuf::from(std::env::var("LOOPSTUDIO_OMR_MODELS").unwrap());
        let ort = PathBuf::from(std::env::var("ORT_DYLIB_PATH").unwrap());
        let page =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../native-omr/tests/fixtures/piano.png");
        let expected = fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../native-omr/tests/fixtures/piano.golden/score.musicxml"),
        )
        .unwrap();
        let mut lines = Vec::new();
        let xml = transcribe(&[page], &models, &ort, None, &mut |line| {
            lines.push(line.to_owned());
            Ok(())
        })
        .unwrap();
        assert!(lines.iter().any(|l| l == "Found 2 staffs"));
        assert_eq!(xml, expected);
        let cancelled =
            transcribe(
                &[Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../native-omr/tests/fixtures/piano.png")],
                &models,
                &ort,
                None,
                &mut |line| {
                    if line.starts_with("Running") {
                        anyhow::bail!("cancelled")
                    } else {
                        Ok(())
                    }
                },
            );
        assert!(cancelled.is_err());
    }
}
