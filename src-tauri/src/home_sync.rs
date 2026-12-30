//! Stage 3 of the PC home service: the PC as a private cloud for the user's own projects.
//!
//! The PC holds the authoritative copy of every project; tablets and phones keep copies and sync
//! them with `home_sync` (at start and from the project list). A project is the set of files an
//! export takes (`projects::export_parts`), each with its SHA-256; its revision (`rev`) is a hash
//! over the song data (name, recording, session without practice speed) and those files. Projects
//! carry their sync ID in a hidden file in their folder (`SIDECAR`), on the PC and on the devices.
//!
//! The device remembers per project the state of the last sync (`home-sync.json`): what changed
//! on one side only is copied over; what changed on both sides is merged loop by loop. Where both
//! sides changed the same thing the PC's version wins and the device keeps its own version as a
//! copy "Song (Tablet)". Deleting on one side deletes on the other (the PC puts it into the
//! recycle bin). Files go up through the blob store of stage 2 (`/api/blobs/…`).
//!
//! PC: `GET /api/sync`, `GET /api/sync/<id>/file?path=…`, `POST /api/sync/<id>`,
//! `DELETE /api/sync/<id>?rev=…` (only paired devices, see `web_access.rs`).

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};

mod setlists;
mod sound;

/// The hidden file in a project folder that holds its sync ID.
pub(crate) const SIDECAR: &str = ".loopstudio-sync-id";
const STATE: &str = "home-sync.json";
const REGISTRY: &str = "home-sync-pc.json";
const HASHES: &str = "home-sync-hashes.json";
/// IDs of deleted projects, so other devices delete their copies too.
const DELETED: &str = "home-sync-deleted.json";
const MAX_DELETED: usize = 1000;
const CHUNK: u64 = 4 * 1024 * 1024;
const MAX_FILES: usize = 5000;
const LOG_LENGTH: usize = 30;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// ---------------------------------------------------------------------------------------------
// Shared: describing a project

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

/// A project as the sync sees it.
struct Described {
    root: PathBuf,
    /// The project file, relative to `root`.
    manifest: String,
    value: Value,
    files: Vec<SyncFile>,
    rev: String,
}

