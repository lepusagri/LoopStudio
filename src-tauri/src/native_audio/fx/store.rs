//! Presets and the library of amp models and impulse responses. Both belong to the app, not to a
//! project: presets live in `<config>/fx-presets/<id>.json`, files in `<data>/fx-library/`,
//! named by their SHA-256, with an index `library.json`. Presets point to library files by
//! absolute path, so a chain loads without looking anything up.

use super::chain::ChainSpec;
use super::wav;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

/// What a chain is for. Each role has its own input and its own presets.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Guitar,
    Vocals,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    /// Empty when saving a new preset: one is made.
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub role: Role,
    #[serde(default)]
    pub chain: ChainSpec,
    /// The place from 1 to 99 that MIDI program changes call up (guitar presets).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<u8>,
    /// The scenes as the interface keeps them: scenes 2 to 8 switch links and change values of
    /// the chain. Kept as they come; the engine only sees the chain a scene makes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scenes: Option<serde_json::Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    /// A Neural Amp Modeler capture (`.nam`).
    Model,
    /// An impulse response (`.wav`).
    Ir,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    id: String,
    name: String,
    kind: FileKind,
    /// Facts for the list, e.g. "A2 · 48 kHz".
    detail: String,
}

/// A library file as the interface lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub id: String,
    pub name: String,
    pub kind: FileKind,
    pub detail: String,
    /// Absolute path, for presets.
    pub file: String,
}

/// Largest file taken into the library.
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const INDEX: &str = "library.json";

/// One writer at a time for presets and the library index.
static LOCK: Mutex<()> = Mutex::new(());

/// The library folder of this run, set when the app starts.
static LIBRARY: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn set_library_dir(dir: PathBuf) {
    let _ = LIBRARY.set(dir);
}

/// A library file named in a chain or preset, found again when the app's folder has moved:
/// iOS changes the container path between installs (and may between launches), so a saved
/// absolute path points nowhere while the file sits in today's library under the same name.
pub fn locate(path: &Path) -> PathBuf {
    if path.exists() {
        return path.into();
    }
    // Library files are named `<id>.nam` / `<id>.wav` directly in `fx-library`; either
    // separator, since a path may have been written on another system.
    let text = path.to_string_lossy();
    let mut parts = text.rsplit(['/', '\\']);
    let (Some(name), Some(folder)) = (parts.next(), parts.next()) else {
        return path.into();
    };
    if folder == "fx-library" && !name.is_empty() && name != "." && name != ".." {
        if let Some(moved) = LIBRARY.get().map(|dir| dir.join(name)) {
            if moved.is_file() {
                return moved;
            }
        }
    }
    path.into()
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Writes `bytes` to `path` through a temporary file, so a crash leaves the old file.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, bytes).map_err(error)?;
    fs::rename(&temp, path).map_err(error)
}

/// All presets in `dir`, by role and name.
pub fn list_presets(dir: &Path) -> Vec<Preset> {
    let mut presets: Vec<Preset> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|e| e == "json"))
        .filter_map(|entry| fs::read(entry.path()).ok())
        .filter_map(|bytes| serde_json::from_slice::<Preset>(&bytes).ok())
        .filter(|preset| valid_id(&preset.id))
        .collect();
    presets.sort_by(|a, b| {
        (a.role as u8, a.name.to_lowercase()).cmp(&(b.role as u8, b.name.to_lowercase()))
    });
    presets
}

/// Saves `preset` in `dir` (a new id when it has none) and returns it as saved.
pub fn save_preset(dir: &Path, mut preset: Preset) -> Result<Preset, String> {
    let name = preset.name.trim();
    if name.is_empty() || name.chars().count() > 100 || preset.chain.links.len() > 32 {
        return Err(crate::tr!("Invalid preset", "Ungültiges Preset").into());
    }
    preset.name = name.to_string();
    preset.number = preset.number.filter(|n| (1..=99).contains(n));
    let _guard = LOCK.lock().map_err(error)?;
    fs::create_dir_all(dir).map_err(error)?;
    if preset.id.is_empty() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let mut n = 0u32;
        preset.id = loop {
            let id = format!("{now:x}-{n}");
            if !dir.join(format!("{id}.json")).exists() {
                break id;
            }
            n += 1;
        };
    } else if !valid_id(&preset.id) {
        return Err(crate::tr!("Invalid preset", "Ungültiges Preset").into());
    }
    let bytes = serde_json::to_vec_pretty(&preset).map_err(error)?;
    write_atomic(&dir.join(format!("{}.json", preset.id)), &bytes)?;
    Ok(preset)
}

