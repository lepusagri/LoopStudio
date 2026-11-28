//! Lyrics alignment: places sync markers for known lyrics by listening to the singing.
//!
//! The interface decodes the vocals (or the whole recording) to 16 kHz mono and sends them with
//! the lyrics as normalised words (only `a–z` and `'`). An MMS forced-alignment model (wav2vec2
//! with a CTC head, Meta's MMS_FA, int8-quantised ONNX) gives per 20 ms frame the probability of
//! every letter; a CTC Viterbi search then finds the most likely moment each word starts and ends.
//!
//! The model (356 MB, CC-BY-NC 4.0, non-commercial) is downloaded on first use and checked
//! against its SHA-256. It runs on the same ONNX Runtime as the fingering model.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

pub const MODEL_URL: &str = "https://huggingface.co/Mes51/potlyrics-align/resolve/main/mms.onnx";
pub const MODEL_SHA256: &str = "63937a0ba6b7bd1e3145b4b13696491a08855ec8f67b61465a22a8866aaa2421";
pub const MODEL_SIZE: u64 = 356_188_094;
const MODEL_FILE: &str = "mms-fa-int8.onnx";
/// Output columns of the model: CTC blank first, then the romanised letters of MMS_FA.
const LABELS: &[u8] = b"-aienoutsrmkldghybpwcvjzf'qx";
const SAMPLE_RATE: usize = 16_000;
/// The model emits one frame per 320 samples (20 ms).
const HOP: usize = 320;
const CHUNK: usize = 30 * SAMPLE_RATE;
const CONTEXT: usize = 2 * SAMPLE_RATE;
/// Recordings up to 20 minutes.
const MAX_SAMPLES: usize = 20 * 60 * SAMPLE_RATE;
/// Bounds the Viterbi back-pointer table (frames × states bytes).
const MAX_TABLE: usize = 600_000_000;

static JOB: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    installed: bool,
    size: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    stage: &'static str,
    done: u64,
    total: u64,
}

/// Time of one word in seconds of the decoded audio, with the model's mean confidence (0–1).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordTime {
    start: f64,
    end: f64,
    score: f64,
}

fn model_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models")
        .join(MODEL_FILE))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", hasher.finalize()))
}

#[tauri::command]
pub fn lyrics_model_status(app: tauri::AppHandle) -> Result<ModelStatus, String> {
    let path = model_path(&app)?;
    Ok(ModelStatus {
        installed: fs::metadata(path)
            .map(|m| m.len() == MODEL_SIZE)
            .unwrap_or(false),
        size: MODEL_SIZE,
    })
}

fn download(path: &Path, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    let folder = path.parent().ok_or("model folder missing")?;
    fs::create_dir_all(folder).map_err(err)?;
    let part = path.with_extension("part");
    let mut have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if have > MODEL_SIZE {
        let _ = fs::remove_file(&part);
        have = 0;
    }
    if have < MODEL_SIZE {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(None::<Duration>)
            .build()
            .map_err(|e| e.to_string())?;
        let mut request = client.get(MODEL_URL);
        if have > 0 {
            request = request.header("Range", format!("bytes={have}-"));
        }
        let mut response = request.send().map_err(|e| {
            crate::trf!(
                "The model could not be downloaded: {}",
                "Das Modell konnte nicht geladen werden: {}",
                e
            )
        })?;
        match response.status().as_u16() {
            200 => have = 0,
            206 => {}
            status => {
                return Err(crate::trf!(
                    "The model could not be downloaded (HTTP {}).",
                    "Das Modell konnte nicht geladen werden (HTTP {}).",
                    status
                ))
            }
        }
        let mut out = if have > 0 {
            fs::OpenOptions::new().append(true).open(&part)
        } else {
            fs::File::create(&part)
        }
        .map_err(err)?;
        let mut buffer = vec![0u8; 256 * 1024];
        let mut last = Instant::now();
        loop {
            let n = response.read(&mut buffer).map_err(err)?;
            if n == 0 {
                break;
            }
            out.write_all(&buffer[..n]).map_err(err)?;
            have += n as u64;
            if last.elapsed() >= Duration::from_millis(200) {
                progress(have, MODEL_SIZE);
                last = Instant::now();
            }
        }
        out.sync_all().map_err(err)?;
    }
    progress(MODEL_SIZE, MODEL_SIZE);
    let sha = sha256_file(&part)?;
    if sha != MODEL_SHA256 {
        let _ = fs::remove_file(&part);
        return Err(crate::trf!(
            "The downloaded model is damaged (SHA-256 {}). Please try again.",
            "Das geladene Modell ist beschädigt (SHA-256 {}). Bitte erneut versuchen.",
            sha
        ));
    }
    fs::rename(&part, path).map_err(err)
}