impl Described {
    fn manifest_path(&self) -> PathBuf {
        self.root.join(&self.manifest)
    }
    fn name(&self) -> String {
        self.value["name"].as_str().unwrap_or("").to_owned()
    }
    fn size(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
    fn file_map(&self) -> BTreeMap<String, String> {
        self.files
            .iter()
            .filter(|f| f.path != self.manifest)
            .map(|f| (f.path.clone(), f.sha256.clone()))
            .collect()
    }
}

/// JSON with sorted keys, so equal content always gives the same text.
fn canonical(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<&String, Value> =
                map.iter().map(|(k, v)| (k, canonical(v))).collect();
            let mut out = Map::new();
            for (k, v) in sorted {
                out.insert(k.clone(), v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
        other => other.clone(),
    }
}

/// What of a project file is synced: name, recording and session without the practice speed.
fn song_of(project: &Value) -> Value {
    let mut session = project["session"].clone();
    if let Some(session) = session.as_object_mut() {
        session.remove("speed");
    }
    json!({ "name": project["name"], "media": project["media"], "session": session })
}

fn rev_of(song: &Value, files: &BTreeMap<String, String>) -> String {
    let text = serde_json::to_vec(&json!([canonical(song), files])).unwrap_or_default();
    format!("{:x}", Sha256::digest(text))
}

/// Hashes of files by path, size and modification time, so unchanged files are read only once.
type Hashes = HashMap<String, (u64, u128, String)>;
static HASH_CACHE: Mutex<Option<(PathBuf, Hashes)>> = Mutex::new(None);

fn modified(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn hash_of(app: &tauri::AppHandle, path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    let key = path.to_string_lossy().into_owned();
    let stamp = (meta.len(), modified(&meta));
    {
        let mut cache = HASH_CACHE.lock().map_err(|e| e.to_string())?;
        if cache.is_none() {
            let file = app
                .path()
                .app_cache_dir()
                .map_err(|e| e.to_string())?
                .join(HASHES);
            let map = fs::read(&file)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            *cache = Some((file, map));
        }
        if let Some((_, map)) = cache.as_ref() {
            if let Some((size, time, sha)) = map.get(&key) {
                if (*size, *time) == stamp {
                    return Ok(sha.clone());
                }
            }
        }
    }
    let sha = crate::home_jobs::sha256_file(path)?;
    if let Ok(mut cache) = HASH_CACHE.lock() {
        if let Some((_, map)) = cache.as_mut() {
            map.insert(key, (stamp.0, stamp.1, sha.clone()));
        }
    }
    Ok(sha)
}

/// Writes the hash cache, without entries for files that are gone.
fn save_hashes() {
    if let Ok(mut cache) = HASH_CACHE.lock() {
        if let Some((file, map)) = cache.as_mut() {
            map.retain(|path, _| Path::new(path).is_file());
            if let (Some(parent), Ok(data)) = (file.parent(), serde_json::to_vec(map)) {
                let _ = fs::create_dir_all(parent);
                let _ = fs::write(file, data);
            }
        }
    }
}

fn describe(app: &tauri::AppHandle, manifest: &Path, takes: bool) -> Result<Described, String> {
    let parts = crate::projects::export_parts(manifest, takes)?;
    let manifest_name =
        parts.files.first().map(|f| f.0.clone()).ok_or_else(|| {
            crate::tr!("Invalid project file", "Ungültige Projektdatei").to_owned()
        })?;
    let mut files = Vec::with_capacity(parts.files.len());
    for (path, file, size) in &parts.files {
        files.push(SyncFile {
            path: path.clone(),
            sha256: hash_of(app, file)?,
            size: *size,
        });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let value: Value = serde_json::from_slice(
        &fs::read(parts.root.join(&manifest_name)).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let mut described = Described {
        root: parts.root,
        manifest: manifest_name,
        value,
        files,
        rev: String::new(),
    };
    described.rev = rev_of(&song_of(&described.value), &described.file_map());
    Ok(described)
}

pub(crate) fn read_id(root: &Path) -> Option<String> {
    let text = fs::read_to_string(root.join(SIDECAR)).ok()?;
    let id = text.trim();
    id_ok(id).then(|| id.to_owned())
}

fn id_ok(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn new_id() -> String {
    crate::web_access::new_token()[..32].to_owned()
}

fn write_id(root: &Path, id: &str) -> Result<(), String> {
    fs::write(root.join(SIDECAR), id).map_err(|e| e.to_string())
}

/// Project files of the list that are not copies of a band session's master.
fn listed_projects(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let band_cache = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| fs::canonicalize(d.join("band-cache")).ok());
    crate::projects::existing_projects(app)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| fs::canonicalize(&p.path).ok())
        .filter(|p| !band_cache.as_ref().is_some_and(|c| p.starts_with(c)))
        .collect()
}

/// Where the projects of this device are, by sync ID: those of the project list and, on the PC,
/// those that were taken off the list after a sync.
pub(crate) fn projects_by_id(app: &tauri::AppHandle) -> HashMap<String, String> {
    let mut out: HashMap<String, String> = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| fs::read(d.join(REGISTRY)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let band_cache = app.path().app_data_dir().map(|d| d.join("band-cache"));
    for project in crate::projects::existing_projects(app).unwrap_or_default() {
        let path = Path::new(&project.path);
        if band_cache.as_ref().is_ok_and(|c| path.starts_with(c)) {
            continue;
        }
        if let Some(id) = path.parent().and_then(read_id) {
            // As the project list spells the path, so the interface finds the project.
            out.insert(id, project.path);
        }
    }
    out
}

/// Writes `data` to `target` through a temporary file next to it.
fn write_atomic(target: &Path, data: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| crate::tr!("Project folder missing", "Projektordner fehlt").to_owned())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    temp.write_all(data).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}

/// Copies (or moves, with `take`) `source` to `target` through a temporary file next to it.
fn place(source: &Path, target: &Path, take: bool) -> Result<(), String> {
    let temp = target.with_file_name(format!(
        ".{}.sync-tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
    ));
    if !(take && fs::rename(source, &temp).is_ok()) {
        fs::copy(source, &temp).map_err(|e| e.to_string())?;
    }
    fs::rename(&temp, target).map_err(|e| {
        let _ = fs::remove_file(&temp);
        e.to_string()
    })
}

/// Removes files of the old version that the new one no longer has; then empty folders.
fn remove_dropped(root: &Path, old: &[SyncFile], new: &[SyncFile]) {
    let keep: HashSet<&str> = new.iter().map(|f| f.path.as_str()).collect();
    for file in old.iter().filter(|f| !keep.contains(f.path.as_str())) {
        if let Ok(path) = crate::projects::inside(root, &file.path) {
            let _ = fs::remove_file(&path);
            let mut dir = path.parent().map(Path::to_path_buf);
            while let Some(d) = dir {
                if d == root || fs::remove_dir(&d).is_err() {
                    break;
                }
                dir = d.parent().map(Path::to_path_buf);
            }
        }
    }
}

fn deleted_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(DELETED))
}

fn deleted_ids(app: &tauri::AppHandle) -> Vec<String> {
    deleted_file(app)
        .and_then(|f| fs::read(f).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_deleted(app: &tauri::AppHandle, ids: &[String]) {
    if let (Some(file), Ok(data)) = (deleted_file(app), serde_json::to_vec(ids)) {
        let _ = fs::write(file, data);
    }
}

/// Notes the ID of a project that is being deleted (see `projects::delete_project_files`).
pub(crate) fn note_deleted(app: &tauri::AppHandle, root: &Path) {
    if let Some(id) = read_id(root) {
        let mut ids = deleted_ids(app);
        ids.retain(|i| i != &id);
        ids.push(id);
        let excess = ids.len().saturating_sub(MAX_DELETED);
        ids.drain(..excess);
        save_deleted(app, &ids);
    }
}

fn remember(app: &tauri::AppHandle, manifest: &Path) -> Result<(), String> {
    let bytes = fs::read(manifest).map_err(|e| e.to_string())?;
    let project = crate::projects::parse_project(&bytes)?;
    let state = app.state::<crate::projects::ProjectsState>();
    let _guard = state.0.lock().map_err(|e| e.to_string())?;
    crate::projects::remember(app, manifest, &project)
}

// ---------------------------------------------------------------------------------------------
// PC side

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncLogEntry {
    at: u64,
    device: String,
    name: String,
    /// "created", "changed" or "deleted".
    what: &'static str,
}

/// The PC's part: answers the devices' sync requests.
pub(crate) struct PcSync {
    app: tauri::AppHandle,
    lock: Mutex<()>,
    /// Whether devices may sync projects (a switch in the PC's settings).
    pub allow: AtomicBool,
    log: Mutex<Vec<SyncLogEntry>>,
}

/// A refused sync request: HTTP status and message.
pub(crate) type Refusal = (&'static str, String);

fn conflict(message: String) -> Refusal {
    ("409 Conflict", message)
}

impl PcSync {
    pub(crate) fn new(app: tauri::AppHandle, allow: bool) -> PcSync {
        PcSync {
            app,
            lock: Mutex::new(()),
            allow: AtomicBool::new(allow),
            log: Mutex::new(Vec::new()),
        }
    }

    pub(crate) fn log(&self) -> Vec<SyncLogEntry> {
        self.log.lock().map(|l| l.clone()).unwrap_or_default()
    }

    fn note(&self, device: &str, name: &str, what: &'static str) {
        if let Ok(mut log) = self.log.lock() {
            log.insert(
                0,
                SyncLogEntry {
                    at: now(),
                    device: device.to_owned(),
                    name: name.to_owned(),
                    what,
                },
            );
            log.truncate(LOG_LENGTH);
        }
        let _ = self.app.emit("home-sync-changed", json!({ "name": name }));
    }

    fn registry_file(&self) -> Option<PathBuf> {
        self.app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join(REGISTRY))
    }

    fn registry(&self) -> BTreeMap<String, String> {
        self.registry_file()
            .and_then(|f| fs::read(f).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn save_registry(&self, registry: &BTreeMap<String, String>) {
        if let (Some(file), Ok(data)) = (self.registry_file(), serde_json::to_vec_pretty(registry))
        {
            let _ = fs::write(file, data);
        }
    }

    /// Every project of the PC with its ID: the project list and the projects synced before
    /// (also when they were taken off the list). Gives projects without an ID one.
    fn projects(&self, takes: bool) -> Vec<(String, Described)> {
        let mut registry = self.registry();
        let mut candidates = listed_projects(&self.app);
        for path in registry.values() {
            if let Ok(path) = fs::canonicalize(path) {
                if !candidates.contains(&path) {
                    candidates.push(path);
                }
            }
        }
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for manifest in candidates {
            let Ok(described) = describe(&self.app, &manifest, takes) else {
                continue;
            };
            let id = match read_id(&described.root) {
                // A copied folder brings the ID of its original along: the copy gets its own.
                Some(id) if !seen.contains(&id) => id,
                _ => {
                    let id = new_id();
                    if write_id(&described.root, &id).is_err() {
                        continue;
                    }
                    id
                }
            };
            seen.insert(id.clone());
            out.push((id, described));
        }
        registry.clear();
        for (id, d) in &out {
            registry.insert(id.clone(), d.manifest_path().to_string_lossy().into_owned());
        }
        self.save_registry(&registry);
        save_hashes();
        out
    }

    fn find(&self, id: &str, takes: bool) -> Option<Described> {
        if let Some(path) = self.registry().get(id) {
            if let Ok(d) = describe(&self.app, Path::new(path), takes) {
                if read_id(&d.root).as_deref() == Some(id) {
                    return Some(d);
                }
            }
        }
        self.projects(takes)
            .into_iter()
            .find(|(i, _)| i == id)
            .map(|(_, d)| d)
    }

    fn off(&self) -> Option<Refusal> {
        (!self.allow.load(Ordering::SeqCst)).then(|| {
            (
                "403 Forbidden",
                crate::tr!(
                    "Syncing projects is switched off on the PC.",
                    "Der Projektabgleich ist am PC ausgeschaltet."
                )
                .to_owned(),
            )
        })
    }

    /// `GET /api/sync`: every project with its files.
    pub(crate) fn list(&self, takes: bool) -> Result<Value, Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let _guard = self.lock.lock().map_err(|e| conflict(e.to_string()))?;
        let projects: Vec<Value> = self
            .projects(takes)
            .into_iter()
            .map(|(id, d)| {
                json!({
                    "id": id,
                    "name": d.name(),
                    "folder": d.root.file_name().and_then(|n| n.to_str()).unwrap_or(""),
                    "rev": d.rev,
                    "size": d.size(),
                    "updatedAt": d.value["updatedAt"],
                    "manifest": d.manifest,
                    "files": d.files,
                })
            })
            .collect();
        Ok(json!({ "projects": projects, "deleted": deleted_ids(&self.app) }))
    }

    /// `GET /api/sync/<id>/file?path=…`: one file of a project.
    pub(crate) fn file(&self, id: &str, path: &str) -> Option<PathBuf> {
        if self.off().is_some() {
            return None;
        }
        let d = self.find(id, true)?;
        d.files.iter().any(|f| f.path == path).then_some(())?;
        crate::projects::inside(&d.root, path).ok()
    }

    /// `POST /api/sync/<id>`: a device's version of a project becomes the PC's.
    pub(crate) fn commit(
        &self,
        id: &str,
        device: &str,
        body: &Value,
        blobs: &crate::home_jobs::Jobs,
    ) -> Result<Value, Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        if !id_ok(id) {
            return Err(("400 Bad Request", "invalid id".into()));
        }
        let _guard = self.lock.lock().map_err(|e| conflict(e.to_string()))?;
        let takes = body["takes"].as_bool().unwrap_or(false);
        let invalid = |m: &str| ("400 Bad Request", m.to_owned());
        let files: Vec<SyncFile> =
            serde_json::from_value(body["files"].clone()).map_err(|_| invalid("files expected"))?;
        let manifest = body["manifest"].as_str().unwrap_or("");
        if files.len() > MAX_FILES
            || !manifest.ends_with(".loopstudio")
            || manifest.contains('/')
            || !files.iter().any(|f| f.path == manifest)
            || files
                .iter()
                .any(|f| !crate::home_jobs::is_sha256(&f.sha256))
        {
            return Err(invalid("invalid project"));
        }
        let current = self.find(id, takes);
        let base = body["baseRev"].as_str();
        if let (Some(current), Some(base)) = (&current, base) {
            if current.rev != base {
                return Err(conflict(
                    crate::tr!(
                        "The project changed on the PC meanwhile. Please sync again.",
                        "Das Projekt wurde am PC inzwischen geändert. Bitte erneut abgleichen."
                    )
                    .into(),
                ));
            }
        }
        if current.is_some() && base.is_none() {
            return Err(conflict("exists".into()));
        }
        // Where each needed content is: uploaded, or already in the project.
        let mut sources: HashMap<String, (PathBuf, bool)> = HashMap::new();
        if let Some(current) = &current {
            for f in &current.files {
                if let Ok(path) = crate::projects::inside(&current.root, &f.path) {
                    sources.insert(f.sha256.clone(), (path, false));
                }
            }
        }
        for f in &files {
            if !sources.contains_key(&f.sha256) {
                match blobs.blob_file(&f.sha256) {
                    Some(path) => {
                        sources.insert(f.sha256.clone(), (path, true));
                    }
                    None => {
                        return Err(conflict(crate::trf!(
                            "A file did not arrive on the PC: {}",
                            "Eine Datei ist nicht am PC angekommen: {}",
                            f.path
                        )))
                    }
                }
            }
        }
        // The project file must be one LoopStudio can open.
        let manifest_file = files.iter().find(|f| f.path == manifest).unwrap();
        let manifest_bytes =
            fs::read(&sources[&manifest_file.sha256].0).map_err(|e| conflict(e.to_string()))?;
        crate::projects::parse_project(&manifest_bytes).map_err(|e| invalid(&e))?;

        let created = current.is_none();
        let root = match &current {
            Some(c) => c.root.clone(),
            None => {
                let parent = PathBuf::from(
                    crate::projects::default_project_dir(self.app.clone()).map_err(conflict)?,
                );
                fs::create_dir_all(&parent).map_err(|e| conflict(e.to_string()))?;
                let folder = body["folder"].as_str().unwrap_or("Project");
                let root = crate::project_exchange::free_folder(&parent, folder);
                fs::create_dir_all(&root).map_err(|e| conflict(e.to_string()))?;
                fs::canonicalize(&root).map_err(|e| conflict(e.to_string()))?
            }
        };
        write_id(&root, id).map_err(conflict)?;
        let mut deleted = deleted_ids(&self.app);
        if deleted.iter().any(|d| d == id) {
            deleted.retain(|d| d != id);
            save_deleted(&self.app, &deleted);
        }
        // The project file last, so the project stays openable until everything is there.
        let mut ordered: Vec<&SyncFile> = files.iter().collect();
        ordered.sort_by_key(|f| f.path == manifest);
        for f in ordered {
            let target = crate::projects::destination(&root, &f.path).map_err(|e| invalid(&e))?;
            if fs::metadata(&target).is_ok_and(|m| m.len() == f.size)
                && hash_of(&self.app, &target).is_ok_and(|s| s == f.sha256)
            {
                continue;
            }
            let (source, uploaded) = sources[&f.sha256].clone();
            // An upload used once is moved; later files with the same content copy it from here.
            place(&source, &target, uploaded).map_err(conflict)?;
            sources.insert(f.sha256.clone(), (target, false));
        }
        if let Some(current) = &current {
            remove_dropped(&root, &current.files, &files);
        }
        let manifest_path = root.join(manifest);
        let _ = remember(&self.app, &manifest_path);
        let d = describe(&self.app, &manifest_path, takes).map_err(conflict)?;
        let mut registry = self.registry();
        registry.insert(id.to_owned(), manifest_path.to_string_lossy().into_owned());
        self.save_registry(&registry);
        save_hashes();
        self.note(
            device,
            &d.name(),
            if created { "created" } else { "changed" },
        );
        Ok(json!({ "rev": d.rev, "files": d.files }))
    }

    /// `DELETE /api/sync/<id>?rev=…`: a device deleted the project; it goes to the recycle bin.
    pub(crate) fn delete(&self, id: &str, rev: &str, device: &str) -> Result<(), Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let _guard = self.lock.lock().map_err(|e| conflict(e.to_string()))?;
        let Some(d) = self.find(id, false).or_else(|| self.find(id, true)) else {
            return Ok(());
        };
        let same = d.rev == rev
            || describe(&self.app, &d.manifest_path(), true).is_ok_and(|t| t.rev == rev);
        if !same {
            return Err(conflict(
                crate::tr!(
                    "The project changed on the PC meanwhile and stays.",
                    "Das Projekt wurde am PC inzwischen geändert und bleibt erhalten."
                )
                .into(),
            ));
        }
        let name = d.name();
        crate::projects::delete_project_files(&self.app, &d.manifest_path().to_string_lossy())
            .map_err(conflict)?;
        let mut registry = self.registry();
        registry.remove(id);
        self.save_registry(&registry);
        self.note(device, &name, "deleted");
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// Merging

/// Three-way choice: what changed on one side wins; when both changed it differently the
/// PC's version (`remote`) wins and the result says so.
fn three(base: Option<&Value>, local: &Value, remote: &Value) -> (Value, bool) {
    if local == remote {
        return (local.clone(), false);
    }
    match base {
        Some(b) if b == local => (remote.clone(), false),
        Some(b) if b == remote => (local.clone(), false),
        Some(_) => (remote.clone(), true),
        // Never synced before: the PC's version, without a copy.
        None => (remote.clone(), false),
    }
}

fn merge_loops(base: Option<&Value>, local: &Value, remote: &Value) -> (Value, bool) {
    let by_id = |v: Option<&Value>| -> Vec<(String, Value)> {
        v.and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|l| (l["id"].as_str().unwrap_or("").to_owned(), l.clone()))
                    .collect()
            })
            .unwrap_or_default()
    };
    let b: HashMap<String, Value> = by_id(base).into_iter().collect();
    let l = by_id(Some(local));
    let r = by_id(Some(remote));
    let lmap: HashMap<&String, &Value> = l.iter().map(|(k, v)| (k, v)).collect();
    let rmap: HashMap<&String, &Value> = r.iter().map(|(k, v)| (k, v)).collect();
    let has_base = base.is_some();
    let mut out = Vec::new();
    let mut clash = false;
    for (id, rv) in &r {
        match lmap.get(id) {
            Some(lv) => {
                let (v, c) = three(has_base.then(|| b.get(id)).flatten(), lv, rv);
                // A loop new on both sides with the same ID cannot happen; treat it like a change.
                clash |= c;
                out.push(v);
            }
            // Deleted here: gone, unless the PC changed it meanwhile.
            None if has_base && b.get(id) == Some(rv) => {}
            None => out.push((*rv).clone()),
        }
    }
    for (id, lv) in &l {
        if rmap.contains_key(id) {
            continue;
        }
        // Deleted on the PC: gone, unless it changed here meanwhile.
        if has_base && b.get(id) == Some(lv) {
            continue;
        }
        out.push(lv.clone());
    }
    (Value::Array(out), clash)
}

/// Merges two versions of the song data (see `song_of`).
fn merge_song(base: Option<&Value>, local: &Value, remote: &Value) -> (Value, bool) {
    let mut clash = false;
    let mut out = Map::new();
    for key in ["name", "media"] {
        let (v, c) = three(base.map(|b| &b[key]), &local[key], &remote[key]);
        clash |= c;
        out.insert(key.into(), v);
    }
    let empty = Map::new();
    let ls = local["session"].as_object().unwrap_or(&empty);
    let rs = remote["session"].as_object().unwrap_or(&empty);
    let bs = base.map(|b| b["session"].as_object().cloned().unwrap_or_default());
    let mut keys: Vec<&String> = rs.keys().chain(ls.keys()).collect();
    keys.dedup();
    let mut seen = HashSet::new();
    let mut session = Map::new();
    for key in keys {
        if !seen.insert(key) {
            continue;
        }
        let null = Value::Null;
        let lv = ls.get(key).unwrap_or(&null);
        let rv = rs.get(key).unwrap_or(&null);
        let bv = bs.as_ref().map(|b| b.get(key).unwrap_or(&null));
        let (v, c) = if key == "loops" {
            merge_loops(bv, lv, rv)
        } else {
            three(bv, lv, rv)
        };
        clash |= c;
        if !v.is_null() {
            session.insert(key.clone(), v);
        }
    }
    out.insert("session".into(), Value::Object(session));
    (Value::Object(out), clash)
}

/// Where a file of the merged version comes from.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Origin {
    Local,
    Remote,
}

fn merge_files(
    base: Option<&BTreeMap<String, String>>,
    local: &BTreeMap<String, String>,
    remote: &BTreeMap<String, String>,
) -> (BTreeMap<String, (String, Origin)>, bool) {
    let mut out = BTreeMap::new();
    let mut clash = false;
    for (path, r) in remote {
        let b = base.and_then(|b| b.get(path));
        match local.get(path) {
            Some(l) if l == r => {
                out.insert(path.clone(), (r.clone(), Origin::Remote));
            }
            Some(l) => {
                if b == Some(r) {
                    out.insert(path.clone(), (l.clone(), Origin::Local));
                } else {
                    clash |= base.is_some() && b != Some(l);
                    out.insert(path.clone(), (r.clone(), Origin::Remote));
                }
            }
            None if b == Some(r) => {}
            None => {
                out.insert(path.clone(), (r.clone(), Origin::Remote));
            }
        }
    }
    for (path, l) in local {
        if remote.contains_key(path) {
            continue;
        }
        if base.and_then(|b| b.get(path)) == Some(l) {
            continue;
        }
        out.insert(path.clone(), (l.clone(), Origin::Local));
    }
    (out, clash)
}

// ---------------------------------------------------------------------------------------------
// Device side

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Base {
    /// The project file on this device.
    path: String,
    /// Revision at the last sync; none while the project is still being fetched.
    rev: Option<String>,
    song: Value,
    files: BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteOnly {
    id: String,
    name: String,
    size: u64,
    updated_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceState {
    projects: BTreeMap<String, Base>,
    last_sync: Option<u64>,
    pc: String,
    remote_only: Vec<RemoteOnly>,
    /// Effect presets: version (hash) at the last sync, by ID.
    #[serde(default)]
    presets: BTreeMap<String, String>,
    /// Setlists: version (hash) at the last sync, by ID.
    #[serde(default)]
    setlists: BTreeMap<String, String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    name: String,
    /// "fetched", "updated", "sent", "merged", "copy", "deletedHere", "deletedOnPc" (into
    /// the recycle bin) or "removedOnPc" (for good).
    what: &'static str,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pc: String,
    last_sync: Option<u64>,
    changes: Vec<Change>,
    remote_only: Vec<RemoteOnly>,
    errors: Vec<String>,
    /// Project files on this device that take part in the sync.
    linked: Vec<String>,
}

fn state_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(STATE))
}

fn load_state(app: &tauri::AppHandle) -> DeviceState {
    state_file(app)
        .ok()
        .and_then(|f| fs::read(f).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_state(app: &tauri::AppHandle, state: &DeviceState) {
    if let (Ok(file), Ok(data)) = (state_file(app), serde_json::to_vec(state)) {
        if let Some(parent) = file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = write_atomic(&file, &data);
    }
}

/// A project as the PC listed it.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: String,
    name: String,
    #[serde(default)]
    folder: String,
    rev: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    updated_at: Option<u64>,
    manifest: String,
    files: Vec<SyncFile>,
}

impl Listed {
    fn file_map(&self) -> BTreeMap<String, String> {
        self.files
            .iter()
            .filter(|f| f.path != self.manifest)
            .map(|f| (f.path.clone(), f.sha256.clone()))
            .collect()
    }
    fn sha_of(&self, path: &str) -> Option<&str> {
        self.files
            .iter()
            .find(|f| f.path == path)
            .map(|f| f.sha256.as_str())
    }
}

static RUNNING: AtomicBool = AtomicBool::new(false);

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~/".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// Talks to the paired PC.
struct Pc<'a> {
    app: &'a tauri::AppHandle,
    base: String,
    token: String,
    name: String,
    client: reqwest::blocking::Client,
}

impl Pc<'_> {
    fn progress(&self, message: String, percent: Option<f64>) {
        let _ = self.app.emit(
            "home-sync-progress",
            json!({ "message": message, "percent": percent }),
        );
    }

    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::blocking::RequestBuilder {
        self.client
            .request(method, format!("{}{path}", self.base))
            .header("X-LoopStudio-Token", &self.token)
    }

