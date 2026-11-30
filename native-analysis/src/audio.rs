use anyhow::{Context, Result, ensure};
use std::{path::Path, process::Command};

/// Interleaved samples; FFmpeg handles decoding and band-limited resampling.
pub fn decode(ffmpeg: &Path, input: &Path, rate: u32, channels: u16) -> Result<Vec<f32>> {
    let mut command = Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW for GUI-launched jobs
    }
    let output = command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
        .arg(input)
        .args([
            "-vn",
            "-ac",
            &channels.to_string(),
            "-ar",
            &rate.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .context("Cannot start FFmpeg")?;
    ensure!(
        output.status.success(),
        "FFmpeg failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    ensure!(
        output
            .stdout
            .len()
            .is_multiple_of(4 * usize::from(channels)),
        "Invalid PCM data from FFmpeg"
    );
    let samples: Vec<_> = output
        .stdout
        .chunks_exact(4)
        .map(|bytes| f32::from_le_bytes(bytes.try_into().expect("four-byte chunk")))
        .collect();
    ensure!(!samples.is_empty(), "Input contains no audio samples");
    ensure!(
        samples.iter().all(|sample| sample.is_finite()),
        "Audio contains non-finite samples"
    );
    Ok(samples)
}

/// Writes interleaved 44.1 kHz stereo as Ogg Vorbis (VBR quality 6, about 190 kbit/s): a sixth of
/// 16-bit WAV and about a sixteenth of the float WAV the stems used to be. Browsers and the
/// Android web view play it directly; FFmpeg reads it for note detection.
pub fn write_vorbis(path: &Path, samples: &[f32]) -> Result<()> {
    use std::num::{NonZeroU8, NonZeroU32};
    use vorbis_rs::{VorbisBitrateManagementStrategy, VorbisEncoderBuilder};
    let file = std::io::BufWriter::new(std::fs::File::create(path)?);
    let mut encoder = VorbisEncoderBuilder::new(
        NonZeroU32::new(44_100).expect("non-zero"),
        NonZeroU8::new(2).expect("non-zero"),
        file,
    )?
    .bitrate_management_strategy(VorbisBitrateManagementStrategy::QualityVbr {
        target_quality: 0.6,
    })
    .build()?;
    let (mut left, mut right) = (Vec::with_capacity(4096), Vec::with_capacity(4096));
    for block in samples.chunks(2 * 4096) {
        left.clear();
        right.clear();
        for frame in block.chunks_exact(2) {
            // Separated tracks can overshoot slightly; Vorbis expects -1..1.
            left.push(frame[0].clamp(-1., 1.));
            right.push(frame[1].clamp(-1., 1.));
        }
        encoder.encode_audio_block([&left[..], &right[..]])?;
    }
    use std::io::Write;
    encoder.finish()?.flush()?;
    Ok(())
}

/// Interleaved samples of `duration` seconds from `start` of any file FFmpeg reads, resampled.
pub fn decode_range(
    ffmpeg: &Path,
    input: &Path,
    rate: u32,
    channels: u16,
    start: f64,
    duration: f64,
) -> Result<Vec<f32>> {
    let mut command = Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss"])
        .arg(format!("{start:.6}"))
        .args(["-t"])
        .arg(format!("{duration:.6}"))
        .arg("-i")
        .arg(input)
        .args([
            "-vn",
            "-ac",
            &channels.to_string(),
            "-ar",
            &rate.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .context("Cannot start FFmpeg")?;
    ensure!(
        output.status.success(),
        "FFmpeg failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(output
        .stdout
        .chunks_exact(4)
        .map(|bytes| f32::from_le_bytes(bytes.try_into().expect("four-byte chunk")))
        .collect())
}

pub fn write_stereo(path: &Path, samples: &[f32]) -> Result<()> {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 44_100,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(path, spec)?;
    for &sample in samples {
        writer.write_sample(sample)?;
    }
    writer.finalize()?;
    Ok(())
}
