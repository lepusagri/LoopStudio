//! Passing projects and setlists on to other people: one `.lspack` file (a ZIP archive) with a
//! `pack.json` and the files of every project under `projects/<n>/`. Recordings and tracks are
//! already compressed, so the archive stores everything as it is; that keeps export and import
//! as fast as copying. Every file carries its SHA-256, checked while it is unpacked.
//!
//! On request the pack also carries the sound: the effect presets the projects use and their amp
//! models and impulse responses under `sound/` (see the section "Sound" below).
use crate::native_audio::fx::store::{self, Category, FileKind, Preset};
use crate::native_audio::fx::tone::Tone;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const FORMAT: &str = "loopstudio-pack";
const PACK_JSON: &str = "pack.json";
const MAX_PROJECTS: usize = 200;
const MAX_FILES: usize = 20_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackFile {
    path: String,
    size: u64,
    sha256: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackProject {
    name: String,
    /// Folder name on the device it came from; the default folder name on import.
    folder: String,
    /// The project file inside the folder (normally `project.loopstudio`).
    project: String,
    files: Vec<PackFile>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackSetlist {
    name: String,
    /// Index into `projects` for every song, in order (a song may come twice).
    songs: Vec<usize>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pack {
    format: String,
    version: u8,
    created_at: u64,
    app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    setlist: Option<PackSetlist>,
    projects: Vec<PackProject>,
    /// Older apps ignore it; packs without it import as before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sound: Option<PackSound>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Progress for the interface: bytes done of all bytes, and the song being worked on.
struct Progress<'a> {
    app: Option<&'a tauri::AppHandle>,
    phase: &'static str,
    done: u64,
    total: u64,
    name: String,
    last: Instant,
}
impl Progress<'_> {
    fn add(&mut self, bytes: u64) {
        self.done += bytes;
        if self.last.elapsed() >= Duration::from_millis(150) {
            self.send();
        }
    }
    fn song(&mut self, name: &str) {
        self.name = name.to_owned();
        self.send();
    }
    fn send(&mut self) {
        self.last = Instant::now();
        if let Some(app) = self.app {
            let _ = app.emit(
                "project-exchange-progress",
                json!({"phase": self.phase, "done": self.done, "total": self.total, "name": self.name}),
            );
        }
    }
}

/// Copies `reader` to `writer`, hashing on the way.
fn copy_hashed(
    reader: &mut impl Read,
    writer: &mut impl Write,
    progress: &mut Progress,
) -> Result<(u64, String), String> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
        writer.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
        total += n as u64;
        progress.add(n as u64);
    }
    Ok((total, format!("{:x}", hasher.finalize())))
}

fn sha256_of(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).ok()?;
    Some(format!("{:x}", hasher.finalize()))
}

// ---------------------------------------------------------------------------------------------
// Sound: the effect presets the projects use, with their amp models and impulse responses.
// Presets belong to the app, not to a project; projects and loops name them by id.

/// Where a device keeps effect presets and the library of amp models and impulse responses.
pub(crate) struct SoundDirs {
    pub(crate) presets: PathBuf,
    pub(crate) library: PathBuf,
}

fn sound_dirs(app: &tauri::AppHandle) -> Option<SoundDirs> {
    use crate::native_audio::fx::commands::{library_dir, presets_dir};
    Some(SoundDirs {
        presets: presets_dir(app).ok()?,
        library: library_dir(app).ok()?,
    })
}

/// A library file in the pack, stored as `sound/<file>`.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackSoundFile {
    /// `<sha256>.nam` or `<sha256>.wav`, as the library names it.
    file: String,
    /// The name the library shows.
    name: String,
    kind: FileKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    category: Option<Category>,
    /// The tone the user chose for an amp model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tone: Option<Tone>,
    size: u64,
    sha256: String,
}
/// The presets the projects of a pack use; their files are named by file name only.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackSound {
    presets: Vec<Preset>,
    files: Vec<PackSoundFile>,
}

/// What an export takes along for the sound.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundSummary {
    presets: usize,
    files: usize,
    bytes: u64,
}

/// The library file name in `path` (`<sha256>.nam` or `<sha256>.wav`), if it is one.
pub(crate) fn library_file_name(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let (stem, extension) = name.rsplit_once('.')?;
    (stem.len() == 64
        && stem.bytes().all(|b| b.is_ascii_hexdigit())
        && matches!(extension, "nam" | "wav"))
    .then_some(name)
}

/// The preset as a pack carries it: library files by file name, not by this device's path.
pub(crate) fn portable(preset: &Preset) -> Preset {
    let mut preset = preset.clone();
    for link in &mut preset.chain.links {
        for path in link.files.values_mut() {
            if let Some(name) = library_file_name(path) {
                *path = name;
            }
        }
    }
    preset
}

/// Whether two presets sound the same: role, chain and scenes (name and MIDI place aside).
fn same_sound(a: &Preset, b: &Preset) -> bool {
    let (a, b) = (portable(a), portable(b));
    a.role == b.role && a.chain == b.chain && a.scenes == b.scenes
}

/// The id for a copy of `preset` beside a different preset of the same id. The same sound gives
/// the same id, so importing the pack again finds the copy instead of making another.
fn copy_id(preset: &Preset) -> String {
    let p = portable(preset);
    let key = serde_json::to_vec(&json!([p.role, p.chain, p.scenes])).unwrap_or_default();
    let hash = format!("{:x}", Sha256::digest(&key));
    let base: String = preset.id.chars().take(31).collect();
    format!("{}-{}", base.trim_end_matches('-'), &hash[..8])
}

/// The preset ids a project file names: for the whole song and for each loop.
fn preset_refs(project: &Value) -> Vec<String> {
    let session = &project["session"];
    let sounds = std::iter::once(&session["sound"]).chain(
        session["loops"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|l| &l["sound"]),
    );
    let mut ids: Vec<String> = Vec::new();
    for sound in sounds {
        for role in ["guitar", "vocals"] {
            if let Some(id) = sound[role].as_str() {
                if !ids.iter().any(|known| known == id) {
                    ids.push(id.to_owned());
                }
            }
        }
    }
    ids
}