    fn away(&self, e: reqwest::Error) -> String {
        crate::trf!(
            "The PC cannot be reached. Is LoopStudio running there with the home service switched on, in the same network? ({})",
            "Der PC ist nicht erreichbar. Läuft LoopStudio dort mit eingeschaltetem Heimdienst, im selben Netz? ({})",
            e
        )
    }

    fn answer(response: reqwest::blocking::Response) -> Result<Value, String> {
        let status = response.status();
        let bytes = response.bytes().map_err(|e| e.to_string())?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(value);
        }
        let message = value["error"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| status.to_string());
        if status.as_u16() == 401 {
            return Err(crate::trf!(
                "The PC does not know this device any more. Please pair again. ({})",
                "Der PC kennt dieses Gerät nicht mehr. Bitte neu koppeln. ({})",
                message
            ));
        }
        Err(message)
    }

    fn list(&self, takes: bool) -> Result<(Vec<Listed>, Vec<String>), String> {
        let response = self
            .request(
                reqwest::Method::GET,
                &format!("/api/sync?takes={}", u8::from(takes)),
            )
            .send()
            .map_err(|e| self.away(e))?;
        let value = Self::answer(response)?;
        let projects =
            serde_json::from_value(value["projects"].clone()).map_err(|e| e.to_string())?;
        let deleted = serde_json::from_value(value["deleted"].clone()).unwrap_or_default();
        Ok((projects, deleted))
    }

    /// Fetches one file of a PC project to `target`, continuing an interrupted download.
    fn fetch(
        &self,
        id: &str,
        file: &SyncFile,
        target: &Path,
        arrived: &dyn Fn(u64),
    ) -> Result<(), String> {
        self.fetch_url(
            &format!("/api/sync/{id}/file?path={}", encode(&file.path)),
            file,
            target,
            arrived,
        )
    }

    /// Fetches `url` (a file of the PC) to `target`, continuing an interrupted download.
    /// `arrived` hears a few times a second how much of the file is here.
    fn fetch_url(
        &self,
        url: &str,
        file: &SyncFile,
        target: &Path,
        arrived: &dyn Fn(u64),
    ) -> Result<(), String> {
        let part = target.with_file_name(format!(
            ".{}.sync-part",
            target
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
        ));
        let mut have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        if have > file.size {
            let _ = fs::remove_file(&part);
            have = 0;
        }
        if have < file.size {
            let mut request = self.request(reqwest::Method::GET, url);
            if have > 0 {
                request = request.header("Range", format!("bytes={have}-"));
            }
            let mut response = request.send().map_err(|e| self.away(e))?;
            match response.status().as_u16() {
                200 => have = 0,
                206 => {}
                _ => return Err(Self::answer(response).err().unwrap_or_default()),
            }
            let mut out = fs::OpenOptions::new()
                .create(true)
                .append(have > 0)
                .write(true)
                .truncate(have == 0)
                .open(&part)
                .map_err(|e| e.to_string())?;
            let mut told = Instant::now();
            loop {
                let piece = std::io::copy(&mut (&mut response).take(256 * 1024), &mut out)
                    .map_err(|e| self.away_io(e))?;
                if piece == 0 {
                    break;
                }
                have += piece;
                if told.elapsed() >= Duration::from_millis(250) {
                    told = Instant::now();
                    arrived(have);
                }
            }
            out.flush().map_err(|e| e.to_string())?;
        }
        if crate::home_jobs::sha256_file(&part)? != file.sha256 {
            let _ = fs::remove_file(&part);
            return Err(crate::trf!(
                "{} arrived damaged or changed on the PC meanwhile. Please sync again.",
                "{} ist beschädigt angekommen oder wurde am PC inzwischen geändert. Bitte erneut abgleichen.",
                file.path
            ));
        }
        fs::rename(&part, target).map_err(|e| e.to_string())
    }

    fn away_io(&self, e: std::io::Error) -> String {
        crate::trf!(
            "The connection to the PC broke off ({}). The next sync continues.",
            "Die Verbindung zum PC ist abgebrochen ({}). Der nächste Abgleich macht weiter.",
            e
        )
    }

    /// Uploads a file into the PC's blob store, as far as it is not there yet.
    fn upload(&self, source: &Path, sha256: &str) -> Result<(), String> {
        let total = fs::metadata(source).map_err(|e| e.to_string())?.len();
        if total == 0 {
            return Ok(());
        }
        let status = Self::answer(
            self.request(reqwest::Method::GET, &format!("/api/blobs/{sha256}"))
                .send()
                .map_err(|e| self.away(e))?,
        )?;
        if status["complete"].as_bool() == Some(true) {
            return Ok(());
        }
        let mut have = status["have"].as_u64().unwrap_or(0).min(total);
        let mut file = fs::File::open(source).map_err(|e| e.to_string())?;
        loop {
            let length = CHUNK.min(total - have);
            let mut piece = vec![0u8; length as usize];
            file.seek(SeekFrom::Start(have))
                .and_then(|_| file.read_exact(&mut piece))
                .map_err(|e| e.to_string())?;
            let response = self
                .request(
                    reqwest::Method::PUT,
                    &format!("/api/blobs/{sha256}?offset={have}&total={total}"),
                )
                .header("Content-Type", "application/octet-stream")
                .body(piece)
                .send()
                .map_err(|e| self.away(e))?;
            let code = response.status().as_u16();
            let bytes = response.bytes().map_err(|e| e.to_string())?;
            let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            match code {
                200 if value["complete"].as_bool() == Some(true) => return Ok(()),
                200 | 409 => have = value["have"].as_u64().unwrap_or(0).min(total),
                _ => {
                    return Err(value["error"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("HTTP {code}")))
                }
            }
        }
    }
}

