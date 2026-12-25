//! "Download / check standard models" for the light installation: the same pinned files as
//! the offline installer (`scripts/prepare-installer.py`), checked by SHA-256. The tab tools'
//! OCR and Guitar Tab OMR models are part of every installer and are not downloaded here;
//! sheet music recognition downloads its own models (`notes_ocr::install_notes_ocr_models`).
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::Duration,
};

/// (path below the runtimes folder, URL, SHA-256)
const MODELS: [(&str, &str, &str); 2] = [
    (
        "LoopStudio-runtime/models/htdemucs_6s.onnx",
        "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s.onnx",
        "48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a",
    ),
    (
        "LoopStudio-runtime/models/tab-labeler-v3-egset.onnx",
        "https://huggingface.co/cstr/tab-labeler-onnx/resolve/434976baacaf194d99f09c3c784682766bedcf97/tab-labeler-v3-egset.onnx",
        "93114786c6f4781e7a0b69abd7e93a0d4966873f8e54908f97a1de8e8cf788af",
    ),
];

fn sha256(path: &Path) -> std::io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn download(
    client: &reqwest::blocking::Client,
    url: &str,
    path: &Path,
    sha: &str,
) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    if path.is_file() && sha256(path).map_err(err)? == sha {
        return Ok(());
    }
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    fs::create_dir_all(path.parent().ok_or("model folder missing")?).map_err(err)?;
    let part = path.with_extension("part");
    let mut response = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| {
            crate::trf!(
                "{} could not be downloaded: {}",
                "{} konnte nicht geladen werden: {}",
                name,
                e
            )
        })?;
    let mut out = fs::File::create(&part).map_err(err)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let n = response.read(&mut buffer).map_err(err)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        out.write_all(&buffer[..n]).map_err(err)?;
    }
    out.sync_all().map_err(err)?;
    drop(out);
    if format!("{:x}", hash.finalize()) != sha {
        let _ = fs::remove_file(&part);
        return Err(crate::trf!(
            "Checksum of {} does not match.",
            "Prüfsumme von {} stimmt nicht.",
            name
        ));
    }
    fs::rename(&part, path).map_err(err)
}

#[tauri::command]
pub async fn install_standard_models() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let analysis = crate::analysis::runtime_dir()?;
        let root = analysis
            .parent()
            .ok_or(crate::tr!("Runtime folder missing", "Laufzeitordner fehlt"))?;
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(None::<Duration>)
            .user_agent("LoopStudio")
            .build()
            .map_err(|e| e.to_string())?;
        for (relative, url, sha) in MODELS {
            download(&client, url, &root.join(relative), sha)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn models_are_pinned_into_the_analysis_runtime() {
        for (relative, url, sha) in MODELS {
            assert!(relative.starts_with("LoopStudio-runtime/models/"));
            assert!(url.starts_with("https://huggingface.co/") && url.contains("/resolve/"));
            assert!(sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()));
            // The offline installer brings the same files.
            let script = include_str!("../../scripts/prepare-installer.py");
            assert!(script.contains(&format!("(\"{relative}\", \"{url}\", \"{sha}\")")));
        }
    }
    #[test]
    fn existing_file_with_matching_checksum_is_kept() {
        let dir = std::env::temp_dir().join(format!("loopstudio-models-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("model.onnx");
        fs::write(&file, b"abc").unwrap();
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let client = reqwest::blocking::Client::new();
        // No network access: the verified file is not downloaded again.
        download(&client, "http://invalid.invalid/model.onnx", &file, sha).unwrap();
        assert!(download(
            &client,
            "http://invalid.invalid/model.onnx",
            &file,
            &"0".repeat(64)
        )
        .is_err());
        assert_eq!(fs::read(&file).unwrap(), b"abc");
        let _ = fs::remove_dir_all(&dir);
    }
}
