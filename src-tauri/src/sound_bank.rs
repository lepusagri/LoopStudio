//! Optional high-quality soundfont for the score player, downloaded on request into app data.
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::PathBuf, time::Duration};
use tauri::Manager;

/// "MS Basic" from MuseScore (MIT, derived from FluidR3), pinned to a commit and checksum.
const COMMIT: &str = "37128c5ac8f9af804b63650610952414421828b8";
const FILE: &str = "MS_Basic.sf3";
const SIZE: u64 = 51_278_610;
const HASH: &str = "5ea2375e8bd7d8e71def1036978c1621e85b66934169b6a2744b27b9b3c2d99c";

fn target(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("soundfonts")
        .join(FILE))
}

fn installed(path: &PathBuf) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == SIZE)
}

fn allow(app: &tauri::AppHandle, path: &PathBuf) -> Result<String, String> {
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Path of the installed soundfont (readable via the asset protocol), if present.
#[tauri::command]
pub fn sound_bank_path(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = target(&app)?;
    if installed(&path) {
        allow(&app, &path).map(Some)
    } else {
        Ok(None)
    }
}

/// Downloads and verifies the soundfont; returns its path.
#[tauri::command]
pub async fn install_sound_bank(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = target(&app)?;
        if installed(&path) {
            return allow(&app, &path);
        }
        let folder = path.parent().ok_or(crate::tr!("Folder missing", "Ordner fehlt"))?;
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        let url = format!(
            "https://raw.githubusercontent.com/musescore/MuseScore/{COMMIT}/share/sound/MS%20Basic.sf3"
        );
        let response = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?
            .get(url)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|e| crate::trf!("The sound library could not be downloaded: {e}", "Klangbibliothek konnte nicht geladen werden: {e}"))?;
        let mut temporary = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut reader = response.take(SIZE + 1);
        let mut buffer = vec![0; 1 << 16];
        let mut written = 0u64;
        loop {
            let read = reader.read(&mut buffer).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            std::io::Write::write_all(&mut temporary, &buffer[..read]).map_err(|e| e.to_string())?;
            written += read as u64;
        }
        if written != SIZE || format!("{:x}", hasher.finalize()) != HASH {
            return Err(crate::tr!("The downloaded sound library is incomplete or altered.", "Die heruntergeladene Klangbibliothek ist unvollständig oder verändert.").into());
        }
        temporary.persist(&path).map_err(|e| e.error.to_string())?;
        allow(&app, &path)
    })
    .await
    .map_err(|e| e.to_string())?
}
