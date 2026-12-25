//! Notenerkennung aus Fotos, Scans und PDFs mit homr (AGPL-3.0). Gelesen wird mit der
//! Rust-Portierung `loopstudio-omr` (native-omr, ohne Python); homr in einer Python-Umgebung
//! bleibt als Ausweichweg. Beide sind eigene Programme und werden als Prozess gestartet.
//! Auf Android läuft `loopstudio-omr` im App-Prozess (siehe `notes_ocr_mobile`).
//! Ergebnis ist MusicXML; die Umwandlung in eine Partitur passiert im Frontend.
// Android uses only the in-process path; the program runner stays for the desktop.
#![cfg_attr(target_os = "android", allow(dead_code, unused_imports))]
use serde_json::{json, Value};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

const MAX_PAGES: usize = 8;
const MAX_INPUT: u64 = 40 * 1024 * 1024;
const MAX_RESULT: u64 = 20 * 1024 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(600);
const RUNNER: &str =
    "import sys\nfrom homr.main import main\nsys.argv = ['homr'] + sys.argv[1:]\nmain()\n";

#[derive(Default)]
pub struct NotesState {
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
}

fn candidates() -> Vec<PathBuf> {
    let adjacent = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("LoopStudio-notes-runtime")));
    std::env::var_os("LOOPSTUDIO_NOTES_RUNTIME")
        .map(PathBuf::from)
        .into_iter()
        .chain(crate::platform_paths::installed("LoopStudio-notes-runtime"))
        .chain(adjacent)
        .chain([
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../LoopStudio-notes-runtime"),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../LoopStudio-notes-runtime"),
        ])
        .collect()
}

fn ready(home: &Path) -> bool {
    home.join("ready.txt").is_file() && crate::platform_paths::python(home).is_file()
}

/// The Python homr runtime, if set up (fallback).
fn python_runtime() -> Option<PathBuf> {
    candidates().into_iter().find(|p| ready(p))
}

/// Model files of homr 0.7.1 that the Rust port uses (fp32, CPU).
const NATIVE_MODELS: [&str; 3] = [
    "segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f.onnx",
    "encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.onnx",
    "decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.onnx",
];

fn native_candidates() -> Vec<PathBuf> {
    let adjacent = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("LoopStudio-omr-runtime")));
    std::env::var_os("LOOPSTUDIO_OMR_RUNTIME")
        .map(PathBuf::from)
        .into_iter()
        .chain(crate::platform_paths::installed("LoopStudio-omr-runtime"))
        .chain(adjacent)
        .chain([
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../LoopStudio-omr-runtime"),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../LoopStudio-omr-runtime"),
        ])
        .collect()
}

fn native_program(home: &Path) -> PathBuf {
    home.join(crate::platform_paths::binary("loopstudio-omr"))
}

fn native_pdfium(home: &Path) -> PathBuf {
    crate::platform_paths::native(home, "pdfium")
}

/// Program and libraries are there; the light installation comes without the models.
fn native_installed(home: &Path) -> bool {
    home.join("ready.txt").is_file()
        && native_program(home).is_file()
        && crate::platform_paths::native(home, "onnxruntime").is_file()
}

fn native_ready(home: &Path) -> bool {
    native_installed(home)
        && NATIVE_MODELS
            .iter()
            .all(|m| home.join("models").join(m).is_file())
}

/// The Rust port with its models, if set up.
fn native_runtime() -> Option<PathBuf> {
    native_candidates().into_iter().find(|p| native_ready(p))
}

/// Installed without its models: the app downloads them on request.
fn native_without_models() -> Option<PathBuf> {
    if native_runtime().is_some() {
        return None;
    }
    native_candidates()
        .into_iter()
        .find(|p| native_installed(p))
}

fn missing() -> String {
    if native_without_models().is_some() {
        return crate::tr!(
            "The recognition models are not downloaded yet.",
            "Die Erkennungsmodelle sind noch nicht geladen."
        )
        .into();
    }
    crate::tr!(
        "Sheet music recognition missing. Run setup-notes-ocr.ps1 once.",
        "Notenerkennung fehlt. Einmal setup-notes-ocr.ps1 ausführen."
    )
    .into()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() < 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn jobs_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("notes-ocr/jobs"))
}

/// Where the downloaded homr models live.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn downloaded_models(_app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(native_without_models()
        .or_else(native_runtime)
        .ok_or_else(missing)?
        .join("models"))
}