/// The project file `bytes` with preset ids renamed as `renames` says; `None` if nothing changes.
fn renamed(bytes: &[u8], renames: &BTreeMap<String, String>) -> Option<Vec<u8>> {
    if renames.is_empty() {
        return None;
    }
    let mut project: Value = serde_json::from_slice(bytes).ok()?;
    let mut changed = false;
    let mut rename = |sound: Option<&mut Value>| {
        let Some(sound) = sound.and_then(Value::as_object_mut) else {
            return;
        };
        for role in ["guitar", "vocals"] {
            if let Some(Value::String(id)) = sound.get_mut(role) {
                if let Some(new) = renames.get(id.as_str()) {
                    *id = new.clone();
                    changed = true;
                }
            }
        }
    };
    let session = project.get_mut("session")?;
    rename(session.get_mut("sound"));
    if let Some(loops) = session.get_mut("loops").and_then(Value::as_array_mut) {
        for one in loops {
            rename(one.get_mut("sound"));
        }
    }
    if !changed {
        return None;
    }
    serde_json::to_vec_pretty(&project).ok()
}

/// Renames preset ids in the project file at `manifest` (see [`renamed`]).
fn rename_presets_in(manifest: &Path, renames: &BTreeMap<String, String>) -> Result<(), String> {
    let bytes = fs::read(manifest).map_err(|e| e.to_string())?;
    let Some(bytes) = renamed(&bytes, renames) else {
        return Ok(());
    };
    let folder = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?;
    let mut temp = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    temp.write_all(&bytes).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(manifest).map_err(|e| e.to_string())?;
    Ok(())
}

/// The sound the projects at `manifests` use, for an export.
struct SoundParts {
    presets: Vec<Preset>,
    /// Library files with their path on this device; the SHA-256 is filled in while writing.
    files: Vec<(PackSoundFile, PathBuf)>,
    warnings: Vec<String>,
}
impl SoundParts {
    fn summary(&self) -> SoundSummary {
        SoundSummary {
            presets: self.presets.len(),
            files: self.files.len(),
            bytes: self.files.iter().map(|(f, _)| f.size).sum(),
        }
    }
}

fn sound_parts(dirs: &SoundDirs, manifests: &[&Path]) -> SoundParts {
    let local = store::list_presets(&dirs.presets);
    let library = store::list_library(&dirs.library);
    let mut parts = SoundParts {
        presets: vec![],
        files: vec![],
        warnings: vec![],
    };
    for manifest in manifests {
        let Some(project) = fs::read(manifest)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            continue;
        };
        for id in preset_refs(&project) {
            if parts.presets.iter().any(|p| p.id == id) {
                continue;
            }
            // A preset deleted since: the project plays without it here too.
            let Some(preset) = local.iter().find(|p| p.id == id) else {
                continue;
            };
            let preset = portable(preset);
            for name in preset.chain.links.iter().flat_map(|l| l.files.values()) {
                if parts.files.iter().any(|(f, _)| &f.file == name) {
                    continue;
                }
                let item = library
                    .iter()
                    .find(|item| library_file_name(&item.file).as_deref() == Some(name.as_str()));
                match item {
                    Some(item) => {
                        let path = PathBuf::from(&item.file);
                        let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                        parts.files.push((
                            PackSoundFile {
                                file: name.clone(),
                                name: item.name.clone(),
                                kind: item.kind,
                                category: item.category,
                                tone: item.tone,
                                size,
                                sha256: String::new(),
                            },
                            path,
                        ));
                    }
                    None => parts.warnings.push(crate::trf!(
                        "Preset “{}”: an amp model or impulse response is missing on this device and is left out.",
                        "Preset „{}“: Ein Amp-Modell oder eine Impulsantwort fehlt auf diesem Gerät und wird ausgelassen.",
                        preset.name
                    )),
                }
            }
            parts.presets.push(preset);
        }
    }
    parts
}

/// What importing the sound of a pack does on this device.
struct SoundPlan {
    /// Presets to save: new ones, and copies beside a changed preset of the same id.
    save: Vec<Preset>,
    /// Preset ids of the pack that this device keeps under another id (the copies).
    renames: BTreeMap<String, String>,
    /// Library files not here yet.
    missing: Vec<PackSoundFile>,
    presets: usize,
    files: usize,
}

fn plan_sound(sound: &PackSound, dirs: &SoundDirs) -> SoundPlan {
    let local = store::list_presets(&dirs.presets);
    let here: HashSet<String> = store::list_library(&dirs.library)
        .iter()
        .filter_map(|item| library_file_name(&item.file))
        .collect();
    let mut taken: HashSet<u8> = local.iter().filter_map(|p| p.number).collect();
    // The preset with its files in this device's library.
    let placed = |preset: &Preset| {
        let mut preset = preset.clone();
        for link in &mut preset.chain.links {
            for path in link.files.values_mut() {
                if library_file_name(path).as_deref() == Some(path.as_str()) {
                    *path = dirs.library.join(&*path).display().to_string();
                }
            }
        }
        preset
    };
    let mut plan = SoundPlan {
        save: vec![],
        renames: BTreeMap::new(),
        missing: sound
            .files
            .iter()
            .filter(|f| !here.contains(&f.file))
            .cloned()
            .collect(),
        presets: sound.presets.len(),
        files: sound.files.len(),
    };
    for incoming in &sound.presets {
        match local.iter().find(|p| p.id == incoming.id) {
            Some(mine) if same_sound(mine, incoming) => {}
            // Their own preset of this id sounds different: it stays, the pack's comes beside it.
            Some(_) => {
                let id = copy_id(incoming);
                let there = local.iter().any(|p| p.id == id && same_sound(p, incoming));
                if !there {
                    let mut copy = placed(incoming);
                    copy.id = id.clone();
                    copy.number = None;
                    let name: String = incoming.name.trim().chars().take(85).collect();
                    copy.name = crate::trf!("{} (imported)", "{} (importiert)", name);
                    plan.save.push(copy);
                }
                plan.renames.insert(incoming.id.clone(), id);
            }
            None => {
                let mut new = placed(incoming);
                // The MIDI place only when it is free here.
                new.number = new.number.filter(|n| taken.insert(*n));
                plan.save.push(new);
            }
        }
    }
    plan
}

