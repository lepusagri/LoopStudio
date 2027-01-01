//! Self-contained practice projects. Only relative paths are written into a project.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};

mod lock;
mod replace;
pub use lock::*;
pub use replace::*;

const FORMAT: &str = "loopstudio-project";
pub(crate) const MANIFEST: &str = "project.loopstudio";
const MAX_JSON: u64 = 64 * 1024 * 1024;
/// Files younger than this are never removed by the cleanup, so writes that are still
/// in flight (e.g. a second app instance) cannot lose data.
const CLEANUP_GRACE: Duration = Duration::from_secs(60 * 60);
/// Projects the app remembers with their last use; those in the project folder show without it.
const REMEMBERED: usize = 1000;
#[derive(Default)]
pub struct ProjectsState(pub Mutex<()>);
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMedia {
    file: String,
    name: String,
    kind: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub material_id: Option<String>,
    /// Separated tracks of the whole song; every loop takes its tracks from them.
    #[serde(default)]
    pub song_material_id: Option<String>,
    pub selected_loop_id: Option<String>,
    pub a: Option<f64>,
    pub b: Option<f64>,
    pub looping: bool,
    pub view: String,
    pub volume: f64,
}
impl Default for Workspace {
    fn default() -> Self {
        Self {
            material_id: None,
            song_material_id: None,
            selected_loop_id: None,
            a: None,
            b: None,
            looping: false,
            view: "notation".into(),
            volume: 0.7,
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    format: String,
    version: u8,
    name: String,
    media: ProjectMedia,
    pub session: crate::PracticeSession,
    pub workspace: Workspace,
    updated_at: u64,
    /// Only for practising until it is unlocked, see `projects/lock.rs`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) locked: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub(crate) path: String,
    pub(crate) name: String,
    pub(crate) media_name: String,
    pub(crate) loop_count: usize,
    pub(crate) updated_at: u64,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn id_ok(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
fn read_json(path: &Path) -> Result<Value, String> {
    if fs::metadata(path).map_err(|e| e.to_string())?.len() > MAX_JSON {
        return Err(crate::tr!(
            "The project file exceeds 64 MB.",
            "Projektdatei überschreitet 64 MB."
        )
        .into());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}
fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or(crate::tr!("Storage folder missing", "Speicherordner fehlt"))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    temp.write_all(data).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
pub(crate) fn inside(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if relative.is_empty()
        || !path.components().all(|c| matches!(c, Component::Normal(_)))
        || relative.contains('\\')
        || relative.contains(':')
    {
        return Err(crate::tr!(
            "Invalid relative project path",
            "Ungültiger relativer Projektpfad"
        )
        .into());
    }
    let resolved = fs::canonicalize(root.join(path)).map_err(|_| {
        crate::trf!(
            "Project file missing: {relative}",
            "Projektdatei fehlt: {relative}"
        )
    })?;
    if !resolved.starts_with(root) || !resolved.is_file() {
        return Err(crate::tr!(
            "File is outside the project",
            "Datei liegt außerhalb des Projekts"
        )
        .into());
    }
    Ok(resolved)
}
// Verify every parent before creating project assets, including on junction-based filesystems.
pub(crate) fn destination(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if !path.components().all(|c| matches!(c, Component::Normal(_)))
        || relative.contains('\\')
        || relative.contains(':')
    {
        return Err(crate::tr!("Invalid project target path", "Ungültiger Projektzielpfad").into());
    }
    let mut parent = root.to_path_buf();
    if let Some(parts) = path.parent() {
        for component in parts.components() {
            parent.push(component);
            if !parent.exists() {
                fs::create_dir(&parent).map_err(|e| e.to_string())?;
            }
            if !fs::canonicalize(&parent)
                .map_err(|e| e.to_string())?
                .starts_with(root)
            {
                return Err(crate::tr!(
                    "Project target is outside the project folder",
                    "Projektziel liegt außerhalb des Projektordners"
                )
                .into());
            }
        }
    }
    let target = root.join(path);
    if target.exists()
        && !fs::canonicalize(&target)
            .map_err(|e| e.to_string())?
            .starts_with(root)
    {
        return Err(crate::tr!(
            "Project target is outside the project folder",
            "Projektziel liegt außerhalb des Projektordners"
        )
        .into());
    }
    Ok(target)
}
fn validate(project: &Project) -> Result<(), String> {
    if project.format != FORMAT || project.version != 1 {
        return Err(crate::tr!(
            "Unknown LoopStudio project format",
            "Unbekanntes LoopStudio-Projektformat"
        )
        .into());
    }
    if project.name.trim().is_empty()
        || project.name.len() > 300
        || !["audio", "video"].contains(&project.media.kind.as_str())
    {
        return Err(crate::tr!("Invalid project details", "Ungültige Projektangaben").into());
    }
    crate::validate_session(&project.session)?;
    let w = &project.workspace;
    if [&w.material_id, &w.song_material_id]
        .into_iter()
        .flatten()
        .any(|id| !id_ok(id))
        || !w.volume.is_finite()
        || !(0.0..=1.0).contains(&w.volume)
        || !["guitar", "piano", "notation", "edit"].contains(&w.view.as_str())
        || [w.a, w.b]
            .into_iter()
            .flatten()
            .any(|v| !v.is_finite() || !(0.0..=86400.).contains(&v))
        || w.a.zip(w.b).is_some_and(|(a, b)| b <= a)
        || w.selected_loop_id
            .as_ref()
            .is_some_and(|id| !project.session.loops.iter().any(|l| &l.id == id))
    {
        return Err(crate::tr!(
            "Invalid project workspace state",
            "Ungültiger Projekt-Arbeitsstand"
        )
        .into());
    }
    Ok(())
}
/// A project file's content, checked like one read from disk (for the PC home service's sync).
pub(crate) fn parse_project(bytes: &[u8]) -> Result<Project, String> {
    let project: Project = serde_json::from_slice(bytes)
        .map_err(|e| crate::trf!("Damaged project file: {e}", "Beschädigte Projektdatei: {e}"))?;
    validate(&project)?;
    Ok(project)
}
pub(crate) fn project_at(path: &Path) -> Result<(PathBuf, Project), String> {
    let path = fs::canonicalize(path).map_err(|e| {
        crate::trf!(
            "The project could not be opened: {e}",
            "Projekt konnte nicht geöffnet werden: {e}"
        )
    })?;
    if path.extension().and_then(|e| e.to_str()) != Some("loopstudio") {
        return Err(crate::tr!(
            "Please choose a .loopstudio project file.",
            "Bitte eine .loopstudio-Projektdatei wählen."
        )
        .into());
    }
    let project: Project = serde_json::from_value(read_json(&path)?)
        .map_err(|e| crate::trf!("Damaged project file: {e}", "Beschädigte Projektdatei: {e}"))?;
    validate(&project)?;
    Ok((path, project))
}

pub(crate) fn external_editor_dir(path: &str) -> Result<PathBuf, String> {
    let (manifest, _) = project_at(Path::new(path))?;
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?;
    let target = destination(root, "assets/external-editor/marker")?;
    Ok(target
        .parent()
        .ok_or(crate::tr!("Notes folder missing", "Notenordner fehlt"))?
        .to_path_buf())
}
pub(crate) fn read_material(root: &Path, id: &str) -> Result<Value, String> {
    if !id_ok(id) {
        return Err(crate::tr!("Invalid note data ID", "Ungültige Notendaten-ID").into());
    }
    let path = inside(root, &format!("materials/{id}.json"))?;
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_JSON {
        return Err(crate::tr!("Note data too large", "Notendaten zu groß").into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if format!("{:x}", Sha256::digest(&bytes)) != id {
        return Err(crate::tr!(
            "The saved project note data is damaged.",
            "Gespeicherte Projekt-Notendaten sind beschädigt."
        )
        .into());
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if value["version"] != 1 {
        return Err(crate::tr!("Unknown note data format", "Unbekanntes Notendatenformat").into());
    }
    Ok(value)
}
fn resolve_material(root: &Path, mut value: Value) -> Result<Value, String> {
    if let Some(stems) = value
        .get_mut("analysis")
        .and_then(|v| v.get_mut("stems"))
        .and_then(Value::as_array_mut)
    {
        for stem in stems {
            let relative = stem["path"].as_str().ok_or(crate::tr!(
                "Audio track path missing",
                "Audiospur-Pfad fehlt"
            ))?;
            let file = match inside(root, relative) {
                Ok(file) => file,
                Err(e) => missing_stem(root, relative).ok_or(e)?,
            };
            stem["path"] = json!(file.to_string_lossy());
        }
    }
    Ok(value)
}
/// A separated track the project refers to but that is not there: a band tablet without its own
/// sound leaves them out when it copies the master's song. The notes still open, and the track
/// plays once it has been loaded. Only for paths in `assets/audio/`.
fn missing_stem(root: &Path, relative: &str) -> Option<PathBuf> {
    if !relative.starts_with("assets/audio/") {
        return None;
    }
    destination(root, relative).ok()?;
    // Part by part, so the path is right on Windows too, where the project folder is `\\?\C:\…`.
    let target = relative
        .split('/')
        .fold(root.to_path_buf(), |path, part| path.join(part));
    (!target.exists()).then_some(target)
}
/// The project path of a missing separated track (see [`missing_stem`]) as the app passes it back
/// when saving: absolute inside the project folder, or already relative.
fn missing_stem_reference(root: &Path, input: &str) -> Option<String> {
    let path = Path::new(input);
    let relative = if path.is_absolute() {
        path.strip_prefix(root)
            .ok()?
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/")
    } else {
        input.to_owned()
    };
    missing_stem(root, &relative).map(|_| relative)
}
fn copy_file(source: &Path, destination: &Path) -> Result<(), String> {
    let parent = destination
        .parent()
        .ok_or(crate::tr!("Target folder missing", "Zielordner fehlt"))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    std::io::copy(
        &mut fs::File::open(source).map_err(|e| e.to_string())?,
        &mut temp,
    )
    .map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(destination).map_err(|e| e.to_string())?;
    Ok(())
}
fn save_material(root: &Path, allowed: &[PathBuf], mut value: Value) -> Result<String, String> {
    if value["version"] != 1 {
        return Err(crate::tr!("Unknown note data format", "Unbekanntes Notendatenformat").into());
    }
    if let Some(stems) = value
        .get_mut("analysis")
        .and_then(|v| v.get_mut("stems"))
        .and_then(Value::as_array_mut)
    {
        for stem in stems {
            let input = stem["path"].as_str().ok_or(crate::tr!(
                "Audio track path missing",
                "Audiospur-Pfad fehlt"
            ))?;
            if let Some(relative) = missing_stem_reference(root, input) {
                stem["path"] = json!(relative);
                continue;
            }
            let source = if Path::new(input).is_absolute() {
                fs::canonicalize(input).map_err(|_| {
                    crate::tr!(
                        "An analysed audio track is missing.",
                        "Eine analysierte Audiospur fehlt."
                    )
                    .to_owned()
                })?
            } else {
                inside(root, input)?
            };
            let relative = if source.starts_with(root) {
                source
                    .strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .replace('\\', "/")
            } else {
                if !source.is_file() || !allowed.iter().any(|p| source.starts_with(p)) {
                    return Err(crate::tr!(
                        "The audio track is outside the allowed analysis folders",
                        "Audiospur liegt außerhalb der erlaubten Analyseordner"
                    )
                    .into());
                }
                let metadata = source.metadata().map_err(|e| e.to_string())?;
                let key = format!(
                    "{}:{}:{:?}",
                    source.display(),
                    metadata.len(),
                    metadata.modified().ok()
                );
                // Stems are Ogg Vorbis since the analysis stores them compressed; older ones WAV.
                let extension = if source
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("ogg"))
                {
                    "ogg"
                } else {
                    "wav"
                };
                let relative = format!(
                    "assets/audio/{:x}.{extension}",
                    Sha256::digest(key.as_bytes())
                );
                let destination = destination(root, &relative)?;
                if !destination.exists() {
                    copy_file(&source, &destination)?;
                }
                relative
            };
            stem["path"] = json!(relative);
        }
    }
    // Preserve original GP/MIDI files as usable files as well as in the editable snapshot.
    for (field, default_ext) in [("gp", "gp5"), ("midi", "mid")] {
        if let Some(encoded) = value["score"][field].as_str() {
            let bytes = STANDARD.decode(encoded).map_err(|_| {
                crate::tr!(
                    "The original score file is damaged",
                    "Original-Notendatei ist beschädigt"
                )
                .to_owned()
            })?;
            if bytes.len() > 20 * 1024 * 1024 {
                return Err(crate::tr!(
                    "The original score file exceeds 20 MB",
                    "Original-Notendatei überschreitet 20 MB"
                )
                .into());
            }
            let ext = Path::new(value["score"]["name"].as_str().unwrap_or(""))
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or(default_ext)
                .to_ascii_lowercase();
            let ext = if field == "midi" {
                "mid"
            } else if field == "gp" && value["score"]["gpFormat"].as_str() == Some("gp7") {
                "gp"
            } else if ["gp3", "gp4", "gp5", "gpx", "gp", "mid", "midi"].contains(&ext.as_str()) {
                ext.as_str()
            } else {
                default_ext
            };
            let destination = destination(
                root,
                &format!("assets/notation/{:x}.{ext}", Sha256::digest(&bytes)),
            )?;
            if !destination.exists() {
                atomic_write(&destination, &bytes)?;
            }
        }
    }
    let data = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_JSON {
        return Err(crate::tr!(
            "At most 64 MB of note data per loop",
            "Maximal 64 MB Notendaten pro Loop"
        )
        .into());
    }
    let id = format!("{:x}", Sha256::digest(&data));
    let target = destination(root, &format!("materials/{id}.json"))?;
    if !target.exists() {
        atomic_write(&target, &data)?;
    }
    Ok(id)
}
fn refs(project: &Project) -> impl Iterator<Item = &str> {
    project
        .session
        .loops
        .iter()
        .filter_map(|l| l.material_id.as_deref())
        .chain(project.workspace.material_id.as_deref())
        .chain(project.workspace.song_material_id.as_deref())
}
/// Material snapshots are content-addressed and never overwritten, so every edit leaves the
/// previous snapshot (and replaced stem copies) behind. Remove `materials/*.json` and
/// `assets/audio/*.wav` / `*.ogg` that the saved project no longer references. Conservative by design:
/// if any referenced material cannot be read, nothing is removed; only files named like the
/// app's own hashes are considered; files changed within `grace` are kept.
fn collect_garbage(root: &Path, project: &Project, grace: Duration) -> Result<usize, String> {
    // The state before the recording was replaced can be brought back, with its tracks.
    let previous = replace::previous(root)?;
    let live: HashSet<&str> = refs(project)
        .chain(previous.iter().flat_map(refs))
        .collect();
    let mut stems = HashSet::new();
    for id in &live {
        let value = read_material(root, id)?;
        for stem in value["analysis"]["stems"].as_array().into_iter().flatten() {
            if let Some(path) = stem["path"].as_str() {
                stems.insert(path.replace('\\', "/"));
            }
        }
    }
    let now = SystemTime::now();
    let materials = sweep(root, "materials", "json", grace, now, |id| {
        live.contains(id)
    })?;
    let mut audio = 0;
    for extension in ["wav", "ogg"] {
        audio += sweep(root, "assets/audio", extension, grace, now, |id| {
            stems.contains(&format!("assets/audio/{id}.{extension}"))
        })?;
    }
    Ok(materials + audio)
}
fn sweep(
    root: &Path,
    folder: &str,
    extension: &str,
    grace: Duration,
    now: SystemTime,
    keep: impl Fn(&str) -> bool,
) -> Result<usize, String> {
    let entries = match fs::read_dir(root.join(folder)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e.to_string()),
    };
    let suffix = format!(".{extension}");
    let mut removed = 0;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(&suffix)) else {
            continue;
        };
        if !id_ok(id) || keep(id) {
            continue;
        }
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        let old_enough = metadata
            .modified()
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age >= grace);
        if metadata.is_file() && old_enough {
            fs::remove_file(&path).map_err(|e| e.to_string())?;
            removed += 1;
        }
    }
    Ok(removed)
}
fn write_project(path: &Path, project: &Project) -> Result<(), String> {
    validate(project)?;
    let root = path
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?;
    inside(root, &project.media.file)?;
    for id in refs(project) {
        inside(root, &format!("materials/{id}.json"))?;
    }
    atomic_write(
        path,
        &serde_json::to_vec_pretty(project).map_err(|e| e.to_string())?,
    )
}
fn recent(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("projects.json"))
}
fn list_recent(path: &Path) -> Result<Vec<RecentProject>, String> {
    if !path.exists() {
        return Ok(vec![]);
    }
    serde_json::from_value(read_json(path)?).map_err(|e| {
        crate::trf!(
            "The project list could not be loaded: {e}",
            "Projektliste konnte nicht geladen werden: {e}"
        )
    })
}
pub(crate) fn remember(
    app: &tauri::AppHandle,
    path: &Path,
    project: &Project,
) -> Result<(), String> {
    let index = recent(app)?;
    let mut list = list_recent(&index)?;
    let entry = RecentProject {
        path: path.to_string_lossy().into_owned(),
        name: project.name.clone(),
        media_name: project.media.name.clone(),
        loop_count: project.session.loops.len(),
        updated_at: now(),
    };
    list.retain(|e| e.path != entry.path);
    list.insert(0, entry);
    list.truncate(REMEMBERED);
    atomic_write(
        &index,
        &serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?,
    )
}
fn allowed(app: &tauri::AppHandle) -> Result<Vec<PathBuf>, String> {
    Ok([
        app.path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("analysis"),
        app.path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("loop-audio"),
    ]
    .into_iter()
    .filter_map(|p| fs::canonicalize(p).ok())
    .collect())
}
fn response(app: &tauri::AppHandle, path: &Path, project: &Project) -> Result<Value, String> {
    let root = path
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?;
    let media = inside(root, &project.media.file)?;
    app.asset_protocol_scope()
        .allow_file(&media)
        .map_err(|e| e.to_string())?;
    let mut warnings = vec![];
    for id in refs(project).collect::<std::collections::HashSet<_>>() {
        if let Err(error) = read_material(root, id).and_then(|m| resolve_material(root, m)) {
            warnings.push(format!("Notendaten {id}: {error}"));
        }
    }
    if let Err(error) = remember(app, path, project) {
        warnings.push(error);
    }
    Ok(json!({"path":path,"mediaPath":media,"snapshot":project,"warnings":warnings}))
}
/// A project of the list, and whether its project file is still there.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedProject {
    #[serde(flatten)]
    project: RecentProject,
    missing: bool,
    /// Outside the project folder: only the remembered path leads to it, so it can be taken off
    /// the list.
    elsewhere: bool,
    /// The recording that was replaced and can be brought back.
    previous_media: Option<String>,
    /// Locked against changes; only practising is possible.
    locked: bool,
}
/// All projects, the last used first: those in the project folder `base`, whether the app has
/// opened them before or not, and remembered ones from elsewhere. A remembered project that is
/// gone from the project folder is simply no longer there; one from elsewhere (a USB drive) is
/// listed as missing, unless `keep_missing` is off.
fn all_projects(
    remembered: Vec<RecentProject>,
    base: &Path,
    keep_missing: bool,
) -> Vec<ListedProject> {
    let folder = fs::canonicalize(base).unwrap_or_else(|_| base.to_path_buf());
    let mut seen = HashSet::new();
    let mut list = Vec::new();
    for project in remembered {
        let path = Path::new(&project.path);
        let found = fs::canonicalize(path).ok().filter(|p| p.is_file());
        let real = found.clone().unwrap_or_else(|| path.to_path_buf());
        let elsewhere = !real.starts_with(&folder) && !real.starts_with(base);
        let missing = found.is_none();
        if (missing && (!elsewhere || !keep_missing)) || !seen.insert(real) {
            continue;
        }
        let previous_media = path.parent().and_then(replace::previous_name);
        let locked = !missing && lock::is_locked(path);
        list.push(ListedProject {
            project,
            missing,
            elsewhere,
            previous_media,
            locked,
        });
    }
    for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
        // Hidden folders are projects still being created or fetched.
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(path) = fs::canonicalize(entry.path().join(MANIFEST)) else {
            continue;
        };
        if seen.contains(&path) {
            continue;
        }
        let Ok((path, project)) = project_at(&path) else {
            continue;
        };
        let previous_media = path.parent().and_then(replace::previous_name);
        list.push(ListedProject {
            previous_media,
            locked: project.locked,
            project: RecentProject {
                path: path.to_string_lossy().into_owned(),
                name: project.name,
                media_name: project.media.name,
                loop_count: project.session.loops.len(),
                updated_at: project.updated_at,
            },
            missing: false,
            elsewhere: false,
        });
        seen.insert(path);
    }
    list.sort_by_key(|p| std::cmp::Reverse(p.project.updated_at));
    list
}
fn list_all(app: &tauri::AppHandle) -> Result<Vec<ListedProject>, String> {
    let base = default_project_dir(app.clone())?;
    Ok(all_projects(
        list_recent(&recent(app)?)?,
        Path::new(&base),
        // Phones and tablets keep every project in the app's own folder.
        !cfg!(any(target_os = "android", target_os = "ios")),
    ))
}
#[tauri::command]
pub async fn list_projects(app: tauri::AppHandle) -> Result<Vec<ListedProject>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        list_all(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Projects of the list whose project file is still there; for web access and the sync.
pub(crate) fn existing_projects(app: &tauri::AppHandle) -> Result<Vec<RecentProject>, String> {
    let state = app.state::<ProjectsState>();
    let _guard = state.0.lock().map_err(|e| e.to_string())?;
    Ok(list_all(app)?
        .into_iter()
        .filter(|item| !item.missing)
        .map(|item| item.project)
        .collect())
}
/// Folder and recording of a project and where practising left off, for its picture and card.
pub(crate) struct Glance {
    pub(crate) root: PathBuf,
    pub(crate) media: PathBuf,
    pub(crate) video: bool,
    pub(crate) speed: f64,
    pub(crate) passage: Option<Passage>,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Passage {
    pub(crate) name: String,
    pub(crate) start: f64,
    pub(crate) end: f64,
}
pub(crate) fn glance(path: &Path) -> Result<Glance, String> {
    let (manifest, project) = project_at(path)?;
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
        .to_path_buf();
    let work = &project.workspace;
    let chosen = project
        .session
        .loops
        .iter()
        .find(|l| Some(&l.id) == work.selected_loop_id.as_ref());
    let passage = chosen
        .map(|l| Passage {
            name: l.name.clone(),
            start: l.start,
            end: l.end,
        })
        .or_else(|| {
            work.a.zip(work.b).map(|(start, end)| Passage {
                name: String::new(),
                start,
                end,
            })
        });
    Ok(Glance {
        media: inside(&root, &project.media.file)?,
        root,
        video: project.media.kind == "video",
        speed: project.session.speed,
        passage,
    })
}
/// Writes a picture into a project's `assets/`, where exports and the sync take it along.
pub(crate) fn write_asset(root: &Path, relative: &str, data: &[u8]) -> Result<(), String> {
    atomic_write(&destination(root, relative)?, data)
}
fn forget(index: &Path, paths: &[String]) -> Result<(), String> {
    let mut list = list_recent(index)?;
    let before = list.len();
    list.retain(|e| !paths.contains(&e.path));
    if list.len() == before {
        return Ok(());
    }
    atomic_write(
        index,
        &serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?,
    )
}
/// Removes projects from the list; their folders stay as they are.
#[tauri::command]
pub fn forget_projects(
    app: tauri::AppHandle,
    state: tauri::State<ProjectsState>,
    paths: Vec<String>,
) -> Result<(), String> {
    let _guard = state.0.lock().map_err(|e| e.to_string())?;
    forget(&recent(&app)?, &paths)
}

/// What deleting a project removes: the project file, its note data, its assets and its
/// recording. Anything else in the folder (the user's own files) stays, and so does the folder.
fn project_parts(manifest: &Path, project: &Project) -> Result<(PathBuf, Vec<PathBuf>), String> {
    if manifest.file_name().and_then(|n| n.to_str()) != Some(MANIFEST) {
        return Err(crate::tr!(
            "Only project folders with a project.loopstudio file can be deleted.",
            "Löschen geht nur bei Projektordnern mit einer project.loopstudio-Datei."
        )
        .into());
    }
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
        .to_path_buf();
    let mut parts = vec![manifest.to_path_buf()];
    for name in ["materials", "assets", ".band-index.json", ".parts"] {
        let part = root.join(name);
        if part.exists() {
            parts.push(part);
        }
    }
    if let Ok(media) = inside(&root, &project.media.file) {
        parts.push(media);
    }
    parts.extend(replace::previous_parts(&root, project));
    Ok((root, parts))
}
/// The files a project passes on in an export, with paths relative to its folder ('/' separated):
/// the project file, the recording, the note data it refers to, the separated tracks they use and
/// the rest of `assets/` (recorded takes only with `with_takes`). Hidden and temporary files and
/// the user's own other files in the folder stay out. Missing tracks are reported, not fatal.
pub(crate) struct ExportParts {
    pub(crate) root: PathBuf,
    pub(crate) name: String,
    pub(crate) folder: String,
    pub(crate) files: Vec<(String, PathBuf, u64)>,
    pub(crate) takes_bytes: u64,
    pub(crate) warnings: Vec<String>,
}
pub(crate) fn export_parts(manifest: &Path, with_takes: bool) -> Result<ExportParts, String> {
    let (manifest, project) = project_at(manifest)?;
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
        .to_path_buf();
    let mut files: Vec<(String, PathBuf, u64)> = Vec::new();
    let mut seen = HashSet::new();
    let mut warnings = Vec::new();
    let mut add = |relative: String, path: PathBuf, files: &mut Vec<(String, PathBuf, u64)>| {
        if seen.insert(relative.clone()) {
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            files.push((relative, path, size));
        }
    };
    let manifest_name = manifest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(crate::tr!("Invalid project file", "Ungültige Projektdatei"))?
        .to_owned();
    add(manifest_name, manifest.clone(), &mut files);
    add(
        project.media.file.clone(),
        inside(&root, &project.media.file)?,
        &mut files,
    );
    let mut stems = HashSet::new();
    for id in refs(&project).collect::<HashSet<_>>() {
        let relative = format!("materials/{id}.json");
        add(relative.clone(), inside(&root, &relative)?, &mut files);
        let value = read_material(&root, id)?;
        for stem in value["analysis"]["stems"].as_array().into_iter().flatten() {
            if let Some(path) = stem["path"].as_str() {
                stems.insert(path.replace('\\', "/"));
            }
        }
    }
    let mut stems: Vec<_> = stems.into_iter().collect();
    stems.sort();
    for relative in stems {
        match inside(&root, &relative) {
            Ok(path) => add(relative, path, &mut files),
            Err(_) => warnings.push(crate::trf!(
                "{}: a separated track is missing on this device and is left out.",
                "{}: Eine getrennte Spur fehlt auf diesem Gerät und wird ausgelassen.",
                project.name
            )),
        }
    }
    let mut rest = Vec::new();
    collect_assets(&root, &root.join("assets"), 0, &mut rest)?;
    let mut takes_bytes = 0;
    for (relative, path, size) in rest {
        if relative.starts_with("assets/audio/") {
            continue;
        }
        if relative.starts_with("assets/takes/") {
            takes_bytes += size;
            if !with_takes {
                continue;
            }
        }
        add(relative, path, &mut files);
    }
    let folder = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&project.name)
        .to_owned();
    Ok(ExportParts {
        root,
        name: project.name.clone(),
        folder,
        files,
        takes_bytes,
        warnings,
    })
}
fn collect_assets(
    root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<(String, PathBuf, u64)>,
) -> Result<(), String> {
    if depth > 8 {
        return Ok(());
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".part") {
            continue;
        }
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if metadata.is_dir() {
            collect_assets(root, &path, depth + 1, out)?;
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|e| e.to_string())?
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            out.push((relative, path, metadata.len()));
        }
    }
    Ok(())
}
/// What makes two copies of a project the same song version: name, recording and loops. The
/// workspace (last position, view) and the save time may differ.
pub(crate) fn same_content(a: &Path, b: &[u8]) -> bool {
    let Ok((_, mine)) = project_at(a) else {
        return false;
    };
    let Ok(theirs) = serde_json::from_slice::<Project>(b) else {
        return false;
    };
    let key = |p: &Project| {
        let mut session = serde_json::to_value(&p.session).unwrap_or(Value::Null);
        if let Some(session) = session.as_object_mut() {
            // Practice speed and the key of the original recording are not part of the song.
            session.remove("key");
            session.remove("speed");
        }
        json!([p.name, p.media, session])
    };
    key(&mine) == key(&theirs)
}
fn size_of(path: &Path) -> u64 {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::read_dir(path)
            .map(|entries| entries.flatten().map(|e| size_of(&e.path())).sum())
            .unwrap_or(0),
        Ok(meta) => meta.len(),
        Err(_) => 0,
    }
}
/// Bytes a deletion would free, for the question before it.
#[tauri::command]
pub async fn project_size(path: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (manifest, project) = project_at(Path::new(&path))?;
        let (_, parts) = project_parts(&manifest, &project)?;
        Ok(parts.iter().map(|p| size_of(p)).sum())
    })
    .await
    .map_err(|e| e.to_string())?
}
fn remove(parts: &[PathBuf]) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        trash::delete_all(parts).map_err(|e| {
            crate::trf!(
                "The project could not be moved to the recycle bin: {}",
                "Das Projekt konnte nicht in den Papierkorb verschoben werden: {}",
                e
            )
        })
    }
    // No recycle bin on Android: deleted for good (the interface says so before).
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        for part in parts {
            let result = if part.is_dir() {
                fs::remove_dir_all(part)
            } else {
                fs::remove_file(part)
            };
            result.map_err(|e| {
                crate::trf!(
                    "The project could not be deleted: {}",
                    "Das Projekt konnte nicht gelöscht werden: {}",
                    e
                )
            })?;
        }
        Ok(())
    }
}
/// Deletes a project (to the recycle bin where there is one) and removes it from the list.
#[tauri::command]
pub async fn delete_project(app: tauri::AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // The sync may still delete a locked project here that was deleted on another device.
        ensure_unlocked_at(Path::new(&path))?;
        delete_project_files(&app, &path)
    })
    .await
    .map_err(|e| e.to_string())?
}
/// What `delete_project` does, also for the PC home service's sync.
pub(crate) fn delete_project_files(app: &tauri::AppHandle, path: &str) -> Result<(), String> {
    let index = recent(app)?;
    let state = app.state::<ProjectsState>();
    let _guard = state.0.lock().map_err(|e| e.to_string())?;
    let (manifest, project) = project_at(Path::new(path))?;
    let (root, parts) = project_parts(&manifest, &project)?;
    remove(&parts)?;
    // The sync's mark of the project goes with it; a restored project is a new one there.
    crate::home_sync::note_deleted(app, &root);
    let _ = fs::remove_file(root.join(crate::home_sync::SIDECAR));
    // The folders go too once nothing of the user's is left in them.
    for folder in [root.join("media"), root] {
        if fs::read_dir(&folder)
            .map(|mut e| e.next().is_none())
            .unwrap_or(false)
        {
            let _ = fs::remove_dir(&folder);
        }
    }
    let paths = vec![path.to_owned(), manifest.to_string_lossy().into_owned()];
    forget(&index, &paths)
}

