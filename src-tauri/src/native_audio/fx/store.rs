//! Presets and the library of amp models and impulse responses. Both belong to the app, not to a
//! project: presets live in `<config>/fx-presets/<id>.json`, files in `<data>/fx-library/`,
//! named by their SHA-256, with an index `library.json`. Presets point to library files by
//! absolute path, so a chain loads without looking anything up.

use super::chain::ChainSpec;
use super::tone::{self, Tone};
use super::wav;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    /// A Neural Amp Modeler capture (`.nam`).
    Model,
    /// An impulse response (`.wav`).
    Ir,
}

/// Where the user sorted a library file. Which block plays it follows from its kind alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Pedal,
    /// An amp without a speaker cabinet.
    Head,
    /// An amp with its speaker cabinet.
    Rig,
    /// A speaker cabinet alone.
    Cab,
}

impl Category {
    fn holds(self, kind: FileKind) -> bool {
        match kind {
            FileKind::Model => self != Category::Cab,
            FileKind::Ir => matches!(self, Category::Cab | Category::Pedal),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    id: String,
    name: String,
    kind: FileKind,
    /// Facts for the list, e.g. "A2 · 48 kHz".
    detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    category: Option<Category>,
    /// When the category was chosen, in milliseconds since 1970: between devices the later wins.
    #[serde(default)]
    sorted_at: u64,
    /// The tone the user chose for an amp model; none: as measured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tone: Option<Tone>,
    /// When the tone was chosen, like `sorted_at`.
    #[serde(default)]
    told_at: u64,
    /// The measured tone (none: it cannot be judged) and the measurement's version (0: not yet).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    heard: Option<Tone>,
    #[serde(default)]
    heard_by: u32,
}

/// A library file as the interface lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub id: String,
    pub name: String,
    pub kind: FileKind,
    pub detail: String,
    pub category: Option<Category>,
    pub sorted_at: u64,
    /// The tone the user chose; none: `heard` holds.
    pub tone: Option<Tone>,
    pub told_at: u64,
    pub heard: Option<Tone>,
    /// Whether the file was measured; `heard` is none where nothing could be said.
    pub measured: bool,
    /// Absolute path, for presets.
    pub file: String,
}

/// Largest file taken into the library.
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const INDEX: &str = "library.json";
/// Most files taken from one ZIP file.
const MAX_PACKED: usize = 2000;
/// Longer WAV files are hardly impulse responses.
const LONG_IR_SECONDS: f64 = 5.0;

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

/// Whether the user sorted the library file at `path` as a pedal (an acoustic simulation, say).
/// Found by its name, like [`locate`].
pub fn is_pedal(path: &str) -> bool {
    LIBRARY.get().is_some_and(|dir| pedal_in(dir, path))
}

fn pedal_in(dir: &Path, path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    read_index(dir).iter().any(|stored| {
        stored.category == Some(Category::Pedal)
            && name == format!("{}.{}", stored.id, extension(stored.kind))
    })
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
        category: stored.category,
        sorted_at: stored.sorted_at,
        tone: stored.tone,
        told_at: stored.told_at,
        heard: stored.heard,
        measured: stored.heard_by == tone::VERSION,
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
    let bytes = read_limited(source)?;
    let name = name
        .map(str::to_string)
        .or_else(|| source.file_stem().map(|s| s.to_string_lossy().into_owned()));
    import_bytes(dir, &bytes, kind, name.as_deref())
}

/// `import` for a file's content; a blank `name` becomes the start of the id.
fn import_bytes(
    dir: &Path,
    bytes: &[u8],
    kind: FileKind,
    name: Option<&str>,
) -> Result<LibraryItem, String> {
    let detail = inspect(bytes, kind)?;
    let id = format!("{:x}", Sha256::digest(bytes));
    let name = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| n.chars().take(120).collect::<String>())
        .unwrap_or_else(|| id[..8].to_string());
    let _guard = LOCK.lock().map_err(error)?;
    fs::create_dir_all(dir).map_err(error)?;
    let target: PathBuf = dir.join(format!("{id}.{}", extension(kind)));
    if !target.is_file() {
        write_atomic(&target, bytes)?;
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
                category: None,
                sorted_at: 0,
                tone: None,
                told_at: 0,
                heard: None,
                heard_by: 0,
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

/// A file the user chose or dropped, copied where the app can read it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chosen {
    pub path: PathBuf,
    /// Its own name; none: the path's.
    #[serde(default)]
    pub name: Option<String>,
}

/// A file that can go into the library: a chosen one, or one inside a chosen ZIP file.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub path: PathBuf,
    /// Its place in the ZIP file.
    pub entry: Option<usize>,
    pub name: String,
    pub kind: FileKind,
    pub category: Option<Category>,
    /// Already in the library.
    #[serde(default)]
    pub known: bool,
    /// Too long for an impulse response: rather a demo recording that came with the pack.
    #[serde(default)]
    pub long: bool,
}