/// A project on this device that takes part in the sync.
struct Local {
    id: String,
    d: Described,
}

struct Run<'a> {
    pc: Pc<'a>,
    app: &'a tauri::AppHandle,
    takes: bool,
    state: DeviceState,
    report: SyncReport,
    /// Short name of this device for copies, e.g. "Tablet".
    label: String,
    /// Projects deleted on the PC or by another device.
    deleted: Vec<String>,
}

impl Run<'_> {
    fn change(&mut self, name: &str, what: &'static str) {
        self.report.changes.push(Change {
            name: name.to_owned(),
            what,
        });
    }

    fn remember_base(&mut self, id: &str, d: &Described, rev: Option<String>) {
        self.state.projects.insert(
            id.to_owned(),
            Base {
                path: d.manifest_path().to_string_lossy().into_owned(),
                rev: Some(rev.unwrap_or_else(|| d.rev.clone())),
                song: song_of(&d.value),
                files: d.file_map(),
            },
        );
        save_state(self.app, &self.state);
    }

    /// The device's projects with their IDs; unlinked ones are matched with PC projects of the
    /// same name and recording first, otherwise they get a new ID.
    fn locals(&mut self, remote: &[Listed], skip: Option<&Path>) -> (Vec<Local>, HashSet<String>) {
        let mut candidates = listed_projects(self.app);
        for base in self.state.projects.values() {
            if let Ok(path) = fs::canonicalize(&base.path) {
                if !candidates.contains(&path) {
                    candidates.push(path);
                }
            }
        }
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        // Projects that are there but cannot be read now: left alone, never taken as deleted.
        let mut unreadable = HashSet::new();
        for manifest in candidates {
            if skip.is_some_and(|s| s == manifest) {
                // Open in the practice room: its ID must not go to another project.
                if let Some(id) = manifest.parent().and_then(read_id) {
                    seen.insert(id);
                }
                continue;
            }
            let d = match describe(self.app, &manifest, self.takes) {
                Ok(d) => d,
                Err(e) => {
                    if let Some(id) = manifest.parent().and_then(read_id) {
                        unreadable.insert(id);
                    }
                    let name = manifest
                        .parent()
                        .and_then(Path::file_name)
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    self.report.errors.push(format!("{name}: {e}"));
                    continue;
                }
            };
            let id = match read_id(&d.root) {
                Some(id) if !seen.contains(&id) => id,
                _ => {
                    let media = d.value["media"]["file"].as_str().unwrap_or("");
                    let media_sha = d.files.iter().find(|f| f.path == media).map(|f| &f.sha256);
                    let twin = remote.iter().find(|r| {
                        !seen.contains(&r.id)
                            && !self.state.projects.contains_key(&r.id)
                            && r.name == d.name()
                            && media_sha.is_some()
                            && r.sha_of(media) == media_sha.map(String::as_str)
                    });
                    let id = twin.map(|r| r.id.clone()).unwrap_or_else(new_id);
                    if write_id(&d.root, &id).is_err() {
                        continue;
                    }
                    id
                }
            };
            seen.insert(id.clone());
            out.push(Local { id, d });
        }
        // A project file of an earlier sync that is still there but was not read.
        for (id, base) in &self.state.projects {
            if Path::new(&base.path).is_file() && !out.iter().any(|l| &l.id == id) {
                unreadable.insert(id.clone());
            }
        }
        save_hashes();
        (out, unreadable)
    }

    /// Sends this device's version; `base_rev` is the PC's revision it builds on.
    fn push(
        &mut self,
        local: &Local,
        remote: Option<&Listed>,
        base_rev: Option<&str>,
    ) -> Result<(), String> {
        let there: HashSet<&str> = remote
            .map(|r| r.files.iter().map(|f| f.sha256.as_str()).collect())
            .unwrap_or_default();
        let missing: Vec<&SyncFile> = local
            .d
            .files
            .iter()
            .filter(|f| !there.contains(f.sha256.as_str()))
            .collect();
        let total: u64 = missing.iter().map(|f| f.size).sum::<u64>().max(1);
        let mut done = 0;
        let name = local.d.name();
        for f in missing {
            self.pc.progress(
                crate::trf!(
                    "Sending “{}” to {} …",
                    "„{}“ wird an {} gesendet …",
                    name,
                    self.pc.name
                ),
                Some(done as f64 * 100. / total as f64),
            );
            let path = crate::projects::inside(&local.d.root, &f.path)?;
            self.pc.upload(&path, &f.sha256)?;
            done += f.size;
        }
        let body = json!({
            "baseRev": base_rev,
            "name": name,
            "folder": local.d.root.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            "manifest": local.d.manifest,
            "takes": self.takes,
            "files": local.d.files,
        });
        let answer = Pc::answer(
            self.pc
                .request(reqwest::Method::POST, &format!("/api/sync/{}", local.id))
                .header("Content-Type", "application/json")
                .body(body.to_string())
                .send()
                .map_err(|e| self.pc.away(e))?,
        )?;
        let rev = answer["rev"].as_str().map(str::to_owned);
        self.remember_base(&local.id, &local.d, rev);
        Ok(())
    }

    /// Makes the local copy of a PC project match `target` (files by path → SHA-256) with the
    /// project file `manifest`, fetching what is missing from the PC.
    fn apply(
        &mut self,
        remote: &Listed,
        root: &Path,
        target: &BTreeMap<String, String>,
        manifest: &[u8],
        old: Option<&Described>,
    ) -> Result<PathBuf, String> {
        fs::create_dir_all(root).map_err(|e| e.to_string())?;
        let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
        write_id(&root, &remote.id)?;
        let wanted: Vec<SyncFile> = target
            .iter()
            .map(|(path, sha)| SyncFile {
                path: path.clone(),
                sha256: sha.clone(),
                size: remote
                    .files
                    .iter()
                    .find(|f| &f.sha256 == sha)
                    .map(|f| f.size)
                    .or_else(|| {
                        old.and_then(|o| o.files.iter().find(|f| &f.sha256 == sha))
                            .map(|f| f.size)
                    })
                    .unwrap_or(0),
            })
            .collect();
        // What is already on this device, by content.
        let mut here: HashMap<String, PathBuf> = HashMap::new();
        if let Some(old) = old {
            for f in &old.files {
                if let Ok(path) = crate::projects::inside(&old.root, &f.path) {
                    here.insert(f.sha256.clone(), path);
                }
            }
        }
        let total: u64 = wanted.iter().map(|f| f.size).sum::<u64>().max(1);
        let mut done = 0;
        for f in &wanted {
            let before = done;
            let progress = |arrived: u64| {
                self.pc.progress(
                    crate::trf!(
                        "Fetching “{}” from {} …",
                        "„{}“ wird von {} geholt …",
                        remote.name,
                        self.pc.name
                    ),
                    Some((before + arrived) as f64 * 100. / total as f64),
                );
            };
            progress(0);
            done += f.size;
            let dest = crate::projects::destination(&root, &f.path)?;
            if fs::metadata(&dest).is_ok_and(|m| m.len() == f.size)
                && hash_of(self.app, &dest).is_ok_and(|s| s == f.sha256)
            {
                continue;
            }
            if let Some(source) = here.get(&f.sha256) {
                if source != &dest {
                    place(source, &dest, false)?;
                    continue;
                }
            }
            if remote.sha_of(&f.path) == Some(f.sha256.as_str()) {
                self.pc.fetch(&remote.id, f, &dest, &progress)?;
                here.insert(f.sha256.clone(), dest);
                continue;
            }
            let by_content = remote.files.iter().find(|r| r.sha256 == f.sha256);
            match by_content {
                Some(r) => {
                    self.pc.fetch(&remote.id, r, &dest, &progress)?;
                    here.insert(f.sha256.clone(), dest);
                }
                None => {
                    return Err(crate::trf!(
                        "{}: a file is missing on both sides.",
                        "{}: Eine Datei fehlt auf beiden Seiten.",
                        f.path
                    ))
                }
            }
        }
        crate::projects::parse_project(manifest)?;
        let manifest_path = root.join(&remote.manifest);
        write_atomic(&manifest_path, manifest)?;
        if let Some(old) = old {
            let mut keep = wanted.clone();
            keep.push(SyncFile {
                path: remote.manifest.clone(),
                sha256: String::new(),
                size: 0,
            });
            remove_dropped(&root, &old.files, &keep);
        }
        let _ = remember(self.app, &manifest_path);
        Ok(manifest_path)
    }

    fn fetch_manifest(&self, remote: &Listed) -> Result<Vec<u8>, String> {
        let file = remote
            .files
            .iter()
            .find(|f| f.path == remote.manifest)
            .ok_or_else(|| {
                crate::tr!("Invalid project file", "Ungültige Projektdatei").to_owned()
            })?;
        let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
        let target = temp.path().join("project.loopstudio");
        self.pc.fetch(&remote.id, file, &target, &|_| {})?;
        fs::read(&target).map_err(|e| e.to_string())
    }

    /// Takes the PC's version over (a new project or one that changed only on the PC).
    fn pull(&mut self, remote: &Listed, local: Option<&Local>) -> Result<(), String> {
        let manifest = self.fetch_manifest(remote)?;
        let root = match local {
            Some(l) => l.d.root.clone(),
            None => match self
                .state
                .projects
                .get(&remote.id)
                .and_then(|b| Path::new(&b.path).parent().map(Path::to_path_buf))
                .filter(|r| r.is_dir())
            {
                // Continues a fetch that broke off.
                Some(root) => root,
                None => {
                    let parent =
                        PathBuf::from(crate::projects::default_project_dir(self.app.clone())?);
                    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
                    let folder = if remote.folder.is_empty() {
                        &remote.name
                    } else {
                        &remote.folder
                    };
                    let root = crate::project_exchange::free_folder(&parent, folder);
                    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
                    // Remembered at once, so a broken-off fetch continues in the same folder.
                    self.state.projects.insert(
                        remote.id.clone(),
                        Base {
                            path: root.join(&remote.manifest).to_string_lossy().into_owned(),
                            ..Base::default()
                        },
                    );
                    save_state(self.app, &self.state);
                    root
                }
            },
        };
        let manifest_path = self.apply(
            remote,
            &root,
            &remote.file_map(),
            &manifest,
            local.map(|l| &l.d),
        )?;
        let d = describe(self.app, &manifest_path, self.takes)?;
        self.remember_base(&remote.id, &d, Some(remote.rev.clone()));
        Ok(())
    }

    /// Both sides changed: merge, keep a copy of this device's version where they clash, take
    /// the result here and send it to the PC.
    fn merge(&mut self, local: &Local, remote: &Listed) -> Result<bool, String> {
        let base = self
            .state
            .projects
            .get(&local.id)
            .cloned()
            .filter(|b| b.rev.is_some());
        let manifest = self.fetch_manifest(remote)?;
        let mut theirs: Value = serde_json::from_slice(&manifest).map_err(|e| e.to_string())?;
        let (song, clash_song) = merge_song(
            base.as_ref().map(|b| &b.song),
            &song_of(&local.d.value),
            &song_of(&theirs),
        );
        let (files, clash_files) = merge_files(
            base.as_ref().map(|b| &b.files),
            &local.d.file_map(),
            &remote.file_map(),
        );
        let clash = base.is_some() && (clash_song || clash_files);
        if clash {
            self.copy_local(local)?;
        }
        theirs["name"] = song["name"].clone();
        theirs["media"] = song["media"].clone();
        let speed = theirs["session"]["speed"].clone();
        theirs["session"] = song["session"].clone();
        if !speed.is_null() {
            theirs["session"]["speed"] = speed;
        }
        // The practice room's selected loop must still exist.
        let selected = theirs["workspace"]["selectedLoopId"]
            .as_str()
            .map(str::to_owned);
        if let Some(selected) = selected {
            let exists = theirs["session"]["loops"]
                .as_array()
                .is_some_and(|l| l.iter().any(|l| l["id"] == selected.as_str()));
            if !exists {
                theirs["workspace"]["selectedLoopId"] = Value::Null;
            }
        }
        let bytes = serde_json::to_vec_pretty(&theirs).map_err(|e| e.to_string())?;
        let target: BTreeMap<String, String> =
            files.into_iter().map(|(p, (sha, _))| (p, sha)).collect();
        let manifest_path = self.apply(remote, &local.d.root, &target, &bytes, Some(&local.d))?;
        let merged = Local {
            id: local.id.clone(),
            d: describe(self.app, &manifest_path, self.takes)?,
        };
        if merged.d.rev == remote.rev {
            self.remember_base(&merged.id, &merged.d, None);
        } else {
            self.push(&merged, Some(remote), Some(&remote.rev))?;
        }
        Ok(clash)
    }

    /// Keeps this device's version as a new project "Song (Tablet)".
    fn copy_local(&mut self, local: &Local) -> Result<(), String> {
        let parent = local.d.root.parent().ok_or_else(|| {
            crate::tr!("Project folder missing", "Projektordner fehlt").to_owned()
        })?;
        let name = format!("{} ({})", local.d.name(), self.label);
        let root = crate::project_exchange::free_folder(parent, &name);
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let root = fs::canonicalize(&root).map_err(|e| e.to_string())?;
        for f in &local.d.files {
            if f.path == local.d.manifest {
                continue;
            }
            let source = crate::projects::inside(&local.d.root, &f.path)?;
            let target = crate::projects::destination(&root, &f.path)?;
            place(&source, &target, false)?;
        }
        let mut value = local.d.value.clone();
        value["name"] = json!(name);
        let bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
        let manifest = root.join(&local.d.manifest);
        write_atomic(&manifest, &bytes)?;
        write_id(&root, &new_id())?;
        let _ = remember(self.app, &manifest);
        self.change(&name, "copy");
        Ok(())
    }

    fn one(
        &mut self,
        id: &str,
        local: Option<&Local>,
        remote: Option<&Listed>,
        keep_all: bool,
    ) -> Result<(), String> {
        let base = self.state.projects.get(id).cloned();
        let base_rev = base.as_ref().and_then(|b| b.rev.clone());
        match (local, remote) {
            (Some(_), None) if base_rev.is_some() && !self.deleted.iter().any(|d| d == id) => {
                // Synced before, but the PC does not have it now (e.g. its drive is not there):
                // left alone until it is back.
            }
            (Some(l), None) => {
                if base_rev.is_some() && base_rev.as_deref() == Some(l.d.rev.as_str()) {
                    // Deleted on the PC and unchanged here: deleted here too.
                    crate::projects::delete_project_files(
                        self.app,
                        &l.d.manifest_path().to_string_lossy(),
                    )?;
                    self.state.projects.remove(id);
                    save_state(self.app, &self.state);
                    self.change(&l.d.name(), "deletedHere");
                } else {
                    // New here, or changed here after the PC deleted it: it goes (again) to the PC.
                    self.push(l, None, None)?;
                    self.change(&l.d.name(), "sent");
                }
            }
            (None, Some(r)) => match base_rev {
                Some(rev) if rev == r.rev => {
                    // Deleted here: deleted on the PC too (recycle bin).
                    let answer = self
                        .pc
                        .request(
                            reqwest::Method::DELETE,
                            &format!("/api/sync/{}?rev={}", r.id, r.rev),
                        )
                        .send()
                        .map_err(|e| self.pc.away(e))?;
                    Pc::answer(answer)?;
                    self.state.projects.remove(id);
                    save_state(self.app, &self.state);
                    self.change(&r.name, "deletedOnPc");
                }
                _ => {
                    // Not here (or deleted here after the PC changed it): only on the PC.
                    let fetching = base.as_ref().is_some_and(|b| b.rev.is_none());
                    if base_rev.is_some() {
                        self.state.projects.remove(id);
                        save_state(self.app, &self.state);
                    }
                    if keep_all || fetching {
                        self.pull(r, None)?;
                        self.change(&r.name, "fetched");
                    } else {
                        self.report.remote_only.push(RemoteOnly {
                            id: r.id.clone(),
                            name: r.name.clone(),
                            size: r.size,
                            updated_at: r.updated_at.unwrap_or(0),
                        });
                    }
                }
            },
            (Some(l), Some(r)) => {
                if l.d.rev == r.rev {
                    if base_rev.as_deref() != Some(r.rev.as_str()) {
                        self.remember_base(id, &l.d, None);
                    }
                } else if base_rev.as_deref() == Some(l.d.rev.as_str()) {
                    self.pull(r, Some(l))?;
                    self.change(&r.name, "updated");
                } else if base_rev.as_deref() == Some(r.rev.as_str()) {
                    self.push(l, Some(r), Some(&r.rev))?;
                    self.change(&l.d.name(), "sent");
                } else {
                    self.merge(l, r)?;
                    self.change(&r.name, "merged");
                }
            }
            (None, None) => {
                self.state.projects.remove(id);
            }
        }
        Ok(())
    }
}

