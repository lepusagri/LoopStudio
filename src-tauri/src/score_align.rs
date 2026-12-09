//! Automatic sync of an imported score with its recording (whole song).
//!
//! Score and recording are turned into the same kind of picture: per frame (about 46 ms) which
//! of the twelve pitch classes sound (chroma) and how strongly notes start (onsets). Dynamic time
//! warping finds the cheapest monotone path through both pictures: first coarse over the whole
//! song and all twelve transpositions (a band tuned down a half step), then fine in a band
//! around the coarse path. The path gives one anchor per bar; the anchors are smoothed over
//! neighbouring bars and moved onto a nearby attack in the recording.
//!
//! The recording may start anywhere before the first bar and end anywhere after the last; the
//! whole score is matched. Where the recording holds material the score lacks (or the other way
//! round) the path waits, and the place is reported as a gap.
use realfft::RealFftPlanner;
use serde::{Deserialize, Serialize};

/// Sample rate the interface decodes to.
pub const RATE: u32 = 22_050;
/// Feature frames: hop and window of the chroma analysis.
const HOP: usize = 1024;
const WINDOW: usize = 4096;
/// Fine onset curve for moving anchors onto attacks (about 11.6 ms per frame).
const ONSET_HOP: usize = 256;
const ONSET_WINDOW: usize = 1024;
/// Coarse level: this many feature frames per coarse frame.
const COARSE: usize = 4;
/// Half width of the fine band around the coarse path, in feature frames (about 1.5 s).
const BAND: usize = 32;
/// Extra cost of a step that moves only one of the two times.
const STEP_PENALTY: f32 = 0.05;
/// Weight of the onset difference next to the chroma cost (0 to 1).
const ONSET_WEIGHT: f32 = 0.35;
/// Cost of every recording frame before the first or after the last score frame. Lower than a
/// wait on a mismatching note (so intros and outros stay free), higher than a good match (so the
/// path does not end early where a song repeats itself).
const TAIL_COST: f32 = 0.25;
/// Extra cost that keeps the path on an anchor set by hand.
const PIN_COST: f32 = 50.0;
/// A wait of at least this long is reported as a gap.
const GAP_SECONDS: f64 = 2.0;
/// A bar without beats is shifted at most this far to lay its attacks onto the recording's.
const FIT_SECONDS: f64 = 0.3;
/// Anchors move onto an attack at most this far.
const SNAP_SECONDS: f64 = 0.08;
/// The beats found in the recording are used if most bars (60 %) lie within this share of a
/// beat from one; a bar then moves onto a beat within `BEAT_REACH` beats.
const BEAT_AGREEMENT: f64 = 0.15;
const BEAT_REACH: f64 = 0.35;
/// Bars on each side that vote on how many beats a bar lies from the start.
const STEP_WINDOW: usize = 6;
/// A tempo change between two neighbouring bars beyond this (log ratio, about 12 %) marks the
/// bar between them as worth a look.
const TEMPO_JUMP: f64 = 0.12;
/// Neighbouring bars on each side used to smooth an anchor.
const SMOOTH_BARS: usize = 2;

const FRAME: f64 = HOP as f64 / RATE as f64;
const ONSET_FRAME: f64 = ONSET_HOP as f64 / RATE as f64;

type Chroma = [f32; 12];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreNote {
    pub midi: i32,
    /// Score seconds at the file's tempo, repeats unfolded.
    pub time: f64,
    pub duration: f64,
    #[serde(default = "full_velocity")]
    pub velocity: f32,
    #[serde(default)]
    pub percussion: bool,
}

