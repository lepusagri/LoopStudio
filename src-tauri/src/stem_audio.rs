//! Separated tracks for the audio engine, piece by piece.
//!
//! The engine plays the tracks through one Signalsmith Stretch node, so tempo, pitch and loop
//! apply to them exactly as to the original. Decoded whole they would take about 500 MB for a
//! four-minute song, too much for a tablet, so the interface asks for a few seconds at a time:
//! `stem_audio` returns the requested frames of every track as planar stereo `f32` (track 0 left,
//! track 0 right, track 1 left, …), each `frames` long. Positions before the start or after the
//! end of a file are silence.
//!
//! Readers stay open between calls: the next piece continues where the last one stopped, and
//! only a jump seeks. Works for the Ogg Vorbis tracks of current analyses and the WAV tracks of
//! older ones, in pure Rust (Symphonia), so on Android too.

use std::{
    collections::HashMap,
    fs::File,
    path::{Path, PathBuf},
    sync::Mutex,
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL},
    errors::Error as SymphoniaError,
    formats::{FormatOptions, FormatReader, SeekMode, SeekTo},
    io::MediaSourceStream,
    meta::MetadataOptions,
    probe::Hint,
};
use tauri::Manager;

/// The rate of the separated tracks; the engine's audio context runs at it, so nothing is resampled.
pub const RATE: u32 = 44_100;
/// At most this many frames per call (10 s).
const MAX_FRAMES: u32 = 10 * RATE;
/// Readers kept open, for the tracks of the passage that is playing.
const MAX_READERS: usize = 16;
/// Frames decoded ahead of a seek target and dropped (longer than the largest Vorbis block).
const PRIME: u64 = 8192;

pub(crate) struct Reader {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track: u32,
    channels: usize,
    /// Decoded, interleaved frames not yet handed out; the first belongs to frame `next`.
    pending: Vec<f32>,
    next: u64,
    /// After a seek: frames before this one are dropped.
    skip_to: u64,
    /// The decoder's position is unknown until the first packet after a seek.
    placed: bool,
    finished: bool,
}

fn error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "An audio track could not be read: {}",
        "Eine Audiospur konnte nicht gelesen werden: {}",
        e
    )
}

