//! Passing projects and setlists on to other people: one `.lspack` file (a ZIP archive) with a
//! `pack.json` and the files of every project under `projects/<n>/`. Recordings and tracks are
//! already compressed, so the archive stores everything as it is; that keeps export and import
//! as fast as copying. Every file carries its SHA-256, checked while it is unpacked.
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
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
// Export

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEstimate {
    bytes: u64,
    takes_bytes: u64,
    /// Projects that cannot be exported (folder missing or damaged), by path.
    missing: Vec<String>,
    warnings: Vec<String>,
}

/// Size of an export, for the question before it.
#[tauri::command]
pub async fn export_estimate(
    paths: Vec<String>,
    with_takes: bool,
) -> Result<ExportEstimate, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut estimate = ExportEstimate {
            bytes: 0,
            takes_bytes: 0,
            missing: vec![],
            warnings: vec![],
        };
        let mut seen = HashSet::new();
        for path in paths {
            if !seen.insert(path.clone()) {
                continue;
            }
            match crate::projects::export_parts(Path::new(&path), with_takes) {
                Ok(parts) => {
                    estimate.bytes += parts.files.iter().map(|f| f.2).sum::<u64>();
                    estimate.takes_bytes += parts.takes_bytes;
                    estimate.warnings.extend(parts.warnings);
                }
                Err(_) => estimate.missing.push(path),
            }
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
#[tauri::command]
pub async fn export_pack(
    app: tauri::AppHandle,
    paths: Vec<String>,
    setlist_name: Option<String>,
    with_takes: bool,
    destination: String,
) -> Result<ExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_pack(
            Some(&app),
            &paths,
            setlist_name.as_deref(),
            with_takes,
            Path::new(&destination),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn write_pack(
    app: Option<&tauri::AppHandle>,
    paths: &[String],
    setlist_name: Option<&str>,
    with_takes: bool,
    destination: &Path,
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
    let parent = destination
        .parent()
        .ok_or(crate::tr!("Target folder missing", "Zielordner fehlt"))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let mut zip = ZipWriter::new(std::io::BufWriter::with_capacity(1 << 20, temp));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(true);
    let total = parts.iter().flat_map(|p| p.files.iter().map(|f| f.2)).sum();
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
    let pack = Pack {
        format: FORMAT.into(),
        version: 1,
        created_at: now(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        setlist,
        projects,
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
fn free_folder(parent: &Path, name: &str) -> PathBuf {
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
/// song data and every file of the pack with the same content.
fn same_version(
    archive: &mut ZipArchive<fs::File>,
    index: usize,
    project: &PackProject,
    manifest: &Path,
) -> bool {
    let Some(root) = manifest.parent() else {
        return false;
    };
    let mut theirs = Vec::new();
    let read = archive
        .by_name(&format!("projects/{index}/{}", project.project))
        .ok()
        .map(|mut entry| entry.read_to_end(&mut theirs).is_ok());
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
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackPreview {
    setlist: Option<PackSetlist>,
    projects: Vec<PreviewProject>,
    bytes: u64,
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
        preview(Path::new(&path), Path::new(&parent), &known)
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
) -> Result<PackPreview, String> {
    let (mut archive, pack) = read_pack(path)?;
    let mut projects = Vec::new();
    for (index, project) in pack.projects.iter().enumerate() {
        let candidates = candidates(project, parent, known);
        let same = candidates
            .iter()
            .find(|c| same_version(&mut archive, index, project, c));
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
        let result = unpack(Some(&app), Path::new(&path), Path::new(&parent), &choices)?;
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
) -> Result<ImportResult, String> {
    let (mut archive, pack) = read_pack(path)?;
    if choices.len() != pack.projects.len() {
        return Err(crate::tr!("Invalid import choice", "Ungültige Importauswahl").into());
    }
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let parent = fs::canonicalize(parent).map_err(|e| e.to_string())?;
    let total = pack
        .projects
        .iter()
        .zip(choices)
        .filter(|(_, c)| matches!(c.choice, Choice::Copy | Choice::Replace))
        .flat_map(|(p, _)| p.files.iter().map(|f| f.size))
        .sum();
    let mut progress = Progress {
        app,
        phase: "import",
        done: 0,
        total,
        name: String::new(),
        last: Instant::now(),
    };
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
                unpack_over(&mut archive, index, project, &root, &mut progress)?;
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

/// Unpacks one file of the pack to `target` through a temporary file next to it, checking size
/// and SHA-256.
fn unpack_file(
    archive: &mut ZipArchive<fs::File>,
    index: usize,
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
    let mut entry = archive
        .by_name(&format!("projects/{index}/{}", file.path))
        .map_err(|_| damaged())?;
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
    progress: &mut Progress,
) -> Result<PathBuf, String> {
    let work = tempfile::Builder::new()
        .prefix(".import-")
        .tempdir_in(parent)
        .map_err(|e| e.to_string())?;
    let root = fs::canonicalize(work.path()).map_err(|e| e.to_string())?;
    for file in &project.files {
        let target = crate::projects::destination(&root, &file.path)?;
        unpack_file(archive, index, file, &target, progress)?;
    }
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
        unpack_file(archive, index, file, &target, progress)?;
    }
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
        let result = write_pack(None, &paths, Some("Probe"), false, &pack).unwrap();
        assert_eq!(result.projects, 2);

        let target = theirs.path().join("Projekte");
        let first = preview(&pack, &target, &[]).unwrap();
        assert_eq!(first.setlist.as_ref().unwrap().songs, vec![0, 1, 0]);
        assert!(first.projects.iter().all(|p| p.status == "new"));
        let imported = unpack(None, &pack, &target, &choices(&first, Choice::Copy)).unwrap();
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
        let again = preview(&pack, &target, &[]).unwrap();
        assert!(again.projects.iter().all(|p| p.status == "same"));
        let kept = unpack(None, &pack, &target, &choices(&again, Choice::Copy)).unwrap();
        assert_eq!(kept.projects, imported.projects);

        // A changed song: offered as different, imported as a copy beside it or over it.
        fs::write(
            mine.path().join("Song B/media/song.mp3"),
            b"new take of the song",
        )
        .unwrap();
        write_pack(None, &paths, Some("Probe"), false, &pack).unwrap();
        let changed = preview(&pack, &target, &[]).unwrap();
        assert_eq!(changed.projects[0].status, "same");
        assert_eq!(changed.projects[1].status, "different");
        let copied = unpack(None, &pack, &target, &choices(&changed, Choice::Copy)).unwrap();
        assert!(copied.projects[1].as_ref().unwrap().contains("Song B (2)"));
        let song_b = PathBuf::from(imported.projects[1].clone().unwrap());
        let root_b = song_b.parent().unwrap();
        fs::create_dir_all(root_b.join("assets/takes")).unwrap();
        fs::write(root_b.join("assets/takes/1.flac"), b"their take").unwrap();
        let replaced = unpack(None, &pack, &target, &choices(&changed, Choice::Replace)).unwrap();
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
        )
        .unwrap();
        // Flip one byte of the recording inside the archive (stored, so it is there as it is).
        let mut bytes = fs::read(&pack).unwrap();
        let at = bytes.windows(9).position(|w| w == b"recording").unwrap();
        bytes[at] = b'R';
        fs::write(&pack, bytes).unwrap();
        let first = preview(&pack, theirs.path(), &[]).unwrap();
        assert!(unpack(None, &pack, theirs.path(), &choices(&first, Choice::Copy)).is_err());
        assert_eq!(fs::read_dir(theirs.path()).unwrap().count(), 0);
    }
}
