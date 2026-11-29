//! Slave side of the band session: mirrors the master's shared project into the app's band cache
//! (`<app data>/band-cache/<key>/`) so it can be opened like any other project.
//!
//! Only missing or changed files are fetched (`GET /files/<sha256>` on the master's hub). An
//! interrupted download continues where it stopped; every file is checked against its SHA-256
//! before it replaces the cached one.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

/// Files up to this size are hashed again before being trusted, because the slave saves its copy
/// of the project file and note data itself.
const RECHECK_MAX: u64 = 4 * 1024 * 1024;
const INDEX: &str = ".band-index.json";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFile {
    path: String,
    size: u64,
    sha256: String,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Known {
    size: u64,
    sha256: String,
}

#[derive(Default)]
pub struct FetchState {
    cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// The download of a setlist song in the background, which any other download cancels.
    background: Mutex<Option<Arc<AtomicBool>>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    key: String,
    done: u64,
    total: u64,
}

fn lower_hex(text: &str, len: usize) -> bool {
    text.len() == len && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn cancelled() -> String {
    crate::tr!("Download cancelled.", "Download abgebrochen.").into()
}

/// Brings `root` up to date with the master's file list and returns the project file to open.
pub(crate) fn fetch(
    base: &str,
    root: &Path,
    project_file: &str,
    files: &[RemoteFile],
    force: bool,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<PathBuf, String> {
    let err = |e: std::io::Error| e.to_string();
    fs::create_dir_all(root).map_err(err)?;
    let root = fs::canonicalize(root).map_err(err)?;
    let index_path = root.join(INDEX);
    let mut index: HashMap<String, Known> = fs::read(&index_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let parts = root.join(".parts");
    fs::create_dir_all(&parts).map_err(err)?;

    let mut todo = Vec::new();
    for file in files {
        let target = crate::projects::destination(&root, &file.path)?;
        let known = Known {
            size: file.size,
            sha256: file.sha256.clone(),
        };
        let size_ok = fs::metadata(&target)
            .map(|m| m.len() == file.size)
            .unwrap_or(false);
        let present = size_ok
            && if force || file.size <= RECHECK_MAX {
                sha256_file(&target)
                    .map(|sha| sha == file.sha256)
                    .unwrap_or(false)
            } else {
                index.get(&file.path) == Some(&known)
            };
        if !present {
            todo.push((file, target));
        }
    }

    let total: u64 = todo.iter().map(|(file, _)| file.size).sum();
    let mut done = 0u64;
    progress(0, total);
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(None::<Duration>)
        .build()
        .map_err(|e| e.to_string())?;
    let base = base.trim_end_matches('/');
    let mut buffer = vec![0u8; 256 * 1024];

    for (file, target) in todo {
        if cancel.load(Ordering::SeqCst) {
            return Err(cancelled());
        }
        let part = parts.join(format!("{}.part", file.sha256));
        let mut have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        if have > file.size {
            let _ = fs::remove_file(&part);
            have = 0;
        }
        if have < file.size {
            let mut request = client.get(format!("{base}/files/{}", file.sha256));
            if have > 0 {
                request = request.header("Range", format!("bytes={have}-"));
            }
            let mut response = request.send().map_err(|e| {
                crate::trf!(
                    "The master could not be reached: {}",
                    "Der Master ist nicht erreichbar: {}",
                    e
                )
            })?;
            match response.status().as_u16() {
                200 => have = 0,
                206 => {}
                status => {
                    return Err(crate::trf!(
                        "The master did not deliver {} (HTTP {}).",
                        "Der Master hat {} nicht geliefert (HTTP {}).",
                        file.path,
                        status
                    ))
                }
            }
            let mut out = if have > 0 {
                fs::OpenOptions::new().append(true).open(&part)
            } else {
                fs::File::create(&part)
            }
            .map_err(err)?;
            let mut last = Instant::now();
            loop {
                if cancel.load(Ordering::SeqCst) {
                    return Err(cancelled());
                }
                let n = response.read(&mut buffer).map_err(err)?;
                if n == 0 {
                    break;
                }
                out.write_all(&buffer[..n]).map_err(err)?;
                have += n as u64;
                if last.elapsed() >= Duration::from_millis(150) {
                    progress(done + have.min(file.size), total);
                    last = Instant::now();
                }
            }
            out.sync_all().map_err(err)?;
        }
        if fs::metadata(&part).map_err(err)?.len() != file.size
            || sha256_file(&part)? != file.sha256
        {
            let _ = fs::remove_file(&part);
            return Err(crate::trf!(
                "The download of {} is damaged. Please try again.",
                "Der Download von {} ist beschädigt. Bitte erneut versuchen.",
                file.path
            ));
        }
        fs::rename(&part, &target).map_err(err)?;
        index.insert(
            file.path.clone(),
            Known {
                size: file.size,
                sha256: file.sha256.clone(),
            },
        );
        fs::write(
            &index_path,
            serde_json::to_vec(&index).map_err(|e| e.to_string())?,
        )
        .map_err(err)?;
        done += file.size;
        progress(done, total);
    }
    Ok(root.join(project_file))
}

/// Fetches the project the master shares and returns the path of its project file. A newer call
/// cancels a download that is still running.
#[tauri::command]
pub async fn band_fetch_project(
    app: tauri::AppHandle,
    base: String,
    key: String,
    project_file: String,
    files: Vec<RemoteFile>,
    force: Option<bool>,
    background: Option<bool>,
) -> Result<String, String> {
    let invalid = || -> String {
        crate::tr!(
            "The master sent an invalid project list.",
            "Der Master hat eine ungültige Projektliste geschickt."
        )
        .into()
    };
    if !lower_hex(&key, 16)
        || !base.starts_with("http://")
        || !project_file.ends_with(".loopstudio")
        || project_file.contains(['/', '\\', ':'])
        || !files.iter().all(|f| lower_hex(&f.sha256, 64))
        || !files.iter().any(|f| f.path == project_file)
    {
        return Err(invalid());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        // The song to open goes first: it stops a setlist song loading in the background.
        let state = app.state::<FetchState>();
        let mut ahead = state.background.lock().map_err(|e| e.to_string())?;
        if let Some(previous) = ahead.take() {
            previous.store(true, Ordering::SeqCst);
        }
        if background.unwrap_or(false) {
            *ahead = Some(cancel.clone());
        } else if let Some(previous) = state
            .cancel
            .lock()
            .map_err(|e| e.to_string())?
            .replace(cancel.clone())
        {
            previous.store(true, Ordering::SeqCst);
        }
    }
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("band-cache")
        .join(&key);
    tauri::async_runtime::spawn_blocking(move || {
        let emit = |done: u64, total: u64| {
            let _ = app.emit(
                "band-fetch-progress",
                Progress {
                    key: key.clone(),
                    done,
                    total,
                },
            );
        };
        fetch(
            &base,
            &root,
            &project_file,
            &files,
            force.unwrap_or(false),
            &cancel,
            &emit,
        )
            .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::band_sync::tests::sample_project;
    use std::sync::atomic::AtomicU64;

    fn remote(message: &serde_json::Value) -> Vec<RemoteFile> {
        serde_json::from_value(message["files"].clone()).unwrap()
    }

    #[test]
    fn project_is_mirrored_resumed_and_only_changes_fetched_again() {
        let master = tempfile::tempdir().unwrap();
        let manifest = sample_project(master.path());
        let (port, list) = crate::band_sync::tests::share_for_test(&manifest);
        let base = format!("http://127.0.0.1:{port}");
        let files = remote(&list);
        let slave = tempfile::tempdir().unwrap();
        let root = slave.path().join("band-cache/0123456789abcdef");
        let never = AtomicBool::new(false);

        // An interrupted earlier download of the recording continues from its partial file.
        let wav = files.iter().find(|f| f.path == "song.wav").unwrap();
        fs::create_dir_all(root.join(".parts")).unwrap();
        let original = fs::read(master.path().join("song.wav")).unwrap();
        fs::write(
            root.join(format!(".parts/{}.part", wav.sha256)),
            &original[..5000],
        )
        .unwrap();

        let seen = AtomicU64::new(0);
        let path = fetch(
            &base,
            &root,
            "project.loopstudio",
            &files,
            false,
            &never,
            &|done: u64, total: u64| {
                assert!(done <= total);
                seen.store(total, Ordering::SeqCst);
            },
        )
        .unwrap();
        assert!(path.ends_with("project.loopstudio"));
        assert_eq!(fs::read(root.join("song.wav")).unwrap(), original);
        assert_eq!(
            fs::read(root.join("materials/abc.json")).unwrap(),
            b"{\"version\":1}"
        );
        assert!(seen.load(Ordering::SeqCst) > 0);

        // Second time: everything is present, nothing to fetch.
        fetch(
            &base,
            &root,
            "project.loopstudio",
            &files,
            false,
            &never,
            &|_: u64, total: u64| assert_eq!(total, 0),
        )
        .unwrap();

        // The slave's own autosave changed the project file: only that file is fetched again.
        fs::write(root.join("project.loopstudio"), b"{\"name\":\"local\"}").unwrap();
        let small = files
            .iter()
            .find(|f| f.path == "project.loopstudio")
            .unwrap()
            .size;
        fetch(
            &base,
            &root,
            "project.loopstudio",
            &files,
            false,
            &never,
            &|_: u64, total: u64| assert_eq!(total, small),
        )
        .unwrap();
        assert_eq!(
            fs::read(root.join("project.loopstudio")).unwrap(),
            br#"{"name":"Testsong"}"#
        );
    }

    #[test]
    fn paths_outside_the_cache_are_refused() {
        let slave = tempfile::tempdir().unwrap();
        let evil = vec![RemoteFile {
            path: "../outside.txt".into(),
            size: 1,
            sha256: "0".repeat(64),
        }];
        let never = AtomicBool::new(false);
        assert!(fetch(
            "http://127.0.0.1:1",
            slave.path(),
            "project.loopstudio",
            &evil,
            false,
            &never,
            &|_: u64, _: u64| {}
        )
        .is_err());
        assert!(!slave.path().parent().unwrap().join("outside.txt").exists());
    }

    #[test]
    fn hex_checks() {
        assert!(lower_hex("0123456789abcdef", 16));
        assert!(!lower_hex("0123456789ABCDEF", 16));
        assert!(!lower_hex("../", 3));
    }
}
