use serde_json::{json, Value};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};

fn kill_worker(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        // Include the worker's FFmpeg subprocess in cancellation.
        let mut command = Command::new("taskkill.exe");
        command
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _ = command.status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

const ENGINE_VERSION: &str = "native-six-stem-v1";
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisOptions {
    pub transcriber: String,
    pub device: String,
    #[serde(default = "all_instruments")]
    pub instruments: String,
    pub model_path: Option<String>,
    pub hf_token: Option<String>,
    /// Already separated stems (drums, bass, other, vocals, guitar, piano) to detect notes in.
    #[serde(default)]
    pub reuse_stems: Option<Vec<String>>,
    /// Where the passage starts inside the reused stems (stems of a whole song), in seconds.
    #[serde(default)]
    pub reuse_stems_offset: Option<f64>,
}
fn all_instruments() -> String {
    "all".into()
}
impl AnalysisOptions {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if ![
            "basic-pitch",
            "muscriptor-small",
            "muscriptor-medium",
            "muscriptor-large",
        ]
        .contains(&self.transcriber.as_str())
            || !["auto", "cpu", "openvino"].contains(&self.device.as_str())
            || !["all", "guitar", "piano", "none"].contains(&self.instruments.as_str())
        {
            return Err(crate::tr!("Invalid model choice", "Ungültige Modellauswahl").into());
        }
        if self
            .reuse_stems_offset
            .is_some_and(|offset| !offset.is_finite() || offset < 0.)
        {
            return Err(crate::tr!("Invalid track offset", "Ungültiger Spurversatz").into());
        }
        if let Some(stems) = &self.reuse_stems {
            if stems.len() != 6
                || self.instruments == "none"
                || !stems.iter().all(|path| {
                    let path = Path::new(path);
                    path.extension().is_some_and(|e| {
                        e.eq_ignore_ascii_case("ogg") || e.eq_ignore_ascii_case("wav")
                    }) && path.is_file()
                })
            {
                return Err(crate::tr!(
                    "The separated tracks are no longer available. Please separate the tracks again.",
                    "Die getrennten Spuren sind nicht mehr vorhanden. Bitte die Spuren neu trennen."
                )
                .into());
            }
        }
        if self.hf_token.as_ref().is_some_and(|t| t.len() > 4096) {
            return Err(crate::tr!("Invalid access token", "Ungültiger Zugangstoken").into());
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct AnalysisState {
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
}

pub(crate) fn runtime_dir() -> Result<PathBuf, String> {
    let adjacent = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or(crate::tr!("Program folder missing", "Programmordner fehlt"))?
        .join("LoopStudio-runtime");
    let development = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../LoopStudio-runtime");
    let configured = std::env::var_os("LOOPSTUDIO_RUNTIME").map(PathBuf::from);
    configured
        .into_iter()
        .chain(crate::platform_paths::installed("LoopStudio-runtime"))
        .chain([adjacent, development])
        .chain(crate::dev_paths::build_outputs("LoopStudio-runtime"))
        .find(|p| {
            p.join("runtime")
                .join(crate::platform_paths::library("onnxruntime"))
                .is_file()
        })
        .ok_or_else(|| {
            crate::tr!("The native analysis environment is missing. Please run setup-analysis.ps1 in the project folder.", "Die native Analyseumgebung fehlt. Bitte setup-analysis.ps1 im Projektordner ausführen.")
                .into()
        })
}

#[tauri::command]
pub fn analysis_ready() -> bool {
    runtime_dir().is_ok_and(|p| {
        p.join(crate::platform_paths::binary("loopstudio-analysis"))
            .is_file()
            && p.join("runtime")
                .join(crate::platform_paths::binary("ffmpeg"))
                .is_file()
            && p.join("models/htdemucs_6s.onnx").is_file()
    })
}

/// Reports the analysis program's progress: its message and percent, as it printed them.
pub(crate) type Progress = Arc<dyn Fn(Value, Value) + Send + Sync>;

/// Takes the one analysis slot for a job of the PC home service; None while another analysis
/// runs. The returned flag cancels the job; `release` frees the slot again.
pub(crate) fn claim(app: &tauri::AppHandle, job_id: &str) -> Option<Arc<AtomicBool>> {
    let state = app.state::<AnalysisState>();
    let mut active = state.active.lock().ok()?;
    if active.is_some() {
        return None;
    }
    let cancel = Arc::new(AtomicBool::new(false));
    *active = Some((job_id.to_owned(), cancel.clone()));
    Some(cancel)
}

pub(crate) fn release(app: &tauri::AppHandle, job_id: &str) {
    if let Ok(mut active) = app.state::<AnalysisState>().active.lock() {
        if active.as_ref().is_some_and(|(id, _)| id == job_id) {
            *active = None;
        }
    }
}

#[tauri::command]
pub fn cancel_analysis(state: tauri::State<AnalysisState>, job_id: String) -> Result<(), String> {
    if let Some((id, cancel)) = state.active.lock().map_err(|e| e.to_string())?.as_ref() {
        if id == &job_id {
            cancel.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

pub fn stop(state: tauri::State<AnalysisState>) {
    if let Ok(active) = state.active.lock() {
        if let Some((_, cancel)) = active.as_ref() {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn stage_media(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(crate::tr!("Binary media file expected", "Binäre Mediendatei erwartet").into());
    };
    if bytes.is_empty() || bytes.len() > 512 * 1024 * 1024 {
        return Err(crate::tr!(
            "For larger files please use Open file.",
            "Für größere Dateien bitte Datei öffnen verwenden."
        )
        .into());
    }
    let mut hash = DefaultHasher::new();
    bytes.hash(&mut hash);
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("imports");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{:x}.media", hash.finish()));
    if !path.exists() {
        fs::write(&path, bytes).map_err(|e| e.to_string())?;
    }
    Ok(path.to_string_lossy().into_owned())
}

/// Largest file that arrives in pieces: an exported setlist (`.lspack`) with its tracks can be
/// far larger than a recording. The pieces go straight to disk, so memory is no limit here.
const STAGE_CHUNKED_MAX: u64 = 4 * 1024 * 1024 * 1024;

/// Android: the web view cannot hand binary data to a command, so a picked file arrives in
/// pieces (base64) and is put together in the cache. `offset` 0 starts a new upload; the last
/// piece (`done`) answers the file's path, as `stage_media` does.
#[tauri::command]
pub fn stage_media_chunk(
    app: tauri::AppHandle,
    upload: String,
    offset: u64,
    data: String,
    done: bool,
) -> Result<Option<String>, String> {
    use base64::Engine as _;
    use std::io::{Seek, SeekFrom, Write};
    if upload.len() != 32 || !upload.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(crate::tr!("Invalid upload", "Ungültige Übertragung").into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| e.to_string())?;
    if offset + bytes.len() as u64 > STAGE_CHUNKED_MAX {
        return Err(crate::tr!("The file is too large.", "Die Datei ist zu groß.").into());
    }
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("imports");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let part = dir.join(format!("{upload}.part"));
    let mut file = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(offset == 0)
        .open(&part)
        .map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    drop(file);
    if !done {
        return Ok(None);
    }
    let path = dir.join(format!("{upload}.media"));
    fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Removes a staged copy once it was used (an imported `.lspack` on a phone can be gigabytes).
/// Only files in the staging folder go; any other path is left alone.
#[tauri::command]
pub fn discard_staged(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("imports");
    let path = Path::new(&path);
    let staged = path.parent() == Some(dir.as_path())
        && path.extension().is_some_and(|ending| ending == "media");
    if staged && path.is_file() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn analyze_passage(
    app: tauri::AppHandle,
    source: String,
    start: f64,
    end: f64,
    job_id: String,
    options: AnalysisOptions,
    force: Option<bool>,
) -> Result<Value, String> {
    let max_seconds = if options.instruments == "none" {
        SEPARATE_MAX_SECONDS
    } else {
        DETECT_MAX_SECONDS
    };
    validate_range(start, end, max_seconds)?;
    options.validate()?;
    if job_id.is_empty()
        || job_id.len() > 100
        || !job_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(crate::tr!("Invalid analysis job", "Ungültiger Analyseauftrag").into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<AnalysisState>();
        let mut active = state.active.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err(crate::tr!(
                "An analysis is already running.",
                "Eine Analyse läuft bereits."
            )
            .into());
        }
        *active = Some((job_id.clone(), cancel.clone()));
    }
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let event_app = worker_app.clone();
        let id = job_id.clone();
        let progress: Progress = Arc::new(move |message, percent| {
            let _ = event_app.emit(
                "analysis-progress",
                json!({"jobId":id, "message":message, "percent":percent}),
            );
        });
        run_job(
            &worker_app,
            &source,
            start,
            end,
            &job_id,
            cancel,
            options,
            force.unwrap_or(false),
            progress,
        )
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    if let Ok(mut active) = app.state::<AnalysisState>().active.lock() {
        *active = None;
    }
    result
}

/// Separating tracks works on whole songs; detecting notes stays limited to passages.
pub(crate) const SEPARATE_MAX_SECONDS: f64 = 600.;
pub(crate) const DETECT_MAX_SECONDS: f64 = 180.;

pub(crate) fn validate_range(start: f64, end: f64, max_seconds: f64) -> Result<(), String> {
    if !start.is_finite()
        || !end.is_finite()
        || start < 0.
        || end - start < 0.1
        || end - start > max_seconds
    {
        return Err(crate::trf!(
            "Please choose a passage between 0.1 seconds and {} minutes.",
            "Bitte eine Passage zwischen 0,1 Sekunden und {} Minuten wählen.",
            max_seconds / 60.
        ));
    }
    Ok(())
}

fn analysis_key(
    source: &Path,
    metadata: &fs::Metadata,
    start: f64,
    end: f64,
    options: &AnalysisOptions,
    runtime: &Path,
) -> String {
    let mut hash = DefaultHasher::new();
    source.hash(&mut hash);
    metadata.len().hash(&mut hash);
    metadata.modified().ok().hash(&mut hash);
    start.to_bits().hash(&mut hash);
    end.to_bits().hash(&mut hash);
    ENGINE_VERSION.hash(&mut hash);
    // Separation alone does not depend on the note model.
    let separate_only = options.instruments == "none";
    if !separate_only {
        options.transcriber.hash(&mut hash);
    }
    options.device.hash(&mut hash);
    if options.instruments != "all" {
        options.instruments.hash(&mut hash);
    }
    if let Some(path) = options.model_path.as_ref().filter(|_| !separate_only) {
        path.hash(&mut hash);
        if let Ok(meta) = fs::metadata(path) {
            meta.len().hash(&mut hash);
            meta.modified().ok().hash(&mut hash);
        }
    }
    for path in [
        runtime.join(crate::platform_paths::binary("loopstudio-analysis")),
        runtime.join("models/htdemucs_6s.onnx"),
    ] {
        if let Ok(meta) = fs::metadata(path) {
            meta.len().hash(&mut hash);
            meta.modified().ok().hash(&mut hash);
        }
    }
    format!("{:x}", hash.finish())
}

#[tauri::command]
pub async fn find_cached_analysis(
    app: tauri::AppHandle,
    source: String,
    start: f64,
    end: f64,
) -> Result<Option<Value>, String> {
    validate_range(start, end, SEPARATE_MAX_SECONDS)?;
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = runtime_dir()?;
        let source = fs::canonicalize(source).map_err(|e| e.to_string())?;
        let metadata = source.metadata().map_err(|e| e.to_string())?;
        let root = app
            .path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("analysis");
        let mut matches = Vec::new();
        let mut seen = std::collections::HashSet::new();
        // Recover pre-existing native cache entries whose loop had only time bounds, with notes
        // or (for example a whole song) with separated tracks only.
        for (instruments, transcriber, device) in ["all", "none"].into_iter().flat_map(|i| {
            [
                "basic-pitch",
                "muscriptor-small",
                "muscriptor-medium",
                "muscriptor-large",
            ]
            .into_iter()
            .flat_map(move |t| ["auto", "cpu", "openvino"].map(|d| (i, t, d)))
        }) {
            let options = AnalysisOptions {
                transcriber: transcriber.into(),
                device: device.into(),
                instruments: instruments.into(),
                model_path: None,
                hf_token: None,
                reuse_stems: None,
                reuse_stems_offset: None,
            };
            let path = root
                .join(analysis_key(
                    &source, &metadata, start, end, &options, &runtime,
                ))
                .join("result.json");
            if !seen.insert(path.clone()) {
                continue;
            }
            if let Ok(bytes) = fs::read(&path) {
                if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                    if value["stems"]
                        .as_array()
                        .is_some_and(|stems| stems.len() == 6)
                    {
                        matches.push((path.metadata().ok().and_then(|m| m.modified().ok()), value));
                    }
                }
            }
        }
        matches.sort_by_key(|m| m.0);
        if let Some((_, result)) = matches.pop() {
            crate::loop_material::authorize_analysis(&app, &result)?;
            Ok(Some(result))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn analysis_output_dir(root: &Path, key: &str, job_id: &str, force: bool) -> PathBuf {
    root.join(if force {
        format!("{key}-{job_id}")
    } else {
        key.to_owned()
    })
}
fn publish_analysis_result(folder: &Path, result: &Value) -> Result<(), String> {
    use std::io::Write;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    temporary
        .write_all(&serde_json::to_vec(result).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    temporary
        .persist(folder.join("result.json"))
        .map_err(|e| e.error.to_string())?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_job(
    app: &tauri::AppHandle,
    source: &str,
    start: f64,
    end: f64,
    job_id: &str,
    cancel: Arc<AtomicBool>,
    options: AnalysisOptions,
    force: bool,
    progress: Progress,
) -> Result<Value, String> {
    let runtime = runtime_dir()?;
    if !runtime
        .join(crate::platform_paths::binary("loopstudio-analysis"))
        .is_file()
    {
        return Err(crate::tr!("The native analysis process is missing. Please run build-local.ps1 and setup-analysis.ps1.", "Der native Analyseprozess fehlt. Bitte build-local.ps1 und setup-analysis.ps1 ausführen.").into());
    }
    let source = fs::canonicalize(source).map_err(|_| {
        crate::tr!(
            "The original file can no longer be reached.",
            "Die Originaldatei ist nicht mehr erreichbar."
        )
    })?;
    let metadata = source.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err(crate::tr!(
            "Please choose an audio or video file.",
            "Bitte eine Audio- oder Videodatei auswählen."
        )
        .into());
    }
    let key = analysis_key(&source, &metadata, start, end, &options, &runtime);
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("analysis");
    let output = analysis_output_dir(&root, &key, job_id, force);
    fs::create_dir_all(&output).map_err(|e| e.to_string())?;
    let manifest = output.join("result.json");
    let cache_valid = fs::read(&manifest)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|value| {
            value["engine"] == "rust"
                && value["version"] == 2
                && value["stems"].as_array().is_some_and(|stems| {
                    stems.len() == 6
                        && stems.iter().all(|stem| {
                            stem["path"]
                                .as_str()
                                .is_some_and(|path| Path::new(path).is_file())
                        })
                })
        });
    if !cache_valid || force {
        let log = fs::File::create(output.join("analysis.log")).map_err(|e| e.to_string())?;
        let mut command =
            Command::new(runtime.join(crate::platform_paths::binary("loopstudio-analysis")));
        command.env("LOOPSTUDIO_LANGUAGE", crate::i18n::code());
        command
            .arg("--source")
            .arg(source)
            .arg("--start")
            .arg(start.to_string())
            .arg("--end")
            .arg(end.to_string())
            .arg("--output")
            .arg(&output)
            .arg("--home")
            .arg(&runtime)
            .arg("--transcriber")
            .arg(&options.transcriber)
            .arg("--device")
            .arg(&options.device)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(log);
        if options.instruments != "all" {
            command.arg("--instruments").arg(&options.instruments);
        }
        if let Some(path) = options.model_path.as_ref().filter(|s| !s.is_empty()) {
            command.arg("--muscriptor-model").arg(path);
        }
        if let Some(stems) = &options.reuse_stems {
            command.arg("--reuse-stems").args(stems);
            if let Some(offset) = options.reuse_stems_offset.filter(|o| *o > 0.) {
                command.arg("--stems-offset").arg(offset.to_string());
            }
        }
        if let Some(token) = options.hf_token.as_ref().filter(|s| !s.trim().is_empty()) {
            command.env("HF_TOKEN", token);
        }
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command.spawn().map_err(|e| {
            crate::trf!(
                "The analysis could not be started: {e}",
                "Analyse konnte nicht gestartet werden: {e}"
            )
        })?;
        let stdout = child.stdout.take().ok_or(crate::tr!(
            "Analysis output missing",
            "Analyseausgabe fehlt"
        ))?;
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(value) = serde_json::from_str::<Value>(&line) {
                    if value["percent"].is_null() {
                        continue;
                    }
                    progress(value["message"].clone(), value["percent"].clone());
                }
            }
        });
        let status = loop {
            if cancel.load(Ordering::Relaxed) {
                kill_worker(&mut child);
                // The worker can have completed just before cancellation; never remove its valid cache.
                return Err(crate::tr!("Analysis cancelled.", "Analyse abgebrochen.").into());
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(error) => {
                    kill_worker(&mut child);
                    return Err(error.to_string());
                }
            }
        };
        let _ = reader.join();
        if !status.success() {
            let details = fs::read_to_string(output.join("analysis.log")).unwrap_or_default();
            let mut message = details
                .lines()
                .rev()
                .take(5)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            if let Some(token) = options.hf_token.as_ref().filter(|s| !s.is_empty()) {
                message = message.replace(token, "[Token]");
            }
            return Err(crate::trf!(
                "Analysis failed: {message}",
                "Analyse fehlgeschlagen: {message}"
            ));
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(crate::tr!("Analysis cancelled.", "Analyse abgebrochen.").into());
    }
    let result: Value = serde_json::from_slice(&fs::read(manifest).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if force {
        publish_analysis_result(&root.join(&key), &result)?;
    }
    crate::loop_material::authorize_analysis(app, &result)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn forced_reanalysis_preserves_saved_audio_and_updates_only_the_cache_pointer() {
        let dir = tempfile::tempdir().unwrap();
        let old = analysis_output_dir(dir.path(), "cache", "old", false);
        let new = analysis_output_dir(dir.path(), "cache", "new", true);
        assert_ne!(old, new);
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();
        fs::write(old.join("guitar.wav"), b"original").unwrap();
        fs::write(new.join("guitar.wav"), b"new").unwrap();
        let result = json!({"stems":[{"path":new.join("guitar.wav")}]});
        publish_analysis_result(&old, &result).unwrap();
        assert_eq!(fs::read(old.join("guitar.wav")).unwrap(), b"original");
        let stored: Value =
            serde_json::from_slice(&fs::read(old.join("result.json")).unwrap()).unwrap();
        assert_eq!(stored, result);
    }
    #[test]
    fn instrument_selection_defaults_to_all_and_has_separate_cache_entries() {
        let mut options: AnalysisOptions =
            serde_json::from_value(json!({"transcriber":"basic-pitch","device":"cpu"})).unwrap();
        assert_eq!(options.instruments, "all");
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("song.wav");
        fs::write(&source, b"audio").unwrap();
        let metadata = source.metadata().unwrap();
        let all = analysis_key(&source, &metadata, 0., 1., &options, dir.path());
        options.instruments = "guitar".into();
        assert!(options.validate().is_ok());
        let guitar = analysis_key(&source, &metadata, 0., 1., &options, dir.path());
        options.instruments = "piano".into();
        assert!(options.validate().is_ok());
        let piano = analysis_key(&source, &metadata, 0., 1., &options, dir.path());
        assert_ne!(all, guitar);
        assert_ne!(all, piano);
        assert_ne!(guitar, piano);
        options.instruments = "violin".into();
        assert!(options.validate().is_err());
    }
    #[test]
    fn separation_only_and_reused_stems_are_validated() {
        let dir = tempfile::tempdir().unwrap();
        let stems: Vec<String> = ["drums", "bass", "other", "vocals", "guitar", "piano"]
            .iter()
            .map(|name| {
                let path = dir.path().join(format!("{name}.wav"));
                fs::write(&path, b"RIFF").unwrap();
                path.to_string_lossy().into_owned()
            })
            .collect();
        let mut options = AnalysisOptions {
            transcriber: "basic-pitch".into(),
            device: "cpu".into(),
            instruments: "none".into(),
            model_path: None,
            hf_token: None,
            reuse_stems: None,
            reuse_stems_offset: None,
        };
        assert!(options.validate().is_ok());
        // Reusing stems only makes sense when notes are detected.
        options.reuse_stems = Some(stems.clone());
        assert!(options.validate().is_err());
        options.instruments = "guitar".into();
        assert!(options.validate().is_ok());
        options.reuse_stems = Some(stems[..5].to_vec());
        assert!(options.validate().is_err());
        let mut missing = stems.clone();
        missing[2] = dir.path().join("gone.wav").to_string_lossy().into_owned();
        options.reuse_stems = Some(missing);
        assert!(options.validate().is_err());
        options.reuse_stems = Some(stems.clone());
        options.reuse_stems_offset = Some(12.5);
        assert!(options.validate().is_ok());
        options.reuse_stems_offset = Some(-1.);
        assert!(options.validate().is_err());
        options.reuse_stems_offset = Some(f64::NAN);
        assert!(options.validate().is_err());
    }
    #[test]
    fn model_selection_rejects_unknown_backends() {
        let mut options = AnalysisOptions {
            transcriber: "muscriptor-small".into(),
            device: "cpu".into(),
            instruments: all_instruments(),
            model_path: None,
            hf_token: None,
            reuse_stems: None,
            reuse_stems_offset: None,
        };
        assert!(options.validate().is_ok());
        options.transcriber = "unknown".into();
        assert!(options.validate().is_err());
        options.transcriber = "basic-pitch".into();
        options.device = "cuda".into();
        assert!(options.validate().is_err());
    }
    #[test]
    fn selected_region_is_bounded() {
        assert!(validate_range(5., 10., DETECT_MAX_SECONDS).is_ok());
        // A whole song can be separated, but notes only for up to three minutes.
        assert!(validate_range(0., 240., SEPARATE_MAX_SECONDS).is_ok());
        assert!(validate_range(0., 240., DETECT_MAX_SECONDS).is_err());
        assert!(validate_range(0., 601., SEPARATE_MAX_SECONDS).is_err());
        for (a, b) in [
            (0., 181.),
            (-1., 1.),
            (5., 4.),
            (0., f64::NAN),
            (0., f64::INFINITY),
        ] {
            assert!(validate_range(a, b, DETECT_MAX_SECONDS).is_err());
        }
    }
}
