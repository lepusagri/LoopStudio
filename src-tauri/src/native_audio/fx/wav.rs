//! Reading impulse responses: WAV files (PCM 16/24/32 bit or float), mixed down to mono, and
//! changing their sample rate. Small on purpose: no decoder needed, so it runs on every device.

use std::f64::consts::PI;

fn error(detail: impl std::fmt::Display) -> String {
    crate::trf!(
        "The WAV file could not be read: {}",
        "Die WAV-Datei konnte nicht gelesen werden: {}",
        detail
    )
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    bytes
        .get(at..at + 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
}
fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    bytes
        .get(at..at + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

/// The samples of a WAV file as mono (the mean of its channels) and its sample rate.
pub fn read_mono(bytes: &[u8]) -> Result<(u32, Vec<f32>), String> {
    if bytes.get(0..4) != Some(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
        return Err(error("no RIFF/WAVE header"));
    }
    let mut at = 12;
    let mut format = None;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32_at(bytes, at + 4).unwrap_or(0) as usize;
        let body = at + 8;
        let end = body.saturating_add(size).min(bytes.len());
        if id == b"fmt " {
            let mut tag = u16_at(bytes, body).ok_or_else(|| error("short fmt"))?;
            let channels = u16_at(bytes, body + 2).ok_or_else(|| error("short fmt"))? as usize;
            let rate = u32_at(bytes, body + 4).ok_or_else(|| error("short fmt"))?;
            let bits = u16_at(bytes, body + 14).ok_or_else(|| error("short fmt"))?;
            // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format's first two bytes.
            if tag == 0xFFFE {
                tag = u16_at(bytes, body + 24).ok_or_else(|| error("short fmt"))?;
            }
            format = Some((tag, channels.max(1), rate, bits));
        } else if id == b"data" {
            let (tag, channels, rate, bits) = format.ok_or_else(|| error("data before fmt"))?;
            let data = &bytes[body..end];
            let width = bits as usize / 8;
            let sample = |chunk: &[u8]| -> Option<f32> {
                Some(match (tag, bits) {
                    (1, 16) => i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32_768.0,
                    (1, 24) => {
                        let v = i32::from_le_bytes([0, chunk[0], chunk[1], chunk[2]]) >> 8;
                        v as f32 / 8_388_608.0
                    }
                    (1, 32) => {
                        i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f32
                            / 2_147_483_648.0
                    }
                    (3, 32) => f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]),
                    _ => return None,
                })
            };
            if width == 0 || sample(&[0; 4]).is_none() {
                return Err(error(format!("format {tag}, {bits} bit")));
            }
            let frame = width * channels;
            let mono = data
                .chunks_exact(frame)
                .map(|f| {
                    f.chunks_exact(width)
                        .map(|c| sample(c).unwrap_or(0.0))
                        .sum::<f32>()
                        / channels as f32
                })
                .collect();
            return Ok((rate, mono));
        }
        // Chunks are padded to an even size.
        at = body + size + (size & 1);
    }
    Err(error("no data"))
}

/// `samples` at `from` Hz, resampled to `to` Hz with a windowed sinc (offline, not for the
/// callback).
pub fn resample(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || samples.is_empty() || from == 0 || to == 0 {
        return samples.to_vec();
    }
    const HALF: f64 = 24.0;
    let ratio = to as f64 / from as f64;
    // Below the lower Nyquist frequency.
    let cutoff = ratio.min(1.0) * 0.95;
    let len = (samples.len() as u64 * to as u64).div_ceil(from as u64) as usize;
    let reach = HALF / cutoff;
    (0..len)
        .map(|j| {
            let t = j as f64 / ratio;
            let first = (t - reach).ceil().max(0.0) as usize;
            let last = ((t + reach).floor() as usize).min(samples.len() - 1);
            let mut sum = 0.0;
            for (k, &x) in samples.iter().enumerate().take(last + 1).skip(first) {
                let d = (t - k as f64) * cutoff;
                let sinc = if d.abs() < 1e-9 {
                    1.0
                } else {
                    (PI * d).sin() / (PI * d)
                };
                // Blackman window over ±HALF zero crossings.
                let w = d / HALF;
                let window = if w.abs() >= 1.0 {
                    0.0
                } else {
                    0.42 + 0.5 * (PI * w).cos() + 0.08 * (2.0 * PI * w).cos()
                };
                sum += x as f64 * sinc * window;
            }
            (sum * cutoff) as f32
        })
        .collect()
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A WAV file of `samples` (`channels` interleaved) as 16-bit PCM or 32-bit float.
    pub fn wav(samples: &[f32], channels: u16, rate: u32, float: bool) -> Vec<u8> {
        let (tag, bits): (u16, u16) = if float { (3, 32) } else { (1, 16) };
        let data: Vec<u8> = samples
            .iter()
            .flat_map(|&s| {
                if float {
                    s.to_le_bytes().to_vec()
                } else {
                    ((s.clamp(-1.0, 1.0) * 32_767.0) as i16)
                        .to_le_bytes()
                        .to_vec()
                }
            })
            .collect();
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&tag.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        let block = channels * bits / 8;
        out.extend_from_slice(&(rate * block as u32).to_le_bytes());
        out.extend_from_slice(&block.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        // An odd-sized chunk before the data, as some editors write.
        out.extend_from_slice(b"LIST");
        out.extend_from_slice(&3u32.to_le_bytes());
        out.extend_from_slice(&[1, 2, 3, 0]);
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&data);
        out
    }

    #[test]
    fn reads_pcm_and_float_and_mixes_to_mono() {
        let stereo = [0.5, -0.5, 0.25, 0.25, 1.0, 0.0];
        let (rate, mono) = read_mono(&wav(&stereo, 2, 44_100, true)).unwrap();
        assert_eq!(rate, 44_100);
        assert_eq!(mono, vec![0.0, 0.25, 0.5]);
        let (_, pcm) = read_mono(&wav(&[0.5, -0.25], 1, 48_000, false)).unwrap();
        assert!((pcm[0] - 0.5).abs() < 1e-3 && (pcm[1] + 0.25).abs() < 1e-3);
        assert!(read_mono(b"not a wav file at all").is_err());
    }

    #[test]
    fn resampling_keeps_a_tone_and_its_level() {
        let tone: Vec<f32> = (0..44_100)
            .map(|i| (2.0 * PI * 1_000.0 * i as f64 / 44_100.0).sin() as f32)
            .collect();
        let up = resample(&tone, 44_100, 48_000);
        assert_eq!(up.len(), 48_000);
        for (j, v) in up.iter().enumerate().skip(1_000).take(10_000) {
            let want = (2.0 * PI * 1_000.0 * j as f64 / 48_000.0).sin() as f32;
            assert!((v - want).abs() < 0.01, "{j}: {v} vs {want}");
        }
    }
}