fn full_velocity() -> f32 {
    1.0
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreInput {
    pub notes: Vec<ScoreNote>,
    /// Start of every played bar in score seconds.
    pub bars: Vec<f64>,
    pub duration: f64,
    /// The rhythm signal is the separated drums. Drum notes of the score are compared with it;
    /// the beats are found in it in any case.
    #[serde(default)]
    pub rhythm_is_drums: bool,
    /// Beats per bar (meter numerator), for finding the beats in the recording.
    #[serde(default = "four_beats")]
    pub beats_per_bar: u32,
    /// Anchors set by hand (score time → recording time): the path goes through them, and a
    /// bar starting there keeps exactly that time.
    #[serde(default)]
    pub fixed: Vec<FixedAnchor>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct FixedAnchor {
    pub score: f64,
    pub media: f64,
}

/// How a bar found its place in the recording.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Placement {
    /// On a beat of the drums (or of the attacks that give the beat).
    Beat,
    /// Its notes laid onto the attacks in the recording.
    Attacks,
    /// Only from the comparison of the sound.
    Estimate,
    /// Set by hand.
    Hand,
}

fn four_beats() -> u32 {
    4
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BarAnchor {
    pub score: f64,
    pub media: f64,
    /// How well the notes of this bar match the recording (0 to 1, chroma only).
    pub similarity: f32,
    /// Moved onto an attack in the recording.
    pub snapped: bool,
    pub placed: Placement,
    /// Placed with confidence; otherwise worth a look (shown as "please check").
    pub sure: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GapKind {
    /// The recording has material the score lacks; the notes wait.
    ExtraInRecording,
    /// The score has material the recording lacks; the notes hurry through it.
    MissingInRecording,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub kind: GapKind,
    pub score_start: f64,
    pub score_end: f64,
    pub media_start: f64,
    pub media_end: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignResult {
    pub anchors: Vec<BarAnchor>,
    /// Semitones the recording sounds above the score (−1: tuned down a half step).
    pub transpose: i32,
    /// The recording's tuning against A = 440 Hz in cents (−50 to 50), on top of `transpose`.
    pub tuning_cents: f64,
    /// Mean chroma similarity along the path (0 to 1).
    pub similarity: f32,
    /// The bars were moved onto the beats found in the recording.
    pub on_beats: bool,
    pub gaps: Vec<Gap>,
    /// Recording time of score time 0 and of the score's end.
    pub media_start: f64,
    pub media_end: f64,
    pub frame_seconds: f64,
}

// ---------------------------------------------------------------- recording features

struct Spectrogram {
    fft: std::sync::Arc<dyn realfft::RealToComplex<f32>>,
    window: Vec<f32>,
    input: Vec<f32>,
    output: Vec<realfft::num_complex::Complex<f32>>,
    scratch: Vec<realfft::num_complex::Complex<f32>>,
    hop: usize,
}

impl Spectrogram {
    fn new(size: usize, hop: usize) -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(size);
        let window = (0..size)
            .map(|n| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * n as f32 / size as f32).cos())
            .collect();
        Self {
            input: fft.make_input_vec(),
            output: fft.make_output_vec(),
            scratch: fft.make_scratch_vec(),
            fft,
            window,
            hop,
        }
    }
    fn frames(&self, samples: usize) -> usize {
        samples / self.hop + 1
    }
    /// Magnitudes of frame `index`, centred on sample `index * hop`.
    fn magnitudes(
        &mut self,
        samples: &[f32],
        index: usize,
    ) -> &[realfft::num_complex::Complex<f32>] {
        let size = self.window.len();
        let start = (index * self.hop) as isize - (size / 2) as isize;
        for (n, value) in self.input.iter_mut().enumerate() {
            let at = start + n as isize;
            *value = if at >= 0 && (at as usize) < samples.len() {
                samples[at as usize] * self.window[n]
            } else {
                0.0
            };
        }
        let _ = self
            .fft
            .process_with_scratch(&mut self.input, &mut self.output, &mut self.scratch);
        &self.output
    }
}

/// How far the recording's tuning lies from A = 440 Hz, in semitones (−0.5 to 0.5): the
/// strongest spectral peaks between 80 Hz and 2 kHz are collected in a histogram of their
/// distance to the nearest equal-tempered pitch. Old records often sit a quarter tone off.
fn estimate_tuning(samples: &[f32]) -> f64 {
    const SIZE: usize = 8192;
    let mut spectrogram = Spectrogram::new(SIZE, RATE as usize / 2);
    let mut histogram = [0.0f64; 100];
    for index in 0..spectrogram.frames(samples.len()) {
        let spectrum = spectrogram.magnitudes(samples, index);
        let levels: Vec<f64> = spectrum.iter().map(|c| c.norm() as f64).collect();
        let loudest = levels.iter().copied().fold(0.0, f64::max);
        if loudest <= 1e-6 {
            continue;
        }
        for bin in 2..levels.len() - 1 {
            let (a, b, c) = (levels[bin - 1], levels[bin], levels[bin + 1]);
            if !(b > a && b >= c && b > loudest * 0.1) {
                continue;
            }
            // Parabola through the log levels gives the peak between the bins.
            let (la, lb, lc) = ((a + 1e-9).ln(), (b + 1e-9).ln(), (c + 1e-9).ln());
            let curve = la - 2.0 * lb + lc;
            let shift = if curve.abs() > 1e-12 {
                0.5 * (la - lc) / curve
            } else {
                0.0
            };
            let hz = (bin as f64 + shift) * RATE as f64 / SIZE as f64;
            if !(80.0..=2000.0).contains(&hz) {
                continue;
            }
            let midi = 69.0 + 12.0 * (hz / 440.0).log2();
            let slot = (((midi - midi.round()) + 0.5) * 100.0).floor() as usize % 100;
            histogram[slot] += b;
        }
    }
    let best = (0..100)
        .max_by(|&x, &y| histogram[x].total_cmp(&histogram[y]))
        .unwrap_or(50);
    if histogram[best] <= 0.0 {
        return 0.0;
    }
    (best as f64 + 0.5) / 100.0 - 0.5
}

/// Pitch class and weight for every FFT bin between 60 Hz and 5 kHz; `tuning` in semitones
/// moves the pitch grid onto the recording's own tuning.
fn chroma_bins(size: usize, tuning: f64) -> Vec<(usize, usize, f32)> {
    (1..size / 2)
        .filter_map(|bin| {
            let hz = bin as f64 * RATE as f64 / size as f64;
            if !(60.0..=5000.0).contains(&hz) {
                return None;
            }
            let midi = 69.0 + 12.0 * (hz / 440.0).log2() - tuning;
            let nearest = midi.round();
            let weight = (1.0 - 2.0 * (midi - nearest).abs()) as f32;
            (weight > 0.0).then(|| (bin, (nearest as i64).rem_euclid(12) as usize, weight))
        })
        .collect()
}

fn recording_chroma(samples: &[f32], tuning: f64) -> Vec<Chroma> {
    let mut spectrogram = Spectrogram::new(WINDOW, HOP);
    let bins = chroma_bins(WINDOW, tuning);
    let raw = (0..spectrogram.frames(samples.len()))
        .map(|index| {
            let spectrum = spectrogram.magnitudes(samples, index);
            let mut chroma = [0.0f32; 12];
            for &(bin, class, weight) in &bins {
                chroma[class] += spectrum[bin].norm_sqr() * weight;
            }
            chroma
        })
        .collect();
    normalize_chroma(raw)
}

/// Log compression relative to the mean frame energy, then unit length per frame. Quiet frames
/// become the even vector, so silence matches silence (rests).
fn normalize_chroma(raw: Vec<Chroma>) -> Vec<Chroma> {
    let energies: Vec<f32> = raw.iter().map(|c| c.iter().sum()).collect();
    let sounding: Vec<f32> = energies.iter().copied().filter(|e| *e > 0.0).collect();
    let mean = if sounding.is_empty() {
        1.0
    } else {
        sounding.iter().sum::<f32>() / sounding.len() as f32
    };
    let even = [1.0 / 12f32.sqrt(); 12];
    raw.into_iter()
        .zip(energies)
        .map(|(chroma, energy)| {
            if energy < mean * 1e-3 {
                return even;
            }
            let mut out = chroma.map(|v| (1.0 + 10.0 * v / mean).ln());
            let norm = out.iter().map(|v| v * v).sum::<f32>().sqrt();
            if norm < 1e-6 {
                return even;
            }
            out.iter_mut().for_each(|v| *v /= norm);
            out
        })
        .collect()
}

/// Spectral flux on the fine grid with the local mean taken off.
fn attack_curve(samples: &[f32]) -> Vec<f32> {
    let mut spectrogram = Spectrogram::new(ONSET_WINDOW, ONSET_HOP);
    let top = (10_000.0 * ONSET_WINDOW as f64 / RATE as f64) as usize;
    let mut previous = vec![0.0f32; top];
    let flux: Vec<f32> = (0..spectrogram.frames(samples.len()))
        .map(|index| {
            let spectrum = spectrogram.magnitudes(samples, index);
            let mut sum = 0.0;
            for bin in 1..top {
                let level = (1.0 + 100.0 * spectrum[bin].norm()).ln();
                sum += (level - previous[bin]).max(0.0);
                previous[bin] = level;
            }
            sum
        })
        .collect();
    let mean = moving_mean(&flux, (0.25 / ONSET_FRAME) as usize);
    let peaks: Vec<f32> = flux
        .iter()
        .zip(&mean)
        .map(|(f, m)| (f - m).max(0.0))
        .collect();
    peaks
}

/// The attack curve scaled to the loudest attack within ±3 s (0 to 1).
fn recording_onsets(samples: &[f32]) -> Vec<f32> {
    scale_locally(&attack_curve(samples), (3.0 / ONSET_FRAME) as usize)
}

fn moving_mean(values: &[f32], radius: usize) -> Vec<f32> {
    let mut prefix = vec![0.0f64; values.len() + 1];
    for (i, v) in values.iter().enumerate() {
        prefix[i + 1] = prefix[i] + *v as f64;
    }
    (0..values.len())
        .map(|i| {
            let (a, b) = (i.saturating_sub(radius), (i + radius + 1).min(values.len()));
            ((prefix[b] - prefix[a]) / (b - a) as f64) as f32
        })
        .collect()
}

/// Each value divided by the largest value within ±`radius` (sliding maximum).
fn scale_locally(values: &[f32], radius: usize) -> Vec<f32> {
    let mut window = std::collections::VecDeque::<usize>::new();
    let mut maxima = vec![0.0f32; values.len()];
    let mut next = 0;
    for (i, slot) in maxima.iter_mut().enumerate() {
        let end = (i + radius).min(values.len().saturating_sub(1));
        while next <= end && next < values.len() {
            while window.back().is_some_and(|&b| values[b] <= values[next]) {
                window.pop_back();
            }
            window.push_back(next);
            next += 1;
        }
        while window.front().is_some_and(|&f| f + radius < i) {
            window.pop_front();
        }
        *slot = window.front().map_or(0.0, |&f| values[f]);
    }
    values
        .iter()
        .zip(maxima)
        .map(|(v, m)| if m > 1e-9 { (v / m).min(1.0) } else { 0.0 })
        .collect()
}

/// The fine onset curve pooled onto the feature frames (maximum around each frame centre).
fn pooled_onsets(fine: &[f32], frames: usize) -> Vec<f32> {
    let per = HOP / ONSET_HOP;
    (0..frames)
        .map(|j| {
            let centre = j * per;
            let (a, b) = (
                centre.saturating_sub(per / 2),
                (centre + per / 2).min(fine.len()),
            );
            fine.get(a..b)
                .map_or(0.0, |s| s.iter().copied().fold(0.0, f32::max))
        })
        .collect()
}

// ---------------------------------------------------------------- score features

fn score_frames(score: &ScoreInput) -> usize {
    (score.duration.max(0.0) / FRAME).ceil() as usize + 1
}

fn score_chroma(score: &ScoreInput) -> Vec<Chroma> {
    let frames = score_frames(score);
    let mut raw = vec![[0.0f32; 12]; frames];
    // Partials that land on other pitch classes: fifth (3rd harmonic), major third (5th).
    const PARTIALS: [(i32, f32); 3] = [(0, 1.0), (7, 0.35), (4, 0.12)];
    for note in score
        .notes
        .iter()
        .filter(|n| !n.percussion && n.duration > 0.0)
    {
        let first = (note.time / FRAME).round().max(0.0) as usize;
        let last = (((note.time + note.duration) / FRAME).round() as usize).min(frames - 1);
        let level = note.velocity.clamp(0.1, 1.0).powi(2);
        for (frame, chroma) in raw.iter_mut().enumerate().take(last + 1).skip(first) {
            let elapsed = (frame as f64 * FRAME - note.time).max(0.0);
            // Plucked strings fade; a held note still sounds at a quarter of its attack.
            let envelope = (-elapsed / 1.5).exp().max(0.25) as f32 * level;
            for (offset, weight) in PARTIALS {
                chroma[(note.midi + offset).rem_euclid(12) as usize] += envelope * weight;
            }
        }
    }
    normalize_chroma(raw)
}

fn score_onsets(score: &ScoreInput) -> Vec<f32> {
    let frames = score_frames(score);
    let mut onsets = vec![0.0f32; frames];
    for note in &score.notes {
        if score.rhythm_is_drums && !note.percussion {
            continue;
        }
        let frame = (note.time / FRAME).round();
        if frame >= 0.0 && (frame as usize) < frames {
            onsets[frame as usize] += note.velocity.clamp(0.1, 1.0);
        }
    }
    scale_locally(&onsets, (3.0 / FRAME) as usize)
}

fn rotate(chroma: &[Chroma], semitones: i32) -> Vec<Chroma> {
    chroma
        .iter()
        .map(|c| std::array::from_fn(|class| c[(class as i32 - semitones).rem_euclid(12) as usize]))
        .collect()
}

fn coarsen(chroma: &[Chroma], onsets: &[f32]) -> (Vec<Chroma>, Vec<f32>) {
    let groups = chroma.len().div_ceil(COARSE);
    let coarse_chroma = (0..groups)
        .map(|g| {
            let mut sum = [0.0f32; 12];
            for c in &chroma[g * COARSE..((g + 1) * COARSE).min(chroma.len())] {
                sum.iter_mut().zip(c).for_each(|(s, v)| *s += v);
            }
            let norm = sum.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-9);
            sum.map(|v| v / norm)
        })
        .collect();
    let coarse_onsets = (0..groups)
        .map(|g| {
            onsets[g * COARSE..((g + 1) * COARSE).min(onsets.len())]
                .iter()
                .copied()
                .fold(0.0, f32::max)
        })
        .collect();
    (coarse_chroma, coarse_onsets)
}

struct Features<'a> {
    score: &'a [Chroma],
    score_onsets: &'a [f32],
    media: &'a [Chroma],
    media_onsets: &'a [f32],
}

