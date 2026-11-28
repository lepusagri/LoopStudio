#[cfg(not(target_os = "android"))]
use crate::analysis;
use crate::{
    fingering::{self, Arrangement, Engine, NoteEvent},
    tab::Tuning,
};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;

// Model downloads and inference are bounded and serialized across both players.
static JOB: Mutex<()> = Mutex::new(());
// ort permits exactly one Environment during the process lifetime, even after Drop.
// Fingering and (on Android) sheet music recognition share it.
static ENVIRONMENT: Mutex<Option<ort::environment::Environment>> = Mutex::new(None);

/// The process-wide ONNX Runtime environment, created from `library` on first use.
pub(crate) fn onnx_environment(library: &Path) -> anyhow::Result<ort::environment::Environment> {
    let mut shared = ENVIRONMENT.lock().map_err(|_| {
        anyhow::anyhow!(crate::tr!(
            "ONNX environment not available",
            "ONNX-Umgebung nicht verfügbar"
        ))
    })?;
    if shared.is_none() {
        *shared = Some(
            ort::init_from(library)?
                .with_name("loopstudio")
                .with_telemetry(false)
                .build()?,
        );
    }
    Ok(shared.as_ref().unwrap().clone())
}

/// The shared environment for other models (e.g. lyrics alignment), located for this platform:
/// the analysis runtime on the desktop, the library in the APK on Android. Callers use it as
/// `environment.as_ref().unwrap()`, as with the guard returned on the desktop-only main branch.
pub(crate) fn shared_environment() -> anyhow::Result<Option<ort::environment::Environment>> {
    let runtime = OnnxRuntime::locate().map_err(anyhow::Error::msg)?;
    runtime.check()?;
    onnx_environment(&runtime.library).map(Some)
}

/// Where ONNX Runtime and optionally bundled models come from on this platform.
pub(crate) struct OnnxRuntime {
    pub(crate) library: PathBuf,
    models: Option<PathBuf>,
}

impl OnnxRuntime {
    /// Desktop: the analysis runtime folder with `runtime/onnxruntime.*` and `models/`.
    #[cfg_attr(target_os = "android", allow(dead_code))]
    fn desktop(runtime: &Path) -> Self {
        Self {
            library: runtime
                .join("runtime")
                .join(crate::platform_paths::library("onnxruntime")),
            models: Some(runtime.join("models")),
        }
    }

    /// Android: `libonnxruntime.so` comes from the onnxruntime-android package in the APK
    /// and is found by name in the app's library directory. The model is downloaded on demand.
    #[cfg(target_os = "android")]
    pub(crate) fn locate() -> Result<Self, String> {
        Ok(Self {
            library: PathBuf::from("libonnxruntime.so"),
            models: None,
        })
    }

    #[cfg(not(target_os = "android"))]
    fn locate() -> Result<Self, String> {
        analysis::runtime_dir().map(|runtime| Self::desktop(&runtime))
    }

    pub(crate) fn check(&self) -> anyhow::Result<()> {
        // A bare library name is resolved by the system loader (Android); paths must exist.
        anyhow::ensure!(
            self.library
                .parent()
                .is_none_or(|p| p.as_os_str().is_empty())
                || self.library.is_file(),
            "{}",
            crate::trf!(
                "ONNX Runtime missing. Please run setup-analysis.ps1.",
                "ONNX Runtime fehlt. Bitte setup-analysis.ps1 ausführen."
            )
        );
        Ok(())
    }
}

