//! Decodes the project's recording for the native engine (Symphonia: MP3, AAC/MP4, FLAC, ALAC,
//! WAV, Ogg Vorbis, Matroska). Opus and other formats are not supported here; the app then
//! stays with the browser engine.

use std::{fs::File, path::Path};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{DecoderOptions, CODEC_TYPE_NULL},
    errors::Error as SymphoniaError,
    formats::FormatOptions,
    io::MediaSourceStream,
    meta::MetadataOptions,
    probe::Hint,
};

/// Longest recording the engine keeps in memory, like the browser engine (15 min).
pub const MAX_SECONDS: f64 = 15.0 * 60.0;

/// A recording as interleaved stereo samples at its own rate.
pub struct Decoded {
    pub rate: u32,
    pub data: Vec<f32>,
}

fn error(e: impl std::fmt::Display) -> String {
    crate::trf!(
        "The recording could not be read for the native audio engine: {}",
        "Die Aufnahme konnte für die native Audio-Engine nicht gelesen werden: {}",
        e
    )
}

pub fn decode_file(path: &Path) -> Result<Decoded, String> {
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
            &FormatOptions {
                enable_gapless: true,
                ..Default::default()
            },
            &MetadataOptions::default(),
        )
        .map_err(error)?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL && t.codec_params.sample_rate.is_some())
        .ok_or_else(|| error("no audio track"))?;
    let rate = track.codec_params.sample_rate.unwrap_or(0);
    if rate == 0 {
        return Err(error("unknown sample rate"));
    }
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(error)?;
    let limit = (MAX_SECONDS * rate as f64) as usize * 2;
    let mut data = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                break
            }
            // FLAC ends with an "end of stream" of its own.
            Err(SymphoniaError::IoError(_)) if !data.is_empty() => break,
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(e) => return Err(error(e)),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(e) => return Err(error(e)),
        };
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }
        let channels = decoded.spec().channels.count().max(1);
        let mut buffer = SampleBuffer::<f32>::new(frames as u64, *decoded.spec());
        buffer.copy_interleaved_ref(decoded);
        for frame in buffer.samples().chunks_exact(channels) {
            data.push(frame[0]);
            data.push(if channels > 1 { frame[1] } else { frame[0] });
        }
        if data.len() > limit {
            return Err(crate::tr!(
                "The recording is too long for the audio engine (max. 15 minutes).",
                "Die Aufnahme ist für die Audio-Engine zu lang (max. 15 Minuten)."
            )
            .into());
        }
    }
    if data.is_empty() {
        return Err(error("no samples"));
    }
    Ok(Decoded { rate, data })
}