#[tauri::command]
pub fn default_project_dir(app: tauri::AppHandle) -> Result<String, String> {
    // Android offers no freely writable shared folder; projects live in the app's own storage there.
    #[cfg(target_os = "android")]
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("projects");
    #[cfg(not(target_os = "android"))]
    let base = app
        .path()
        .document_dir()
        .map_err(|e| e.to_string())?
        .join("LoopStudio/Projekte");
    Ok(base.to_string_lossy().into_owned())
}
#[tauri::command]
pub async fn open_project(app: tauri::AppHandle, path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let (path, project) = project_at(Path::new(&path))?;
        if let Some(root) = path.parent() {
            // Best effort: a failed cleanup must never prevent opening the project.
            let _ = collect_garbage(root, &project, CLEANUP_GRACE);
        }
        response(&app, &path, &project)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn save_project_material(
    app: tauri::AppHandle,
    path: String,
    data: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if data.len() as u64 > MAX_JSON {
            return Err(
                crate::tr!("Note data exceeds 64 MB", "Notendaten überschreiten 64 MB").into(),
            );
        }
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let (path, _) = project_at(Path::new(&path))?;
        save_material(
            path.parent()
                .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?,
            &allowed(&app)?,
            serde_json::from_str(&data).map_err(|e| e.to_string())?,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn load_project_material(
    app: tauri::AppHandle,
    path: String,
    id: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (path, _) = project_at(Path::new(&path))?;
        let root = path
            .parent()
            .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?;
        let value = resolve_material(root, read_material(root, &id)?)?;
        if let Some(stems) = value["analysis"]["stems"].as_array() {
            for stem in stems {
                if let Some(path) = stem["path"].as_str() {
                    app.asset_protocol_scope()
                        .allow_file(path)
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(value.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn save_project(
    app: tauri::AppHandle,
    path: String,
    session: crate::PracticeSession,
    workspace: Workspace,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let (path, mut project) = project_at(Path::new(&path))?;
        lock::take_over(&mut project, session, workspace);
        project.updated_at = now();
        write_project(&path, &project)?;
        // The project is the source of truth; a recent-list failure must not undo a successful save.
        if let Err(e) = remember(&app, &path, &project) {
            eprintln!("{e}");
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn folder_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty()
        || name.chars().count() > 80
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || [
            "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
            "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ]
        .contains(&base.as_str())
    {
        return Err(
            crate::tr!("Please choose a project name of at most 80 characters without Windows special characters.", "Bitte einen Projektnamen mit maximal 80 Zeichen ohne Windows-Sonderzeichen wählen.")
                .into(),
        );
    }
    Ok(name)
}
/// A recording that can go into a project: where it is, the name it gets there and its kind.
struct Recording {
    source: PathBuf,
    filename: String,
    kind: &'static str,
}
fn recording(source: &Path, media_name: Option<&str>) -> Result<Recording, String> {
    let source = fs::canonicalize(source).map_err(|_| {
        crate::tr!(
            "The recording was not found.",
            "Aufnahme wurde nicht gefunden."
        )
        .to_owned()
    })?;
    let metadata = source.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(crate::tr!(
            "Please choose an audio/video file.",
            "Bitte eine Audio-/Videodatei wählen."
        )
        .into());
    }
    let filename = media_name.map(str::to_owned).unwrap_or_else(|| {
        source
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    if filename.is_empty()
        || filename.contains(['/', '\\', ':'])
        || filename == "."
        || filename == ".."
    {
        return Err(crate::tr!("Invalid recording name", "Ungültiger Aufnahmename").into());
    }
    let extension = Path::new(&filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let kind = if ["mp4", "webm", "mov", "mkv", "m4v"].contains(&extension.as_str()) {
        "video"
    } else if ["mp3", "wav", "flac", "ogg", "m4a", "aac", "opus"].contains(&extension.as_str()) {
        "audio"
    } else {
        return Err(crate::tr!(
            "The recording's file format is not supported.",
            "Dateiformat der Aufnahme wird nicht unterstützt."
        )
        .into());
    };
    Ok(Recording {
        source,
        filename,
        kind,
    })
}
fn copy_recording(
    source: &Path,
    target: &Path,
    progress: &mut impl FnMut(u64, u64),
) -> Result<(), String> {
    let metadata = source.metadata().map_err(|e| e.to_string())?;
    let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
    let mut output = fs::File::create(target).map_err(|e| e.to_string())?;
    let mut buffer = vec![0; 4 * 1024 * 1024];
    let mut copied = 0;
    loop {
        let n = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        output.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
        copied += n as u64;
        progress(copied, metadata.len());
    }
    output.sync_all().map_err(|e| e.to_string())?;
    drop(output);
    drop(input);
    let after = source.metadata().map_err(|e| e.to_string())?;
    if copied != metadata.len()
        || after.len() != metadata.len()
        || after.modified().ok() != metadata.modified().ok()
    {
        return Err(crate::tr!(
            "The recording changed while it was being copied. Please try again.",
            "Die Aufnahme wurde während des Kopierens verändert. Bitte erneut versuchen."
        )
        .into());
    }
    Ok(())
}
fn create_on_disk(
    parent: &Path,
    name: &str,
    source: &Path,
    media_name: Option<&str>,
    mut session: crate::PracticeSession,
    mut workspace: Workspace,
    global_materials: &Path,
    allowed: &[PathBuf],
    mut progress: impl FnMut(u64, u64),
) -> Result<(PathBuf, Project), String> {
    let name = folder_name(name)?;
    crate::validate_session(&session)?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let parent = fs::canonicalize(parent).map_err(|e| e.to_string())?;
    let target = parent.join(name);
    if target.exists() {
        return Err(crate::tr!("A folder with this project name already exists. Please choose another name.", "Ein Ordner mit diesem Projektnamen existiert bereits. Bitte einen anderen Namen wählen.").into());
    }
    let Recording {
        source,
        filename,
        kind,
    } = recording(source, media_name)?;
    let temp = tempfile::Builder::new()
        .prefix(".loopstudio-new-")
        .tempdir_in(&parent)
        .map_err(|e| e.to_string())?;
    let root = fs::canonicalize(temp.path()).map_err(|e| e.to_string())?;
    let relative = format!("media/{filename}");
    fs::create_dir(root.join("media")).map_err(|e| e.to_string())?;
    copy_recording(&source, &root.join(&relative), &mut progress)?;
    let mut mapping = std::collections::HashMap::new();
    for old in session
        .loops
        .iter()
        .filter_map(|l| l.material_id.as_ref())
        .chain(workspace.material_id.as_ref())
        .chain(workspace.song_material_id.as_ref())
    {
        if mapping.contains_key(old) {
            continue;
        }
        if !id_ok(old) {
            return Err(crate::tr!(
                "Invalid earlier note data",
                "Ungültige bisherige Notendaten"
            )
            .into());
        }
        let bytes = fs::read(global_materials.join(format!("{old}.json"))).map_err(|_| {
            crate::tr!(
                "Earlier loop note data is missing. The project was not created.",
                "Bisherige Loop-Notendaten fehlen. Das Projekt wurde nicht angelegt."
            )
            .to_owned()
        })?;
        if bytes.len() as u64 > MAX_JSON || format!("{:x}", Sha256::digest(&bytes)) != *old {
            return Err(crate::tr!(
                "Earlier loop note data is damaged.",
                "Bisherige Loop-Notendaten sind beschädigt."
            )
            .into());
        }
        let value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        mapping.insert(old.clone(), save_material(&root, allowed, value)?);
    }
    for l in &mut session.loops {
        if let Some(id) = &l.material_id {
            l.material_id = mapping.get(id).cloned();
        }
    }
    workspace.material_id = workspace
        .material_id
        .and_then(|id| mapping.get(&id).cloned());
    workspace.song_material_id = workspace
        .song_material_id
        .and_then(|id| mapping.get(&id).cloned());
    session.key = "project".into();
    let project = Project {
        format: FORMAT.into(),
        version: 1,
        name: name.into(),
        media: ProjectMedia {
            file: relative,
            name: filename,
            kind: kind.into(),
        },
        session,
        workspace,
        updated_at: now(),
        locked: false,
    };
    write_project(&root.join(MANIFEST), &project)?;
    // Both paths are verified siblings under the user-selected parent before moving a directory.
    if root.parent() != Some(parent.as_path()) || target.parent() != Some(parent.as_path()) {
        return Err(crate::tr!(
            "Invalid project target folder",
            "Ungültiger Projektzielordner"
        )
        .into());
    }
    fs::rename(&root, &target).map_err(|e| e.to_string())?;
    Ok((target.join(MANIFEST), project))
}
#[tauri::command]
pub async fn create_project(
    app: tauri::AppHandle,
    parent: String,
    name: String,
    source: String,
    media_name: Option<String>,
    session: crate::PracticeSession,
    workspace: Workspace,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<ProjectsState>();let _guard=state.0.lock().map_err(|e|e.to_string())?;
        let data=app.path().app_data_dir().map_err(|e|e.to_string())?;
        let(path,project)=create_on_disk(Path::new(&parent),&name,Path::new(&source),media_name.as_deref(),session,workspace,&data.join("loop-materials"),&allowed(&app)?,|copied,total|{let _=app.emit("project-progress",json!({"percent":if total==0{0.0}else{100.0*copied as f64/total as f64},"message":crate::tr!("Copying the recording into the project …", "Aufnahme wird ins Projekt kopiert …")}));})?;
        response(&app,&path,&project)
    }).await.map_err(|e|e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    fn session(loops: Vec<crate::PracticeLoop>) -> crate::PracticeSession {
        crate::PracticeSession {
            key: "old-recording.wav".into(),
            loops,
            speed: 0.75,
            offset: 8.0,
            tempo: None,
            lyrics: None,
            cents: None,
            capo: None,
            ear_voice: None,
            midi: None,
            sound: None,
        }
    }
    fn legacy_material(dir: &Path, value: Value) -> String {
        fs::create_dir_all(dir).unwrap();
        let bytes = serde_json::to_vec(&value).unwrap();
        let id = format!("{:x}", Sha256::digest(&bytes));
        fs::write(dir.join(format!("{id}.json")), bytes).unwrap();
        id
    }
    #[test]
    fn project_survives_restart_move_and_removal_of_original_and_global_cache() {
        let scratch = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(scratch.path()).unwrap();
        let source = base.join("recording.wav");
        fs::write(&source, b"the original recording").unwrap();
        let cache = base.join("cache");
        fs::create_dir(&cache).unwrap();
        let stem = cache.join("guitar.wav");
        fs::write(&stem, b"isolated guitar").unwrap();
        let materials = base.join("old-materials");
        let gp = include_bytes!("../../src/fixtures/positions.gp5");
        let midi = b"MThd\0\0\0\x06\0\0\0\x01\0\x60MTrk\0\0\0\x04\0\xff\x2f\0";
        let score = json!({"id":"gp","name":"riff.gp5","gp":STANDARD.encode(gp),"edited":true,"notes":[{"midi":66,"time":0.1,"duration":0.25,"track":0,"velocity":0.8,"position":{"string":0,"fret":2,"source":"manual"}}]});
        let gp_id = legacy_material(
            &materials,
            json!({"version":1,"analysis":{"start":8,"end":10,"stems":[{"id":4,"path":stem,"notes":[{"midi":64}]}]},"score":score,"scoreState":{"track":0,"start":0.5,"end":1.5,"speed":0.75,"loop":true,"alignment":{"mediaStart":8,"mediaEnd":10,"scoreStart":0.5,"scoreEnd":1.5}},"offset":8}),
        );
        let midi_id = legacy_material(
            &materials,
            json!({"version":1,"analysis":null,"score":{"id":"midi","name":"piano.mid","midi":STANDARD.encode(midi),"notes":[{"midi":72,"time":0.3,"duration":0.5}]},"offset":20}),
        );
        let loops = vec![
            crate::PracticeLoop {
                id: "guitar".into(),
                name: "Riff".into(),
                start: 8.,
                end: 10.,
                material_id: Some(gp_id.clone()),
                rhythm: None,
                practice: None,
                sound: None,
            },
            crate::PracticeLoop {
                id: "piano".into(),
                name: "Piano".into(),
                start: 20.,
                end: 25.,
                material_id: Some(midi_id),
                rhythm: None,
                practice: None,
                sound: None,
            },
        ];
        let workspace = Workspace {
            material_id: Some(gp_id.clone()),
            song_material_id: Some(gp_id.clone()),
            selected_loop_id: Some("guitar".into()),
            a: Some(8.),
            b: Some(10.),
            looping: true,
            view: "guitar".into(),
            volume: 0.4,
        };
        let (path, project) = create_on_disk(
            &base,
            "Practice",
            &source,
            None,
            session(loops),
            workspace,
            &materials,
            &[fs::canonicalize(&cache).unwrap()],
            |_, _| {},
        )
        .unwrap();
        let root = path.parent().unwrap();
        assert_eq!(
            fs::read(inside(root, &project.media.file).unwrap()).unwrap(),
            b"the original recording"
        );
        assert_eq!(project.session.speed, 0.75);
        assert_ne!(project.workspace.material_id.as_ref().unwrap(), &gp_id);
        assert_eq!(
            project.workspace.song_material_id,
            project.workspace.material_id
        );
        assert!(!fs::read_to_string(&path)
            .unwrap()
            .contains(&base.to_string_lossy().to_string()));
        for id in refs(&project) {
            assert!(!read_material(root, id)
                .unwrap()
                .to_string()
                .contains(&base.to_string_lossy().to_string()));
        }
        assert_eq!(
            fs::read(root.join(format!("assets/notation/{:x}.gp5", Sha256::digest(gp)))).unwrap(),
            gp
        );
        assert_eq!(
            fs::read(root.join(format!("assets/notation/{:x}.mid", Sha256::digest(midi)))).unwrap(),
            midi
        );
        fs::remove_file(&source).unwrap();
        fs::remove_file(&stem).unwrap();
        let moved = base.join("Moved");
        assert_eq!(root.parent(), Some(base.as_path()));
        assert_eq!(moved.parent(), Some(base.as_path()));
        fs::rename(root, &moved).unwrap();
        let (path, loaded) = project_at(&moved.join(MANIFEST)).unwrap();
        let root = path.parent().unwrap();
        assert_eq!(loaded.session.loops.len(), 2);
        assert_eq!(loaded.workspace.selected_loop_id.as_deref(), Some("guitar"));
        let restored = resolve_material(
            root,
            read_material(root, loaded.workspace.material_id.as_ref().unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(
            STANDARD
                .decode(restored["score"]["gp"].as_str().unwrap())
                .unwrap(),
            gp
        );
        assert_eq!(restored["score"]["notes"][0]["midi"], 66);
        assert_eq!(restored["score"]["notes"][0]["position"]["fret"], 2);
        assert_eq!(restored["scoreState"]["alignment"]["mediaStart"], 8);
        assert_eq!(
            fs::read(restored["analysis"]["stems"][0]["path"].as_str().unwrap()).unwrap(),
            b"isolated guitar"
        );
        let stable = save_material(root, &[], restored.clone()).unwrap();
        assert_eq!(Some(&stable), loaded.workspace.material_id.as_ref());
        let mut edited = restored;
        edited["score"]["notes"][0]["midi"] = json!(67);
        let edited_id = save_material(root, &[], edited).unwrap();
        assert_ne!(edited_id, stable);
        assert_eq!(
            read_material(root, &stable).unwrap()["score"]["notes"][0]["midi"],
            66
        );
        let mut updated = loaded;
        updated.workspace.material_id = Some(edited_id);
        write_project(&path, &updated).unwrap();
        let (_, reopened) = project_at(&path).unwrap();
        assert_eq!(
            read_material(root, reopened.workspace.material_id.as_ref().unwrap()).unwrap()["score"]
                ["notes"][0]["midi"],
            67
        );
    }
    #[test]
    fn invalid_update_keeps_last_complete_manifest_and_corruption_is_reported() {
        let scratch = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(scratch.path()).unwrap();
        let source = base.join("song.wav");
        fs::write(&source, b"audio").unwrap();
        let (path, mut project) = create_on_disk(
            &base,
            "Project",
            &source,
            None,
            session(vec![]),
            Workspace::default(),
            &base.join("legacy"),
            &[],
            |_, _| {},
        )
        .unwrap();
        let before = fs::read(&path).unwrap();
        project.workspace.material_id = Some("a".repeat(64));
        assert!(write_project(&path, &project).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        let root = path.parent().unwrap();
        let id =
            save_material(root, &[], json!({"version":1,"analysis":null,"score":null})).unwrap();
        assert!(read_material(root, &id).unwrap()["analysis"].is_null());
        fs::write(root.join(format!("materials/{id}.json")), b"broken").unwrap();
        assert!(read_material(root, &id).unwrap_err().contains("damaged"));
        for path in [
            "../song.wav",
            "/song.wav",
            "media/../../song.wav",
            "C:/song.wav",
            "media\\song.wav",
        ] {
            assert!(inside(root, path).is_err(), "{path}");
        }
        assert!(save_material(
            root,
            &[],
            json!({"version":1,"analysis":{"stems":[{"path":source}]}})
        )
        .is_err());
    }
    #[test]
    fn creation_never_overwrites_projects_and_failed_migration_leaves_no_project() {
        let scratch = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(scratch.path()).unwrap();
        let source = base.join("source.media");
        fs::write(&source, b"drop-imported-audio").unwrap();
        let (path, _) = create_on_disk(
            &base,
            "Original",
            &source,
            Some("imported.wav"),
            session(vec![]),
            Workspace::default(),
            &base.join("legacy"),
            &[],
            |_, _| {},
        )
        .unwrap();
        let before = fs::read(&path).unwrap();
        assert!(create_on_disk(
            &base,
            "Original",
            &source,
            Some("imported.wav"),
            session(vec![]),
            Workspace::default(),
            &base.join("legacy"),
            &[],
            |_, _| {}
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        let bad = Workspace {
            material_id: Some("a".repeat(64)),
            ..Workspace::default()
        };
        assert!(create_on_disk(
            &base,
            "Failed",
            &source,
            Some("imported.wav"),
            session(vec![]),
            bad,
            &base.join("legacy"),
            &[],
            |_, _| {}
        )
        .is_err());
        assert!(!base.join("Failed").exists());
        assert!(!fs::read_dir(&base).unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".loopstudio-new-")));
        for bad in [
            "..",
            "../escape",
            "CON",
            "LPT1.demo",
            "bad:name",
            "trailing.",
        ] {
            assert!(folder_name(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn canonical_gp7_is_saved_as_gp_even_when_the_import_name_was_midi() {
        let scratch = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(scratch.path()).unwrap();
        let gp = include_bytes!("../../src/fixtures/editor-loop.gp");
        let midi = b"original midi bytes";
        for name in ["import.mid", "import.gp"] {
            let value = json!({"version":1,"analysis":null,"score":{"id":"loop-score","name":name,"gpFormat":"gp7","gp":STANDARD.encode(gp),"midi":STANDARD.encode(midi),"notes":[{"midi":69,"time":0,"duration":0.5,"track":0,"velocity":0.8}]},"scoreState":null,"analysisTrack":0,"offset":8});
            let id = save_material(&root, &[], value.clone()).unwrap();
            let file = root.join(format!("assets/notation/{:x}.gp", Sha256::digest(gp)));
            assert_eq!(fs::read(&file).unwrap(), gp);
            assert!(!root
                .join(format!("assets/notation/{:x}.mid", Sha256::digest(gp)))
                .exists());
            assert_eq!(
                fs::read(root.join(format!("assets/notation/{:x}.mid", Sha256::digest(midi))))
                    .unwrap(),
                midi
            );
            assert_eq!(read_material(&root, &id).unwrap(), value);
        }
    }

    #[test]
    fn external_editor_uses_a_validated_project_and_moves_with_it() {
        let temporary = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temporary.path()).unwrap();
        let source = base.join("recording.wav");
        fs::write(&source, b"media").unwrap();
        let (path, _) = create_on_disk(
            &base,
            "External",
            &source,
            None,
            session(vec![]),
            Workspace::default(),
            &base.join("legacy"),
            &[],
            |_, _| {},
        )
        .unwrap();
        let directory = external_editor_dir(path.to_str().unwrap()).unwrap();
        assert_eq!(
            directory,
            path.parent().unwrap().join("assets/external-editor")
        );
        fs::write(directory.join("test.gp"), b"score").unwrap();
        let moved = base.join("Moved");
        fs::rename(path.parent().unwrap(), &moved).unwrap();
        let directory = external_editor_dir(moved.join(MANIFEST).to_str().unwrap()).unwrap();
        assert_eq!(fs::read(directory.join("test.gp")).unwrap(), b"score");
        let invalid = base.join("invalid.loopstudio");
        fs::write(&invalid, b"{}").unwrap();
        assert!(external_editor_dir(invalid.to_str().unwrap()).is_err());
    }
    fn cleanup_project(name: &str) -> (tempfile::TempDir, PathBuf, Project, PathBuf, Vec<PathBuf>) {
        let scratch = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(scratch.path()).unwrap();
        let source = base.join("recording.wav");
        fs::write(&source, b"recording").unwrap();
        let cache = base.join("cache");
        fs::create_dir(&cache).unwrap();
        let allowed = vec![fs::canonicalize(&cache).unwrap()];
        let (path, project) = create_on_disk(
            &base,
            name,
            &source,
            None,
            session(vec![]),
            Workspace::default(),
            &base.join("no-global-materials"),
            &allowed,
            |_, _| {},
        )
        .unwrap();
        (scratch, path, project, cache, allowed)
    }
    #[test]
    fn deleting_takes_only_the_projects_own_files() {
        let (_scratch, path, project, _cache, _allowed) = cleanup_project("Delete me");
        let root = path.parent().unwrap().to_path_buf();
        fs::write(root.join("my notes.txt"), b"keep").unwrap();
        fs::create_dir_all(root.join("materials")).unwrap();
        let (folder, parts) = project_parts(&path, &project).unwrap();
        assert_eq!(folder, root);
        assert!(parts.contains(&path));
        assert!(parts.contains(&root.join("materials")));
        assert!(parts.contains(&root.join("media/recording.wav")));
        assert!(!parts.contains(&root.join("my notes.txt")));
        // Any other .loopstudio file is refused: its folder may hold anything.
        let other = root.join("other.loopstudio");
        fs::copy(&path, &other).unwrap();
        assert!(project_parts(&other, &project).is_err());
    }
    #[test]
    fn forgetting_keeps_the_other_projects() {
        let scratch = tempfile::tempdir().unwrap();
        let index = scratch.path().join("projects.json");
        let entry = |path: &str| RecentProject {
            path: path.into(),
            name: path.into(),
            media_name: "song.mp3".into(),
            loop_count: 0,
            updated_at: 1,
        };
        atomic_write(
            &index,
            &serde_json::to_vec(&vec![entry("a"), entry("b"), entry("c")]).unwrap(),
        )
        .unwrap();
        forget(&index, &["b".into(), "gone".into()]).unwrap();
        let left: Vec<_> = list_recent(&index)
            .unwrap()
            .into_iter()
            .map(|e| e.path)
            .collect();
        assert_eq!(left, ["a", "c"]);
    }
    #[test]
    fn lists_every_project_of_the_folder_and_remembered_ones_from_elsewhere() {
        let (_scratch, path, _project, _cache, allowed) = cleanup_project("In the folder");
        let base = path.parent().unwrap().parent().unwrap().to_path_buf();
        let other = tempfile::tempdir().unwrap();
        let (outside, _) = create_on_disk(
            other.path(),
            "Outside",
            &base.join("In the folder/media/recording.wav"),
            None,
            session(vec![]),
            Workspace::default(),
            &base.join("no-global-materials"),
            &allowed,
            |_, _| {},
        )
        .unwrap();
        let entry = |path: &Path, updated_at| RecentProject {
            path: path.to_string_lossy().into_owned(),
            name: "x".into(),
            media_name: "song.mp3".into(),
            loop_count: 0,
            updated_at,
        };
        // A folder without a project file and one still being created do not count.
        fs::create_dir_all(base.join("Notes")).unwrap();
        fs::create_dir_all(base.join(".loopstudio-new-1")).unwrap();
        fs::copy(&path, base.join(".loopstudio-new-1").join(MANIFEST)).unwrap();
        let remembered = vec![
            entry(&outside, 5),
            entry(&base.join("Deleted/project.loopstudio"), 4),
            entry(Path::new("/unplugged/Song/project.loopstudio"), 3),
        ];
        let list = all_projects(remembered.clone(), &base, true);
        let shown: Vec<_> = list
            .iter()
            .map(|p| (p.project.name.as_str(), p.missing, p.elsewhere))
            .collect();
        assert_eq!(
            shown,
            [
                ("In the folder", false, false),
                ("x", false, true),
                ("x", true, true)
            ]
        );
        assert_eq!(all_projects(remembered, &base, false).len(), 2);
        // Remembered and in the folder: once, with the last use.
        let list = all_projects(vec![entry(&path, 7)], &base, true);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].project.updated_at, 7);
        assert!(!list[0].elsewhere);
    }
    fn stem_material(stem: &Path, offset: f64) -> Value {
        json!({"version":1,"analysis":{"start":0,"end":2,"stems":[{"id":4,"path":stem,"notes":[]}]},"score":null,"scoreState":null,"analysisTrack":4,"offset":offset})
    }
    #[test]
    fn cleanup_removes_only_unreferenced_snapshots_and_stems() {
        let (_scratch, path, mut project, cache, allowed) = cleanup_project("Cleanup");
        let root = path.parent().unwrap().to_path_buf();
        // An old WAV stem goes, a current Ogg Vorbis stem stays.
        let (old_stem, new_stem) = (cache.join("old.wav"), cache.join("new.ogg"));
        fs::write(&old_stem, b"old guitar").unwrap();
        fs::write(&new_stem, b"new guitar").unwrap();
        let old = save_material(&root, &allowed, stem_material(&old_stem, 0.)).unwrap();
        let current = save_material(&root, &allowed, stem_material(&new_stem, 1.)).unwrap();
        let orphan = save_material(
            &root,
            &allowed,
            json!({"version":1,"analysis":null,"score":null,"scoreState":null,"analysisTrack":0,"offset":2}),
        )
        .unwrap();
        project.session.loops.push(crate::PracticeLoop {
            id: "riff".into(),
            name: "Riff".into(),
            start: 0.,
            end: 2.,
            material_id: Some(current.clone()),
            rhythm: None,
            practice: None,
            sound: None,
        });
        project.workspace.material_id = Some(current.clone());
        write_project(&path, &project).unwrap();
        fs::write(root.join("materials/notes.json"), b"not an app snapshot").unwrap();
        assert_eq!(fs::read_dir(root.join("assets/audio")).unwrap().count(), 2);

        // Freshly written files are protected by the grace period.
        assert_eq!(collect_garbage(&root, &project, CLEANUP_GRACE).unwrap(), 0);
        assert!(root.join(format!("materials/{old}.json")).exists());

        assert_eq!(collect_garbage(&root, &project, Duration::ZERO).unwrap(), 3);
        assert!(!root.join(format!("materials/{old}.json")).exists());
        assert!(!root.join(format!("materials/{orphan}.json")).exists());
        assert!(root.join("materials/notes.json").exists());
        assert_eq!(fs::read_dir(root.join("assets/audio")).unwrap().count(), 1);
        let kept = resolve_material(&root, read_material(&root, &current).unwrap()).unwrap();
        let stem = kept["analysis"]["stems"][0]["path"].as_str().unwrap();
        assert_eq!(fs::read(stem).unwrap(), b"new guitar");
        let (_, reopened) = project_at(&path).unwrap();
        assert_eq!(
            collect_garbage(&root, &reopened, Duration::ZERO).unwrap(),
            0
        );
    }
    #[test]
    fn material_with_left_out_tracks_opens_and_saves_again() {
        let scratch = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(scratch.path()).unwrap();
        let materials = root.join("materials");
        let id = legacy_material(
            &materials,
            json!({"version":1,"analysis":{"start":0,"end":5,"stems":[{"id":0,"path":"assets/audio/left-out.ogg"}]},"score":null,"scoreState":null,"offset":0}),
        );
        let opened = resolve_material(&root, read_material(&root, &id).unwrap()).unwrap();
        let path = opened["analysis"]["stems"][0]["path"].as_str().unwrap();
        assert!(Path::new(path).is_absolute());
        let saved = save_material(&root, &[], opened).unwrap();
        let again = read_material(&root, &saved).unwrap();
        assert_eq!(
            again["analysis"]["stems"][0]["path"],
            "assets/audio/left-out.ogg"
        );

        // Only separated tracks may be missing.
        let damaged = legacy_material(
            &materials,
            json!({"version":1,"analysis":{"start":0,"end":5,"stems":[{"id":0,"path":"assets/notation/gone.gp5"}]},"score":null,"scoreState":null,"offset":0}),
        );
        assert!(resolve_material(&root, read_material(&root, &damaged).unwrap()).is_err());
    }
    #[test]
    fn cleanup_removes_nothing_when_a_referenced_material_is_unreadable() {
        let (_scratch, path, mut project, cache, allowed) = cleanup_project("Damaged");
        let root = path.parent().unwrap().to_path_buf();
        let stem = cache.join("guitar.wav");
        fs::write(&stem, b"guitar").unwrap();
        let referenced = save_material(&root, &allowed, stem_material(&stem, 0.)).unwrap();
        let orphan = save_material(&root, &allowed, stem_material(&stem, 1.)).unwrap();
        project.workspace.material_id = Some(referenced.clone());
        write_project(&path, &project).unwrap();
        fs::write(
            root.join(format!("materials/{referenced}.json")),
            b"{\"damaged\":true}",
        )
        .unwrap();
        assert!(collect_garbage(&root, &project, Duration::ZERO).is_err());
        assert!(root.join(format!("materials/{orphan}.json")).exists());
        assert_eq!(fs::read_dir(root.join("assets/audio")).unwrap().count(), 1);
    }
}