#[cfg(target_os = "android")]
fn downloaded_models(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("notes-ocr/models"))
}

#[cfg(target_os = "android")]
#[tauri::command]
pub fn notes_ocr_status(app: tauri::AppHandle) -> Value {
    use crate::notes_ocr_mobile::{download_megabytes, ready, MODELS};
    let ready = downloaded_models(&app).is_ok_and(|dir| ready(&dir, &MODELS));
    json!({
        "ready": ready,
        "engine": "native",
        "pdf": true,
        "supported": true,
        "download": { "megabytes": download_megabytes(&MODELS) },
        "setupScript": "",
    })
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn notes_ocr_status() -> Value {
    let native = native_runtime();
    let python = python_runtime().is_some();
    #[cfg(not(target_os = "ios"))]
    let download = native_without_models().map(|_| {
        use crate::notes_ocr_mobile::{download_megabytes, MODELS};
        json!({ "megabytes": download_megabytes(&MODELS) })
    });
    #[cfg(target_os = "ios")]
    let download: Option<Value> = None;
    json!({
        "download": download,
        "ready": native.is_some() || python,
        "engine": if native.is_some() { "native" } else if python { "python" } else { "" },
        "pdf": native.as_deref().is_some_and(|h| native_pdfium(h).is_file()) || python,
        "supported": cfg!(not(target_os = "ios")),
        "setupScript": "setup-notes-ocr.ps1",
    })
}

/// Prüft, dass alle Eingaben von `stage_tab_input` stammen, und liefert ihre Endungen.
fn validate_inputs(staged: &Path, sources: &[String]) -> Result<Vec<(PathBuf, String)>, String> {
    if sources.is_empty() || sources.len() > MAX_PAGES {
        return Err(crate::trf!(
            "Please choose 1 to {MAX_PAGES} pages.",
            "Bitte 1 bis {MAX_PAGES} Seiten wählen."
        ));
    }
    let root = fs::canonicalize(staged).map_err(|_| {
        crate::tr!("No input file available.", "Keine Eingabedatei vorhanden.").to_string()
    })?;
    let mut inputs = Vec::with_capacity(sources.len());
    for source in sources {
        let path = fs::canonicalize(source).map_err(|e| e.to_string())?;
        if path.parent() != Some(root.as_path()) {
            return Err(crate::tr!("Invalid input file", "Ungültige Eingabedatei").into());
        }
        let ext = path
            .extension()
            .and_then(|v| v.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if !["png", "jpg", "pdf"].contains(&ext.as_str()) {
            return Err(crate::tr!(
                "Sheet music recognition reads PNG, JPEG and PDF.",
                "Die Notenerkennung liest PNG, JPEG und PDF."
            )
            .into());
        }
        let meta = path.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_INPUT {
            return Err(crate::tr!(
                "Input missing or larger than 40 MB.",
                "Eingabe fehlt oder überschreitet 40 MB."
            )
            .into());
        }
        inputs.push((path, ext));
    }
    if inputs.len() > 1 && inputs.iter().any(|(_, ext)| ext == "pdf") {
        return Err(crate::tr!(
            "Please recognise a PDF on its own, not together with other pages.",
            "Ein PDF bitte einzeln erkennen lassen, nicht zusammen mit weiteren Seiten."
        )
        .into());
    }
    Ok(inputs)
}

/// Fortschritt aus den homr-Meldungen ableiten; homr selbst gibt keine Prozente aus.
#[derive(Default)]
struct Progress {
    pages: usize,
    done: usize,
    staffs: usize,
    staffs_total: usize,
}

impl Progress {
    fn new(pages: usize) -> Self {
        Self {
            pages: pages.max(1),
            ..Self::default()
        }
    }

    fn update(&mut self, line: &str) -> Option<(String, u32)> {
        let share = 90 / self.pages as u32;
        let at =
            |fraction: u32, done: usize| (5 + share * done as u32 + share * fraction / 100).min(97);
        let (text, fraction) = if line.starts_with("Starting Inference") {
            self.staffs = 0;
            (
                crate::tr!(
                    "Looking for staff lines and symbols …",
                    "Notenlinien und Symbole werden gesucht …"
                )
                .to_owned(),
                5,
            )
        } else if let Some(count) = line
            .strip_prefix("Found ")
            .and_then(|rest| rest.strip_suffix(" staffs"))
            .and_then(|n| n.trim().parse::<usize>().ok())
        {
            self.staffs = count;
            self.staffs_total += count;
            (
                crate::trf!("{count} staffs found …", "{count} Notensysteme gefunden …"),
                30,
            )
        } else if let Some(index) = line
            .strip_prefix("Running TrOmr inference on staff image ")
            .and_then(|n| n.trim().parse::<usize>().ok())
        {
            let total = self.staffs.max(index + 1);
            (
                crate::trf!(
                    "Reading staff {} of {total} …",
                    "Notensystem {} von {total} wird gelesen …",
                    index + 1
                ),
                35 + (55 * index / total) as u32,
            )
        } else if line.starts_with("Writing XML") {
            (
                crate::tr!("Writing MusicXML …", "MusicXML wird geschrieben …").to_owned(),
                95,
            )
        } else if line.starts_with("Finished ") && !line.starts_with("Finished parsing") {
            self.done += 1;
            return Some((
                crate::tr!("Page done", "Seite fertig").to_owned(),
                at(0, self.done),
            ));
        } else if line.starts_with("Merging") || line.starts_with("Starting with") {
            return Some((
                crate::tr!("Merging pages …", "Seiten werden zusammengeführt …").to_owned(),
                97,
            ));
        } else {
            return None;
        };
        let text = if self.pages > 1 {
            crate::trf!(
                "Page {} of {}: {text}",
                "Seite {} von {}: {text}",
                (self.done + 1).min(self.pages),
                self.pages
            )
        } else {
            text
        };
        Some((text, at(fraction, self.done)))
    }
}

/// Android and the light desktop installation: downloads and verifies the homr models once
/// (about 140 MB).
#[cfg(not(target_os = "ios"))]
#[tauri::command]
pub async fn install_notes_ocr_models(app: tauri::AppHandle, job_id: String) -> Result<(), String> {
    use crate::notes_ocr_mobile::{install, url, Model, MODELS};
    if !valid_id(&job_id) {
        return Err(crate::tr!("Invalid recognition job", "Ungültiger Erkennungsauftrag").into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<NotesState>();
        let mut active = state.active.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err(crate::tr!(
                "A recognition is already running.",
                "Eine Notenerkennung läuft bereits."
            )
            .into());
        }
        *active = Some((job_id.clone(), cancel.clone()));
    }
    let task_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let dir = downloaded_models(&task_app)?;
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(1800))
            .build()
            .map_err(|e| e.to_string())?;
        let fetch = |model: &Model| -> anyhow::Result<Box<dyn std::io::Read>> {
            Ok(Box::new(client.get(url(model)).send()?.error_for_status()?))
        };
        let mut last = Instant::now() - Duration::from_secs(1);
        install(&dir, &MODELS, &fetch, &mut |done, total| {
            if cancel.load(Ordering::Relaxed) {
                anyhow::bail!(crate::tr!("Download cancelled", "Download abgebrochen"));
            }
            if last.elapsed() > Duration::from_millis(250) || done == total {
                last = Instant::now();
                let _ = task_app.emit(
                    "notes-ocr-progress",
                    json!({"jobId": job_id, "message": crate::trf!(
                        "Downloading recognition models: {} of {} MB …",
                        "Erkennungsmodelle werden geladen: {} von {} MB …",
                        done / 1_000_000, total / 1_000_000
                    ), "percent": (done * 100 / total.max(1)) as u32}),
                );
            }
            Ok(())
        })
        .map_err(|e| {
            crate::trf!(
                "The recognition models could not be downloaded: {e:#}",
                "Die Erkennungsmodelle konnten nicht geladen werden: {e:#}"
            )
        })
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|v| v);
    if let Ok(mut active) = app.state::<NotesState>().active.lock() {
        *active = None;
    }
    result
}

