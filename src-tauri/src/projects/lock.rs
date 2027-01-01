//! A locked project is only for practising. The interface asks before preparing; here a save
//! keeps everything that was prepared, whatever the interface sends. There is no password: the
//! lock guards against slips, and it is part of the project file, so the sync takes it along.
use super::*;

/// For everything that changes a project other than practising.
pub(crate) fn ensure_unlocked(project: &Project) -> Result<(), String> {
    if project.locked {
        return Err(crate::tr!(
            "The project is locked. Unlock it to change it.",
            "Das Projekt ist verriegelt. Zum Ändern musst du es entriegeln."
        )
        .into());
    }
    Ok(())
}
pub(crate) fn ensure_unlocked_at(path: &Path) -> Result<(), String> {
    ensure_unlocked(&project_at(path)?.1)
}
/// Whether the project file at `path` is locked, without checking the rest of it.
pub(super) fn is_locked(path: &Path) -> bool {
    #[derive(Deserialize)]
    struct Lock {
        #[serde(default)]
        locked: bool,
    }
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Lock>(&bytes).ok())
        .is_some_and(|lock| lock.locked)
}
/// Takes over what a save brings: everything, or from a locked project only how it is practised:
/// tempo and fine tuning, each loop's practice settings and the last position.
pub(super) fn take_over(
    project: &mut Project,
    session: crate::PracticeSession,
    workspace: Workspace,
) {
    if !project.locked {
        project.session = session;
        project.workspace = workspace;
        return;
    }
    project.session.speed = session.speed;
    project.session.cents = session.cents;
    project.session.ear_voice = session.ear_voice;
    for mine in &mut project.session.loops {
        if let Some(theirs) = session.loops.iter().find(|l| l.id == mine.id) {
            mine.practice = theirs.practice.clone();
        }
    }
    project.workspace = Workspace {
        material_id: project.workspace.material_id.take(),
        song_material_id: project.workspace.song_material_id.take(),
        selected_loop_id: workspace
            .selected_loop_id
            .filter(|id| project.session.loops.iter().any(|l| &l.id == id)),
        ..workspace
    };
}
fn lock_on_disk(path: &Path, locked: bool) -> Result<(), String> {
    let (path, mut project) = project_at(path)?;
    // The save time stays: locking is not practising and must not move the song up the list.
    project.locked = locked;
    write_project(&path, &project)
}
/// Locks a project against changes, or unlocks it.
#[tauri::command]
pub async fn lock_project(app: tauri::AppHandle, path: String, locked: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        lock_on_disk(Path::new(&path), locked)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(value: Value) -> crate::PracticeSession {
        serde_json::from_value(value).unwrap()
    }
    fn practice(speed: f64) -> Value {
        json!({
            "speed": speed, "semitones": 0,
            "trainer": {"enabled": false, "start": 0.7, "target": 1.0, "step": 0.05, "every": 4},
            "countIn": {"enabled": false, "bars": 1}
        })
    }
    fn song() -> (tempfile::TempDir, PathBuf) {
        let scratch = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(scratch.path()).unwrap();
        fs::write(base.join("song.mp3"), b"song").unwrap();
        let (manifest, _) = create_on_disk(
            &base,
            "Song",
            &base.join("song.mp3"),
            None,
            session(json!({
                "key": "x", "speed": 1.0, "offset": 0.0, "lyrics": "La",
                "loops": [
                    {"id": "a", "name": "Solo", "start": 1.0, "end": 2.0, "practice": practice(0.8)},
                    {"id": "b", "name": "Riff", "start": 3.0, "end": 4.0}
                ]
            })),
            Workspace::default(),
            &base.join("cache"),
            &[],
            |_, _| {},
        )
        .unwrap();
        (scratch, manifest)
    }

    #[test]
    fn a_locked_project_only_takes_practising() {
        let (_scratch, manifest) = song();
        assert!(!is_locked(&manifest));
        lock_on_disk(&manifest, true).unwrap();
        assert!(is_locked(&manifest));
        assert!(ensure_unlocked_at(&manifest).is_err());

        let (_, mut project) = project_at(&manifest).unwrap();
        let changed = session(json!({
            "key": "x", "speed": 0.6, "offset": 9.0, "cents": 5.0, "lyrics": "changed", "earVoice": "guitar",
            "loops": [
                {"id": "a", "name": "Other", "start": 1.5, "end": 2.5, "practice": practice(0.9)},
                {"id": "new", "name": "New", "start": 5.0, "end": 6.0}
            ]
        }));
        let workspace = Workspace {
            material_id: Some("0".repeat(64)),
            selected_loop_id: Some("new".into()),
            volume: 0.3,
            ..Workspace::default()
        };
        take_over(&mut project, changed, workspace);
        write_project(&manifest, &project).unwrap();

        let (_, saved) = project_at(&manifest).unwrap();
        assert!(saved.locked);
        assert_eq!(saved.session.lyrics.as_deref(), Some("La"));
        assert_eq!(saved.session.offset, 0.0);
        let loops: Vec<_> = saved
            .session
            .loops
            .iter()
            .map(|l| (l.id.as_str(), l.name.as_str(), l.start, l.end))
            .collect();
        assert_eq!(loops, [("a", "Solo", 1.0, 2.0), ("b", "Riff", 3.0, 4.0)]);
        assert_eq!(saved.workspace.material_id, None);
        assert_eq!(saved.workspace.selected_loop_id, None);
        // How it is practised is kept.
        assert_eq!(saved.session.speed, 0.6);
        assert_eq!(saved.session.cents, Some(5.0));
        assert_eq!(saved.session.ear_voice.as_deref(), Some("guitar"));
        assert_eq!(saved.session.loops[0].practice.as_ref().unwrap().speed, 0.9);
        assert_eq!(saved.workspace.volume, 0.3);
    }
    #[test]
    fn an_unlocked_project_takes_everything_again() {
        let (_scratch, manifest) = song();
        lock_on_disk(&manifest, true).unwrap();
        lock_on_disk(&manifest, false).unwrap();
        ensure_unlocked_at(&manifest).unwrap();
        // Unlocked files look like those of older versions.
        assert!(!fs::read_to_string(&manifest).unwrap().contains("locked"));
        let (_, mut project) = project_at(&manifest).unwrap();
        let next = session(json!({"key": "x", "loops": [], "speed": 1.0, "offset": 0.0}));
        take_over(&mut project, next, Workspace::default());
        assert!(project.session.loops.is_empty());
    }
}
