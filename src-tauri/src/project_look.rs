//! What a project looks like on the projects page: its picture and the outline of its waveform.
//!
//! The picture is, in this order, the user's own, the cover inside the recording, the one from
//! Jellyfin and a still from the video. The user's own and Jellyfin's cannot be made again, so
//! they are files of the project (`assets/cover/`) that exports and the sync take along. What
//! comes out of the recording stays in this device's cache: every device can make it itself, and
//! two devices making it must not look like two changed projects.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{DecoderOptions, CODEC_TYPE_NULL},
    errors::Error as SymphoniaError,
    formats::FormatOptions,
    io::MediaSourceStream,
    meta::{MetadataOptions, MetadataRevision, StandardVisualKey},
    probe::{Hint, ProbeResult},
};
use tauri::Manager;

const OWN: &str = "assets/cover/own.jpg";
const JELLYFIN: &str = "assets/cover/jellyfin.jpg";
/// Bars of the outline; the page draws fewer where there is less room.
const BARS: usize = 160;
/// Largest picture taken over, before and after the page has made it small.
const MAX_PICTURE: usize = 16 * 1024 * 1024;
/// Recordings longer than this get no outline.
const MAX_SECONDS: u64 = 60 * 60;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    path: String,
    /// Changes with the file, so a replaced picture is not taken from the web view's cache.
    version: u64,
    /// "own", "file", "jellyfin" or "video".
    from: &'static str,
    /// As big as it was in the recording: the page makes it small once.
    original: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Outline {
    /// Empty when the recording cannot be read here.
    bars: Vec<f32>,
    duration: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    picture: Option<Picture>,
    /// The video to take a still from, when there is no picture yet.
    video: Option<String>,
    outline: Option<Outline>,
    speed: f64,
    passage: Option<crate::projects::Passage>,
}

/// This device's folder for what was made from a recording; a changed recording gets a new one.
fn cache(app: &tauri::AppHandle, media: &Path) -> Result<PathBuf, String> {
    let meta = fs::metadata(media).map_err(|e| e.to_string())?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let key = format!("{}\n{}\n{modified}", media.display(), meta.len());
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("project-looks")
        .join(&format!("{:x}", Sha256::digest(key))[..32]))
}

fn picture(path: PathBuf, from: &'static str, original: bool) -> Option<Picture> {
    let meta = fs::metadata(&path)
        .ok()
        .filter(|m| m.is_file() && m.len() > 0)?;
    let version = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Some(Picture {
        path: path.to_string_lossy().into_owned(),
        version,
        from,
        original,
    })
}

pub fn is_picture(data: &[u8]) -> bool {
    data.len() <= MAX_PICTURE
        && (data.starts_with(&[0xff, 0xd8, 0xff])
            || data.starts_with(b"\x89PNG\r\n\x1a\n")
            || (data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP")))
}

fn probe(media: &Path) -> Result<ProbeResult, String> {
    let file = fs::File::open(media).map_err(|e| e.to_string())?;
    let mut hint = Hint::new();
    if let Some(ext) = media.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    symphonia::default::get_probe()
        .format(
            &hint,
            MediaSourceStream::new(Box::new(file), Default::default()),
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| e.to_string())
}

/// The cover inside a recording: the front, else the first picture there is.
fn embedded(media: &Path) -> Option<Vec<u8>> {
    let mut probed = probe(media).ok()?;
    let mut best: Option<(bool, Vec<u8>)> = None;
    let mut look = |revision: &MetadataRevision| {
        for visual in revision.visuals() {
            let front = visual.usage == Some(StandardVisualKey::FrontCover);
            if is_picture(&visual.data) && best.as_ref().is_none_or(|b| front && !b.0) {
                best = Some((front, visual.data.to_vec()));
            }
        }
    };
    // Tags before the audio (ID3) and those of the container (MP4, FLAC, Ogg).
    if let Some(revision) = probed.metadata.get().as_ref().and_then(|m| m.current()) {
        look(revision);
    }
    if let Some(revision) = probed.format.metadata().current() {
        look(revision);
    }
    best.map(|(_, data)| data)
}

/// The loudest moment of each of `BARS` equal pieces, read packet by packet.
fn outline(media: &Path) -> Result<Outline, String> {
    let mut format = probe(media)?.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL && t.codec_params.sample_rate.is_some())
        .ok_or("no audio track")?;
    let id = track.id;
    let rate = u64::from(track.codec_params.sample_rate.unwrap_or(0).max(1));
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| e.to_string())?;
    // Peaks of 50 ms first: how long the recording is, is only known at its end.
    let step = (rate / 20).max(1);
    let mut peaks: Vec<f32> = Vec::new();
    let mut frames = 0u64;
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(e))
                if frames > 0 || e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(e) => return Err(e.to_string()),
        };
        if packet.track_id() != id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(e) => return Err(e.to_string()),
        };
        if decoded.frames() == 0 {
            continue;
        }
        let channels = decoded.spec().channels.count().max(1);
        let mut buffer = SampleBuffer::<f32>::new(decoded.frames() as u64, *decoded.spec());
        buffer.copy_interleaved_ref(decoded);
        for frame in buffer.samples().chunks_exact(channels) {
            let at = (frames / step) as usize;
            if at >= peaks.len() {
                peaks.push(0.0);
            }
            let loud = frame.iter().fold(0f32, |a, b| a.max(b.abs()));
            peaks[at] = peaks[at].max(loud);
            frames += 1;
        }
        if frames > MAX_SECONDS * rate {
            return Err("too long".into());
        }
    }
    Ok(Outline {
        bars: bars(&peaks),
        duration: frames as f64 / rate as f64,
    })
}

