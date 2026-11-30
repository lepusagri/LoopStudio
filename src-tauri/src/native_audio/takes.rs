//! Recorded takes: what the musician played along, one FLAC file per input, kept in the project
//! under `assets/takes/` with an index (`takes.json`). Takes stay on this device: the band
//! session leaves the folder out when it shares the project.
//!
//! Per loop the last `KEEP` takes stay; takes marked good always stay.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

/// Takes kept per loop besides the good ones.
pub const KEEP: usize = 10;
const DIR: &str = "assets/takes";
const INDEX: &str = "assets/takes/takes.json";

/// One input of a take.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeTrack {
    /// Input channel on the device (0 = input 1).
    pub input: u16,
    pub name: String,
    /// Relative to the project folder.
    pub file: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeInfo {
    pub id: String,
    /// Milliseconds since 1970.
    pub created: u64,
    /// Song time of the first sample.
    pub start: f64,
    /// Song seconds the take covers.
    pub length: f64,
    /// The A/B loop it was played in, if any.
    pub loop_range: Option<(f64, f64)>,
    /// Tempo and transposition it was played at (1 = original tempo).
    pub tempo: f64,
    pub semitones: f64,
    pub sample_rate: u32,
    pub tracks: Vec<TakeTrack>,
    #[serde(default)]
    pub good: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Index {
    version: u32,
    takes: Vec<TakeInfo>,
}

/// One writer at a time for the index files of all projects.
static LOCK: Mutex<()> = Mutex::new(());

fn error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "The take could not be saved: {}",
        "Der Take konnte nicht gespeichert werden: {}",
        e
    )
}

/// The project folder of the project file (or folder) `project`.
pub fn project_root(project: &str) -> Result<PathBuf, String> {
    let (manifest, _) = crate::projects::project_at(Path::new(project))?;
    manifest
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| crate::tr!("Project folder missing", "Projektordner fehlt").into())
}

fn read_index(root: &Path) -> Index {
    fs::read(root.join(INDEX))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Index {
            version: 1,
            takes: Vec::new(),
        })
}

fn write_index(root: &Path, index: &Index) -> Result<(), String> {
    let path = crate::projects::destination(root, INDEX)?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serde_json::to_vec_pretty(index).map_err(error)?).map_err(error)?;
    fs::rename(&temp, &path).map_err(error)
}

/// Whether two takes belong to the same loop (or both to none).
pub fn same_loop(a: Option<(f64, f64)>, b: Option<(f64, f64)>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => (a.0 - b.0).abs() < 0.02 && (a.1 - b.1).abs() < 0.02,
        _ => false,
    }
}