impl Features<'_> {
    fn chroma_cost(&self, i: usize, j: usize) -> f32 {
        let dot: f32 = self.score[i]
            .iter()
            .zip(&self.media[j])
            .map(|(a, b)| a * b)
            .sum();
        (1.0 - dot).max(0.0)
    }
    fn cost(&self, i: usize, j: usize) -> f32 {
        self.chroma_cost(i, j) + ONSET_WEIGHT * (self.score_onsets[i] - self.media_onsets[j]).abs()
    }
}

// ---------------------------------------------------------------- dynamic time warping

/// Allowed recording frames per score frame (inclusive, both bounds non-decreasing).
struct Band {
    lo: Vec<usize>,
    hi: Vec<usize>,
}

impl Band {
    fn full(rows: usize, columns: usize) -> Self {
        Self {
            lo: vec![0; rows],
            hi: vec![columns - 1; rows],
        }
    }

    /// The coarse path scaled up, widened by `radius` and made monotone.
    fn around(path: &[(usize, usize)], rows: usize, columns: usize, radius: usize) -> Self {
        let mut lo = vec![usize::MAX; rows];
        let mut hi = vec![0; rows];
        for &(ci, cj) in path {
            for i in ci * COARSE..((ci + 1) * COARSE).min(rows) {
                lo[i] = lo[i].min(cj * COARSE);
                hi[i] = hi[i].max(((cj + 1) * COARSE - 1).min(columns - 1));
            }
        }
        for i in 0..rows {
            if lo[i] == usize::MAX {
                (lo[i], hi[i]) = if i > 0 {
                    (lo[i - 1], hi[i - 1])
                } else {
                    (0, columns - 1)
                };
            }
            lo[i] = lo[i].saturating_sub(radius).min(columns - 1);
            hi[i] = (hi[i] + radius).min(columns - 1);
        }
        for i in (0..rows.saturating_sub(1)).rev() {
            lo[i] = lo[i].min(lo[i + 1]);
        }
        for i in 1..rows {
            hi[i] = hi[i].max(hi[i - 1]);
        }
        Self { lo, hi }
    }

