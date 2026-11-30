//! A take heard at another tempo or pitch than it was played at: its tracks through one
//! stretcher, laid at the song time heard, like the recording itself.
//!
//! The take covers one pass of the loop, so it does not wrap: when the song jumps (a seek, the
//! loop's end), the stretcher starts over at the new place with a pre-roll, as the player does.

use super::stretch::Stretch;
use std::sync::Arc;

pub struct TakeStretch {
    stretch: Stretch,
    tracks: usize,
    /// Take frame of the next input frame read.
    cursor: f64,
    /// Input frames owed (fractions carried from block to block).
    due: f64,
    /// The song time the next output frame should be at; none: start over.
    next: Option<f64>,
    transpose: f32,
    input: Vec<f32>,
    output: Vec<f32>,
}

/// Where the take is in the song and how it was played.
pub struct Placement {
    pub start: f64,
    pub tempo: f64,
    pub semitones: f64,
    pub rate: u32,
}

/// What the player plays now.
pub struct Now {
    /// Song time heard at the block's first frame.
    pub heard: f64,
    pub rate: f64,
    pub semitones: f64,
    pub device_rate: u32,
}

/// Song steps larger than this between blocks are jumps.
const JUMP: f64 = 0.005;

fn grow(buffer: &mut Vec<f32>, len: usize) {
    if buffer.len() < len {
        buffer.resize(len, 0.0);
    }
}

impl TakeStretch {
    pub fn new(tracks: usize, rate: u32) -> Self {
        Self {
            stretch: Stretch::new(tracks.max(1), rate),
            tracks: tracks.max(1),
            cursor: 0.0,
            due: 0.0,
            next: None,
            transpose: 0.0,
            input: Vec::new(),
            output: Vec::new(),
        }
    }

    /// The take's frame at song time `song`.
    fn frame(place: &Placement, song: f64) -> f64 {
        (song - place.start) * place.rate as f64 / place.tempo
    }

    /// Take input frames per output frame.
    fn ratio(place: &Placement, now: &Now) -> f64 {
        now.rate / place.tempo * place.rate as f64 / now.device_rate as f64
    }

    /// Reads `out.len() / tracks` frames from `frame` on, silence outside the take.
    fn read(&self, tracks: &[Arc<Vec<f32>>], frame: i64, out: &mut [f32]) {
        let n = self.tracks;
        for (i, chunk) in out.chunks_mut(n).enumerate() {
            let at = frame + i as i64;
            for (t, sample) in chunk.iter_mut().enumerate() {
                *sample = tracks
                    .get(t)
                    .and_then(|track| usize::try_from(at).ok().and_then(|at| track.get(at)))
                    .copied()
                    .unwrap_or(0.0);
            }
        }
    }

    /// Starts over so that the next output frame is the take at song time `heard`.
    fn seek(&mut self, place: &Placement, now: &Now, tracks: &[Arc<Vec<f32>>]) {
        let n = self.tracks;
        let ratio = Self::ratio(place, now);
        self.stretch.reset();
        self.due = 0.0;
        let latency = self.stretch.input_latency();
        self.cursor = Self::frame(place, now.heard) + latency as f64;
        let pre = 3 * latency;
        grow(&mut self.input, n * pre);
        let mut input = std::mem::take(&mut self.input);
        let end = self.cursor.round() as i64;
        self.read(tracks, end - pre as i64, &mut input[..n * pre]);
        self.stretch.seek(&mut input[..n * pre], ratio);
        // Through the output latency, dropped: the first frame heard is the start position.
        let out_frames = self.stretch.output_latency();
        let take = (out_frames as f64 * ratio).round() as usize;
        grow(&mut input, n * take);
        grow(&mut self.output, n * out_frames);
        self.read(tracks, end, &mut input[..n * take]);
        self.stretch
            .process(&mut input[..n * take], &mut self.output[..n * out_frames]);
        self.cursor += take as f64;
        self.input = input;
    }

    /// The take's tracks for the next `frames` output frames, interleaved by track.
    pub fn render(
        &mut self,
        place: &Placement,
        now: &Now,
        tracks: &[Arc<Vec<f32>>],
        frames: usize,
    ) -> &[f32] {
        let n = self.tracks;
        let transpose = (2f64.powf((now.semitones - place.semitones) / 12.0) * place.rate as f64
            / now.device_rate as f64) as f32;
        if transpose != self.transpose {
            self.transpose = transpose;
            self.stretch.set_transpose(transpose);
        }
        if self.next.is_none_or(|next| (next - now.heard).abs() > JUMP) {
            self.seek(place, now, tracks);
        }
        let ratio = Self::ratio(place, now);
        self.due += frames as f64 * ratio;
        let take = self.due.floor() as usize;
        self.due -= take as f64;
        grow(&mut self.input, n * take);
        grow(&mut self.output, n * frames);
        let mut input = std::mem::take(&mut self.input);
        self.read(tracks, self.cursor.round() as i64, &mut input[..n * take]);
        self.stretch
            .process(&mut input[..n * take], &mut self.output[..n * frames]);
        self.input = input;
        self.cursor += take as f64;
        self.next = Some(now.heard + frames as f64 * now.rate / now.device_rate as f64);
        &self.output[..n * frames]
    }

    /// Forgets where it was (the take plays raw meanwhile, or the song stopped).
    pub fn lose_place(&mut self) {
        self.next = None;
    }
}