/// What the chosen files hold, before anything is imported.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub files: Vec<Candidate>,
    /// Files that cannot be used, each with the reason.
    pub failed: Vec<String>,
}

/// Looks into the chosen files; ZIP files are opened and everything usable in them listed, from
/// any folder. One that cannot be used does not stop the others. What a file is, is told by its
/// content, since chosen files lose their ending on phones and tablets.
pub fn scan(dir: &Path, chosen: &[Chosen]) -> Scan {
    let index = read_index(dir);
    let mut scan = Scan::default();
    for file in chosen {
        let title = file.name.clone().unwrap_or_else(|| {
            file.path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
        let result = if is_zip(&file.path) {
            scan_zip(&index, &file.path, &mut scan)
        } else {
            read_limited(&file.path).and_then(|bytes| {
                let kind = if bytes.starts_with(b"RIFF") {
                    FileKind::Ir
                } else {
                    FileKind::Model
                };
                let found = candidate(&index, &file.path, None, title.clone(), kind, &bytes)?;
                scan.files.push(found);
                Ok(())
            })
        };
        if let Err(e) = result {
            scan.failed.push(format!("{title}: {e}"));
        }
    }
    scan
}

fn read_limited(path: &Path) -> Result<Vec<u8>, String> {
    if fs::metadata(path).map_err(error)?.len() > MAX_BYTES {
        return Err(crate::tr!("The file is too large.", "Die Datei ist zu groß.").into());
    }
    fs::read(path).map_err(error)
}

fn is_zip(path: &Path) -> bool {
    let mut start = Vec::new();
    let read = fs::File::open(path).and_then(|file| file.take(4).read_to_end(&mut start));
    // The second one is an empty archive.
    read.is_ok() && (start == b"PK\x03\x04" || start == b"PK\x05\x06")
}

fn open_zip(path: &Path) -> Result<zip::ZipArchive<fs::File>, String> {
    let unreadable = |e: &dyn std::fmt::Display| {
        crate::trf!(
            "The ZIP file could not be read: {}",
            "Die ZIP-Datei konnte nicht gelesen werden: {}",
            e
        )
    };
    let file = fs::File::open(path).map_err(|e| unreadable(&e))?;
    zip::ZipArchive::new(file).map_err(|e| unreadable(&e))
}

fn candidate(
    index: &[Stored],
    path: &Path,
    entry: Option<usize>,
    name: String,
    kind: FileKind,
    bytes: &[u8],
) -> Result<Candidate, String> {
    inspect(bytes, kind)?;
    let id = format!("{:x}", Sha256::digest(bytes));
    let stored = index.iter().find(|s| s.id == id && s.kind == kind);
    let long = kind == FileKind::Ir
        && wav::read_mono(bytes)
            .is_ok_and(|(rate, samples)| samples.len() as f64 > LONG_IR_SECONDS * rate as f64);
    Ok(Candidate {
        path: path.into(),
        entry,
        name: stored.map_or(name, |s| s.name.clone()),
        kind,
        category: stored
            .and_then(|s| s.category)
            .or_else(|| suggested(bytes, kind)),
        known: stored.is_some(),
        long,
    })
}

/// What the file says about itself. Only a suggestion: captures are often labelled wrongly.
fn suggested(bytes: &[u8], kind: FileKind) -> Option<Category> {
    #[derive(Deserialize)]
    struct Labelled {
        metadata: Option<serde_json::Value>,
    }
    if kind == FileKind::Ir {
        return Some(Category::Cab);
    }
    let file: Labelled = serde_json::from_slice(bytes).ok()?;
    match file.metadata?.get("gear_type")?.as_str()? {
        "pedal" => Some(Category::Pedal),
        "amp" | "preamp" | "pedal_amp" => Some(Category::Head),
        "amp_cab" | "amp_pedal_cab" => Some(Category::Rig),
        _ => None,
    }
}

fn scan_zip(index: &[Stored], path: &Path, scan: &mut Scan) -> Result<(), String> {
    let mut archive = open_zip(path)?;
    let packed: Vec<(usize, String, FileKind)> = (0..archive.len())
        .filter_map(|i| {
            let path = archive.name_for_index(i)?.replace('\\', "/");
            let kind = kind_of(&path)?;
            Some((i, path, kind))
        })
        .collect();
    if packed.is_empty() {
        return Err(crate::tr!(
            "The ZIP file contains no .nam or .wav files.",
            "Die ZIP-Datei enthält keine .nam- oder .wav-Dateien."
        )
        .into());
    }
    if packed.len() > MAX_PACKED {
        return Err(crate::tr!(
            "The ZIP file contains too many files.",
            "Die ZIP-Datei enthält zu viele Dateien."
        )
        .into());
    }
    let mut same_name: HashMap<(FileKind, String), usize> = HashMap::new();
    for (_, path, kind) in &packed {
        *same_name
            .entry((*kind, stem(path).to_lowercase()))
            .or_default() += 1;
    }
    for (entry, inner, kind) in packed {
        // Files of one name in several folders are told apart by the folder.
        let name = match inner.rsplit('/').nth(1) {
            Some(folder) if same_name[&(kind, stem(&inner).to_lowercase())] > 1 => {
                format!("{} · {folder}", stem(&inner))
            }
            _ => stem(&inner).to_string(),
        };
        let found = unpack(&mut archive, entry)
            .and_then(|bytes| candidate(index, path, Some(entry), name, kind, &bytes));
        match found {
            Ok(file) => scan.files.push(file),
            Err(e) => scan.failed.push(format!("{inner}: {e}")),
        }
    }
    Ok(())
}

/// Imports what the user kept of a scan, each into its category. Answers with the files that
/// could not be used.
pub fn add(dir: &Path, files: &[Candidate]) -> Result<Vec<String>, String> {
    let mut failed = Vec::new();
    let mut open: Option<(&Path, zip::ZipArchive<fs::File>)> = None;
    for file in files {
        let bytes = match file.entry {
            None => read_limited(&file.path),
            Some(entry) => {
                if open.as_ref().map(|(path, _)| *path) != Some(file.path.as_path()) {
                    open = Some((&file.path, open_zip(&file.path)?));
                }
                let (_, archive) = open.as_mut().expect("opened above");
                unpack(archive, entry)
            }
        };
        let done = bytes
            .and_then(|bytes| import_bytes(dir, &bytes, file.kind, Some(&file.name)))
            .and_then(|item| match file.category {
                Some(_) => sort(dir, &item.id, file.category, now()),
                None => Ok(()),
            });
        if let Err(e) = done {
            failed.push(format!("{}: {e}", file.name));
        }
    }
    Ok(failed)
}

/// Milliseconds since 1970, for `sorted_at`.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Puts a library file into a category (none: unsorted). `at` says when that was decided; an
/// older decision than the one kept changes nothing.
pub fn sort(dir: &Path, id: &str, category: Option<Category>, at: u64) -> Result<(), String> {
    let _guard = LOCK.lock().map_err(error)?;
    let mut index = read_index(dir);
    let Some(stored) = index.iter_mut().find(|s| s.id == id) else {
        return Err(crate::tr!("Unknown file", "Unbekannte Datei").into());
    };
    if at < stored.sorted_at {
        return Ok(());
    }
    stored.category = category.filter(|c| c.holds(stored.kind));
    stored.sorted_at = at;
    write_atomic(
        &dir.join(INDEX),
        &serde_json::to_vec_pretty(&index).map_err(error)?,
    )
}

/// Changes what the index says about file `id`, if it is (still) there.
fn change(dir: &Path, id: &str, edit: impl FnOnce(&mut Stored)) -> Result<bool, String> {
    let _guard = LOCK.lock().map_err(error)?;
    let mut index = read_index(dir);
    let Some(stored) = index.iter_mut().find(|s| s.id == id) else {
        return Ok(false);
    };
    edit(stored);
    write_atomic(
        &dir.join(INDEX),
        &serde_json::to_vec_pretty(&index).map_err(error)?,
    )?;
    Ok(true)
}

/// Says how an amp model sounds (none: as measured). As with [`sort`], the later decision holds.
pub fn tell(dir: &Path, id: &str, tone: Option<Tone>, at: u64) -> Result<(), String> {
    let known = change(dir, id, |stored| {
        if at >= stored.told_at {
            stored.tone = tone.filter(|_| stored.kind == FileKind::Model);
            stored.told_at = at;
        }
    })?;
    if known {
        Ok(())
    } else {
        Err(crate::tr!("Unknown file", "Unbekannte Datei").into())
    }
}

/// Measures the amp model `id` and keeps the result. Slow; the index is not locked meanwhile, and
/// a file removed in the meantime is no error.
pub fn hear(dir: &Path, id: &str) -> Result<(), String> {
    let Some(model) = list_library(dir)
        .into_iter()
        .find(|item| item.id == id && item.kind == FileKind::Model)
    else {
        return Ok(());
    };
    let heard = tone::measure_model(Path::new(&model.file));
    change(dir, id, |stored| {
        stored.heard = heard;
        stored.heard_by = tone::VERSION;
    })?;
    Ok(())
}

/// What a ZIP entry is by its ending; none for anything else, and for the copies macOS adds to
/// its archives.
fn kind_of(path: &str) -> Option<FileKind> {
    let file = path.rsplit('/').next().unwrap_or(path);
    if path.split('/').any(|part| part == "__MACOSX") || file.starts_with('.') {
        return None;
    }
    let (_, ending) = file.rsplit_once('.')?;
    [FileKind::Model, FileKind::Ir]
        .into_iter()
        .find(|kind| ending.eq_ignore_ascii_case(extension(*kind)))
}

/// The file name in a ZIP path, without folders and extension.
fn stem(path: &str) -> &str {
    let file = path.rsplit('/').next().unwrap_or(path);
    file.rsplit_once('.').map_or(file, |(stem, _)| stem)
}

/// One file of the archive. The size it claims is not trusted.
fn unpack(archive: &mut zip::ZipArchive<fs::File>, index: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    archive
        .by_index(index)
        .map_err(error)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(crate::tr!("The file is too large.", "Die Datei ist zu groß.").into());
    }
    Ok(bytes)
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
    fn zip_file(path: &Path, files: &[(&str, &[u8])]) {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in files {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn a_zip_is_looked_into_and_sorted() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("fx-library");
        let a1 = fs::read(testdata("wavenet.nam")).unwrap();
        let a2 = fs::read(testdata("slimmable_container.nam")).unwrap();
        let mut a1_again = a1.clone();
        a1_again.push(b' ');
        let ir = wav::tests::wav(&[1.0, 0.5, 0.25], 1, 48_000, true);
        let demo = wav::tests::wav(&vec![0.1; 6 * 8_000], 1, 8_000, true);
        // No ending, as staged on phones and tablets.
        let pack = dir.path().join("staged");
        zip_file(
            &pack,
            &[
                ("Pack/Clean/Twin.nam", &a1),
                ("Pack/Lead/Twin.nam", &a1_again),
                ("Pack/Lead/Plexi 7.5.NAM", &a2),
                ("Pack/broken.nam", b"{}"),
                ("Pack/readme.txt", b"hello"),
                ("Pack/4x12.wav", &ir),
                ("Pack/demo.wav", &demo),
                ("__MACOSX/Pack/Clean/._Twin.nam", b"x"),
                ("Pack/._Twin.nam", b"x"),
            ],
        );
        let chosen = |path: &Path| Chosen {
            path: path.into(),
            name: None,
        };
        let found = scan(&library, &[chosen(&pack), chosen(&testdata("NOTICE.md"))]);
        let seen: Vec<_> = found
            .files
            .iter()
            .map(|f| (f.name.as_str(), f.category, f.known, f.long))
            .collect();
        assert_eq!(
            seen,
            [
                ("Twin · Clean", Some(Category::Head), false, false),
                ("Twin · Lead", Some(Category::Head), false, false),
                ("Plexi 7.5", None, false, false),
                ("4x12", Some(Category::Cab), false, false),
                ("demo", Some(Category::Cab), false, true),
            ]
        );
        assert_eq!(found.failed.len(), 2, "{:?}", found.failed);
        assert!(found.failed[0].starts_with("Pack/broken.nam: "));
        assert!(list_library(&library).is_empty(), "looking imports nothing");

        // Without the demo; the second Twin is a pedal.
        let mut keep = found.files[..4].to_vec();
        keep[1].category = Some(Category::Pedal);
        assert!(add(&library, &keep).unwrap().is_empty());
        let items = list_library(&library);
        let sorted: Vec<_> = items
            .iter()
            .map(|i| (i.name.as_str(), i.category))
            .collect();
        assert_eq!(
            sorted,
            [
                ("Plexi 7.5", None),
                ("Twin · Clean", Some(Category::Head)),
                ("Twin · Lead", Some(Category::Pedal)),
                ("4x12", Some(Category::Cab)),
            ]
        );
        // Again: known with the category the user chose, and nothing doubles.
        let again = scan(&library, &[chosen(&pack)]);
        assert!(again.files[1].known && again.files[1].category == Some(Category::Pedal));
        assert!(add(&library, &again.files[..4]).unwrap().is_empty());
        assert_eq!(list_library(&library).len(), 4);

        // Single files, and archives with nothing usable.
        let one = scan(&library, &[chosen(&testdata("wavenet.nam"))]);
        assert_eq!((one.files.len(), one.files[0].entry), (1, None));
        zip_file(&pack, &[("readme.txt", b"hello")]);
        assert_eq!(scan(&library, &[chosen(&pack)]).failed.len(), 1);
        fs::write(&pack, b"PK\x03\x04 cut off").unwrap();
        assert_eq!(scan(&library, &[chosen(&pack)]).failed.len(), 1);
    }

    #[test]
    fn the_later_category_wins_and_must_fit_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let item = import(dir.path(), &testdata("wavenet.nam"), FileKind::Model, None).unwrap();
        let now_in = || list_library(dir.path())[0].category;
        sort(dir.path(), &item.id, Some(Category::Rig), 20).unwrap();
        sort(dir.path(), &item.id, Some(Category::Head), 10).unwrap();
        assert_eq!(now_in(), Some(Category::Rig));
        sort(dir.path(), &item.id, Some(Category::Cab), 30).unwrap();
        assert_eq!(now_in(), None, "a model is no cabinet");
        assert!(sort(dir.path(), "nothing", None, 40).is_err());
    }

    #[test]
    fn an_impulse_response_sorted_as_a_pedal_is_known_by_its_file() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("fx-library");
        let ir = dir.path().join("acoustic.wav");
        fs::write(&ir, wav::tests::wav(&[1.0, 0.5], 1, 48_000, true)).unwrap();
        let ir = import(&library, &ir, FileKind::Ir, None).unwrap();
        assert!(!pedal_in(&library, &ir.file), "unsorted, it is a cabinet");
        sort(&library, &ir.id, Some(Category::Pedal), 1).unwrap();
        assert!(pedal_in(&library, &ir.file));
        let moved = format!("C:\\old\\fx-library\\{}.wav", ir.id);
        assert!(pedal_in(&library, &moved));
        assert!(!pedal_in(&library, "/elsewhere/4x12.wav"));
        sort(&library, &ir.id, Some(Category::Cab), 2).unwrap();
        assert!(!pedal_in(&library, &ir.file));
    }

    #[test]
    fn an_amp_model_is_measured_once_and_the_users_tone_is_kept_apart() {
        let dir = tempfile::tempdir().unwrap();
        let item = import(dir.path(), &testdata("wavenet.nam"), FileKind::Model, None).unwrap();
        let now_in = || list_library(dir.path()).remove(0);
        assert!(!now_in().measured);
        hear(dir.path(), &item.id).unwrap();
        let heard = now_in();
        assert!(heard.measured && heard.heard.is_some());
        tell(dir.path(), &item.id, Some(Tone::Edge), 20).unwrap();
        tell(dir.path(), &item.id, Some(Tone::Clean), 10).unwrap();
        assert_eq!(
            (now_in().tone, now_in().heard),
            (Some(Tone::Edge), heard.heard)
        );
        tell(dir.path(), &item.id, None, 30).unwrap();
        assert_eq!(now_in().tone, None);
        assert!(tell(dir.path(), "nothing", None, 40).is_err());
        hear(dir.path(), "nothing").unwrap();
    }

    #[test]
    fn an_index_without_categories_still_reads() {
        let dir = tempfile::tempdir().unwrap();
        let old = r#"[{"id":"a","name":"Old","kind":"model","detail":"A1"}]"#;
        fs::write(dir.path().join(INDEX), old).unwrap();
        fs::write(dir.path().join("a.nam"), b"{}").unwrap();
        let items = list_library(dir.path());
        assert_eq!((items.len(), items[0].category), (1, None));
        assert!(!items[0].measured);
    }
}