fn calculate(
    notes: &[NoteEvent],
    runtime: &OnnxRuntime,
    cache: &Path,
) -> anyhow::Result<Arrangement> {
    anyhow::ensure!(
        notes.len() <= 20000,
        "{}",
        crate::trf!(
            "At most 20,000 notes per fingering calculation. Please load a smaller MIDI file.",
            "Maximal 20.000 Noten pro Griffberechnung. Bitte eine kleinere MIDI-Datei laden."
        )
    );
    for n in notes {
        anyhow::ensure!(
            n.pitch <= 127
                && n.start_s.is_finite()
                && n.end_s.is_finite()
                && n.amplitude.is_finite()
                && n.start_s >= 0.
                && n.end_s > n.start_s
                && n.end_s <= 86400.,
            "{}",
            crate::trf!("Invalid note data", "Ungültige Notendaten")
        );
    }
    let _guard = JOB.lock().map_err(|_| {
        anyhow::anyhow!(crate::tr!(
            "Fingering not available",
            "Griffberechnung nicht verfügbar"
        ))
    })?;
    runtime.check()?;
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(fingering::REVISION);
    hash.update(b"two-guitar-voices-v1");
    hash.update(serde_json::to_vec(notes)?);
    let results = cache.join("results");
    std::fs::create_dir_all(&results)?;
    let path = results.join(format!("{:x}.json", hash.finalize()));
    if let Ok(bytes) = std::fs::read(&path) {
        if let Ok(result) = serde_json::from_slice::<Arrangement>(&bytes) {
            return Ok(result);
        }
    }
    let environment = onnx_environment(&runtime.library)?;
    let cached_model = cache.join("models").join(fingering::MODEL);
    if let Some(bundled_model) = runtime.models.as_ref().map(|m| m.join(fingering::MODEL)) {
        if !cached_model.exists() && bundled_model.is_file() {
            std::fs::create_dir_all(cached_model.parent().unwrap())?;
            std::fs::copy(bundled_model, &cached_model)?;
        }
    }
    let result = fingering::run(notes, Tuning::Standard, Engine::V3, cache, &environment)?;
    let mut temporary = tempfile::NamedTempFile::new_in(&results)?;
    std::io::Write::write_all(&mut temporary, &serde_json::to_vec(&result)?)?;
    temporary.persist(&path).map_err(|e| e.error)?;
    Ok(result)
}

#[tauri::command]
pub async fn assign_fingerings(
    app: tauri::AppHandle,
    notes: Vec<NoteEvent>,
) -> Result<Arrangement, String> {
    let runtime = OnnxRuntime::locate()?;
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("fingering-v3");
    tauri::async_runtime::spawn_blocking(move || {
        calculate(&notes, &runtime, &cache).map_err(|e| format!("Griffberechnung: {e:#}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn library_paths_must_exist_but_bare_names_are_left_to_the_loader() {
        let bare = OnnxRuntime {
            library: PathBuf::from("libonnxruntime.so"),
            models: None,
        };
        assert!(bare.check().is_ok());
        let missing = OnnxRuntime::desktop(Path::new("/does/not/exist"));
        assert!(missing.check().is_err());
    }
    #[test]
    #[ignore = "Requires LOOPSTUDIO_TEST_RUNTIME; downloads the verified 1.3 MB model once"]
    fn native_model_assigns_exactly_one_position_per_note() {
        let runtime = std::env::var("LOOPSTUDIO_TEST_RUNTIME").unwrap();
        let notes = [48, 52, 55, 64, 67, 69]
            .into_iter()
            .enumerate()
            .map(|(i, pitch)| NoteEvent {
                pitch,
                start_s: i as f64 * 0.5,
                end_s: i as f64 * 0.5 + 0.4,
                amplitude: 0.8,
            })
            .collect::<Vec<_>>();
        let cache = tempfile::tempdir().unwrap();
        let weights = Path::new(&runtime).join("models").join(fingering::MODEL);
        if weights.is_file() {
            std::fs::create_dir_all(cache.path().join("models")).unwrap();
            std::fs::copy(weights, cache.path().join("models").join(fingering::MODEL)).unwrap();
        }
        let result = calculate(
            &notes,
            &OnnxRuntime::desktop(Path::new(&runtime)),
            cache.path(),
        )
        .unwrap();
        assert_eq!(result.notes.len(), notes.len());
        assert!(result.unassigned.is_empty());
        // Different inputs force a second actual model run in this same process.
        let second = [NoteEvent {
            pitch: 70,
            start_s: 0.125,
            end_s: 0.525,
            amplitude: 0.73,
        }];
        let next = calculate(
            &second,
            &OnnxRuntime::desktop(Path::new(&runtime)),
            cache.path(),
        )
        .unwrap();
        assert_eq!(next.notes.len(), 1);
        for n in result.notes {
            assert_eq!(
                [64, 59, 55, 50, 45, 40][n.string as usize - 1] + n.fret,
                notes[n.index].pitch
            );
        }
    }
}