fn device_label() -> String {
    #[cfg(target_os = "ios")]
    return "iPhone".into();
    #[cfg(not(target_os = "ios"))]
    crate::tr!("Tablet", "Tablet").into()
}

fn run_sync(
    app: &tauri::AppHandle,
    takes: bool,
    keep_all: bool,
    skip: Option<String>,
    only: Option<String>,
) -> Result<SyncReport, String> {
    let (base, token, name) = crate::home_link::paired(app).ok_or_else(|| {
        crate::tr!(
            "This device is not connected to a PC.",
            "Dieses Gerät ist mit keinem PC verbunden."
        )
        .to_owned()
    })?;
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(30 * 60))
        .build()
        .map_err(|e| e.to_string())?;
    let pc = Pc {
        app,
        base,
        token,
        name: name.clone(),
        client,
    };
    pc.progress(
        crate::trf!(
            "Comparing projects with {} …",
            "Projekte werden mit {} verglichen …",
            name
        ),
        None,
    );
    let (remote, deleted) = pc.list(takes)?;
    let mut run = Run {
        pc,
        app,
        takes,
        state: load_state(app),
        report: SyncReport {
            pc: name.clone(),
            ..SyncReport::default()
        },
        label: device_label(),
        deleted,
    };
    run.state.pc = name;
    let skip = skip.and_then(|s| fs::canonicalize(s).ok());
    if only.is_none() {
        run.sync_sound();
    }
    let (locals, unreadable) = run.locals(&remote, skip.as_deref());
    let skipped_id = skip.as_deref().and_then(Path::parent).and_then(read_id);
    let mut ids: Vec<String> = remote.iter().map(|r| r.id.clone()).collect();
    for l in &locals {
        if !ids.contains(&l.id) {
            ids.push(l.id.clone());
        }
    }
    for id in ids {
        if only.as_ref().is_some_and(|o| o != &id)
            || skipped_id.as_ref() == Some(&id)
            || unreadable.contains(&id)
        {
            continue;
        }
        let local = locals.iter().find(|l| l.id == id);
        let remote = remote.iter().find(|r| r.id == id);
        let keep = keep_all || only.is_some();
        if let Err(e) = run.one(&id, local, remote, keep) {
            let name = local
                .map(|l| l.d.name())
                .or_else(|| remote.map(|r| r.name.clone()))
                .unwrap_or_default();
            run.report.errors.push(format!("{name}: {e}"));
        }
    }
    // As the interface knows the setlists, to tell it what the sync changed.
    let setlists = crate::setlists::dir(app).and_then(|dir| crate::setlists::read(&dir));
    if only.is_none() {
        run.sync_setlists();
    }
    if let Err(e) = setlists.and_then(|before| crate::setlists::refresh(app, before)) {
        run.report.errors.push(format!("Setlists: {e}"));
    }
    if only.is_none() {
        run.state.last_sync = Some(now());
        run.state.remote_only = run.report.remote_only.clone();
    } else {
        run.state
            .remote_only
            .retain(|r| Some(&r.id) != only.as_ref());
        run.report.remote_only = run.state.remote_only.clone();
    }
    save_state(app, &run.state);
    save_hashes();
    run.report.last_sync = run.state.last_sync;
    run.report.linked = run
        .state
        .projects
        .values()
        .filter(|b| b.rev.is_some())
        .map(|b| b.path.clone())
        .collect();
    Ok(run.report)
}