/// `BARS` values up to 1. The mean of the peaks in each piece, so a loud song keeps its shape
/// instead of being one full block.
fn bars(peaks: &[f32]) -> Vec<f32> {
    if peaks.is_empty() {
        return Vec::new();
    }
    let bars: Vec<f32> = (0..BARS)
        .map(|i| {
            let from = i * peaks.len() / BARS;
            let to = ((i + 1) * peaks.len() / BARS).max(from + 1);
            let part = &peaks[from..to.min(peaks.len())];
            part.iter().sum::<f32>() / part.len().max(1) as f32
        })
        .collect();
    let max = bars.iter().fold(0f32, |a, b| a.max(*b)).max(0.01);
    bars.iter()
        .map(|b| (b / max * 100.0).round() / 100.0)
        .collect()
}

fn read_outline(dir: &Path) -> Option<Outline> {
    serde_json::from_slice(&fs::read(dir.join("outline.json")).ok()?).ok()
}

/// Reads what a project looks like. `full` also reads the whole recording for the outline when
/// that was not done yet, which takes a second or two; without it only what is there comes back.
#[tauri::command]
pub async fn project_look(app: tauri::AppHandle, path: String, full: bool) -> Result<Look, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let glance = crate::projects::glance(Path::new(&path))?;
        let dir = cache(&app, &glance.media)?;
        let in_project = |relative: &str, from| {
            crate::projects::inside(&glance.root, relative)
                .ok()
                .and_then(|p| picture(p, from, false))
        };
        let from_file = || {
            let small = dir.join("cover.jpg");
            let original = dir.join("cover-original");
            // Looked for once; an empty file says that there is none.
            if !small.exists() && !original.exists() {
                fs::create_dir_all(&dir).ok()?;
                fs::write(&original, embedded(&glance.media).unwrap_or_default()).ok()?;
            }
            picture(small, "file", false).or_else(|| picture(original, "file", true))
        };
        let found = in_project(OWN, "own")
            .or_else(from_file)
            .or_else(|| in_project(JELLYFIN, "jellyfin"))
            .or_else(|| picture(dir.join("still.jpg"), "video", false));
        let mut outline_now = read_outline(&dir);
        if full && outline_now.is_none() {
            // A recording that cannot be read stays without; it is not tried again each time.
            let made = outline(&glance.media).unwrap_or_default();
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            fs::write(
                dir.join("outline.json"),
                serde_json::to_vec(&made).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            outline_now = Some(made);
        }
        let scope = app.asset_protocol_scope();
        if let Some(found) = &found {
            scope.allow_file(&found.path).map_err(|e| e.to_string())?;
        }
        let video = (found.is_none() && glance.video).then_some(&glance.media);
        if let Some(video) = video {
            scope.allow_file(video).map_err(|e| e.to_string())?;
        }
        Ok(Look {
            video: video.map(|v| v.to_string_lossy().into_owned()),
            picture: found,
            outline: outline_now.filter(|o| !o.bars.is_empty()),
            speed: glance.speed,
            passage: glance.passage,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn decode(data: &str) -> Result<Vec<u8>, String> {
    let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
    if !is_picture(&bytes) {
        return Err(crate::tr!(
            "This picture cannot be used.",
            "Dieses Bild lässt sich nicht verwenden."
        )
        .into());
    }
    Ok(bytes)
}

/// Keeps what the page made from the recording: the small cover ("file") or a still ("video").
#[tauri::command]
pub async fn save_project_picture(
    app: tauri::AppHandle,
    path: String,
    from: String,
    data: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = match from.as_str() {
            "file" => "cover.jpg",
            "video" => "still.jpg",
            _ => return Err("from".to_string()),
        };
        let bytes = decode(&data)?;
        let dir = cache(&app, &crate::projects::glance(Path::new(&path))?.media)?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(dir.join(name), bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Sets the user's own picture of a project, or takes it away again.
#[tauri::command]
pub async fn set_project_cover(
    app: tauri::AppHandle,
    path: String,
    data: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::projects::ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        crate::projects::ensure_unlocked_at(Path::new(&path))?;
        let root = crate::projects::glance(Path::new(&path))?.root;
        match data {
            Some(data) => crate::projects::write_asset(&root, OWN, &decode(&data)?),
            None => match crate::projects::inside(&root, OWN) {
                Ok(file) => fs::remove_file(file).map_err(|e| e.to_string()),
                Err(_) => Ok(()),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fetches the Jellyfin picture for a project just created from there. True when there is one.
#[tauri::command]
pub async fn project_jellyfin_cover(
    app: tauri::AppHandle,
    path: String,
    key: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(data) = crate::jellyfin::picture(&app, &key)?.filter(|d| is_picture(d)) else {
            return Ok(false);
        };
        let state = app.state::<crate::projects::ProjectsState>();
        let _guard = state.0.lock().map_err(|e| e.to_string())?;
        let root = crate::projects::glance(Path::new(&path))?.root;
        crate::projects::write_asset(&root, JELLYFIN, &data)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4];

    /// A second of silence and a second of a loud tone as 16-bit WAV.
    fn wav() -> Vec<u8> {
        let rate = 8000u32;
        let samples: Vec<i16> = (0..rate * 2)
            .map(|i| {
                if i < rate {
                    0
                } else if i / 10 % 2 == 0 {
                    16000
                } else {
                    -16000
                }
            })
            .collect();
        let size = samples.len() as u32 * 2;
        let mut out = b"RIFF".to_vec();
        out.extend((36 + size).to_le_bytes());
        out.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        out.extend(rate.to_le_bytes());
        out.extend((rate * 2).to_le_bytes());
        out.extend(b"\x02\0\x10\0data");
        out.extend(size.to_le_bytes());
        out.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
        out
    }

    #[test]
    fn outlines_a_recording() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.wav");
        fs::write(&file, wav()).unwrap();
        let made = outline(&file).unwrap();
        assert!((made.duration - 2.0).abs() < 0.01);
        assert_eq!(made.bars.len(), BARS);
        assert_eq!(made.bars[10], 0.0);
        assert_eq!(made.bars[BARS - 10], 1.0);
        fs::write(&file, b"not audio").unwrap();
        assert!(outline(&file).is_err());
    }

    #[test]
    fn finds_the_cover_inside_a_recording() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.mp3");
        fs::write(&file, include_bytes!("../../src/fixtures/cover.mp3")).unwrap();
        assert!(embedded(&file).is_some_and(|d| is_picture(&d)));
        assert!(outline(&file).unwrap().duration > 0.2);
        let file = dir.path().join("a.wav");
        fs::write(&file, wav()).unwrap();
        assert_eq!(embedded(&file), None);
    }

    #[test]
    fn takes_only_pictures() {
        assert!(is_picture(JPEG));
        assert!(is_picture(b"\x89PNG\r\n\x1a\nrest"));
        assert!(!is_picture(b"<html>"));
        assert!(!is_picture(b""));
        assert!(decode("PGh0bWw+").is_err());
    }
}