fn remove_files(root: &Path, take: &TakeInfo) {
    for track in &take.tracks {
        if let Ok(path) = crate::projects::destination(root, &track.file) {
            if path.starts_with(root.join(DIR)) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

/// Drops the oldest takes of `loop_range` beyond `KEEP`, except good ones.
fn prune(root: &Path, index: &mut Index, loop_range: Option<(f64, f64)>) {
    let mut plain: Vec<usize> = (0..index.takes.len())
        .filter(|&i| !index.takes[i].good && same_loop(index.takes[i].loop_range, loop_range))
        .collect();
    if plain.len() <= KEEP {
        return;
    }
    plain.sort_by_key(|&i| index.takes[i].created);
    let drop: Vec<usize> = plain[..plain.len() - KEEP].to_vec();
    let mut kept = Vec::with_capacity(index.takes.len());
    for (i, take) in index.takes.drain(..).enumerate() {
        if drop.contains(&i) {
            remove_files(root, &take);
        } else {
            kept.push(take);
        }
    }
    index.takes = kept;
}

/// 24-bit FLAC of one mono channel.
pub fn encode_flac(samples: &[f32], sample_rate: u32) -> Result<Vec<u8>, String> {
    use flacenc::component::BitRepr;
    use flacenc::error::Verify;
    let scale = (1 << 23) as f32 - 1.0;
    let ints: Vec<i32> = samples
        .iter()
        .map(|s| (s.clamp(-1.0, 1.0) * scale).round() as i32)
        .collect();
    let config = flacenc::config::Encoder::default()
        .into_verified()
        .map_err(|e| error(format!("{e:?}")))?;
    let source = flacenc::source::MemSource::from_samples(&ints, 1, 24, sample_rate as usize);
    let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
        .map_err(|e| error(format!("{e:?}")))?;
    let mut sink = flacenc::bitsink::ByteSink::new();
    stream
        .write(&mut sink)
        .map_err(|e| error(format!("{e:?}")))?;
    let mut bytes = sink.as_slice().to_vec();
    // The spec leaves the last block out of the smallest block size; Symphonia insists on it.
    if bytes.len() > 12 && &bytes[..4] == b"fLaC" {
        let (max0, max1) = (bytes[10], bytes[11]);
        bytes[8] = max0;
        bytes[9] = max1;
    }
    Ok(bytes)
}

/// A take as recorded, before it is saved.
pub struct NewTake {
    pub start: f64,
    pub loop_range: Option<(f64, f64)>,
    pub tempo: f64,
    pub semitones: f64,
    pub sample_rate: u32,
    /// Per input: channel, name, mono samples.
    pub channels: Vec<(u16, String, Vec<f32>)>,
}

/// Writes the take's files and adds it to the index; returns it as listed.
pub fn add(root: &Path, take: NewTake) -> Result<TakeInfo, String> {
    let created = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let frames = take.channels.first().map(|c| c.2.len()).unwrap_or(0);
    let id = format!("{created:x}");
    let mut tracks = Vec::new();
    for (input, name, samples) in &take.channels {
        let bytes = encode_flac(samples, take.sample_rate)?;
        let file = format!("{DIR}/{id}-in{}.flac", input + 1);
        fs::write(crate::projects::destination(root, &file)?, bytes).map_err(error)?;
        tracks.push(TakeTrack {
            input: *input,
            name: name.clone(),
            file,
        });
    }
    let info = TakeInfo {
        id,
        created,
        start: take.start,
        length: frames as f64 / take.sample_rate as f64 * take.tempo,
        loop_range: take.loop_range,
        tempo: take.tempo,
        semitones: take.semitones,
        sample_rate: take.sample_rate,
        tracks,
        good: false,
    };
    let _guard = LOCK.lock().map_err(error)?;
    let mut index = read_index(root);
    index.version = 1;
    index.takes.push(info.clone());
    prune(root, &mut index, info.loop_range);
    write_index(root, &index)?;
    Ok(info)
}

/// The project's takes, oldest first.
#[tauri::command]
pub fn list_takes(project: String) -> Result<Vec<TakeInfo>, String> {
    let root = project_root(&project)?;
    let _guard = LOCK.lock().map_err(error)?;
    Ok(read_index(&root).takes)
}

#[tauri::command]
pub fn set_take_good(project: String, id: String, good: bool) -> Result<Vec<TakeInfo>, String> {
    let root = project_root(&project)?;
    let _guard = LOCK.lock().map_err(error)?;
    let mut index = read_index(&root);
    let mut range = None;
    for take in index.takes.iter_mut().filter(|t| t.id == id) {
        take.good = good;
        range = Some(take.loop_range);
    }
    if let Some(range) = range {
        // Taking the mark away may leave more than KEEP plain takes.
        prune(&root, &mut index, range);
    }
    write_index(&root, &index)?;
    Ok(index.takes)
}

#[tauri::command]
pub fn delete_take(project: String, id: String) -> Result<Vec<TakeInfo>, String> {
    let root = project_root(&project)?;
    let _guard = LOCK.lock().map_err(error)?;
    let mut index = read_index(&root);
    if let Some(at) = index.takes.iter().position(|t| t.id == id) {
        let take = index.takes.remove(at);
        remove_files(&root, &take);
        write_index(&root, &index)?;
    }
    Ok(index.takes)
}

/// The files of a take, as absolute paths, checked to lie in the project's take folder.
pub fn take_files(project: &str, id: &str) -> Result<(TakeInfo, Vec<PathBuf>), String> {
    let root = project_root(project)?;
    let take = {
        let _guard = LOCK.lock().map_err(error)?;
        read_index(&root).takes.into_iter().find(|t| t.id == id)
    }
    .ok_or_else(|| crate::tr!("The take no longer exists.", "Den Take gibt es nicht mehr."))?;
    let files = take
        .tracks
        .iter()
        .map(|track| {
            let path = root.join(&track.file);
            if Path::new(&track.file)
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
                && track.file.starts_with(DIR)
            {
                Ok(path)
            } else {
                Err(error("path"))
            }
        })
        .collect::<Result<_, _>>()?;
    Ok((take, files))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("project.loopstudio"), "{}").unwrap();
        dir
    }

    fn take(loop_range: Option<(f64, f64)>) -> NewTake {
        NewTake {
            start: 1.0,
            loop_range,
            tempo: 0.75,
            semitones: 0.0,
            sample_rate: 48_000,
            channels: vec![(
                0,
                "Gitarre".into(),
                (0..4800).map(|i| (i as f32 * 0.05).sin() * 0.5).collect(),
            )],
        }
    }

    #[test]
    fn flac_round_trip() {
        let samples: Vec<f32> = (0..9000).map(|i| (i as f32 * 0.01).sin() * 0.8).collect();
        let bytes = encode_flac(&samples, 48_000).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.flac");
        fs::write(&path, bytes).unwrap();
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            let decoded = super::super::decode::decode_file(&path).unwrap();
            assert_eq!(decoded.rate, 48_000);
            assert_eq!(decoded.data.len(), 2 * samples.len());
            for (i, s) in samples.iter().enumerate() {
                assert!((decoded.data[2 * i] - s).abs() < 1e-5);
            }
        }
    }

    #[test]
    fn keeps_the_last_ten_and_good_ones() {
        let dir = project();
        // As the app sees it: `project_at` hands out the canonical folder (`\\?\` on Windows).
        let root = &fs::canonicalize(dir.path()).unwrap();
        let first = add(root, take(Some((1.0, 3.0)))).unwrap();
        let mut index = read_index(root);
        index.takes[0].good = true;
        write_index(root, &index).unwrap();
        let mut ids = vec![first.id.clone()];
        for _ in 0..12 {
            std::thread::sleep(std::time::Duration::from_millis(2));
            ids.push(add(root, take(Some((1.0, 3.0)))).unwrap().id);
        }
        add(root, take(None)).unwrap();
        let takes = read_index(root).takes;
        let looped: Vec<_> = takes.iter().filter(|t| t.loop_range.is_some()).collect();
        assert_eq!(looped.len(), KEEP + 1);
        assert!(looped.iter().any(|t| t.id == first.id && t.good));
        assert!(!takes.iter().any(|t| t.id == ids[1] || t.id == ids[2]));
        assert!(!root.join(format!("{DIR}/{}-in1.flac", ids[1])).exists());
        assert!(root.join(format!("{DIR}/{}-in1.flac", ids[12])).exists());
        assert!((takes[0].length - 0.075).abs() < 1e-9);
    }
}
