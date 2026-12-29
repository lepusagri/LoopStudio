//! Another recording for an existing project. Name, lyrics, notes, tempo and sound stay; what
//! only fits the old recording goes: loops, takes, separated tracks and its fine tuning.
//!
//! The state before is kept in the hidden folder `.previous/` (exports, the sync and the band
//! session leave it out): the project file and what was moved out of the project. The old
//! recording, note data and tracks stay where they are. Bringing it back swaps the two states,
//! so nothing done since is lost either. Only the last state is kept.
use super::*;

const DIR: &str = ".previous";
const STATE: &str = ".previous/project.json";
/// What belongs to one recording but is found by its place, so only one state can have it there.
const MOVED: [(&str, &str); 2] = [
    ("assets/takes", ".previous/takes"),
    ("assets/cover/jellyfin.jpg", ".previous/jellyfin.jpg"),
];

/// The project as it was before its recording was replaced.
pub(super) fn previous(root: &Path) -> Result<Option<Project>, String> {
    match fs::read(root.join(STATE)) {
        Ok(bytes) => parse_project(&bytes).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
/// The name of the replaced recording, while it can be brought back.
pub(super) fn previous_name(root: &Path) -> Option<String> {
    let project = previous(root).ok()??;
    inside(root, &project.media.file).ok()?;
    Some(project.media.name)
}
/// What deleting the project takes along of the state before.
pub(super) fn previous_parts(root: &Path, project: &Project) -> Vec<PathBuf> {
    let mut parts = Vec::new();
    if let Ok(Some(old)) = previous(root) {
        if old.media.file != project.media.file {
            parts.extend(inside(root, &old.media.file).ok());
        }
    }
    let dir = root.join(DIR);
    if dir.is_dir() {
        parts.push(dir);
    }
    parts
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
/// Swaps what `MOVED` names between the project and `.previous/`. When one of them cannot be
/// moved (a take is open on Windows), all are back in their old place.
fn swap_moved(root: &Path) -> Result<(), String> {
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut step = |from: PathBuf, to: PathBuf| -> Result<(), String> {
        if !exists(&from) {
            return Ok(());
        }
        fs::rename(&from, &to).map_err(|e| {
            for (from, to) in done.iter().rev() {
                let _ = fs::rename(to, from);
            }
            e.to_string()
        })?;
        done.push((from, to));
        Ok(())
    };
    for (here, there) in MOVED {
        let here = destination(root, here)?;
        let there = destination(root, there)?;
        let aside = there.with_extension("swap");
        step(here.clone(), aside.clone())?;
        step(there.clone(), here)?;
        step(aside, there)?;
    }
    Ok(())
}
/// Makes `next` the project and keeps `current` as the state before.
fn exchange(manifest: &Path, root: &Path, current: &Project, next: &Project) -> Result<(), String> {
    let before = fs::read(root.join(STATE)).ok();
    let state = destination(root, STATE)?;
    let undo = || match &before {
        Some(bytes) => drop(atomic_write(&state, bytes)),
        None => drop(fs::remove_file(&state)),
    };
    // The state before is safe before anything changes.
    atomic_write(
        &state,
        &serde_json::to_vec_pretty(current).map_err(|e| e.to_string())?,
    )?;
    if let Err(e) = swap_moved(root) {
        undo();
        return Err(e);
    }
    if let Err(e) = write_project(manifest, next) {
        let _ = swap_moved(root);
        undo();
        return Err(e);
    }
    Ok(())
}
/// A name for the new recording that no other file in `media/` has, on any system.
fn free_name(root: &Path, filename: &str) -> Result<String, String> {
    let taken: HashSet<String> = match fs::read_dir(root.join("media")) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().to_lowercase())
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => HashSet::new(),
        Err(e) => return Err(e.to_string()),
    };
    let (stem, extension) = filename.rsplit_once('.').unwrap_or((filename, ""));
    Ok((1..)
        .map(|n| match n {
            1 => filename.to_owned(),
            n => format!("{stem} ({n}).{extension}"),
        })
        .find(|name| !taken.contains(&name.to_lowercase()))
        .unwrap_or_else(|| filename.to_owned()))
}
/// The song's notes without what was found in the old recording. Older projects kept the notes
/// with their loops (see src/songMaterial.ts): the first ones found are taken over, the selected
/// loop's before the others.
fn notes_only(root: &Path, project: &Project) -> Result<Option<String>, String> {
    let workspace = match &project.workspace.material_id {
        Some(id) => Some(read_material(root, id)?),
        None => None,
    };
    let has_score = |m: &Value| m["score"].is_object();
    let mut material = workspace.clone();
    if !workspace.as_ref().is_some_and(has_score) {
        let selected = project.workspace.selected_loop_id.as_deref();
        let loops = &project.session.loops;
        let first = loops.iter().filter(|l| Some(l.id.as_str()) == selected);
        let rest = loops.iter().filter(|l| Some(l.id.as_str()) != selected);
        let found = first
            .chain(rest)
            .filter_map(|l| l.material_id.as_deref())
            .filter_map(|id| read_material(root, id).ok())
            .find(has_score);
        if found.is_some() {
            material = found;
        }
    }
    let Some(mut material) = material else {
        return Ok(None);
    };
    material["analysis"] = Value::Null;
    // The link of the notes with an A/B passage of the old recording.
    if material["scoreState"].is_object() {
        material["scoreState"]["alignment"] = Value::Null;
    }
    save_material(root, &[], material).map(Some)
}

fn replace_on_disk(
    path: &Path,
    source: &Path,
    media_name: Option<&str>,
    mut progress: impl FnMut(u64, u64),
) -> Result<(PathBuf, Project), String> {
    let (manifest, current) = project_at(path)?;
    ensure_unlocked(&current)?;
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
        .to_path_buf();
    let Recording {
        source,
        filename,
        kind,
    } = recording(source, media_name)?;
    let older = previous(&root).ok().flatten();
    let file = format!("media/{}", free_name(&root, &filename)?);
    let mut next = current.clone();
    next.media = ProjectMedia {
        file: file.clone(),
        name: filename,
        kind: kind.into(),
    };
    next.session.loops.clear();
    next.session.cents = None;
    next.workspace.material_id = notes_only(&root, &current)?;
    next.workspace.song_material_id = None;
    next.workspace.selected_loop_id = None;
    next.workspace.a = None;
    next.workspace.b = None;
    next.workspace.looping = false;
    next.updated_at = now();
    let target = destination(&root, &file)?;
    let copied = copy_recording(&source, &target, &mut progress).and_then(|()| {
        // The state before the last one goes now. Its takes must not come back with this one.
        let aside = root.join(".previous-old");
        let _ = fs::remove_dir_all(&aside);
        let dir = root.join(DIR);
        if exists(&dir) {
            fs::rename(&dir, &aside).map_err(|e| e.to_string())?;
        }
        let result = exchange(&manifest, &root, &current, &next);
        if result.is_err() && exists(&aside) {
            let _ = fs::remove_dir_all(&dir);
            let _ = fs::rename(&aside, &dir);
        }
        let _ = fs::remove_dir_all(&aside);
        result
    });
    if let Err(e) = copied {
        let _ = fs::remove_file(&target);
        return Err(e);
    }
    if let Some(older) = older.filter(|o| o.media.file != current.media.file) {
        if let Ok(old) = inside(&root, &older.media.file) {
            let _ = fs::remove_file(old);
        }
    }
    Ok((manifest, next))
}
fn restore_on_disk(path: &Path) -> Result<(PathBuf, Project), String> {
    let (manifest, current) = project_at(path)?;
    ensure_unlocked(&current)?;
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?;
    let mut next = previous(root)?.ok_or(crate::tr!(
        "There is no earlier recording to go back to.",
        "Es gibt keine frühere Aufnahme, zu der du zurück kannst."
    ))?;
    inside(root, &next.media.file)?;
    next.updated_at = now();
    exchange(&manifest, root, &current, &next)?;
    Ok((manifest, next))
}

/// Replaces a project's recording and answers the project like `open_project`.
#[tauri::command]
pub async fn replace_recording(
    app: tauri::AppHandle,
    path: String,
    source: String,
    media_name: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let (path, project) = replace_on_disk(
            Path::new(&path),
            Path::new(&source),
            media_name.as_deref(),
            |copied, total| {
                let _ = app.emit(
                    "project-progress",
                    json!({
                        "percent": 100.0 * copied as f64 / total.max(1) as f64,
                        "message": crate::tr!(
                            "Copying the recording into the project …",
                            "Aufnahme wird ins Projekt kopiert …"
                        ),
                    }),
                );
            },
        )?;
        response(&app, &path, &project)
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Brings the replaced recording back, with the loops, takes and tracks it had.
#[tauri::command]
pub async fn restore_recording(app: tauri::AppHandle, path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let (path, project) = restore_on_disk(Path::new(&path))?;
        response(&app, &path, &project)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn material(root: &Path, value: Value) -> String {
        save_material(root, &[], value).unwrap()
    }
    /// A project with a loop, notes, a separated track, a take and a Jellyfin picture.
    fn song() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let scratch = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(scratch.path()).unwrap();
        fs::write(base.join("wrong.mp3"), b"wrong song").unwrap();
        fs::write(base.join("right.mp4"), b"right song").unwrap();
        let session = serde_json::from_value(json!({
            "key": "x", "loops": [], "speed": 0.8, "offset": 1.5, "lyrics": "[00:01.00]La", "cents": 12.0
        }))
        .unwrap();
        let (manifest, mut project) = create_on_disk(
            &base,
            "Song",
            &base.join("wrong.mp3"),
            None,
            session,
            Workspace::default(),
            &base,
            &[],
            |_, _| {},
        )
        .unwrap();
        let root = manifest.parent().unwrap().to_path_buf();
        let stem = format!("assets/audio/{}.ogg", "a".repeat(64));
        for (file, data) in [
            (stem.as_str(), "stem"),
            ("assets/takes/takes.json", "takes"),
            ("assets/cover/jellyfin.jpg", "wrong cover"),
            ("assets/cover/own.jpg", "own"),
        ] {
            fs::write(destination(&root, file).unwrap(), data).unwrap();
        }
        let stems = json!({"start":0,"end":9,"stems":[{"id":1,"path":stem}]});
        let notes = material(
            &root,
            json!({"version":1,"analysis":stems,"score":{"id":"s","name":"riff"},
                "scoreState":{"track":2,"alignment":{"mediaStart":1,"mediaEnd":2}},"offset":0}),
        );
        project.session.loops = serde_json::from_value(
            json!([{"id":"l","name":"Riff","start":1.0,"end":2.0,"materialId":notes}]),
        )
        .unwrap();
        project.workspace.song_material_id = Some(material(
            &root,
            json!({"version":1,"analysis":stems,"score":null}),
        ));
        project.workspace.selected_loop_id = Some("l".into());
        project.workspace.a = Some(1.);
        project.workspace.b = Some(2.);
        project.workspace.looping = true;
        write_project(&manifest, &project).unwrap();
        (scratch, base, manifest)
    }
    fn json_of(manifest: &Path) -> Value {
        let mut value = serde_json::to_value(project_at(manifest).unwrap().1).unwrap();
        value.as_object_mut().unwrap().remove("updatedAt");
        value
    }

    #[test]
    fn replacing_keeps_the_notes_and_drops_what_fits_only_the_old_recording() {
        let (_scratch, base, manifest) = song();
        let root = manifest.parent().unwrap();
        replace_on_disk(&manifest, &base.join("right.mp4"), None, |_, _| {}).unwrap();
        let (_, project) = project_at(&manifest).unwrap();
        assert_eq!(project.media.name, "right.mp4");
        assert_eq!(project.media.kind, "video");
        assert_eq!(
            fs::read(inside(root, &project.media.file).unwrap()).unwrap(),
            b"right song"
        );
        assert!(project.session.loops.is_empty());
        assert_eq!(project.session.lyrics.as_deref(), Some("[00:01.00]La"));
        assert_eq!(project.session.speed, 0.8);
        assert_eq!(project.session.cents, None);
        assert_eq!(project.workspace.song_material_id, None);
        assert_eq!((project.workspace.a, project.workspace.b), (None, None));
        // The score came from the loop, as in older projects.
        let notes = read_material(root, project.workspace.material_id.as_ref().unwrap()).unwrap();
        assert_eq!(notes["score"]["name"], "riff");
        assert_eq!(notes["scoreState"]["track"], 2);
        assert!(notes["scoreState"]["alignment"].is_null() && notes["analysis"].is_null());
        assert!(!root.join("assets/takes").exists());
        assert!(!root.join("assets/cover/jellyfin.jpg").exists());
        assert!(root.join("assets/cover/own.jpg").exists());
        assert_eq!(previous_name(root).as_deref(), Some("wrong.mp3"));
        // Neither the old recording nor its tracks go into an export.
        let files = export_parts(&manifest, true).unwrap().files;
        assert!(files.iter().all(|f| !f.0.contains(".previous")
            && !f.0.contains("wrong")
            && !f.0.contains("audio")));
    }
    #[test]
    fn the_cleanup_keeps_the_state_before_and_going_back_restores_all_of_it() {
        let (_scratch, base, manifest) = song();
        let root = manifest.parent().unwrap();
        let before = json_of(&manifest);
        replace_on_disk(&manifest, &base.join("right.mp4"), None, |_, _| {}).unwrap();
        let after = json_of(&manifest);
        fs::create_dir_all(root.join("assets/takes")).unwrap();
        fs::write(root.join("assets/takes/takes.json"), b"new takes").unwrap();
        let (_, project) = project_at(&manifest).unwrap();
        assert_eq!(collect_garbage(root, &project, Duration::ZERO).unwrap(), 0);
        restore_on_disk(&manifest).unwrap();
        assert_eq!(json_of(&manifest), before);
        assert_eq!(
            fs::read(root.join("assets/takes/takes.json")).unwrap(),
            b"takes"
        );
        assert!(root.join("assets/cover/jellyfin.jpg").exists());
        assert!(root
            .join(format!("assets/audio/{}.ogg", "a".repeat(64)))
            .exists());
        // And forward again, with what was recorded in between.
        assert_eq!(previous_name(root).as_deref(), Some("right.mp4"));
        restore_on_disk(&manifest).unwrap();
        assert_eq!(json_of(&manifest), after);
        assert_eq!(
            fs::read(root.join("assets/takes/takes.json")).unwrap(),
            b"new takes"
        );
        assert!(!root.join("assets/cover/jellyfin.jpg").exists());
    }
    #[test]
    fn a_second_replacement_drops_the_state_before_the_last() {
        let (_scratch, base, manifest) = song();
        let root = manifest.parent().unwrap();
        // The same name as the recording that is there.
        let again = base.join("other");
        fs::create_dir(&again).unwrap();
        fs::write(again.join("WRONG.mp3"), b"second").unwrap();
        replace_on_disk(&manifest, &again.join("WRONG.mp3"), None, |_, _| {}).unwrap();
        assert_eq!(json_of(&manifest)["media"]["file"], "media/WRONG (2).mp3");
        assert_eq!(json_of(&manifest)["media"]["name"], "WRONG.mp3");
        assert_eq!(
            fs::read(root.join("media/wrong.mp3")).unwrap(),
            b"wrong song"
        );
        replace_on_disk(&manifest, &base.join("right.mp4"), None, |_, _| {}).unwrap();
        assert!(!root.join("media/wrong.mp3").exists());
        assert!(!root.join(".previous/takes").exists() && !root.join(".previous-old").exists());
        restore_on_disk(&manifest).unwrap();
        assert_eq!(json_of(&manifest)["media"]["name"], "WRONG.mp3");
        let (_, project) = project_at(&manifest).unwrap();
        let (_, parts) = project_parts(&manifest, &project).unwrap();
        assert!(parts.contains(&root.join("media/right.mp4")));
        assert!(parts.contains(&root.join(".previous")));
    }
    #[test]
    fn a_failed_replacement_changes_nothing() {
        let (_scratch, base, manifest) = song();
        let root = manifest.parent().unwrap();
        fs::write(base.join("text.txt"), b"no music").unwrap();
        let before = fs::read(&manifest).unwrap();
        for bad in ["text.txt", "missing.mp3"] {
            assert!(replace_on_disk(&manifest, &base.join(bad), None, |_, _| {}).is_err());
        }
        assert!(restore_on_disk(&manifest).is_err());
        assert_eq!(fs::read(&manifest).unwrap(), before);
        assert!(root.join("assets/takes/takes.json").exists());
        assert_eq!(fs::read_dir(root.join("media")).unwrap().count(), 1);
    }
}