#[tauri::command]
pub fn cancel_notes_ocr(state: tauri::State<NotesState>, job_id: String) {
    if let Ok(active) = state.active.lock() {
        if let Some((id, cancel)) = active.as_ref() {
            if *id == job_id {
                cancel.store(true, Ordering::Relaxed);
            }
        }
    }
}

pub fn stop(state: tauri::State<NotesState>) {
    if let Ok(active) = state.active.lock() {
        if let Some((_, cancel)) = active.as_ref() {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub async fn run_notes_ocr(
    app: tauri::AppHandle,
    sources: Vec<String>,
    job_id: String,
) -> Result<Value, String> {
    if !valid_id(&job_id) {
        return Err(crate::tr!("Invalid recognition job", "Ungültiger Erkennungsauftrag").into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<NotesState>();
        let mut active = state.active.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err(crate::tr!(
                "A recognition is already running.",
                "Eine Notenerkennung läuft bereits."
            )
            .into());
        }
        *active = Some((job_id.clone(), cancel.clone()));
    }
    let task_app = app.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || run(&task_app, &sources, &job_id, cancel))
            .await
            .map_err(|e| e.to_string())
            .and_then(|v| v);
    if let Ok(mut active) = app.state::<NotesState>().active.lock() {
        *active = None;
    }
    result
}

#[cfg(target_os = "android")]
fn run(
    app: &tauri::AppHandle,
    sources: &[String],
    job_id: &str,
    cancel: Arc<AtomicBool>,
) -> Result<Value, String> {
    use crate::notes_ocr_mobile::{ready, transcribe, MODELS};
    let staged = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("tab-tools/inputs");
    let inputs = validate_inputs(&staged, sources)?;
    let models = downloaded_models(app)?;
    if !ready(&models, &MODELS) {
        return Err(crate::tr!(
            "The recognition models are not downloaded yet.",
            "Die Erkennungsmodelle sind noch nicht geladen."
        )
        .into());
    }
    let runtime = crate::fingering_command::OnnxRuntime::locate()?;
    let dir = jobs_dir(app)?.join(job_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let pages: Vec<PathBuf> = inputs.iter().map(|(path, _)| path.clone()).collect();
    // Bei PDFs ist die Seitenzahl vorab unbekannt; der Fortschritt zählt dann Notensysteme.
    let page_count = if inputs[0].1 == "pdf" { 1 } else { pages.len() };
    let _ = app.emit(
        "notes-ocr-progress",
        json!({"jobId": job_id, "message": crate::tr!("Starting recognition …", "Erkennung wird gestartet …"), "percent": 2}),
    );
    let began = Instant::now();
    let mut progress = Progress::new(page_count);
    let mut log = String::new();
    let result = transcribe(
        &pages,
        &models,
        &runtime.library,
        Some(Path::new("libpdfium.so")),
        &mut |line| {
            anyhow::ensure!(
                !cancel.load(Ordering::Relaxed) && began.elapsed() <= TIME_LIMIT,
                "cancelled"
            );
            if let Some((message, percent)) = progress.update(line) {
                let _ = app.emit(
                    "notes-ocr-progress",
                    json!({"jobId": job_id, "message": message, "percent": percent}),
                );
            }
            log.push_str(line);
            log.push('\n');
            Ok(())
        },
    );
    let _ = fs::write(dir.join("homr.log"), &log);
    if cancel.load(Ordering::Relaxed) || began.elapsed() > TIME_LIMIT {
        return Err(crate::tr!(
            "Recognition cancelled or time limit (10 minutes) reached.",
            "Notenerkennung abgebrochen oder Zeitlimit (10 Minuten) erreicht."
        )
        .into());
    }
    let musicxml = result.map_err(|e| {
        let reason = format!("{e:#}");
        crate::trf!("No notes recognised. Please use a sharper image taken straight on. ({reason})", "Keine Noten erkannt. Bitte ein schärferes, gerade aufgenommenes Bild verwenden. ({reason})")
    })?;
    if musicxml.len() as u64 > MAX_RESULT {
        return Err(crate::tr!(
            "The recognition result is too large.",
            "Das Erkennungsergebnis ist zu groß."
        )
        .into());
    }
    Ok(json!({
        "jobId": job_id,
        "musicxml": musicxml,
        "title": Value::Null,
        "pages": page_count,
        "staves": progress.staffs_total,
        "seconds": began.elapsed().as_secs_f64(),
    }))
}

#[cfg(not(target_os = "android"))]
fn run(
    app: &tauri::AppHandle,
    sources: &[String],
    job_id: &str,
    cancel: Arc<AtomicBool>,
) -> Result<Value, String> {
    let staged = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("tab-tools/inputs");
    let inputs = validate_inputs(&staged, sources)?;
    let has_pdf = inputs.iter().any(|(_, ext)| ext == "pdf");
    // Die Rust-Portierung liest Fotos, Scans und (mit PDFium) PDFs; homr in Python ist nur noch
    // der Ausweichweg, wenn sie nicht eingerichtet ist.
    let native = native_runtime().filter(|home| !has_pdf || native_pdfium(home).is_file());
    let python = if native.is_some() {
        None
    } else {
        python_runtime()
    };
    if native.is_none() && python.is_none() {
        return Err(if has_pdf && native_runtime().is_some() {
            crate::tr!(
                "PDFium is missing for PDFs: run setup-notes-ocr.ps1 once more, or choose images of the pages.",
                "Für PDFs fehlt PDFium: setup-notes-ocr.ps1 noch einmal ausführen oder Bilder der Seiten wählen."
            )
            .into()
        } else {
            missing()
        });
    }
    let dir = jobs_dir(app)?.join(job_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // homr schreibt neben die Eingabe; deshalb jede Seite in den Auftragsordner kopieren.
    let mut pages = Vec::with_capacity(inputs.len());
    for (index, (path, ext)) in inputs.iter().enumerate() {
        let page = dir.join(format!("seite-{:02}.{ext}", index + 1));
        fs::copy(path, &page).map_err(|e| e.to_string())?;
        pages.push(page);
    }
    let mut cmd = match (&native, &python) {
        (Some(home), _) => {
            let threads = std::thread::available_parallelism().map_or(4, |n| n.get().clamp(1, 8));
            let mut cmd = Command::new(native_program(home));
            cmd.arg("transcribe")
                .args(&pages)
                .arg("--out")
                .arg(pages[0].with_extension("musicxml"))
                .arg("--models")
                .arg(home.join("models"))
                .arg("--onnxruntime")
                .arg(crate::platform_paths::native(home, "onnxruntime"))
                .arg("--threads")
                .arg(threads.to_string())
                .arg("--pdfium")
                .arg(native_pdfium(home))
                .env("LOOPSTUDIO_LANGUAGE", crate::i18n::code());
            cmd
        }
        (None, Some(home)) => {
            let mut cmd = Command::new(crate::platform_paths::python(home));
            cmd.arg("-u")
                .arg("-c")
                .arg(RUNNER)
                .args(&pages)
                .env("PYTHONUTF8", "1")
                .env("PYTHONIOENCODING", "utf-8");
            cmd
        }
        (None, None) => return Err(missing()),
    };
    cmd.current_dir(&dir)
        .env("ORT_DISABLE_TELEMETRY", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let err = child
        .stderr
        .take()
        .ok_or(crate::tr!("Tool output missing", "Werkzeugausgabe fehlt"))?;
    let notify = app.clone();
    let id = job_id.to_owned();
    let log_path = dir.join("homr.log");
    // Bei PDFs ist die Seitenzahl vorab unbekannt; der Fortschritt zählt dann Notensysteme.
    let page_count = if inputs[0].1 == "pdf" { 1 } else { pages.len() };
    let _ = app.emit(
        "notes-ocr-progress",
        json!({"jobId": id, "message": crate::tr!("Starting recognition …", "Erkennung wird gestartet …"), "percent": 2}),
    );
    let reader = std::thread::spawn(move || {
        let mut log = String::new();
        let mut progress = Progress::new(page_count);
        for line in BufReader::new(err).lines().map_while(Result::ok) {
            if let Some((message, percent)) = progress.update(&line) {
                let _ = notify.emit(
                    "notes-ocr-progress",
                    json!({"jobId": id, "message": message, "percent": percent}),
                );
            }
            if log.len() < 512 * 1024 {
                log.push_str(&line);
                log.push('\n');
            }
        }
        let _ = fs::write(log_path, &log);
        (log, progress.staffs_total)
    });
    let began = Instant::now();
    let status = loop {
        if cancel.load(Ordering::Relaxed) || began.elapsed() > TIME_LIMIT {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err(crate::tr!(
                "Recognition cancelled or time limit (10 minutes) reached.",
                "Notenerkennung abgebrochen oder Zeitlimit (10 Minuten) erreicht."
            )
            .into());
        }
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        }
    };
    let (log, staves) = reader.join().unwrap_or_default();
    if cancel.load(Ordering::Relaxed) {
        return Err(crate::tr!("Recognition cancelled", "Notenerkennung abgebrochen").into());
    }
    let output = pages[0].with_extension("musicxml");
    if !status.success() || !output.is_file() {
        let reason = log
            .lines()
            .rev()
            .find(|line| {
                line.contains("rror") || line.contains("No staffs") || line.contains("not")
            })
            .or_else(|| log.lines().rev().find(|line| !line.trim().is_empty()))
            .unwrap_or(crate::tr!("unknown error", "unbekannter Fehler"));
        return Err(crate::trf!("No notes recognised. Please use a sharper image taken straight on. ({reason})", "Keine Noten erkannt. Bitte ein schärferes, gerade aufgenommenes Bild verwenden. ({reason})"
        ));
    }
    if output.metadata().map_err(|e| e.to_string())?.len() > MAX_RESULT {
        return Err(crate::tr!(
            "The recognition result is too large.",
            "Das Erkennungsergebnis ist zu groß."
        )
        .into());
    }
    let musicxml = fs::read_to_string(&output).map_err(|e| e.to_string())?;
    let title = log
        .lines()
        .find_map(|line| line.strip_prefix("Found title: "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned);
    Ok(json!({
        "jobId": job_id,
        "musicxml": musicxml,
        "title": title,
        "pages": page_count,
        "staves": staves,
        "seconds": began.elapsed().as_secs_f64(),
    }))
}

#[tauri::command]
pub fn save_notes_ocr_result(
    app: tauri::AppHandle,
    job_id: String,
    destination: String,
) -> Result<(), String> {
    if !valid_id(&job_id) {
        return Err(crate::tr!("Invalid result", "Ungültiges Ergebnis").into());
    }
    let source = jobs_dir(&app)?.join(&job_id).join("seite-01.musicxml");
    fs::copy(source, destination).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_follows_homr_output() {
        let mut p = Progress::new(1);
        assert_eq!(p.update("Found 272 staff line fragments"), None);
        assert_eq!(
            p.update("Found 3 connected staffs (after merging):  [1, 1, 1]"),
            None
        );
        assert_eq!(p.update("Found 3 staffs").unwrap().0, "3 staffs found …");
        let (text, percent) = p
            .update("Running TrOmr inference on staff image 1")
            .unwrap();
        assert_eq!(text, "Reading staff 2 of 3 …");
        assert!((40..90).contains(&percent));
        assert!(p.update("Writing XML [[clef_G2]]").unwrap().1 >= 85);
        assert!(p.update("Finished parsing 1 staves").is_none());

        let mut two = Progress::new(2);
        two.update("Found 2 staffs");
        two.update("Finished seite-01.png");
        let (text, percent) = two.update("Found 4 staffs").unwrap();
        assert_eq!(text, "Page 2 of 2: 4 staffs found …");
        assert!(percent > 50);
        assert_eq!(two.staffs_total, 6);
    }

    #[test]
    fn inputs_must_come_from_the_staging_folder() {
        let root = tempfile::tempdir().unwrap();
        let staged = root.path().join("inputs");
        fs::create_dir_all(&staged).unwrap();
        let photo = staged.join("a.jpg");
        let pdf = staged.join("b.pdf");
        let text = staged.join("c.txt");
        let outside = root.path().join("d.png");
        for path in [&photo, &pdf, &text, &outside] {
            fs::write(path, b"x").unwrap();
        }
        let s = |p: &Path| p.to_string_lossy().into_owned();
        assert_eq!(validate_inputs(&staged, &[s(&photo)]).unwrap().len(), 1);
        assert!(validate_inputs(&staged, &[]).is_err());
        assert!(validate_inputs(&staged, &[s(&outside)]).is_err());
        assert!(validate_inputs(&staged, &[s(&text)]).is_err());
        assert!(validate_inputs(&staged, &[s(&photo), s(&pdf)]).is_err());
        assert!(validate_inputs(&staged, &vec![s(&photo); MAX_PAGES + 1]).is_err());
    }

    #[test]
    fn native_runtime_needs_program_library_and_models() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        assert!(!native_ready(h));
        fs::write(h.join("ready.txt"), "x").unwrap();
        fs::write(native_program(h), "x").unwrap();
        fs::create_dir_all(h.join("runtime")).unwrap();
        fs::write(crate::platform_paths::native(h, "onnxruntime"), "x").unwrap();
        fs::create_dir_all(h.join("models")).unwrap();
        for model in &NATIVE_MODELS[..2] {
            fs::write(h.join("models").join(model), "x").unwrap();
        }
        assert!(native_installed(h) && !native_ready(h));
        fs::write(h.join("models").join(NATIVE_MODELS[2]), "x").unwrap();
        assert!(native_ready(h));
    }

    #[test]
    fn runner_forwards_arguments_to_homr() {
        assert!(RUNNER.contains("sys.argv = ['homr'] + sys.argv[1:]"));
        assert!(valid_id("abc-123") && !valid_id("../x"));
    }
}