/// Downloads the alignment model (resumes an interrupted download).
#[tauri::command]
pub async fn lyrics_model_download(app: tauri::AppHandle) -> Result<(), String> {
    let path = model_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = JOB.lock().map_err(|e| e.to_string())?;
        if fs::metadata(&path)
            .map(|m| m.len() == MODEL_SIZE)
            .unwrap_or(false)
        {
            return Ok(());
        }
        download(&path, &|done, total| {
            let _ = app.emit(
                "lyrics-align-progress",
                Progress {
                    stage: "download",
                    done,
                    total,
                },
            );
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Zero mean and unit variance, as the model was trained with.
fn normalize(samples: &mut [f32]) {
    if samples.is_empty() {
        return;
    }
    let n = samples.len() as f64;
    let mean = samples.iter().map(|&x| x as f64).sum::<f64>() / n;
    let var = samples
        .iter()
        .map(|&x| (x as f64 - mean).powi(2))
        .sum::<f64>()
        / n;
    let scale = 1.0 / (var + 1e-7).sqrt();
    for x in samples.iter_mut() {
        *x = ((*x as f64 - mean) * scale) as f32;
    }
}

/// Turns one frame of scores into log probabilities (also correct if they already are).
fn log_softmax(row: &mut [f32]) {
    let max = row.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
    let sum: f32 = row.iter().map(|&x| (x - max).exp()).sum();
    let log_sum = max + sum.ln();
    for x in row.iter_mut() {
        *x -= log_sum;
    }
}

/// Runs the model over the audio in overlapping chunks; returns frames × LABELS log probabilities.
fn emissions(
    session: &mut ort::session::Session,
    samples: &[f32],
    progress: &dyn Fn(u64, u64),
) -> anyhow::Result<Vec<f32>> {
    let classes = LABELS.len();
    let mut out = Vec::with_capacity(samples.len() / HOP * classes + classes);
    let mut start = 0;
    while start < samples.len() {
        let end = (start + CHUNK).min(samples.len());
        let from = start.saturating_sub(CONTEXT);
        let to = (end + CONTEXT).min(samples.len());
        let mut input = samples[from..to].to_vec();
        if input.len() < 4000 {
            input.resize(4000, 0.0);
        }
        normalize(&mut input);
        let tensor =
            ort::value::TensorRef::from_array_view(([1usize, input.len()], input.as_slice()))?;
        let outputs = session.run(ort::inputs![tensor])?;
        let (shape, data) = outputs[0].try_extract_tensor::<f32>()?;
        let dims: &[i64] = shape.as_ref();
        let width = *dims.last().unwrap_or(&0) as usize;
        anyhow::ensure!(
            width >= classes && data.len() % width == 0 && data.iter().all(|x| x.is_finite()),
            "Unexpected alignment model output {dims:?}"
        );
        let frames = data.len() / width;
        let skip = ((start - from) as f64 / HOP as f64).round() as usize;
        let keep =
            (((end - start) as f64 / HOP as f64).round() as usize).min(frames.saturating_sub(skip));
        for frame in skip..skip + keep {
            // Columns beyond the letters (e.g. a star token) are not used.
            let mut row = data[frame * width..frame * width + classes].to_vec();
            log_softmax(&mut row);
            out.extend_from_slice(&row);
        }
        start = end;
        progress(start as u64, samples.len() as u64);
    }
    Ok(out)
}

/// CTC forced alignment (Viterbi). `emissions` is frames × `classes` log probabilities with the
/// blank in column 0; `tokens` are label indices (never 0). Returns for each token the first and
/// last frame it occupies, or None when the audio is too short for the text.
pub(crate) fn align(
    emissions: &[f32],
    classes: usize,
    tokens: &[usize],
) -> Option<Vec<(usize, usize)>> {
    let frames = emissions.len() / classes;
    let states = 2 * tokens.len() + 1;
    if tokens.is_empty() || frames == 0 || frames * states > MAX_TABLE {
        return None;
    }
    let label = |s: usize| if s % 2 == 0 { 0 } else { tokens[s / 2] };
    let mut alpha = vec![f32::NEG_INFINITY; states];
    let mut next = vec![f32::NEG_INFINITY; states];
    // 0: stay, 1: from previous state, 2: skip a blank.
    let mut back = vec![0u8; frames * states];
    alpha[0] = emissions[0];
    if states > 1 {
        alpha[1] = emissions[label(1)];
    }
    for t in 1..frames {
        let row = &emissions[t * classes..(t + 1) * classes];
        // States that cannot reach the end in the remaining frames are skipped.
        let lowest = states.saturating_sub(2 * (frames - t) + 2);
        for s in 0..states {
            next[s] = f32::NEG_INFINITY;
            if s < lowest {
                continue;
            }
            let mut best = alpha[s];
            let mut from = 0u8;
            if s >= 1 && alpha[s - 1] > best {
                best = alpha[s - 1];
                from = 1;
            }
            if s >= 2 && s % 2 == 1 && tokens[s / 2] != tokens[s / 2 - 1] && alpha[s - 2] > best {
                best = alpha[s - 2];
                from = 2;
            }
            if best > f32::NEG_INFINITY {
                next[s] = best + row[label(s)];
                back[t * states + s] = from;
            }
        }
        std::mem::swap(&mut alpha, &mut next);
    }
    let mut s = if states > 1 && alpha[states - 2] > alpha[states - 1] {
        states - 2
    } else {
        states - 1
    };
    if alpha[s] == f32::NEG_INFINITY {
        return None;
    }
    let mut spans = vec![(usize::MAX, 0usize); tokens.len()];
    for t in (0..frames).rev() {
        if s % 2 == 1 {
            let span = &mut spans[s / 2];
            span.0 = span.0.min(t);
            span.1 = span.1.max(t);
        }
        if t > 0 {
            s -= back[t * states + s] as usize;
        }
    }
    if spans.iter().any(|span| span.0 == usize::MAX) {
        return None;
    }
    Some(spans)
}

/// Aligns words (each a string of `LABELS` letters; others are ignored) to the emissions.
/// Words without any usable letter get None.
pub(crate) fn word_times(
    emissions: &[f32],
    words: &[String],
) -> Result<Vec<Option<WordTime>>, String> {
    let classes = LABELS.len();
    let mut tokens = Vec::new();
    let mut owner = Vec::new();
    for (index, word) in words.iter().enumerate() {
        for byte in word.bytes() {
            if let Some(id) = LABELS.iter().position(|&l| l == byte).filter(|&id| id > 0) {
                tokens.push(id);
                owner.push(index);
            }
        }
    }
    if tokens.is_empty() {
        return Err(crate::tr!(
            "The lyrics contain no words that can be aligned.",
            "Der Songtext enthält keine Wörter, die sich zuordnen lassen."
        )
        .into());
    }
    let spans = align(emissions, classes, &tokens).ok_or(crate::tr!(
        "The lyrics could not be placed in this recording. Is it the right text, and is the recording long enough?",
        "Der Songtext ließ sich in dieser Aufnahme nicht unterbringen. Passt der Text, und ist die Aufnahme lang genug?"
    ))?;
    let seconds = HOP as f64 / SAMPLE_RATE as f64;
    let mut result: Vec<Option<WordTime>> = vec![None; words.len()];
    let mut scores = vec![(0.0f64, 0usize); words.len()];
    for ((&(first, last), &token), &word) in spans.iter().zip(&tokens).zip(&owner) {
        let entry = result[word].get_or_insert(WordTime {
            start: first as f64 * seconds,
            end: (last + 1) as f64 * seconds,
            score: 0.0,
        });
        entry.start = entry.start.min(first as f64 * seconds);
        entry.end = entry.end.max((last + 1) as f64 * seconds);
        for frame in first..=last {
            scores[word].0 += (emissions[frame * classes + token] as f64).exp();
            scores[word].1 += 1;
        }
    }
    for (entry, (sum, count)) in result.iter_mut().zip(scores) {
        if let Some(entry) = entry {
            entry.score = if count > 0 { sum / count as f64 } else { 0.0 };
        }
    }
    Ok(result)
}

/// Body: u32 (little endian) length of a JSON array of words, the JSON, then the audio as
/// 32-bit float samples (16 kHz mono, little endian).
fn parse_body(bytes: &[u8]) -> Result<(Vec<String>, Vec<f32>), String> {
    let invalid = || -> String {
        crate::tr!(
            "Invalid alignment request",
            "Ungültige Anfrage zur Ausrichtung"
        )
        .into()
    };
    if bytes.len() < 4 {
        return Err(invalid());
    }
    let length = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let json = bytes.get(4..4 + length).ok_or_else(invalid)?;
    let words: Vec<String> = serde_json::from_slice(json).map_err(|_| invalid())?;
    let audio = &bytes[4 + length..];
    if audio.len() % 4 != 0 || audio.len() / 4 > MAX_SAMPLES || words.len() > 20_000 {
        return Err(invalid());
    }
    let samples = audio
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .map(|x| if x.is_finite() { x } else { 0.0 })
        .collect();
    Ok((words, samples))
}

/// Places the words in the audio. Returns one entry per word (None for words without letters).
#[tauri::command]
pub async fn lyrics_align(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<Option<WordTime>>, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(crate::tr!("Binary audio expected", "Binäre Audiodaten erwartet").into());
    };
    let (words, samples) = parse_body(bytes)?;
    let model = model_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = JOB.lock().map_err(|e| e.to_string())?;
        if !fs::metadata(&model)
            .map(|m| m.len() == MODEL_SIZE)
            .unwrap_or(false)
        {
            return Err(crate::tr!(
                "The alignment model is not downloaded yet.",
                "Das Modell zur Ausrichtung ist noch nicht geladen."
            )
            .into());
        }
        let emit = |done: u64, total: u64| {
            let _ = app.emit(
                "lyrics-align-progress",
                Progress {
                    stage: "listen",
                    done,
                    total,
                },
            );
        };
        let emissions = {
            let environment =
                crate::fingering_command::shared_environment().map_err(|e| e.to_string())?;
            let threads = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .min(8);
            let mut session = ort::session::Session::builder(environment.as_ref().unwrap())
                .map_err(|e| e.to_string())?
                .with_intra_threads(threads)
                .map_err(|e| e.to_string())?
                .commit_from_file(&model)
                .map_err(|e| e.to_string())?;
            emissions(&mut session, &samples, &emit).map_err(|e| e.to_string())?
        };
        word_times(&emissions, &words)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const C: usize = LABELS.len();
    fn id(letter: u8) -> usize {
        LABELS.iter().position(|&l| l == letter).unwrap()
    }
    /// Frames where one label is very likely each: "-" = blank.
    fn emissions_for(sequence: &str) -> Vec<f32> {
        let mut out = Vec::new();
        for letter in sequence.bytes() {
            let mut row = vec![-10.0f32; C];
            row[id(letter)] = -0.01;
            out.extend(row);
        }
        out
    }

    #[test]
    fn viterbi_finds_each_letter() {
        // blank, h h, blank, i, blank blank, y o, blank
        let e = emissions_for("-hh-i--yo-");
        let tokens = [id(b'h'), id(b'i'), id(b'y'), id(b'o')];
        assert_eq!(
            align(&e, C, &tokens).unwrap(),
            vec![(1, 2), (4, 4), (7, 7), (8, 8)]
        );
    }

    #[test]
    fn repeated_letters_need_a_blank_between() {
        let e = emissions_for("-l-l-");
        let tokens = [id(b'l'), id(b'l')];
        assert_eq!(align(&e, C, &tokens).unwrap(), vec![(1, 1), (3, 3)]);
        // Too few frames for two l with a blank between.
        assert!(align(&emissions_for("ll"), C, &tokens).is_none());
    }

    #[test]
    fn words_get_times_and_letterless_words_none() {
        let e = emissions_for("--hi----yo--");
        let words = vec!["hi".to_string(), "".to_string(), "yo".to_string()];
        let times = word_times(&e, &words).unwrap();
        let hi = times[0].clone().unwrap();
        assert!((hi.start - 0.04).abs() < 1e-9 && (hi.end - 0.08).abs() < 1e-9);
        assert!(hi.score > 0.9);
        assert!(times[1].is_none());
        assert!((times[2].clone().unwrap().start - 0.16).abs() < 1e-9);
    }

    #[test]
    fn log_softmax_is_idempotent() {
        let mut row = vec![1.0f32, 2.0, 3.0];
        log_softmax(&mut row);
        let once = row.clone();
        log_softmax(&mut row);
        for (a, b) in once.iter().zip(&row) {
            assert!((a - b).abs() < 1e-5);
        }
        assert!((row.iter().map(|x| x.exp()).sum::<f32>() - 1.0).abs() < 1e-5);
    }

    #[test]
    fn body_is_read() {
        let json = br#"["ab","c"]"#;
        let mut body = (json.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(json);
        for x in [0.5f32, -0.25] {
            body.extend_from_slice(&x.to_le_bytes());
        }
        let (words, samples) = parse_body(&body).unwrap();
        assert_eq!(words, vec!["ab", "c"]);
        assert_eq!(samples, vec![0.5, -0.25]);
        assert!(parse_body(&body[..body.len() - 1]).is_err());
    }
}