impl Reader {
    fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(error)?;
        let stream = MediaSourceStream::new(Box::new(file), Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }
        let probed = symphonia::default::get_probe()
            .format(
                &hint,
                stream,
                // Without the encoder's padding at the start and end.
                &FormatOptions {
                    enable_gapless: true,
                    ..Default::default()
                },
                &MetadataOptions::default(),
            )
            .map_err(error)?;
        let format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| error("no audio"))?;
        let params = &track.codec_params;
        if params.sample_rate != Some(RATE) {
            return Err(crate::trf!(
                "The audio track has {} Hz instead of {} Hz.",
                "Die Audiospur hat {} Hz statt {} Hz.",
                params.sample_rate.unwrap_or(0),
                RATE
            ));
        }
        let channels = params.channels.map(|c| c.count()).unwrap_or(0);
        if channels == 0 {
            return Err(error("no channels"));
        }
        let decoder = symphonia::default::get_codecs()
            .make(params, &DecoderOptions::default())
            .map_err(error)?;
        let track = track.id;
        Ok(Self {
            format,
            decoder,
            track,
            channels,
            pending: Vec::new(),
            next: 0,
            skip_to: 0,
            placed: true,
            finished: false,
        })
    }

    fn seek(&mut self, frame: u64) {
        self.pending.clear();
        self.finished = false;
        self.skip_to = frame;
        self.placed = false;
        // Start a little earlier: the first packet after a seek gives no sound in Vorbis.
        let seeked = self.format.seek(
            SeekMode::Accurate,
            SeekTo::TimeStamp {
                ts: frame.saturating_sub(PRIME),
                track_id: self.track,
            },
        );
        self.decoder.reset();
        if seeked.is_err() {
            // Past the end: only silence from here.
            self.finished = true;
            self.next = frame;
            self.placed = true;
        }
    }

    /// Decodes the next packet into `pending`; false at the end of the file.
    fn decode_more(&mut self) -> Result<bool, String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(packet) => packet,
                Err(SymphoniaError::IoError(e))
                    if e.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    return Ok(false)
                }
                Err(SymphoniaError::ResetRequired) => {
                    self.decoder.reset();
                    continue;
                }
                Err(e) => return Err(error(e)),
            };
            if packet.track_id() != self.track {
                continue;
            }
            let decoded = match self.decoder.decode(&packet) {
                Ok(decoded) => decoded,
                Err(SymphoniaError::DecodeError(_)) => continue,
                Err(e) => return Err(error(e)),
            };
            let frames = decoded.frames();
            if frames == 0 {
                // The first Vorbis packet after a reset only primes the decoder.
                continue;
            }
            if !self.placed {
                // The frames of a packet end where the packet ends.
                self.next = (packet.ts() + packet.dur()).saturating_sub(frames as u64);
                self.placed = true;
            }
            let mut buffer = SampleBuffer::<f32>::new(frames as u64, *decoded.spec());
            buffer.copy_interleaved_ref(decoded);
            if self.pending.is_empty() && self.next < self.skip_to {
                let drop = ((self.skip_to - self.next) as usize).min(frames);
                self.pending
                    .extend_from_slice(&buffer.samples()[drop * self.channels..]);
                self.next += drop as u64;
            } else {
                self.pending.extend_from_slice(buffer.samples());
            }
            return Ok(true);
        }
    }

    /// Writes `left.len()` frames from `frame` on into `left` and `right`.
    fn read(&mut self, frame: u64, left: &mut [f32], right: &mut [f32]) -> Result<(), String> {
        let frames = left.len();
        if !self.placed || frame != self.next {
            self.seek(frame);
        }
        // A seek can also land after the wanted frame: the gap becomes silence (`lead`).
        while self.pending.len() / self.channels < frames && !self.finished {
            if !self.decode_more()? {
                self.finished = true;
            }
        }
        let lead = self.next.saturating_sub(frame).min(frames as u64) as usize;
        left[..lead].fill(0.);
        right[..lead].fill(0.);
        let available = (self.pending.len() / self.channels).min(frames - lead);
        for i in 0..available {
            let at = i * self.channels;
            left[lead + i] = self.pending[at];
            right[lead + i] = self.pending[at + if self.channels > 1 { 1 } else { 0 }];
        }
        left[lead + available..].fill(0.);
        right[lead + available..].fill(0.);
        self.pending.drain(..available * self.channels);
        self.next = frame + frames as u64;
        if lead + available < frames {
            // Silence was handed out in place of samples: continue exactly at the new position.
            self.pending.clear();
            if !self.finished {
                self.seek(self.next);
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct StemAudioState {
    readers: Mutex<HashMap<PathBuf, Reader>>,
}

/// Frames `[start, start + frames)` of every track as planar stereo `f32`.
pub(crate) fn read_stems(
    readers: &mut HashMap<PathBuf, Reader>,
    paths: &[PathBuf],
    start: i64,
    frames: usize,
) -> Result<Vec<f32>, String> {
    let mut out = vec![0f32; paths.len() * 2 * frames];
    // Before the start of the files: silence, then the files from frame 0.
    let lead = if start < 0 {
        ((-start) as usize).min(frames)
    } else {
        0
    };
    let from = start.max(0) as u64;
    for (index, path) in paths.iter().enumerate() {
        if lead == frames {
            break;
        }
        if !readers.contains_key(path) {
            if readers.len() >= MAX_READERS {
                readers.clear();
            }
            readers.insert(path.clone(), Reader::open(path)?);
        }
        let reader = readers.get_mut(path).expect("inserted above");
        let (left, right) = out[index * 2 * frames..(index + 1) * 2 * frames].split_at_mut(frames);
        reader.read(from, &mut left[lead..], &mut right[lead..])?;
    }
    Ok(out)
}

/// The engine's tracks: `frames` frames from frame `start` (may be negative), see the module.
#[tauri::command]
pub async fn stem_audio(
    app: tauri::AppHandle,
    paths: Vec<String>,
    start: i64,
    frames: u32,
) -> Result<tauri::ipc::Response, String> {
    if frames == 0 || frames > MAX_FRAMES || paths.is_empty() || paths.len() > 8 {
        return Err(error("invalid request"));
    }
    // Only tracks the interface may play anyway.
    let scope = app.asset_protocol_scope();
    let paths = paths
        .into_iter()
        .map(PathBuf::from)
        .map(|path| {
            if scope.is_allowed(&path) {
                Ok(path)
            } else {
                Err(error("not allowed"))
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StemAudioState>();
        let mut readers = state.readers.lock().map_err(|e| e.to_string())?;
        let samples = read_stems(&mut readers, &paths, start, frames as usize)?;
        let mut bytes = Vec::with_capacity(samples.len() * 4);
        for sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Closes the readers, e.g. when the tracks are no longer played.
#[tauri::command]
pub fn stem_audio_close(state: tauri::State<'_, StemAudioState>) {
    if let Ok(mut readers) = state.readers.lock() {
        readers.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stereo test signal that differs at every frame and between the channels.
    fn signal(frames: usize) -> (Vec<f32>, Vec<f32>) {
        let left = (0..frames)
            .map(|i| ((i as f32) * 0.0123).sin() * 0.5)
            .collect();
        let right = (0..frames)
            .map(|i| ((i as f32) * 0.0071).cos() * 0.4)
            .collect();
        (left, right)
    }

    fn write_wav(path: &Path, left: &[f32], right: &[f32]) {
        let mut data = Vec::new();
        for (l, r) in left.iter().zip(right) {
            data.extend_from_slice(&l.to_le_bytes());
            data.extend_from_slice(&r.to_le_bytes());
        }
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&3u16.to_le_bytes()); // IEEE float
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&RATE.to_le_bytes());
        wav.extend_from_slice(&(RATE * 8).to_le_bytes());
        wav.extend_from_slice(&8u16.to_le_bytes());
        wav.extend_from_slice(&32u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        std::fs::write(path, wav).unwrap();
    }

    fn write_ogg(path: &Path, left: &[f32], right: &[f32]) {
        use vorbis_rs::{VorbisBitrateManagementStrategy, VorbisEncoderBuilder};
        let file = File::create(path).unwrap();
        let mut encoder = VorbisEncoderBuilder::new(
            std::num::NonZeroU32::new(RATE).unwrap(),
            std::num::NonZeroU8::new(2).unwrap(),
            file,
        )
        .unwrap()
        .bitrate_management_strategy(VorbisBitrateManagementStrategy::QualityVbr {
            target_quality: 0.9,
        })
        .build()
        .unwrap();
        for (l, r) in left.chunks(4096).zip(right.chunks(4096)) {
            encoder.encode_audio_block([l, r]).unwrap();
        }
        encoder.finish().unwrap();
    }

    fn read(
        readers: &mut HashMap<PathBuf, Reader>,
        path: &Path,
        start: i64,
        frames: usize,
    ) -> Vec<f32> {
        read_stems(readers, &[path.to_path_buf()], start, frames).unwrap()
    }

    #[test]
    fn wav_pieces_match_the_file_at_any_position() {
        let scratch = tempfile::tempdir().unwrap();
        let path = scratch.path().join("guitar.wav");
        let (left, right) = signal(3 * RATE as usize);
        write_wav(&path, &left, &right);
        let mut readers = HashMap::new();
        // In order, after a jump back, across the start and across the end.
        for (start, frames) in [
            (0i64, 1000usize),
            (1000, 5000),
            (300, 700),
            (-200, 500),
            (3 * RATE as i64 - 100, 400),
        ] {
            let out = read(&mut readers, &path, start, frames);
            for i in 0..frames {
                let at = start + i as i64;
                let (l, r) = if at < 0 || at >= left.len() as i64 {
                    (0., 0.)
                } else {
                    (left[at as usize], right[at as usize])
                };
                assert_eq!(out[i], l, "left at {at}");
                assert_eq!(out[frames + i], r, "right at {at}");
            }
        }
    }

    #[test]
    fn ogg_pieces_after_a_jump_match_reading_straight_through() {
        let scratch = tempfile::tempdir().unwrap();
        let path = scratch.path().join("drums.ogg");
        let total = 4 * RATE as usize;
        let (left, right) = signal(total);
        write_ogg(&path, &left, &right);
        // Reference: the whole file in one piece.
        let mut readers = HashMap::new();
        let whole = read(&mut readers, &path, 0, total);
        // The encoder is lossy, but the reference must follow the signal closely.
        let error: f32 = (RATE as usize..RATE as usize + 1000)
            .map(|i| (whole[i] - left[i]).abs())
            .fold(0., f32::max);
        assert!(error < 0.05, "decoded signal is off by {error}");
        let mut readers = HashMap::new();
        for (start, frames) in [
            (2 * RATE as i64 + 12_345, 3000usize),
            (RATE as i64 / 3, 7000),
            (RATE as i64 / 3 + 7000, 5000),
            (17, 2000),
            (total as i64 - 500, 1000),
        ] {
            let out = read(&mut readers, &path, start, frames);
            for i in 0..frames {
                let at = start + i as i64;
                let (l, r) = if at < 0 || at >= total as i64 {
                    (0., 0.)
                } else {
                    (whole[at as usize], whole[total + at as usize])
                };
                assert!((out[i] - l).abs() < 1e-5, "left at {at}: {} vs {l}", out[i]);
                assert!(
                    (out[frames + i] - r).abs() < 1e-5,
                    "right at {at}: {} vs {r}",
                    out[frames + i]
                );
            }
        }
    }

    #[test]
    fn several_tracks_come_planar_in_order() {
        let scratch = tempfile::tempdir().unwrap();
        let (left, right) = signal(RATE as usize);
        let a = scratch.path().join("a.wav");
        let b = scratch.path().join("b.wav");
        write_wav(&a, &left, &right);
        write_wav(&b, &right, &left);
        let mut readers = HashMap::new();
        let out = read_stems(&mut readers, &[a, b], 100, 10).unwrap();
        assert_eq!(out[0], left[100]);
        assert_eq!(out[10], right[100]);
        assert_eq!(out[20], right[100]);
        assert_eq!(out[30], left[100]);
    }
}