    fn width(&self, i: usize) -> usize {
        self.hi[i] + 1 - self.lo[i]
    }
}

const DIAGONAL: u8 = 0;
const SCORE_ONLY: u8 = 1; // (i-1, j): the score moves on, the recording waits
const MEDIA_ONLY: u8 = 2; // (i, j-1): the recording moves on, the score waits
const START: u8 = 3;

/// Cheapest path from any recording frame in the first score row to any in the last. Returns
/// the total cost and, if asked, the path from first to last row.
fn warp(
    band: &Band,
    cost: &dyn Fn(usize, usize) -> f32,
    with_path: bool,
) -> (f32, Vec<(usize, usize)>) {
    let rows = band.lo.len();
    let mut offsets = Vec::with_capacity(rows + 1);
    offsets.push(0usize);
    for i in 0..rows {
        offsets.push(offsets[i] + band.width(i));
    }
    let mut steps = if with_path {
        vec![START; offsets[rows]]
    } else {
        Vec::new()
    };
    let mut previous: Vec<f32> = Vec::new();
    let mut current: Vec<f32> = Vec::new();
    for i in 0..rows {
        let (lo, hi) = (band.lo[i], band.hi[i]);
        current.clear();
        current.resize(hi + 1 - lo, f32::INFINITY);
        for j in lo..=hi {
            let c = cost(i, j);
            let (mut best, mut step) = (f32::INFINITY, START);
            if i == 0 {
                (best, step) = (c + TAIL_COST * j as f32, START);
            } else {
                let (plo, phi) = (band.lo[i - 1], band.hi[i - 1]);
                if j > plo && j - 1 <= phi {
                    let v = previous[j - 1 - plo] + c;
                    if v < best {
                        (best, step) = (v, DIAGONAL);
                    }
                }
                if (plo..=phi).contains(&j) {
                    let v = previous[j - plo] + c + STEP_PENALTY;
                    if v < best {
                        (best, step) = (v, SCORE_ONLY);
                    }
                }
            }
            if j > lo {
                let v = current[j - 1 - lo] + c + STEP_PENALTY;
                if v < best {
                    (best, step) = (v, MEDIA_ONLY);
                }
            }
            current[j - lo] = best;
            if with_path {
                steps[offsets[i] + j - lo] = step;
            }
        }
        std::mem::swap(&mut previous, &mut current);
    }
    let last = rows - 1;
    let columns = band.hi[last] + 1;
    let (end, total) = previous
        .iter()
        .enumerate()
        .map(|(k, &v)| {
            (
                k,
                v + TAIL_COST * (columns - 1 - (band.lo[last] + k)) as f32,
            )
        })
        .fold(
            (0, f32::INFINITY),
            |(bj, bv), (k, v)| if v < bv { (k, v) } else { (bj, bv) },
        );
    if !with_path {
        return (total, Vec::new());
    }
    let (mut i, mut j) = (last, band.lo[last] + end);
    let mut path = vec![(i, j)];
    loop {
        match steps[offsets[i] + j - band.lo[i]] {
            DIAGONAL => (i, j) = (i - 1, j - 1),
            SCORE_ONLY => i -= 1,
            MEDIA_ONLY => j -= 1,
            _ => break,
        }
        path.push((i, j));
    }
    path.reverse();
    (total, path)
}

// ---------------------------------------------------------------- from path to anchors

/// Recording frame for every score frame, plus the waits found on the path.
struct Mapping {
    media: Vec<f64>,
    similarity: Vec<f32>,
    gaps: Vec<Gap>,
}

fn mapping(path: &[(usize, usize)], rows: usize, features: &Features) -> Mapping {
    let mut cells: Vec<Vec<usize>> = vec![Vec::new(); rows];
    for &(i, j) in path {
        cells[i].push(j);
    }
    let gap_frames = (GAP_SECONDS / FRAME) as usize;
    let mut gaps = Vec::new();
    let mut media = Vec::with_capacity(rows);
    let mut similarity = Vec::with_capacity(rows);
    for (i, row) in cells.iter().enumerate() {
        let (first, last) = (row[0], row[row.len() - 1]);
        // Waits on the first or last score frame are intro and outro, not gaps.
        if last - first >= gap_frames && i > 0 && i + 1 < rows {
            gaps.push(Gap {
                kind: GapKind::ExtraInRecording,
                score_start: i as f64 * FRAME,
                score_end: i as f64 * FRAME,
                media_start: first as f64 * FRAME,
                media_end: last as f64 * FRAME,
            });
        }
        // A long wait: the score frame belongs where it matches best, not in the middle.
        let at = if (last - first) as f64 * FRAME > 0.5 {
            *row.iter()
                .min_by(|a, b| features.cost(i, **a).total_cmp(&features.cost(i, **b)))
                .unwrap() as f64
        } else {
            (first + last) as f64 / 2.0
        };
        media.push(at);
        similarity.push(
            row.iter()
                .map(|&j| 1.0 - features.chroma_cost(i, j))
                .sum::<f32>()
                / row.len() as f32,
        );
    }
    // Runs of score frames on one recording frame: the recording skips that part of the score.
    let mut run_start = 0;
    for i in 1..=rows {
        let same = i < rows && cells[i][0] == *cells[i - 1].last().unwrap();
        if !same {
            if i - run_start > gap_frames {
                let j = cells[run_start][cells[run_start].len() - 1];
                gaps.push(Gap {
                    kind: GapKind::MissingInRecording,
                    score_start: run_start as f64 * FRAME,
                    score_end: (i - 1) as f64 * FRAME,
                    media_start: j as f64 * FRAME,
                    media_end: j as f64 * FRAME,
                });
            }
            run_start = i;
        }
    }
    gaps.sort_by(|a, b| a.score_start.total_cmp(&b.score_start));
    // Waits split over neighbouring score frames are one gap.
    let mut merged: Vec<Gap> = Vec::with_capacity(gaps.len());
    for gap in gaps {
        match merged.last_mut() {
            Some(last)
                if last.kind == gap.kind
                    && gap.score_start - last.score_end < 1.0
                    && gap.media_start - last.media_end < 1.0 =>
            {
                last.score_end = gap.score_end;
                last.media_end = gap.media_end;
            }
            _ => merged.push(gap),
        }
    }
    let gaps = merged;
    Mapping {
        media,
        similarity,
        gaps,
    }
}