/// Syncs this device's projects with the paired PC. `skip` is the project open in the practice
/// room (left alone), `only` fetches just that project from the PC.
#[tauri::command]
pub async fn home_sync(
    app: tauri::AppHandle,
    takes: bool,
    keep_all: bool,
    skip: Option<String>,
    only: Option<String>,
) -> Result<SyncReport, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err(crate::tr!("A sync is already running.", "Ein Abgleich läuft bereits.").into());
    }
    let result =
        tauri::async_runtime::spawn_blocking(move || run_sync(&app, takes, keep_all, skip, only))
            .await
            .map_err(|e| e.to_string());
    RUNNING.store(false, Ordering::SeqCst);
    result?
}

/// What the last sync left: for the project list before the next one.
#[tauri::command]
pub fn home_sync_status(app: tauri::AppHandle) -> SyncReport {
    let state = load_state(&app);
    SyncReport {
        pc: state.pc.clone(),
        last_sync: state.last_sync,
        remote_only: state.remote_only.clone(),
        linked: state
            .projects
            .values()
            .filter(|b| b.rev.is_some())
            .map(|b| b.path.clone())
            .collect(),
        ..SyncReport::default()
    }
}

/// Forgets the sync state, when the device is disconnected from its PC.
pub(crate) fn forget(app: &tauri::AppHandle) {
    if let Ok(file) = state_file(app) {
        let _ = fs::remove_file(file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(loops: Value, lyrics: &str) -> Value {
        json!({
            "name": "Song",
            "media": { "file": "media/song.mp4", "name": "song.mp4", "kind": "video" },
            "session": { "key": "k", "offset": 0.0, "loops": loops, "lyrics": lyrics },
        })
    }

    #[test]
    fn revision_ignores_key_order_and_speed() {
        let a = json!({ "name": "A", "media": {"file": "a", "kind": "audio"}, "session": { "speed": 1.0, "loops": [] } });
        let b = json!({ "session": { "loops": [], "speed": 0.5 }, "media": {"kind": "audio", "file": "a"}, "name": "A" });
        let files = BTreeMap::from([("media/a".to_owned(), "1".to_owned())]);
        assert_eq!(rev_of(&song_of(&a), &files), rev_of(&song_of(&b), &files));
        let other = BTreeMap::from([("media/a".to_owned(), "2".to_owned())]);
        assert_ne!(rev_of(&song_of(&a), &files), rev_of(&song_of(&a), &other));
    }

    #[test]
    fn loops_from_both_sides_are_kept() {
        let a = json!({ "id": "a", "start": 1.0 });
        let b = json!({ "id": "b", "start": 2.0 });
        let c = json!({ "id": "c", "start": 3.0 });
        let base = song(json!([a]), "");
        let local = song(json!([a, b]), "");
        let remote = song(json!([a, c]), "");
        let (merged, clash) = merge_song(Some(&base), &local, &remote);
        assert!(!clash);
        let ids: Vec<&str> = merged["session"]["loops"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| l["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["a", "c", "b"]);
    }

    #[test]
    fn deletions_and_one_sided_changes_win() {
        let a = json!({ "id": "a", "start": 1.0 });
        let a2 = json!({ "id": "a", "start": 1.5 });
        let b = json!({ "id": "b", "start": 2.0 });
        let base = song(json!([a, b]), "x");
        // Here: loop b deleted. PC: loop a moved, lyrics changed.
        let local = song(json!([a]), "x");
        let remote = song(json!([a2, b]), "y");
        let (merged, clash) = merge_song(Some(&base), &local, &remote);
        assert!(!clash);
        assert_eq!(merged["session"]["loops"], json!([a2]));
        assert_eq!(merged["session"]["lyrics"], json!("y"));
    }

    #[test]
    fn the_same_loop_changed_on_both_sides_is_a_clash_and_the_pc_wins() {
        let a = json!({ "id": "a", "start": 1.0 });
        let here = json!({ "id": "a", "start": 1.2 });
        let there = json!({ "id": "a", "start": 1.4 });
        let (merged, clash) = merge_song(
            Some(&song(json!([a]), "")),
            &song(json!([here]), ""),
            &song(json!([there]), ""),
        );
        assert!(clash);
        assert_eq!(merged["session"]["loops"], json!([there]));
        // Never synced before: the PC's version, without counting it as a clash.
        let (_, clash) = merge_song(None, &song(json!([here]), ""), &song(json!([there]), ""));
        assert!(!clash);
    }

    #[test]
    fn files_merge_by_path() {
        let map = |items: &[(&str, &str)]| -> BTreeMap<String, String> {
            items
                .iter()
                .map(|(p, s)| (p.to_string(), s.to_string()))
                .collect()
        };
        let base = map(&[("media/a.mp4", "m"), ("materials/1.json", "1")]);
        let local = map(&[
            ("media/a.mp4", "m"),
            ("materials/1.json", "1"),
            ("materials/2.json", "2"),
        ]);
        let remote = map(&[("media/a.mp4", "m"), ("materials/3.json", "3")]);
        let (files, clash) = merge_files(Some(&base), &local, &remote);
        assert!(!clash);
        let paths: Vec<_> = files.keys().map(String::as_str).collect();
        assert_eq!(
            paths,
            ["materials/2.json", "materials/3.json", "media/a.mp4"]
        );
        assert_eq!(files["materials/2.json"].1, Origin::Local);
        assert_eq!(files["materials/3.json"].1, Origin::Remote);
    }

    #[test]
    fn paths_are_encoded_for_the_query() {
        assert_eq!(
            encode("media/Song 1 (live).mp4"),
            "media/Song%201%20%28live%29.mp4"
        );
        assert_eq!(encode("ä"), "%C3%A4");
    }
}
