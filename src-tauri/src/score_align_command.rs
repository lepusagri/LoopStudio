//! Tauri commands for the automatic score sync (see `score_align`).
//!
//! The interface decodes the recording (or the separated tracks) to 22.05 kHz mono and sends
//! them with the score's notes and bars as one binary body: u32 length of the JSON header, the
//! header, then the tonal samples and the rhythm samples as little-endian f32.
use crate::score_align::{self, AlignResult, ScoreInput};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    score: ScoreInput,
    /// Number of tonal samples (stems with pitched instruments or the whole recording).
    tonal: usize,
    /// Number of rhythm samples (the drums stem); 0 = use the tonal signal.
    rhythm: usize,
}

fn parse_body(bytes: &[u8]) -> Result<(ScoreInput, Vec<f32>, Vec<f32>), String> {
    let broken = || crate::tr!("Damaged sync request", "Beschädigte Sync-Anfrage").to_string();
    let length = bytes
        .get(..4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
        .ok_or_else(broken)?;
    let header: Header = serde_json::from_slice(bytes.get(4..4 + length).ok_or_else(broken)?)
        .map_err(|e| e.to_string())?;
    let samples = bytes.get(4 + length..).ok_or_else(broken)?;
    if samples.len() != (header.tonal + header.rhythm) * 4 {
        return Err(broken());
    }
    let mut values = samples
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .map(|x| if x.is_finite() { x } else { 0.0 });
    let tonal = values.by_ref().take(header.tonal).collect();
    let rhythm = values.collect();
    Ok((header.score, tonal, rhythm))
}

/// Finds one anchor per bar between the score and the recording.
#[tauri::command]
pub async fn score_align(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<AlignResult, String> {
    let bytes = crate::binary_body::read(
        &app,
        &request,
        crate::tr!("Binary audio expected", "Binäre Audiodaten erwartet"),
    )?;
    let (score, tonal, rhythm) = parse_body(&bytes)?;
    tauri::async_runtime::spawn_blocking(move || score_align::align(&score, &tonal, &rhythm))
        .await
        .map_err(|e| e.to_string())?
}

/// Development builds only: keeps a measurement report next to the checkout
/// (`.autosync-reports/<name>.json`), so it can be compared without copying it by hand.
#[tauri::command]
pub fn score_align_report(name: String, report: serde_json::Value) -> Result<String, String> {
    #[cfg(debug_assertions)]
    {
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(".autosync-reports");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let safe: String = name
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || " -_.".contains(c) {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let path = folder.join(format!("{}.json", safe.trim()));
        let text = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
        std::fs::write(&path, text).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = (name, report);
        Err("Reports are only written by development builds.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(header: &str, samples: &[f32]) -> Vec<u8> {
        let mut bytes = (header.len() as u32).to_le_bytes().to_vec();
        bytes.extend_from_slice(header.as_bytes());
        samples
            .iter()
            .for_each(|s| bytes.extend_from_slice(&s.to_le_bytes()));
        bytes
    }

    #[test]
    fn body_is_split_into_score_and_both_signals() {
        let header = r#"{"score":{"notes":[{"midi":60,"time":0,"duration":1}],"bars":[0],"duration":2},"tonal":2,"rhythm":1}"#;
        let (score, tonal, rhythm) = parse_body(&body(header, &[0.5, f32::NAN, 0.25])).unwrap();
        assert_eq!(score.notes.len(), 1);
        assert_eq!(score.notes[0].velocity, 1.0);
        assert!(!score.rhythm_is_drums);
        assert_eq!(tonal, vec![0.5, 0.0]);
        assert_eq!(rhythm, vec![0.25]);
    }

    #[test]
    fn short_body_is_refused() {
        let header = r#"{"score":{"notes":[],"bars":[],"duration":2},"tonal":4,"rhythm":0}"#;
        assert!(parse_body(&body(header, &[0.0])).is_err());
    }
}