impl Mapping {
    fn media_at(&self, score: f64) -> f64 {
        let x = (score / FRAME).clamp(0.0, (self.media.len() - 1) as f64);
        let i = x.floor() as usize;
        let next = (i + 1).min(self.media.len() - 1);
        (self.media[i] + (self.media[next] - self.media[i]) * (x - i as f64)) * FRAME
    }
    fn similarity_between(&self, from: f64, to: f64) -> f32 {
        let a = ((from / FRAME).round().max(0.0) as usize).min(self.similarity.len() - 1);
        let b = ((to / FRAME).round() as usize).clamp(a + 1, self.similarity.len());
        self.similarity[a..b].iter().sum::<f32>() / (b - a) as f32
    }
}

/// Weighted straight line through the neighbouring bars, evaluated at bar `index`. Bars on the
/// other side of a gap are not neighbours.
fn smoothed(bars: &[f64], media: &[f64], weights: &[f64], segment: &[usize], index: usize) -> f64 {
    let range = index.saturating_sub(SMOOTH_BARS)..(index + SMOOTH_BARS + 1).min(bars.len());
    let near: Vec<usize> = range.filter(|&k| segment[k] == segment[index]).collect();
    if near.len() < 3 {
        return media[index];
    }
    let total: f64 = near.iter().map(|&k| weights[k]).sum();
    let mean_x = near.iter().map(|&k| weights[k] * bars[k]).sum::<f64>() / total;
    let mean_y = near.iter().map(|&k| weights[k] * media[k]).sum::<f64>() / total;
    let (mut sxy, mut sxx) = (0.0, 0.0);
    for &k in &near {
        sxy += weights[k] * (bars[k] - mean_x) * (media[k] - mean_y);
        sxx += weights[k] * (bars[k] - mean_x).powi(2);
    }
    if sxx < 1e-12 {
        return media[index];
    }
    mean_y + sxy / sxx * (bars[index] - mean_x)
}

/// The shift (within ±`FIT_SECONDS`) that lays a bar's attacks, already placed in the
/// recording at `times`, best onto the recording's attack curve. None if the bar has too few
/// attacks or no shift lays them clearly onto attacks in the recording.
fn fit_bar(onsets: &[f32], times: &[f64]) -> Option<f64> {
    if times.len() < 2 {
        return None;
    }
    let value = |t: f64| {
        let centre = (t / ONSET_FRAME).round();
        if centre < 1.0 {
            return 0.0;
        }
        let centre = centre as usize;
        onsets
            .get(centre - 1..(centre + 2).min(onsets.len()))
            .map_or(0.0, |s| s.iter().copied().fold(0.0, f32::max)) as f64
    };
    let steps = (FIT_SECONDS / ONSET_FRAME) as i64;
    let (mut best, mut sum) = ((f64::NEG_INFINITY, 0.0, 0.0), 0.0);
    for step in -steps..=steps {
        let shift = step as f64 * ONSET_FRAME;
        let mean = times.iter().map(|&t| value(t + shift)).sum::<f64>() / times.len() as f64;
        sum += mean;
        // Small shifts are preferred when two fit about equally well.
        let fit = mean - 0.15 * shift.abs() / FIT_SECONDS;
        if fit > best.0 {
            best = (fit, mean, shift);
        }
    }
    // The best shift must meet clear attacks, clearly more than shifts do on average.
    let average = sum / (2 * steps + 1) as f64;
    (best.1 >= 0.2 && best.1 >= 1.5 * average).then_some(best.2)
}

/// Moves `media` onto the strongest attack within ±`SNAP_SECONDS` (nearer attacks preferred).
fn snap(onsets: &[f32], media: f64) -> Option<f64> {
    let centre = media / ONSET_FRAME;
    let reach = SNAP_SECONDS / ONSET_FRAME;
    let (a, b) = (
        (centre - reach).floor().max(0.0) as usize,
        ((centre + reach).ceil() as usize).min(onsets.len()),
    );
    let mut best: Option<(usize, f32)> = None;
    for (k, &value) in onsets.iter().enumerate().take(b).skip(a) {
        let is_peak =
            (k == 0 || onsets[k - 1] <= value) && onsets.get(k + 1).is_none_or(|&n| n < value);
        if !is_peak || value < 0.3 {
            continue;
        }
        let weighted = value * (1.0 - 0.5 * ((k as f64 - centre).abs() / reach) as f32);
        if best.is_none_or(|(_, w)| weighted > w) {
            best = Some((k, weighted));
        }
    }
    best.map(|(k, _)| k as f64 * ONSET_FRAME)
}

/// Beats in an onset curve (dynamic programming after Ellis 2007): every beat follows the
/// previous one about `period` frames later, and lands where the curve is strong. Returns
/// beat times in seconds.
fn track_beats(onsets: &[f32], period: f64) -> Vec<f64> {
    if onsets.len() < 4 || period.is_nan() || period < 4.0 {
        return Vec::new();
    }
    let mean = onsets.iter().sum::<f32>() / onsets.len() as f32;
    let spread = (onsets.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / onsets.len() as f32)
        .sqrt()
        .max(1e-6);
    let strength: Vec<f64> = onsets.iter().map(|v| (*v / spread) as f64).collect();
    let mut score = strength.clone();
    let mut back = vec![usize::MAX; onsets.len()];
    // How strictly the beat keeps its period (larger: steadier).
    const STEADY: f64 = 100.0;
    for i in 0..onsets.len() {
        let first = (i as f64 - 2.0 * period).max(0.0) as usize;
        let last = (i as f64 - period / 2.0).floor();
        if last < 0.0 {
            continue;
        }
        let mut best = (f64::NEG_INFINITY, usize::MAX);
        for (p, &earlier) in score.iter().enumerate().take(last as usize + 1).skip(first) {
            let value = earlier - STEADY * ((i - p) as f64 / period).ln().powi(2);
            if value > best.0 {
                best = (value, p);
            }
        }
        if best.1 != usize::MAX {
            score[i] = strength[i] + best.0;
            back[i] = best.1;
        }
    }
    let tail = (onsets.len() as f64 - 2.0 * period).max(0.0) as usize;
    let mut i = (tail..onsets.len())
        .max_by(|&a, &b| score[a].total_cmp(&score[b]))
        .unwrap_or(onsets.len() - 1);
    let mut beats = vec![i as f64 * ONSET_FRAME];
    while back[i] != usize::MAX {
        i = back[i];
        beats.push(i as f64 * ONSET_FRAME);
    }
    beats.reverse();
    beats
}

