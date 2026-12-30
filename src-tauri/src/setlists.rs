//! Setlists: the order of songs for a rehearsal. The interface works on its own copy
//! (`src/setlist.ts`); this file is the lasting one, so the sync with the PC can read and change
//! setlists while the interface shows something else.
//!
//! A song names its project by path on this device and by the project's sync ID (the hidden file
//! in its folder, see `home_sync`), which is the same on every device. A song whose project is
//! not on this device has an ID and no path.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager};

const FILE: &str = "setlists.json";
/// As in `src/setlist.ts`.
const MAX_SONGS: usize = 200;
const MAX_NAME: usize = 80;
const MAX_SETLISTS: usize = 500;

/// Every read-change-write of the file: the interface and a device's sync can come at once.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Song {
    /// The project's sync ID; empty while it has none.
    #[serde(default)]
    pub id: String,
    /// The project file on this device; empty when the project is not here.
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Setlist {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub songs: Vec<Song>,
}

impl Setlist {
    /// Within the limits of the interface; `None` for an ID that cannot be one.
    pub(crate) fn checked(mut self) -> Option<Setlist> {
        let id_ok = (8..=64).contains(&self.id.len())
            && self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-');
        self.name = self.name.chars().take(MAX_NAME).collect();
        self.songs.truncate(MAX_SONGS);
        id_ok.then_some(self)
    }

    /// As it goes to another device: songs by sync ID, without paths.
    pub(crate) fn portable(&self) -> Setlist {
        Setlist {
            songs: self
                .songs
                .iter()
                .map(|song| Song {
                    id: song_id(song),
                    path: String::new(),
                    name: song.name.clone(),
                })
                .collect(),
            ..self.clone()
        }
    }

    /// The version of a setlist: its name and songs, not where they are.
    pub(crate) fn hash(&self) -> String {
        let songs: Vec<Value> = self
            .portable()
            .songs
            .iter()
            .map(|s| json!([s.id, s.name]))
            .collect();
        format!(
            "{:x}",
            Sha256::digest(json!([self.name, songs]).to_string())
        )
    }
}

/// The ID in the project's folder; the remembered one when the project is not here.
fn song_id(song: &Song) -> String {
    Path::new(&song.path)
        .parent()
        .filter(|_| !song.path.is_empty())
        .and_then(crate::home_sync::read_id)
        .unwrap_or_else(|| song.id.clone())
}