pub fn delete_preset(dir: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err(crate::tr!("Invalid preset", "Ungültiges Preset").into());
    }
    let _guard = LOCK.lock().map_err(error)?;
    match fs::remove_file(dir.join(format!("{id}.json"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(error(e)),
        _ => Ok(()),
    }
}

fn extension(kind: FileKind) -> &'static str {
    match kind {
        FileKind::Model => "nam",
        FileKind::Ir => "wav",
    }
}

fn read_index(dir: &Path) -> Vec<Stored> {
    fs::read(dir.join(INDEX))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn item(dir: &Path, stored: Stored) -> LibraryItem {
    let file = dir.join(format!("{}.{}", stored.id, extension(stored.kind)));
    LibraryItem {
        file: file.display().to_string(),
        id: stored.id,
        name: stored.name,
        kind: stored.kind,
        detail: stored.detail,
    }
}

/// The library's files whose data is there, by kind and name.
pub fn list_library(dir: &Path) -> Vec<LibraryItem> {
    let mut items: Vec<LibraryItem> = read_index(dir)
        .into_iter()
        .map(|stored| item(dir, stored))
        .filter(|item| Path::new(&item.file).is_file())
        .collect();
    items.sort_by(|a, b| {
        (a.kind as u8, a.name.to_lowercase()).cmp(&(b.kind as u8, b.name.to_lowercase()))
    });
    items
}

/// Checks that `bytes` are a usable file of `kind` and describes it.
fn inspect(bytes: &[u8], kind: FileKind) -> Result<String, String> {
    match kind {
        FileKind::Model => {
            let unreadable = |e: &dyn std::fmt::Display| {
                crate::trf!(
                    "The amp model could not be loaded: {}",
                    "Das Amp-Modell konnte nicht geladen werden: {}",
                    e
                )
            };
            let text = std::str::from_utf8(bytes).map_err(|e| unreadable(&e))?;
            let file = nam_rs::NamModel::from_json_str(text).map_err(|e| unreadable(&e))?;
            nam_rs::Model::from_nam(&file).map_err(|e| unreadable(&e))?;
            let kind = match file.architecture.as_str() {
                "SlimmableContainer" => "A2 · Lite/Full".to_string(),
                other => other.to_string(),
            };
            Ok(format!(
                "{kind} · {} kHz",
                file.expected_sample_rate() / 1000.0
            ))
        }
        FileKind::Ir => {
            let (rate, samples) = wav::read_mono(bytes)?;
            Ok(format!(
                "{} kHz · {:.2} s",
                rate as f64 / 1000.0,
                samples.len() as f64 / rate.max(1) as f64
            ))
        }
    }
}

/// Copies `source` into the library in `dir` after checking it; the same file twice is kept
/// once. `name` is shown in the list (none: the file's name).
pub fn import(
    dir: &Path,
    source: &Path,
    kind: FileKind,
    name: Option<&str>,
) -> Result<LibraryItem, String> {
    let size = fs::metadata(source).map_err(error)?.len();
    if size > MAX_BYTES {
        return Err(crate::tr!("The file is too large.", "Die Datei ist zu groß.").into());
    }
    let bytes = fs::read(source).map_err(error)?;
    let detail = inspect(&bytes, kind)?;
    let id = format!("{:x}", Sha256::digest(&bytes));
    let name = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .or_else(|| source.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .map(|n| n.chars().take(120).collect::<String>())
        .unwrap_or_else(|| id[..8].to_string());
    let _guard = LOCK.lock().map_err(error)?;
    fs::create_dir_all(dir).map_err(error)?;
    let target: PathBuf = dir.join(format!("{id}.{}", extension(kind)));
    if !target.is_file() {
        write_atomic(&target, &bytes)?;
    }
    let mut index = read_index(dir);
    let stored = match index.iter().find(|s| s.id == id && s.kind == kind) {
        Some(existing) => existing.clone(),
        None => {
            let stored = Stored {
                id,
                name,
                kind,
                detail,
            };
            index.push(stored.clone());
            write_atomic(
                &dir.join(INDEX),
                &serde_json::to_vec_pretty(&index).map_err(error)?,
            )?;
            stored
        }
    };
    Ok(item(dir, stored))
}

/// Takes a file out of the library. Presets that use it then pass that link through.
pub fn remove(dir: &Path, id: &str) -> Result<(), String> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(crate::tr!("Unknown file", "Unbekannte Datei").into());
    }
    let _guard = LOCK.lock().map_err(error)?;
    let mut index = read_index(dir);
    let before = index.len();
    index.retain(|s| s.id != id);
    if index.len() != before {
        write_atomic(
            &dir.join(INDEX),
            &serde_json::to_vec_pretty(&index).map_err(error)?,
        )?;
    }
    for ext in ["nam", "wav"] {
        let _ = fs::remove_file(dir.join(format!("{id}.{ext}")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::chain::LinkSpec;
    use super::*;

    #[test]
    fn library_file_is_found_after_the_app_folder_moved() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("fx-library");
        fs::create_dir_all(&library).unwrap();
        fs::write(library.join("abc-1.nam"), b"{}").unwrap();
        set_library_dir(library.clone());
        let old = Path::new("/var/mobile/Containers/Data/Application/OLD/fx-library/abc-1.nam");
        assert_eq!(locate(old), library.join("abc-1.nam"));
        let windows = Path::new(r"C:\Users\x\fx-library\abc-1.nam");
        assert_eq!(locate(windows), library.join("abc-1.nam"));
        // Only files directly in a library folder, and only when they exist.
        let elsewhere = Path::new("/somewhere/else/abc-1.nam");
        assert_eq!(locate(elsewhere), elsewhere);
        let missing = Path::new("/old/fx-library/gone.nam");
        assert_eq!(locate(missing), missing);
    }

    fn testdata(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/native_audio/fx/testdata")
            .join(name)
    }

    #[test]
    fn presets_are_saved_listed_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let preset = Preset {
            id: String::new(),
            name: "  Crunch · verse ".into(),
            role: Role::Guitar,
            chain: ChainSpec {
                links: vec![LinkSpec {
                    kind: "gate".into(),
                    ..Default::default()
                }],
                level_db: -2.0,
            },
            number: Some(7),
            scenes: Some(
                serde_json::json!([{ "name": "Clean" }, { "links": [{ "bypass": true }] }]),
            ),
        };
        let saved = save_preset(dir.path(), preset.clone()).unwrap();
        assert!(valid_id(&saved.id));
        assert_eq!(saved.name, "Crunch · verse");
        assert_eq!((saved.number, &saved.scenes), (Some(7), &preset.scenes));
        let wrong = Preset {
            number: Some(100),
            ..preset.clone()
        };
        let wrong = save_preset(dir.path(), wrong).unwrap();
        assert_eq!(wrong.number, None, "only places 1 to 99");
        delete_preset(dir.path(), &wrong.id).unwrap();
        let vocals = save_preset(
            dir.path(),
            Preset {
                role: Role::Vocals,
                name: "Plate".into(),
                number: None,
                scenes: None,
                ..preset.clone()
            },
        )
        .unwrap();
        assert_ne!(vocals.id, saved.id);
        let mut changed = saved.clone();
        changed.chain.level_db = 1.0;
        save_preset(dir.path(), changed.clone()).unwrap();
        let listed = list_presets(dir.path());
        assert_eq!(listed, vec![changed, vocals.clone()]);
        delete_preset(dir.path(), &vocals.id).unwrap();
        assert_eq!(list_presets(dir.path()).len(), 1);
        assert!(save_preset(
            dir.path(),
            Preset {
                id: "../evil".into(),
                ..preset.clone()
            }
        )
        .is_err());
        assert!(save_preset(
            dir.path(),
            Preset {
                name: " ".into(),
                ..preset
            }
        )
        .is_err());
    }

    #[test]
    fn the_library_checks_files_and_keeps_each_once() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("fx-library");
        let model = import(
            &library,
            &testdata("slimmable_container.nam"),
            FileKind::Model,
            None,
        )
        .unwrap();
        assert!(model.detail.starts_with("A2"), "{}", model.detail);
        assert!(Path::new(&model.file).is_file());
        let again = import(
            &library,
            &testdata("slimmable_container.nam"),
            FileKind::Model,
            None,
        )
        .unwrap();
        assert_eq!(again, model);
        // Not a model.
        assert!(import(&library, &testdata("NOTICE.md"), FileKind::Model, None).is_err());
        let ir = dir.path().join("room.wav");
        fs::write(&ir, wav::tests::wav(&[1.0, 0.5, 0.25], 1, 48_000, true)).unwrap();
        let ir = import(&library, &ir, FileKind::Ir, Some(" Room 4x12 ")).unwrap();
        assert_eq!(ir.name, "Room 4x12");
        assert_eq!(list_library(&library).len(), 2);
        remove(&library, &model.id).unwrap();
        assert_eq!(list_library(&library), vec![ir]);
    }
}