/// Puts the missing library files and the presets of `plan` on this device.
fn import_sound(
    archive: &mut ZipArchive<fs::File>,
    plan: &SoundPlan,
    dirs: &SoundDirs,
    progress: &mut Progress,
) -> Result<(), String> {
    if !plan.missing.is_empty() {
        let work = tempfile::tempdir().map_err(|e| e.to_string())?;
        for file in &plan.missing {
            let target = work.path().join(&file.file);
            let packed = PackFile {
                path: file.file.clone(),
                size: file.size,
                sha256: file.sha256.clone(),
            };
            unpack_file(
                archive,
                &format!("sound/{}", file.file),
                &packed,
                &target,
                progress,
            )?;
            let item = store::import(&dirs.library, &target, file.kind, Some(&file.name))?;
            if file.category.is_some() {
                store::sort(&dirs.library, &item.id, file.category, store::now())?;
            }
            if file.tone.is_some() {
                store::tell(&dirs.library, &item.id, file.tone, store::now())?;
            }
        }
    }
    for preset in &plan.save {
        store::save_preset(&dirs.presets, preset.clone())?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Export

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEstimate {
    bytes: u64,
    takes_bytes: u64,
    /// Projects that cannot be exported (folder missing or damaged), by path.
    missing: Vec<String>,
    warnings: Vec<String>,
    /// The sound the projects use, taken along on request (not in `bytes`).
    sound: SoundSummary,
}

/// Size of an export, for the question before it.
#[tauri::command]
pub async fn export_estimate(
    app: tauri::AppHandle,
    paths: Vec<String>,
    with_takes: bool,
) -> Result<ExportEstimate, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut estimate = ExportEstimate {
            bytes: 0,
            takes_bytes: 0,
            missing: vec![],
            warnings: vec![],
            sound: SoundSummary::default(),
        };
        let mut seen = HashSet::new();
        let mut manifests = Vec::new();
        for path in paths {
            if !seen.insert(path.clone()) {
                continue;
            }
            match crate::projects::export_parts(Path::new(&path), with_takes) {
                Ok(parts) => {
                    estimate.bytes += parts.files.iter().map(|f| f.2).sum::<u64>();
                    estimate.takes_bytes += parts.takes_bytes;
                    estimate.warnings.extend(parts.warnings);
                    manifests.push(parts.files[0].1.clone());
                }
                Err(_) => estimate.missing.push(path),
            }
        }
        if let Some(dirs) = sound_dirs(&app) {
            let manifests: Vec<&Path> = manifests.iter().map(PathBuf::as_path).collect();
            estimate.sound = sound_parts(&dirs, &manifests).summary();
        }
        Ok(estimate)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    bytes: u64,
    projects: usize,
    warnings: Vec<String>,
}

/// Writes projects (and a setlist over them) to one pack file. `songs` lists the project paths of
/// the setlist in order; without a setlist name `paths` are exported on their own.
/// iOS: where an export goes. The app's Documents are shared with the Files app ("On My
/// iPhone › LoopStudio"), so the file can be passed on from there (AirDrop, mail, a computer).
/// Answers a path in its export folder that is not taken yet.
#[tauri::command]
pub fn mobile_export_path(file_name: String) -> Result<String, String> {
    #[cfg(target_os = "ios")]
    {
        let home = std::env::var_os("HOME").ok_or("HOME")?;
        let folder = Path::new(&home)
            .join("Documents")
            .join(crate::tr!("Exports", "Exporte"));
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let name = Path::new(&file_name)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .filter(|name| !name.starts_with('.'))
            .unwrap_or_else(|| "LoopStudio.lspack".into());
        let path = Path::new(&name);
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let ending = path.extension().unwrap_or_default().to_string_lossy();
        let mut target = folder.join(&name);
        let mut number = 2;
        while target.exists() {
            target = folder.join(format!("{stem} {number}.{ending}"));
            number += 1;
        }
        Ok(target.to_string_lossy().into_owned())
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = file_name;
        Err("mobile_export_path: iOS only".into())
    }
}

#[tauri::command]
pub async fn export_pack(
    app: tauri::AppHandle,
    paths: Vec<String>,
    setlist_name: Option<String>,
    with_takes: bool,
    with_sound: bool,
    destination: String,
) -> Result<ExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sound = if with_sound { sound_dirs(&app) } else { None };
        #[cfg(target_os = "android")]
        if destination.starts_with("content://") {
            return export_to_content(
                &app,
                &paths,
                setlist_name.as_deref(),
                with_takes,
                &destination,
                sound.as_ref(),
            );
        }
        write_pack(
            Some(&app),
            &paths,
            setlist_name.as_deref(),
            with_takes,
            Path::new(&destination),
            sound.as_ref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Android: the system dialog answers a `content://` address (Downloads, a cloud drive …) that can
/// only be written from front to back. The pack is made in the cache first and then copied there.
#[cfg(target_os = "android")]
fn export_to_content(
    app: &tauri::AppHandle,
    paths: &[String],
    setlist_name: Option<&str>,
    with_takes: bool,
    destination: &str,
    sound: Option<&SoundDirs>,
) -> Result<ExportResult, String> {
    use tauri_plugin_fs::{FsExt, OpenOptions};
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("exports");
    // What an export left behind when the app was closed meanwhile.
    let _ = fs::remove_dir_all(&cache);
    fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let work = tempfile::tempdir_in(&cache).map_err(|e| e.to_string())?;
    let pack = work.path().join("export.lspack");
    let result = write_pack(Some(app), paths, setlist_name, with_takes, &pack, sound)?;
    let url = tauri::Url::parse(destination).map_err(|e| e.to_string())?;
    let mut options = OpenOptions::new();
    options.write(true).truncate(true);
    let mut target = app.fs().open(url, options).map_err(|e| e.to_string())?;
    hand_over(Some(app), &pack, &mut target)?;
    // Pipes to a cloud drive cannot be synced; the write errors above are what counts.
    let _ = target.sync_all();
    Ok(result)
}

/// Copies a finished pack to `target`, with its own progress.
#[cfg(any(target_os = "android", test))]
fn hand_over(
    app: Option<&tauri::AppHandle>,
    pack: &Path,
    target: &mut impl Write,
) -> Result<(), String> {
    let total = fs::metadata(pack).map_err(|e| e.to_string())?.len();
    let mut source = fs::File::open(pack).map_err(|e| e.to_string())?;
    let mut progress = Progress {
        app,
        phase: "export",
        done: 0,
        total,
        name: String::new(),
        last: Instant::now(),
    };
    progress.song(crate::tr!("Saving", "Speichern"));
    let (written, _) = copy_hashed(&mut source, target, &mut progress)?;
    target.flush().map_err(|e| e.to_string())?;
    if written != total {
        return Err(crate::tr!(
            "The export could not be saved completely.",
            "Der Export konnte nicht vollständig gespeichert werden."
        )
        .into());
    }
    progress.send();
    Ok(())
}

pub(crate) fn write_pack(
    app: Option<&tauri::AppHandle>,
    paths: &[String],
    setlist_name: Option<&str>,
    with_takes: bool,
    destination: &Path,
    sound: Option<&SoundDirs>,
) -> Result<ExportResult, String> {
    if paths.is_empty() || paths.len() > 1000 {
        return Err(crate::tr!("Nothing to export.", "Nichts zu exportieren.").into());
    }
    // One entry per project, even when a setlist plays a song twice.
    let mut order: Vec<String> = Vec::new();
    let mut index_of = Vec::new();
    let mut parts = Vec::new();
    let mut warnings = Vec::new();
    for path in paths {
        let key = path.replace('\\', "/").to_lowercase();
        if let Some(i) = order.iter().position(|k| k == &key) {
            index_of.push(Some(i));
            continue;
        }
        match crate::projects::export_parts(Path::new(path), with_takes) {
            Ok(p) => {
                warnings.extend(p.warnings.iter().cloned());
                order.push(key);
                index_of.push(Some(parts.len()));
                parts.push(p);
            }
            Err(e) => {
                warnings.push(crate::trf!(
                    "Left out: {} ({})",
                    "Ausgelassen: {} ({})",
                    path,
                    e
                ));
                index_of.push(None);
            }
        }
    }
    if parts.is_empty() {
        return Err(crate::tr!(
            "None of the projects could be read.",
            "Keines der Projekte konnte gelesen werden."
        )
        .into());
    }
    if parts.len() > MAX_PROJECTS {
        return Err(crate::tr!(
            "At most 200 projects per file.",
            "Höchstens 200 Projekte pro Datei."
        )
        .into());
    }
    let sound = sound.map(|dirs| {
        let manifests: Vec<&Path> = parts.iter().map(|p| p.files[0].1.as_path()).collect();
        sound_parts(dirs, &manifests)
    });
    if let Some(sound) = &sound {
        warnings.extend(sound.warnings.iter().cloned());
    }
    let parent = destination
        .parent()
        .ok_or(crate::tr!("Target folder missing", "Zielordner fehlt"))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let mut zip = ZipWriter::new(std::io::BufWriter::with_capacity(1 << 20, temp));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(true);
    let total = parts
        .iter()
        .flat_map(|p| p.files.iter().map(|f| f.2))
        .sum::<u64>()
        + sound.as_ref().map_or(0, |s| s.summary().bytes);
    let mut progress = Progress {
        app,
        phase: "export",
        done: 0,
        total,
        name: String::new(),
        last: Instant::now(),
    };
    let mut projects = Vec::new();
    for (index, part) in parts.iter().enumerate() {
        progress.song(&part.name);
        let mut files = Vec::new();
        for (relative, path, _) in &part.files {
            zip.start_file(format!("projects/{index}/{relative}"), options)
                .map_err(|e| e.to_string())?;
            let mut source =
                fs::File::open(path).map_err(|e| crate::trf!("{}: {}", "{}: {}", relative, e))?;
            let (size, sha256) = copy_hashed(&mut source, &mut zip, &mut progress)?;
            files.push(PackFile {
                path: relative.clone(),
                size,
                sha256,
            });
        }
        projects.push(PackProject {
            name: part.name.clone(),
            folder: part.folder.clone(),
            project: part.files[0].0.clone(),
            files,
        });
    }
    let setlist = setlist_name.map(|name| PackSetlist {
        name: name.chars().take(80).collect(),
        songs: index_of.iter().flatten().copied().collect(),
    });
    let mut pack_sound = None;
    if let Some(sound) = sound.filter(|s| !s.presets.is_empty()) {
        progress.song(crate::tr!("Sound", "Klang"));
        let mut files = Vec::new();
        for (mut file, path) in sound.files {
            zip.start_file(format!("sound/{}", file.file), options)
                .map_err(|e| e.to_string())?;
            let mut source =
                fs::File::open(&path).map_err(|e| crate::trf!("{}: {}", "{}: {}", file.name, e))?;
            let (size, sha256) = copy_hashed(&mut source, &mut zip, &mut progress)?;
            file.size = size;
            file.sha256 = sha256;
            files.push(file);
        }
        pack_sound = Some(PackSound {
            presets: sound.presets,
            files,
        });
    }
    let pack = Pack {
        format: FORMAT.into(),
        version: 1,
        created_at: now(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        setlist,
        projects,
        sound: pack_sound,
    };
    zip.start_file(PACK_JSON, options)
        .map_err(|e| e.to_string())?;
    zip.write_all(&serde_json::to_vec_pretty(&pack).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let temp = zip
        .finish()
        .map_err(|e| e.to_string())?
        .into_inner()
        .map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(destination).map_err(|e| e.to_string())?;
    progress.send();
    Ok(ExportResult {
        bytes: progress.done,
        projects: pack.projects.len(),
        warnings,
    })
}

// ---------------------------------------------------------------------------------------------
// Import

fn read_pack(path: &Path) -> Result<(ZipArchive<fs::File>, Pack), String> {
    let not_a_pack = || {
        crate::tr!(
            "This is not a LoopStudio export file.",
            "Das ist keine LoopStudio-Exportdatei."
        )
        .to_owned()
    };
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|_| not_a_pack())?;
    let pack: Pack = {
        let mut entry = archive.by_name(PACK_JSON).map_err(|_| not_a_pack())?;
        if entry.size() > 16 * 1024 * 1024 {
            return Err(not_a_pack());
        }
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        serde_json::from_slice(&bytes).map_err(|_| not_a_pack())?
    };
    if pack.format != FORMAT {
        return Err(not_a_pack());
    }
    if pack.version != 1 {
        return Err(crate::tr!(
            "This file comes from a newer LoopStudio. Please update the app.",
            "Diese Datei stammt aus einem neueren LoopStudio. Bitte die App aktualisieren."
        )
        .into());
    }
    let files: usize = pack.projects.iter().map(|p| p.files.len()).sum();
    if pack.projects.is_empty() || pack.projects.len() > MAX_PROJECTS || files > MAX_FILES {
        return Err(not_a_pack());
    }
    for project in &pack.projects {
        if !project.files.iter().any(|f| f.path == project.project)
            || !project.project.ends_with(".loopstudio")
            || project.project.contains('/')
        {
            return Err(not_a_pack());
        }
        for file in &project.files {
            if !relative_ok(&file.path) || file.sha256.len() != 64 {
                return Err(not_a_pack());
            }
        }
    }
    if let Some(setlist) = &pack.setlist {
        if setlist.songs.iter().any(|&i| i >= pack.projects.len()) || setlist.songs.len() > 1000 {
            return Err(not_a_pack());
        }
    }
    if let Some(sound) = &pack.sound {
        // Library files are named by their content; anything else could point outside.
        let file_ok = |f: &PackSoundFile| {
            let extension = match f.kind {
                FileKind::Model => "nam",
                FileKind::Ir => "wav",
            };
            f.sha256.len() == 64 && f.file == format!("{}.{extension}", f.sha256.to_lowercase())
        };
        if sound.presets.len() > 500
            || sound.files.len() > 1000
            || !sound.files.iter().all(file_ok)
            || !sound.presets.iter().all(|p| store::valid_id(&p.id))
        {
            return Err(not_a_pack());
        }
    }
    Ok((archive, pack))
}

/// A relative path as projects use them: '/' separated, no `..`, no drive, nothing hidden.
fn relative_ok(path: &str) -> bool {
    !path.is_empty()
        && path.len() < 400
        && !path.contains(['\\', ':'])
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != ".." && !part.starts_with('.'))
}

/// A folder name that works on Windows, made from the name in the pack.
fn safe_folder(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if "<>:\"/\\|?*".contains(c) { '-' } else { c })
        .take(70)
        .collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_owned();
    match crate::projects::folder_name(&cleaned) {
        Ok(name) => name.to_owned(),
        Err(_) => "Project".into(),
    }
}

/// A folder `name`, `name (2)`, … that does not exist yet below `parent`.
pub(crate) fn free_folder(parent: &Path, name: &str) -> PathBuf {
    let base = safe_folder(name);
    let mut n = 1;
    loop {
        let candidate = if n == 1 {
            base.clone()
        } else {
            format!("{base} ({n})")
        };
        let path = parent.join(&candidate);
        if !path.exists() {
            return path;
        }
        n += 1;
    }
}

/// Whether the project at `manifest` holds the same version as `project` of the pack: the same
/// song data and every file of the pack with the same content. Preset ids are compared as an
/// import would write them (`renames`).
fn same_version(
    archive: &mut ZipArchive<fs::File>,
    index: usize,
    project: &PackProject,
    manifest: &Path,
    renames: &BTreeMap<String, String>,
) -> bool {
    let Some(root) = manifest.parent() else {
        return false;
    };
    let mut theirs = Vec::new();
    let read = archive
        .by_name(&format!("projects/{index}/{}", project.project))
        .ok()
        .map(|mut entry| entry.read_to_end(&mut theirs).is_ok());
    let theirs = renamed(&theirs, renames).unwrap_or(theirs);
    if read != Some(true) || !crate::projects::same_content(manifest, &theirs) {
        return false;
    }
    let others: Vec<_> = project
        .files
        .iter()
        .filter(|f| f.path != project.project)
        .collect();
    // Sizes first: different versions nearly always differ there, and it costs nothing.
    if others.iter().any(|f| {
        fs::metadata(root.join(&f.path))
            .map(|m| m.len() != f.size)
            .unwrap_or(true)
    }) {
        return false;
    }
    others
        .iter()
        .all(|f| sha256_of(&root.join(&f.path)).as_deref() == Some(f.sha256.as_str()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewProject {
    name: String,
    bytes: u64,
    /// `new`, `same` (that version is already there) or `different` (a project of that name is).
    status: &'static str,
    /// The existing project file for `same` and `different`.
    existing: Option<String>,
}
/// The sound a pack brings and what of it is new on this device.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundPreview {
    presets: usize,
    presets_new: usize,
    files: usize,
    files_new: usize,
    /// Bytes of the files not here yet.
    bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackPreview {
    setlist: Option<PackSetlist>,
    projects: Vec<PreviewProject>,
    bytes: u64,
    sound: Option<SoundPreview>,
}

/// What a pack holds and what of it is already on this device.
#[tauri::command]
pub async fn inspect_pack(
    app: tauri::AppHandle,
    path: String,
    parent: String,
) -> Result<PackPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let known = crate::projects::existing_projects(&app).unwrap_or_default();
        let known: Vec<(String, PathBuf)> = known
            .into_iter()
            .map(|p| (p.name.clone(), PathBuf::from(&p.path)))
            .collect();
        let sound = sound_dirs(&app);
        preview(Path::new(&path), Path::new(&parent), &known, sound.as_ref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Candidates for "already there": projects of the list with the same name, and the folder the
/// import would use.
fn candidates(project: &PackProject, parent: &Path, known: &[(String, PathBuf)]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = known
        .iter()
        .filter(|(name, _)| name == &project.name)
        .map(|(_, path)| path.clone())
        .collect();
    let folder = parent
        .join(safe_folder(&project.folder))
        .join(&project.project);
    if folder.is_file() && !out.contains(&folder) {
        out.push(folder);
    }
    out
}

pub(crate) fn preview(
    path: &Path,
    parent: &Path,
    known: &[(String, PathBuf)],
    sound: Option<&SoundDirs>,
) -> Result<PackPreview, String> {
    let (mut archive, pack) = read_pack(path)?;
    let plan = match (&pack.sound, sound) {
        (Some(packed), Some(dirs)) => Some(plan_sound(packed, dirs)),
        _ => None,
    };
    let renames = plan.as_ref().map(|p| p.renames.clone()).unwrap_or_default();
    let mut projects = Vec::new();
    for (index, project) in pack.projects.iter().enumerate() {
        let candidates = candidates(project, parent, known);
        let same = candidates
            .iter()
            .find(|c| same_version(&mut archive, index, project, c, &renames));
        let (status, existing) = match (same, candidates.first()) {
            (Some(path), _) => ("same", Some(path)),
            (None, Some(path)) => ("different", Some(path)),
            (None, None) => ("new", None),
        };
        projects.push(PreviewProject {
            name: project.name.clone(),
            bytes: project.files.iter().map(|f| f.size).sum(),
            status,
            existing: existing.map(|p| p.to_string_lossy().into_owned()),
        });
    }
    Ok(PackPreview {
        bytes: projects.iter().map(|p| p.bytes).sum(),
        setlist: pack.setlist,
        projects,
        sound: plan.map(|plan| SoundPreview {
            presets: plan.presets,
            presets_new: plan.save.len(),
            files: plan.files,
            files_new: plan.missing.len(),
            bytes: plan.missing.iter().map(|f| f.size).sum(),
        }),
    })
}

/// What to do with one project of the pack.
#[derive(Clone, Copy, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    /// Into a new folder (with " (2)" … when the name is taken).
    Copy,
    /// Over the existing project: its files are replaced, its takes stay.
    Replace,
    /// Keep the existing project as it is and use it (also for `same`).
    Keep,
    /// Leave this project out.
    Skip,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportChoice {
    choice: Choice,
    /// The existing project file for `Replace` and `Keep`.
    existing: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// The project file of each project of the pack on this device, `None` if skipped.
    projects: Vec<Option<String>>,
    setlist: Option<PackSetlist>,
}

/// Unpacks the projects into `parent` as chosen and adds them to the project list.
#[tauri::command]
pub async fn import_pack(
    app: tauri::AppHandle,
    path: String,
    parent: String,
    choices: Vec<ImportChoice>,
) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::projects::ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let sound = sound_dirs(&app);
        let result = unpack(
            Some(&app),
            Path::new(&path),
            Path::new(&parent),
            &choices,
            sound.as_ref(),
        )?;
        for manifest in result.projects.iter().flatten() {
            if let Ok((path, project)) = crate::projects::project_at(Path::new(manifest)) {
                let _ = crate::projects::remember(&app, &path, &project);
            }
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn unpack(
    app: Option<&tauri::AppHandle>,
    path: &Path,
    parent: &Path,
    choices: &[ImportChoice],
    sound: Option<&SoundDirs>,
) -> Result<ImportResult, String> {
    let (mut archive, pack) = read_pack(path)?;
    if choices.len() != pack.projects.len() {
        return Err(crate::tr!("Invalid import choice", "Ungültige Importauswahl").into());
    }
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let parent = fs::canonicalize(parent).map_err(|e| e.to_string())?;
    // The sound comes along with the projects that are written; kept ones use what is here.
    let writes = |c: &ImportChoice| matches!(c.choice, Choice::Copy | Choice::Replace);
    let plan = match (&pack.sound, sound) {
        (Some(packed), Some(dirs)) if choices.iter().any(writes) => {
            Some((plan_sound(packed, dirs), dirs))
        }
        _ => None,
    };
    let total = pack
        .projects
        .iter()
        .zip(choices)
        .filter(|(_, c)| writes(c))
        .flat_map(|(p, _)| p.files.iter().map(|f| f.size))
        .sum::<u64>()
        + plan
            .as_ref()
            .map_or(0, |(p, _)| p.missing.iter().map(|f| f.size).sum());
    let mut progress = Progress {
        app,
        phase: "import",
        done: 0,
        total,
        name: String::new(),
        last: Instant::now(),
    };
    // Sound first: a project that names a preset finds it once it opens.
    if let Some((plan, dirs)) = &plan {
        progress.song(crate::tr!("Sound", "Klang"));
        import_sound(&mut archive, plan, dirs, &mut progress)?;
    }
    let renames = plan.map(|(p, _)| p.renames).unwrap_or_default();
    let mut out = Vec::new();
    for (index, (project, choice)) in pack.projects.iter().zip(choices).enumerate() {
        let existing = || -> Result<PathBuf, String> {
            let manifest = choice.existing.as_deref().ok_or(crate::tr!(
                "Existing project missing",
                "Vorhandenes Projekt fehlt"
            ))?;
            let (manifest, _) = crate::projects::project_at(Path::new(manifest))?;
            Ok(manifest)
        };
        let result = match choice.choice {
            Choice::Skip => None,
            Choice::Keep => Some(existing()?),
            Choice::Copy => {
                progress.song(&project.name);
                Some(unpack_new(
                    &mut archive,
                    index,
                    project,
                    &parent,
                    &renames,
                    &mut progress,
                )?)
            }
            Choice::Replace => {
                progress.song(&project.name);
                let manifest = existing()?;
                let root = manifest
                    .parent()
                    .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
                    .to_path_buf();
                unpack_over(&mut archive, index, project, &root, &renames, &mut progress)?;
                Some(root.join(&project.project))
            }
        };
        out.push(result.map(|p| p.to_string_lossy().into_owned()));
    }
    progress.send();
    Ok(ImportResult {
        projects: out,
        setlist: pack.setlist,
    })
}

/// Unpacks the archive entry `name` to `target` through a temporary file next to it, checking
/// size and SHA-256 against `file`.
fn unpack_file(
    archive: &mut ZipArchive<fs::File>,
    name: &str,
    file: &PackFile,
    target: &Path,
    progress: &mut Progress,
) -> Result<(), String> {
    let damaged = || {
        crate::trf!(
            "The export file is damaged ({}).",
            "Die Exportdatei ist beschädigt ({}).",
            file.path
        )
    };
    let mut entry = archive.by_name(name).map_err(|_| damaged())?;
    let folder = target
        .parent()
        .ok_or(crate::tr!("Target folder missing", "Zielordner fehlt"))?;
    let mut temp = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    let (size, sha256) = {
        let mut writer = std::io::BufWriter::with_capacity(1 << 20, temp.as_file_mut());
        let result = copy_hashed(&mut entry, &mut writer, progress)?;
        writer.flush().map_err(|e| e.to_string())?;
        result
    };
    if size != file.size || sha256 != file.sha256 {
        return Err(damaged());
    }
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}

/// A new project folder: unpacked into a hidden folder first and renamed when complete, so a
/// failed import leaves no half project behind.
fn unpack_new(
    archive: &mut ZipArchive<fs::File>,
    index: usize,
    project: &PackProject,
    parent: &Path,
    renames: &BTreeMap<String, String>,
    progress: &mut Progress,
) -> Result<PathBuf, String> {
    let work = tempfile::Builder::new()
        .prefix(".import-")
        .tempdir_in(parent)
        .map_err(|e| e.to_string())?;
    let root = fs::canonicalize(work.path()).map_err(|e| e.to_string())?;
    for file in &project.files {
        let target = crate::projects::destination(&root, &file.path)?;
        let name = format!("projects/{index}/{}", file.path);
        unpack_file(archive, &name, file, &target, progress)?;
    }
    rename_presets_in(&root.join(&project.project), renames)?;
    crate::projects::project_at(&root.join(&project.project))?;
    let target = free_folder(parent, &project.folder);
    let work = work.keep();
    fs::rename(&work, &target).map_err(|e| {
        let _ = fs::remove_dir_all(&work);
        e.to_string()
    })?;
    Ok(target.join(&project.project))
}

/// Over an existing project: every file of the pack replaces its copy, the project file last so
/// the project stays openable until then. Other files (takes, the user's own) stay.
fn unpack_over(
    archive: &mut ZipArchive<fs::File>,
    index: usize,
    project: &PackProject,
    root: &Path,
    renames: &BTreeMap<String, String>,
    progress: &mut Progress,
) -> Result<(), String> {
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let mut files: Vec<&PackFile> = project.files.iter().collect();
    files.sort_by_key(|f| f.path == project.project);
    for file in files {
        let target = crate::projects::destination(&root, &file.path)?;
        // Content-addressed files that are already there need not be written again.
        if file.path != project.project
            && fs::metadata(&target).is_ok_and(|m| m.len() == file.size)
            && sha256_of(&target).as_deref() == Some(file.sha256.as_str())
        {
            progress.add(file.size);
            continue;
        }
        let name = format!("projects/{index}/{}", file.path);
        unpack_file(archive, &name, file, &target, progress)?;
    }
    rename_presets_in(&root.join(&project.project), renames)?;
    crate::projects::project_at(&root.join(&project.project))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths_stay_inside_the_project() {
        assert!(relative_ok("materials/abc.json"));
        assert!(relative_ok("media/Song.mp4"));
        for bad in [
            "", "../x", "a/../b", "/abs", "C:/x", "a\\b", ".hidden", "a//b", "a/./b",
        ] {
            assert!(!relative_ok(bad), "{bad}");
        }
    }

    #[test]
    fn folder_names_are_made_safe_and_free() {
        assert_eq!(safe_folder("AC/DC: Highway?"), "AC-DC- Highway-");
        assert_eq!(safe_folder("CON"), "Project");
        assert_eq!(safe_folder("Song. "), "Song");
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Song")).unwrap();
        fs::create_dir(dir.path().join("Song (2)")).unwrap();
        assert_eq!(free_folder(dir.path(), "Song"), dir.path().join("Song (3)"));
    }

    #[test]
    fn other_zip_files_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.lspack");
        let mut zip = ZipWriter::new(fs::File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("readme.txt", options).unwrap();
        zip.write_all(b"hi").unwrap();
        zip.finish().unwrap();
        assert!(read_pack(&path).is_err());
        fs::write(&path, b"not a zip").unwrap();
        assert!(read_pack(&path).is_err());
    }

    fn project(parent: &Path, folder: &str, name: &str) -> PathBuf {
        let root = parent.join(folder);
        fs::create_dir_all(root.join("media")).unwrap();
        fs::create_dir_all(root.join("assets/takes")).unwrap();
        fs::create_dir_all(root.join("assets/notation")).unwrap();
        fs::write(root.join("media/song.mp3"), b"recording").unwrap();
        fs::write(root.join("assets/takes/1.flac"), b"take").unwrap();
        fs::write(root.join("assets/notation/a.gp5"), b"notes").unwrap();
        fs::write(root.join("my-notes.txt"), b"private").unwrap();
        fs::write(root.join(".band-index.json"), b"{}").unwrap();
        let manifest = root.join("project.loopstudio");
        fs::write(
            &manifest,
            serde_json::to_vec(&json!({
                "format": "loopstudio-project", "version": 1, "name": name,
                "media": {"file": "media/song.mp3", "name": "song.mp3", "kind": "audio"},
                "session": {"key": "C:/x/song.mp3", "loops": [], "speed": 1.0, "offset": 0.0},
                "workspace": {"materialId": null, "selectedLoopId": null, "a": null, "b": null,
                    "looping": false, "view": "notation", "volume": 0.7},
                "updatedAt": 1
            }))
            .unwrap(),
        )
        .unwrap();
        manifest
    }

    fn choices(preview: &PackPreview, choice: Choice) -> Vec<ImportChoice> {
        preview
            .projects
            .iter()
            .map(|p| ImportChoice {
                choice: if p.status == "same" {
                    Choice::Keep
                } else {
                    choice
                },
                existing: p.existing.clone(),
            })
            .collect()
    }

    #[test]
    fn setlist_round_trip_reuses_same_versions_and_copies_changed_ones() {
        let mine = tempfile::tempdir().unwrap();
        let theirs = tempfile::tempdir().unwrap();
        let a = project(mine.path(), "Song A", "Song A");
        let b = project(mine.path(), "Song B", "Song B");
        let pack = mine.path().join("Probe.lspack");
        let paths: Vec<String> = [&a, &b, &a]
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let result = write_pack(None, &paths, Some("Probe"), false, &pack, None).unwrap();
        assert_eq!(result.projects, 2);

        let target = theirs.path().join("Projekte");
        let first = preview(&pack, &target, &[], None).unwrap();
        assert_eq!(first.setlist.as_ref().unwrap().songs, vec![0, 1, 0]);
        assert!(first.projects.iter().all(|p| p.status == "new"));
        let imported = unpack(None, &pack, &target, &choices(&first, Choice::Copy), None).unwrap();
        let song_a = PathBuf::from(imported.projects[0].clone().unwrap());
        let root = song_a.parent().unwrap();
        assert_eq!(fs::read(root.join("media/song.mp3")).unwrap(), b"recording");
        assert_eq!(
            fs::read(root.join("assets/notation/a.gp5")).unwrap(),
            b"notes"
        );
        // Takes only on request; the user's own and hidden files never.
        assert!(!root.join("assets/takes/1.flac").exists());
        assert!(!root.join("my-notes.txt").exists());
        assert!(!root.join(".band-index.json").exists());
        assert!(fs::read_dir(&target).unwrap().all(|e| !e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with('.')));

        // The same file again: everything is already there.
        let again = preview(&pack, &target, &[], None).unwrap();
        assert!(again.projects.iter().all(|p| p.status == "same"));
        let kept = unpack(None, &pack, &target, &choices(&again, Choice::Copy), None).unwrap();
        assert_eq!(kept.projects, imported.projects);

        // A changed song: offered as different, imported as a copy beside it or over it.
        fs::write(
            mine.path().join("Song B/media/song.mp3"),
            b"new take of the song",
        )
        .unwrap();
        write_pack(None, &paths, Some("Probe"), false, &pack, None).unwrap();
        // Handed over as on Android, byte for byte.
        let mut handed = Vec::new();
        hand_over(None, &pack, &mut handed).unwrap();
        assert_eq!(handed, fs::read(&pack).unwrap());
        let changed = preview(&pack, &target, &[], None).unwrap();
        assert_eq!(changed.projects[0].status, "same");
        assert_eq!(changed.projects[1].status, "different");
        let copied = unpack(None, &pack, &target, &choices(&changed, Choice::Copy), None).unwrap();
        assert!(copied.projects[1].as_ref().unwrap().contains("Song B (2)"));
        let song_b = PathBuf::from(imported.projects[1].clone().unwrap());
        let root_b = song_b.parent().unwrap();
        fs::create_dir_all(root_b.join("assets/takes")).unwrap();
        fs::write(root_b.join("assets/takes/1.flac"), b"their take").unwrap();
        let replaced = unpack(
            None,
            &pack,
            &target,
            &choices(&changed, Choice::Replace),
            None,
        )
        .unwrap();
        assert_eq!(replaced.projects[1], imported.projects[1]);
        assert_eq!(
            fs::read(root_b.join("media/song.mp3")).unwrap(),
            b"new take of the song"
        );
        assert!(root_b.join("assets/takes/1.flac").exists());
    }

    #[test]
    fn a_damaged_file_leaves_no_half_project() {
        let mine = tempfile::tempdir().unwrap();
        let theirs = tempfile::tempdir().unwrap();
        let a = project(mine.path(), "Song A", "Song A");
        let pack = mine.path().join("a.lspack");
        write_pack(
            None,
            &[a.to_string_lossy().into_owned()],
            None,
            false,
            &pack,
            None,
        )
        .unwrap();
        // Flip one byte of the recording inside the archive (stored, so it is there as it is).
        let mut bytes = fs::read(&pack).unwrap();
        let at = bytes.windows(9).position(|w| w == b"recording").unwrap();
        bytes[at] = b'R';
        fs::write(&pack, bytes).unwrap();
        let first = preview(&pack, theirs.path(), &[], None).unwrap();
        assert!(unpack(
            None,
            &pack,
            theirs.path(),
            &choices(&first, Choice::Copy),
            None
        )
        .is_err());
        assert_eq!(fs::read_dir(theirs.path()).unwrap().count(), 0);
    }

    #[test]
    fn the_sound_travels_with_the_project() {
        use crate::native_audio::fx::chain::{ChainSpec, LinkSpec};
        use crate::native_audio::fx::store::Role;
        let mine = tempfile::tempdir().unwrap();
        let theirs = tempfile::tempdir().unwrap();
        let dirs = |root: &Path| SoundDirs {
            presets: root.join("fx-presets"),
            library: root.join("fx-library"),
        };
        let (my_sound, their_sound) = (dirs(mine.path()), dirs(theirs.path()));
        // An impulse response in my library and a preset on MIDI place 5 that uses it.
        let source = mine.path().join("Cab.wav");
        fs::write(
            &source,
            crate::native_audio::fx::wav::tests::wav(&[1.0, 0.5, 0.25, 0.0], 1, 48_000, false),
        )
        .unwrap();
        let ir = store::import(&my_sound.library, &source, FileKind::Ir, Some("Cab")).unwrap();
        let lead = store::save_preset(
            &my_sound.presets,
            Preset {
                id: "lead-1".into(),
                name: "Lead".into(),
                role: Role::Guitar,
                chain: ChainSpec {
                    links: vec![LinkSpec {
                        kind: "cabinet".into(),
                        files: [("ir".to_string(), ir.file.clone())].into(),
                        ..Default::default()
                    }],
                    level_db: 0.0,
                },
                number: Some(5),
                scenes: None,
            },
        )
        .unwrap();
        let manifest = project(mine.path(), "Song A", "Song A");
        let mut song: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
        song["session"]["sound"] = json!({ "guitar": "lead-1" });
        fs::write(&manifest, serde_json::to_vec(&song).unwrap()).unwrap();
        let pack = mine.path().join("a.lspack");
        let paths = [manifest.to_string_lossy().into_owned()];
        write_pack(None, &paths, None, false, &pack, Some(&my_sound)).unwrap();

        // A new device: preset and file arrive, the preset points into its library.
        let target = theirs.path().join("Projekte");
        let first = preview(&pack, &target, &[], Some(&their_sound)).unwrap();
        let sound = first.sound.as_ref().unwrap();
        assert_eq!(
            (
                sound.presets,
                sound.presets_new,
                sound.files,
                sound.files_new
            ),
            (1, 1, 1, 1)
        );
        let imported = unpack(
            None,
            &pack,
            &target,
            &choices(&first, Choice::Copy),
            Some(&their_sound),
        )
        .unwrap();
        let presets = store::list_presets(&their_sound.presets);
        assert_eq!(presets.len(), 1);
        assert_eq!(
            (presets[0].id.as_str(), presets[0].number),
            ("lead-1", Some(5))
        );
        let file = PathBuf::from(&presets[0].chain.links[0].files["ir"]);
        assert_eq!(file.parent(), Some(their_sound.library.as_path()));
        assert!(file.is_file());
        assert!(same_sound(&presets[0], &lead));

        // Again: everything is there.
        let again = preview(&pack, &target, &[], Some(&their_sound)).unwrap();
        let sound = again.sound.as_ref().unwrap();
        assert_eq!((sound.presets_new, sound.files_new), (0, 0));
        assert!(again.projects.iter().all(|p| p.status == "same"));

        // Their preset of that id changed: it stays, the pack's comes beside it as a copy without
        // a MIDI place, and the imported song uses the copy.
        let mut theirs_changed = presets[0].clone();
        theirs_changed.chain.level_db = -6.0;
        store::save_preset(&their_sound.presets, theirs_changed.clone()).unwrap();
        let changed = preview(&pack, &target, &[], Some(&their_sound)).unwrap();
        assert_eq!(changed.sound.as_ref().unwrap().presets_new, 1);
        assert_eq!(changed.projects[0].status, "different");
        let copied = unpack(
            None,
            &pack,
            &target,
            &choices(&changed, Choice::Copy),
            Some(&their_sound),
        )
        .unwrap();
        let presets = store::list_presets(&their_sound.presets);
        assert_eq!(presets.len(), 2);
        assert!(presets.contains(&theirs_changed));
        let copy = presets.iter().find(|p| p.id != "lead-1").unwrap();
        assert!(copy.name.starts_with("Lead ("), "{}", copy.name);
        assert_eq!(copy.number, None);
        assert!(same_sound(copy, &lead));
        let copied_song = copied.projects[0].clone().unwrap();
        let song: Value = serde_json::from_slice(&fs::read(&copied_song).unwrap()).unwrap();
        assert_eq!(song["session"]["sound"]["guitar"], copy.id.as_str());

        // Once more: the copy is found, nothing new; the copied song is the same version.
        let known = [
            (
                "Song A".to_string(),
                PathBuf::from(imported.projects[0].clone().unwrap()),
            ),
            ("Song A".to_string(), PathBuf::from(copied_song)),
        ];
        let third = preview(&pack, &target, &known, Some(&their_sound)).unwrap();
        assert_eq!(third.sound.as_ref().unwrap().presets_new, 0);
        assert_eq!(third.projects[0].status, "same");

        // Without the sound the pack carries none.
        write_pack(None, &paths, None, false, &pack, None).unwrap();
        assert!(preview(&pack, &target, &[], Some(&their_sound))
            .unwrap()
            .sound
            .is_none());
    }

    #[test]
    fn library_file_names_are_recognised() {
        let sha = "ab".repeat(32);
        assert_eq!(
            library_file_name(&format!(r"C:\x\fx-library\{sha}.NAM")),
            Some(format!("{sha}.nam"))
        );
        assert_eq!(
            library_file_name(&format!("/a/{sha}.wav")),
            Some(format!("{sha}.wav"))
        );
        for bad in [
            "",
            "x.nam",
            &format!("{sha}.json"),
            &format!("../{}.nam", &sha[1..]),
        ] {
            assert_eq!(library_file_name(bad), None, "{bad}");
        }
    }
}