/// The beat nearest to `time` and its distance.
fn nearest_beat(beats: &[f64], time: f64) -> Option<(f64, f64)> {
    let at = beats.partition_point(|&b| b < time);
    [at.checked_sub(1), Some(at)]
        .into_iter()
        .flatten()
        .filter_map(|k| beats.get(k))
        .map(|&b| (b, (b - time).abs()))
        .min_by(|a, b| a.1.total_cmp(&b.1))
}

/// Aligns the score with the recording. `tonal` carries the pitched instruments (stems or the
/// whole mix), `rhythm` the attacks (drums stem or the same signal); both at `RATE`.
pub fn align(score: &ScoreInput, tonal: &[f32], rhythm: &[f32]) -> Result<AlignResult, String> {
    if score.duration.is_nan()
        || score.duration <= 1.0
        || !score.notes.iter().any(|n| !n.percussion)
    {
        return Err(crate::tr!(
            "The score has no pitched notes to compare.",
            "Die Noten enthalten keine Töne zum Vergleichen."
        )
        .into());
    }
    if tonal.len() < RATE as usize * 4 {
        return Err(crate::tr!("The recording is too short.", "Die Aufnahme ist zu kurz.").into());
    }
    // The drums only help if the score has a drum part to compare them with.
    let drums =
        score.rhythm_is_drums && !rhythm.is_empty() && score.notes.iter().any(|n| n.percussion);
    let score = &ScoreInput {
        rhythm_is_drums: drums,
        ..score.clone()
    };
    let tuning = estimate_tuning(tonal);
    let media_chroma = recording_chroma(tonal, tuning);
    let fine_onsets = recording_onsets(if drums { rhythm } else { tonal });
    // Beats come from the drums whenever they are there, even without drum notes in the score.
    // Not scaled locally: in a passage without drums, noise must not look like beats.
    let beat_onsets = attack_curve(if rhythm.is_empty() { tonal } else { rhythm });
    let media_onsets = pooled_onsets(&fine_onsets, media_chroma.len());
    let plain_chroma = score_chroma(score);
    let notes_onsets = score_onsets(score);
    let rows = plain_chroma.len();
    let columns = media_chroma.len();

    // Coarse: the whole song, every transposition.
    let (coarse_media, coarse_media_onsets) = coarsen(&media_chroma, &media_onsets);
    let mut best: Option<(f32, i32)> = None;
    for transpose in -6..6 {
        let rotated = rotate(&plain_chroma, transpose);
        let (coarse_score, coarse_onsets) = coarsen(&rotated, &notes_onsets);
        let features = Features {
            score: &coarse_score,
            score_onsets: &coarse_onsets,
            media: &coarse_media,
            media_onsets: &coarse_media_onsets,
        };
        let band = Band::full(coarse_score.len(), coarse_media.len());
        let (total, _) = warp(&band, &|i, j| features.cost(i, j), false);
        if best.is_none_or(|(b, _)| total < b) {
            best = Some((total, transpose));
        }
    }
    let transpose = best.map_or(0, |(_, t)| t);
    let score_chroma = rotate(&plain_chroma, transpose);
    let (coarse_score, coarse_onsets) = coarsen(&score_chroma, &notes_onsets);
    let coarse = Features {
        score: &coarse_score,
        score_onsets: &coarse_onsets,
        media: &coarse_media,
        media_onsets: &coarse_media_onsets,
    };
    // Anchors set by hand: their score frame may only meet the recording frame they name.
    let pinned: Vec<(usize, usize)> = score
        .fixed
        .iter()
        .filter(|f| f.score.is_finite() && f.media.is_finite() && f.score >= 0.0 && f.media >= 0.0)
        .map(|f| {
            (
                (f.score / FRAME).round() as usize,
                (f.media / FRAME).round() as usize,
            )
        })
        .filter(|&(i, j)| i < rows && j < columns)
        .collect();
    let pin = |i: usize, j: usize, scale: usize| -> f32 {
        pinned
            .iter()
            .filter(|(pi, _)| pi / scale == i)
            .map(|(_, pj)| {
                if (j as i64 - (pj / scale) as i64).abs() > 1 {
                    PIN_COST
                } else {
                    0.0
                }
            })
            .sum()
    };
    let (_, coarse_path) = warp(
        &Band::full(coarse_score.len(), coarse_media.len()),
        &|i, j| coarse.cost(i, j) + pin(i, j, COARSE),
        true,
    );

    // Fine: a band around the coarse path.
    let fine = Features {
        score: &score_chroma,
        score_onsets: &notes_onsets,
        media: &media_chroma,
        media_onsets: &media_onsets,
    };
    let band = Band::around(&coarse_path, rows, columns, BAND);
    let (_, path) = warp(&band, &|i, j| fine.cost(i, j) + pin(i, j, 1), true);
    let map = mapping(&path, rows, &fine);

    // One anchor per bar.
    let mut bars: Vec<f64> = score
        .bars
        .iter()
        .copied()
        .filter(|t| t.is_finite() && *t >= 0.0 && *t < score.duration)
        .collect();
    bars.sort_by(f64::total_cmp);
    bars.dedup_by(|a, b| (*a - *b).abs() < 0.05);
    if bars.is_empty() {
        bars.push(0.0);
    }
    let raw: Vec<f64> = bars.iter().map(|&t| map.media_at(t)).collect();
    let similarity: Vec<f32> = bars
        .iter()
        .enumerate()
        .map(|(k, &t)| {
            map.similarity_between(t, bars.get(k + 1).copied().unwrap_or(score.duration))
        })
        .collect();
    let mut segment = vec![0usize; bars.len()];
    for k in 1..bars.len() {
        let split = map
            .gaps
            .iter()
            .any(|g| g.score_end >= bars[k - 1] && g.score_start < bars[k]);
        segment[k] = segment[k - 1] + usize::from(split);
    }
    let weights: Vec<f64> = similarity
        .iter()
        .map(|s| (*s as f64).powi(2) + 0.01)
        .collect();
    let starts: Vec<bool> = bars
        .iter()
        .map(|&t| {
            score
                .notes
                .iter()
                .any(|n| (n.time - t).abs() < 0.03 && (!score.rhythm_is_drums || n.percussion))
        })
        .collect();
    let smooth: Vec<f64> = (0..bars.len())
        .map(|k| smoothed(&bars, &raw, &weights, &segment, k))
        .collect();
    // The beat in the recording: bar lengths found so far divided by the beats per bar.
    let per_bar = score.beats_per_bar.clamp(1, 32) as f64;
    let mut beat_lengths: Vec<f64> = smooth
        .windows(2)
        .zip(segment.windows(2))
        .filter(|(_, s)| s[0] == s[1])
        .map(|(m, _)| (m[1] - m[0]) / per_bar)
        .filter(|l| *l > 0.2 && *l < 2.0)
        .collect();
    beat_lengths.sort_by(f64::total_cmp);
    let beats = beat_lengths
        .get(beat_lengths.len() / 2)
        .map(|beat| track_beats(&beat_onsets, beat / ONSET_FRAME))
        .unwrap_or_default();
    // The beats are used only if they agree with the bars found by the comparison: most bars
    // must lie close to a beat (not on the offbeats in between).
    let beat_length = beat_lengths
        .get(beat_lengths.len() / 2)
        .copied()
        .unwrap_or(0.5);
    let distances: Vec<f64> = smooth
        .iter()
        .filter_map(|&m| nearest_beat(&beats, m).map(|(_, d)| d))
        .collect();
    let close = distances
        .iter()
        .filter(|&&d| d < BEAT_AGREEMENT * beat_length)
        .count();
    let beats_agree = !distances.is_empty() && close as f64 >= 0.6 * distances.len() as f64;
    let nearest_index = |time: f64| {
        let at = beats.partition_point(|&b| b < time);
        [at.checked_sub(1), Some(at)]
            .into_iter()
            .flatten()
            .filter(|&i| i < beats.len())
            .min_by(|&a, &b| (beats[a] - time).abs().total_cmp(&(beats[b] - time).abs()))
            .filter(|&i| (beats[i] - time).abs() < BEAT_REACH * beat_length)
    };
    // Beats count only where the drums (or whatever gives the beats) actually play: an intro
    // without drums has no beats, only the ones the tracker filled in at a guessed pace.
    let reach = (1.0 / ONSET_FRAME) as usize;
    let local_peak = |m: f64| {
        let centre = (m / ONSET_FRAME).max(0.0) as usize;
        beat_onsets
            .get(centre.saturating_sub(reach)..(centre + reach).min(beat_onsets.len()))
            .map_or(0.0, |s| s.iter().copied().fold(0.0, f32::max))
    };
    let peaks: Vec<f32> = smooth.iter().map(|&m| local_peak(m)).collect();
    let mut sorted_peaks = peaks.clone();
    sorted_peaks.sort_by(f32::total_cmp);
    let typical = sorted_peaks
        .get(sorted_peaks.len() / 2)
        .copied()
        .unwrap_or(0.0);
    let drummed: Vec<bool> = peaks.iter().map(|&p| p > 0.35 * typical).collect();
    let hand: Vec<Option<f64>> = bars
        .iter()
        .map(|&t| {
            score
                .fixed
                .iter()
                .find(|f| (f.score - t).abs() < 0.03)
                .map(|f| f.media)
        })
        .collect();
    let mut on_beat: Vec<Option<usize>> = (0..bars.len())
        .map(|k| match hand[k] {
            Some(m) if beats_agree => nearest_index(m),
            Some(_) => None,
            None if beats_agree && drummed[k] => nearest_index(smooth[k]),
            None => None,
        })
        .collect();
    // Bars should keep in step with the beats: where most bars around one count the same number
    // of beats from the score's start, a bar that counts differently (a beat early or late, or
    // not on a beat at all) is put in step with them.
    let mut score_beats: Vec<f64> = bars.windows(2).map(|w| (w[1] - w[0]) / per_bar).collect();
    score_beats.sort_by(f64::total_cmp);
    if let Some(&score_beat) = score_beats.get(score_beats.len() / 2) {
        let counted = |k: usize| (bars[k] / score_beat).round() as i64;
        let phase: Vec<Option<i64>> = (0..bars.len())
            .map(|k| on_beat[k].map(|i| i as i64 - counted(k)))
            .collect();
        let corrected: Vec<Option<usize>> = (0..bars.len())
            .map(|k| {
                let near = k.saturating_sub(STEP_WINDOW)..(k + STEP_WINDOW + 1).min(bars.len());
                // A bar set by hand outvotes all others around it.
                let votes: Vec<(i64, usize)> = near
                    .filter(|&j| segment[j] == segment[k])
                    .filter_map(|j| {
                        let weight = if hand[j].is_some() {
                            2 * STEP_WINDOW + 1
                        } else {
                            1
                        };
                        phase[j].map(|p| (p, weight))
                    })
                    .collect();
                let total: usize = votes.iter().map(|v| v.1).sum();
                let mut best = (0usize, 0i64);
                for &(v, _) in &votes {
                    let count: usize = votes.iter().filter(|w| w.0 == v).map(|w| w.1).sum();
                    if count > best.0 {
                        best = (count, v);
                    }
                }
                // Following a bar set by hand, a neighbour may move further than one beat.
                let by_hand = best.0 > 2 * STEP_WINDOW;
                if hand[k].is_some()
                    || !drummed[k]
                    || best.0 < 3
                    || 2 * best.0 <= total
                    || phase[k] == Some(best.1)
                {
                    return on_beat[k];
                }
                let target = counted(k) + best.1;
                // Only a nearby beat: a bar the comparison put far off stays where it is.
                (target >= 0 && (target as usize) < beats.len())
                    .then_some(target as usize)
                    .filter(|&i| {
                        let reach = if by_hand { per_bar * 2.0 } else { 1.5 };
                        (beats[i] - smooth[k]).abs() < beat_length * reach
                    })
                    .or(on_beat[k])
            })
            .collect();
        on_beat = corrected;
    }
    // Attacks of the pitched notes, and of the recording's pitched instruments.
    let mut attacks: Vec<f64> = score
        .notes
        .iter()
        .filter(|n| !n.percussion)
        .map(|n| n.time)
        .collect();
    attacks.sort_by(f64::total_cmp);
    attacks.dedup_by(|a, b| (*a - *b).abs() < 0.02);
    let tonal_onsets = if drums {
        recording_onsets(tonal)
    } else {
        fine_onsets.clone()
    };
    let smooth_all = smooth.clone();
    let rate_before = |k: usize| {
        if k == 0 {
            1.0
        } else {
            (smooth_all[k] - smooth_all[k - 1]) / (bars[k] - bars[k - 1]).max(1e-6)
        }
    };
    let mut anchors: Vec<BarAnchor> = Vec::with_capacity(bars.len());
    for k in 0..bars.len() {
        let smooth = smooth[k];
        let on_beat = on_beat[k].map(|i| beats[i]);
        let snapped = on_beat.or_else(|| {
            // Without a beat: the bar's own attacks in the score, laid onto the recording's.
            let end = bars.get(k + 1).copied().unwrap_or(score.duration);
            let next = if k + 1 < bars.len() {
                smooth_all[k + 1]
            } else {
                smooth + (end - bars[k]) * rate_before(k)
            };
            let scale = (next - smooth) / (end - bars[k]).max(1e-6);
            let times: Vec<f64> = attacks
                .iter()
                .filter(|&&t| t >= bars[k] - 1e-6 && t < end - 1e-6)
                .map(|&t| smooth + (t - bars[k]) * scale)
                .collect();
            fit_bar(&tonal_onsets, &times)
                .map(|shift| smooth + shift)
                .or_else(|| starts[k].then(|| snap(&fine_onsets, smooth)).flatten())
        });
        let hand = hand[k];
        let placed = if hand.is_some() {
            Placement::Hand
        } else if on_beat.is_some() {
            Placement::Beat
        } else if snapped.is_some() {
            Placement::Attacks
        } else {
            Placement::Estimate
        };
        let media = hand.or(snapped).unwrap_or(smooth);
        // Anchors must rise in both times; cleanAnchors in the interface wants 50 ms apart.
        if let Some(last) = anchors.last() {
            if media - last.media < 0.06 {
                if placed != Placement::Hand {
                    continue;
                }
                anchors.pop();
            }
        }
        if media < 0.0 {
            continue;
        }
        let similarity = similarity[k];
        let sure = match placed {
            Placement::Hand => true,
            Placement::Beat => similarity >= 0.5,
            Placement::Attacks => similarity >= 0.75,
            Placement::Estimate => similarity >= 0.85,
        };
        anchors.push(BarAnchor {
            score: bars[k],
            media,
            similarity,
            snapped: snapped.is_some() || hand.is_some(),
            placed,
            sure,
        });
    }
    // A bar where the tempo jumps against both neighbours is worth a look.
    let rates: Vec<f64> = anchors
        .windows(2)
        .map(|w| (w[1].media - w[0].media) / (w[1].score - w[0].score))
        .collect();
    for k in 1..anchors.len().saturating_sub(1) {
        let jump = (rates[k] / rates[k - 1]).ln().abs();
        if jump > TEMPO_JUMP && anchors[k].placed != Placement::Hand {
            anchors[k].sure = false;
        }
    }
    let overall = map.similarity.iter().sum::<f32>() / map.similarity.len() as f32;
    Ok(AlignResult {
        anchors,
        transpose,
        tuning_cents: (tuning * 100.0).round(),
        similarity: overall,
        on_beats: beats_agree,
        gaps: map.gaps.clone(),
        media_start: map.media_at(0.0),
        media_end: map.media_at(score.duration),
        frame_seconds: FRAME,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warp_follows_a_diagonal_with_an_offset() {
        let band = Band::full(10, 20);
        let (_, path) = warp(&band, &|i, j| if j == i + 5 { 0.0 } else { 1.0 }, true);
        assert_eq!(path.first(), Some(&(0, 5)));
        assert_eq!(path.last(), Some(&(9, 14)));
        assert!(path.iter().all(|&(i, j)| j == i + 5));
    }

    #[test]
    fn warp_waits_where_the_recording_has_more() {
        // Rows 0..5 match columns 0..5, rows 5..10 match columns 10..15.
        let band = Band::full(10, 15);
        let target = |i: usize| if i < 5 { i } else { i + 5 };
        let (_, path) = warp(&band, &|i, j| if j == target(i) { 0.0 } else { 1.0 }, true);
        for i in 0..10 {
            assert!(path.contains(&(i, target(i))), "row {i}");
        }
    }

    #[test]
    fn band_around_a_path_is_monotone_and_connected() {
        let path = vec![(0, 0), (1, 1), (1, 2), (1, 3), (2, 4)];
        let band = Band::around(&path, 12, 30, 2);
        for i in 1..12 {
            assert!(band.lo[i] >= band.lo[i - 1] && band.hi[i] >= band.hi[i - 1]);
            assert!(band.lo[i] <= band.hi[i - 1] + 1);
        }
    }

    #[test]
    fn locally_scaled_values_reach_one_at_peaks() {
        let scaled = scale_locally(&[0.0, 2.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 4.0, 0.0], 2);
        assert_eq!(scaled[1], 1.0);
        assert_eq!(scaled[2], 0.5);
        assert_eq!(scaled[8], 1.0);
    }

    #[test]
    fn tuning_a_quarter_tone_high_is_found() {
        let hz = 440.0 * 2f64.powf(0.45 / 12.0);
        let samples: Vec<f32> = (0..RATE as usize * 6)
            .map(|n| (2.0 * std::f64::consts::PI * hz * n as f64 / RATE as f64).sin() as f32)
            .collect();
        assert!((estimate_tuning(&samples) - 0.45).abs() < 0.02);
    }

    #[test]
    fn beats_follow_a_steady_pulse() {
        // Attacks every 43 frames (about 0.5 s) starting at frame 10, with weak noise between.
        let onsets: Vec<f32> = (0..1000)
            .map(|i| {
                if i >= 10 && (i - 10) % 43 == 0 {
                    1.0
                } else {
                    0.05 * ((i % 7) as f32 / 7.0)
                }
            })
            .collect();
        let beats = track_beats(&onsets, 43.0);
        assert!(beats.len() >= 22);
        for beat in &beats {
            let frame = beat / ONSET_FRAME;
            assert!(((frame - 10.0) / 43.0 - ((frame - 10.0) / 43.0).round()).abs() < 0.03);
        }
        assert_eq!(
            nearest_beat(&[1.0, 2.0, 3.0], 2.4),
            Some((2.0, 0.3999999999999999))
        );
    }

    #[test]
    fn a_pinned_frame_forces_the_path() {
        let band = Band::full(10, 20);
        // Cheapest without the pin: j = i + 5. Pinned: row 4 must meet column 12.
        let cost = |i: usize, j: usize| {
            let base = if j == i + 5 { 0.0 } else { 0.2 };
            base + if i == 4 && (j as i64 - 12).abs() > 1 {
                PIN_COST
            } else {
                0.0
            }
        };
        let (_, path) = warp(&band, &cost, true);
        assert!(path
            .iter()
            .any(|&(i, j)| i == 4 && (j as i64 - 12).abs() <= 1));
    }

    #[test]
    fn rotation_moves_pitch_classes_up() {
        let mut c = [0.0f32; 12];
        c[0] = 1.0;
        assert_eq!(rotate(&[c], -1)[0][11], 1.0);
        assert_eq!(rotate(&[c], 2)[0][2], 1.0);
    }
}