/// The setlists in the app's data folder `dir`; `None` before the interface handed them over.
/// A file that cannot be read is an error, never "no setlists": the sync would delete them.
pub(crate) fn read(dir: &Path) -> Result<Option<Vec<Setlist>>, String> {
    match fs::read(dir.join(FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("{FILE}: {e}")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{FILE}: {e}")),
    }
}

fn write(dir: &Path, setlists: &[Setlist]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let data = serde_json::to_vec_pretty(setlists).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(&data).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(dir.join(FILE)).map_err(|e| e.to_string())?;
    Ok(())
}

/// Changes the setlists; writes only what is really different.
pub(crate) fn edit<T>(
    dir: &Path,
    change: impl FnOnce(&mut Vec<Setlist>) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let before = read(dir)?;
    let mut setlists = before.clone().unwrap_or_default();
    let result = change(&mut setlists)?;
    if before.as_ref() != Some(&setlists) {
        write(dir, &setlists)?;
    }
    Ok(result)
}

/// Puts a setlist in the place of the one with its ID, or at the end.
pub(crate) fn put(setlists: &mut Vec<Setlist>, setlist: Setlist) -> Result<(), String> {
    match setlists.iter().position(|s| s.id == setlist.id) {
        Some(at) => setlists[at] = setlist,
        None if setlists.len() >= MAX_SETLISTS => {
            return Err(crate::tr!("Too many setlists.", "Zu viele Setlists.").into())
        }
        None => setlists.push(setlist),
    }
    Ok(())
}

/// Where the songs are on this device: remembers IDs, finds projects that came (or moved), and
/// takes the path from songs whose project is gone. Songs without an ID stay as they are.
pub(crate) fn locate(setlists: &mut [Setlist], projects: &HashMap<String, String>) {
    for song in setlists.iter_mut().flat_map(|s| &mut s.songs) {
        song.id = song_id(song);
        if !song.id.is_empty() && !Path::new(&song.path).is_file() {
            song.path = projects.get(&song.id).cloned().unwrap_or_default();
        }
    }
}

pub(crate) fn dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Locates the songs anew and tells the interface when something changed since `before`.
pub(crate) fn refresh(app: &tauri::AppHandle, before: Option<Vec<Setlist>>) -> Result<(), String> {
    let dir = dir(app)?;
    // Nothing handed over yet: nothing to locate, and no empty file that would look like it.
    let Some(now) = read(&dir)? else {
        return Ok(());
    };
    let before = before.unwrap_or(now);
    let projects = crate::home_sync::projects_by_id(app);
    let changed = edit(&dir, |setlists| {
        locate(setlists, &projects);
        Ok(*setlists != before)
    })?;
    if changed {
        let _ = app.emit("setlists-changed", ());
    }
    Ok(())
}

/// The setlists of this device. `local` are those the interface kept by itself; they are taken
/// over once, when there is no file yet.
#[tauri::command]
pub(crate) async fn setlists_load(
    app: tauri::AppHandle,
    local: Vec<Setlist>,
) -> Result<Vec<Setlist>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = dir(&app)?;
        let projects = crate::home_sync::projects_by_id(&app);
        let first = read(&dir)?.is_none();
        edit(&dir, |setlists| {
            if first {
                *setlists = local.into_iter().filter_map(Setlist::checked).collect();
            }
            locate(setlists, &projects);
            Ok(setlists.clone())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves one setlist, or deletes it (`setlist` = none).
#[tauri::command]
pub(crate) async fn setlist_save(
    app: tauri::AppHandle,
    id: String,
    setlist: Option<Setlist>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        edit(&dir(&app)?, |setlists| match setlist {
            Some(setlist) => {
                let setlist = setlist
                    .checked()
                    .filter(|s| s.id == id)
                    .ok_or("invalid setlist")?;
                put(setlists, setlist)
            }
            None => {
                setlists.retain(|s| s.id != id);
                Ok(())
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(id: &str, path: &str) -> Song {
        Song {
            id: id.into(),
            path: path.into(),
            name: "Song".into(),
        }
    }
    fn setlist(songs: Vec<Song>) -> Setlist {
        Setlist {
            id: "setlist-1".into(),
            name: "Probe".into(),
            songs,
        }
    }

    #[test]
    fn a_missing_file_differs_from_no_setlists_and_a_broken_one_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()).unwrap(), None);
        edit(dir.path(), |_| Ok(())).unwrap();
        assert_eq!(read(dir.path()).unwrap(), Some(vec![]));
        fs::write(dir.path().join(FILE), "{").unwrap();
        assert!(read(dir.path()).is_err());
        assert!(edit(dir.path(), |s| put(s, setlist(vec![]))).is_err());
        assert_eq!(fs::read(dir.path().join(FILE)).unwrap(), b"{");
    }

    #[test]
    fn songs_are_found_by_id_and_lose_a_path_that_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project.loopstudio");
        fs::write(&project, "{}").unwrap();
        fs::write(dir.path().join(crate::home_sync::SIDECAR), "project-a").unwrap();
        let here = project.to_string_lossy().into_owned();
        let known = HashMap::from([("project-b".to_owned(), here.clone())]);
        let mut all = vec![setlist(vec![
            song("", &here),
            song("project-b", "/old/place"),
            song("project-c", "/gone"),
            song("", "/no-id"),
        ])];
        locate(&mut all, &known);
        assert_eq!(
            all[0].songs,
            [
                song("project-a", &here),
                song("project-b", &here),
                song("project-c", ""),
                song("", "/no-id"),
            ]
        );
    }

    #[test]
    fn the_hash_is_the_same_on_every_device() {
        let a = setlist(vec![song("project-a", "/phone/a"), song("project-b", "")]);
        let b = setlist(vec![song("project-a", ""), song("project-b", "C:\\b")]);
        assert_eq!(a.hash(), b.hash());
        let mut turned = a.clone();
        turned.songs.reverse();
        assert_ne!(a.hash(), turned.hash());
        let renamed = Setlist {
            name: "Gig".into(),
            ..a.clone()
        };
        assert_ne!(a.hash(), renamed.hash());
    }

    #[test]
    fn only_sound_ids_and_sizes_are_taken() {
        let mut long = setlist(vec![Song::default(); 300]);
        long.name = "ä".repeat(100);
        let long = long.checked().unwrap();
        assert_eq!((long.songs.len(), long.name.chars().count()), (200, 80));
        let bad = Setlist {
            id: "../../etc".into(),
            ..setlist(vec![])
        };
        assert!(bad.checked().is_none());
    }
}
