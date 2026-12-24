//! The recording and the separated tracks through one Signalsmith stretcher each, in step with
//! each other. The player runs it in the audio callback, or (Android) `ahead` does on a thread
//! of its own.

use super::direct::Direct;
use super::feed::STEM_RATE;
use super::stretch::Stretch;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

/// The tracks' source: `Feed` in the app, something simpler in tests.
pub trait StemSource: Send + Sync {
    fn tracks(&self) -> usize;
    fn reset(&self, start: i64, loop_frames: Option<(i64, i64)>);
    fn ready(&self) -> usize;
    fn take(&self) -> Option<Vec<f32>>;
    fn failed(&self) -> Option<String>;
}

impl StemSource for super::feed::Feed {
    fn tracks(&self) -> usize {
        self.tracks
    }
    fn reset(&self, start: i64, loop_frames: Option<(i64, i64)>) {
        super::feed::Feed::reset(self, start, loop_frames)
    }
    fn ready(&self) -> usize {
        super::feed::Feed::ready(self)
    }
    fn take(&self) -> Option<Vec<f32>> {
        super::feed::Feed::take(self)
    }
    fn failed(&self) -> Option<String> {
        super::feed::Feed::failed(self)
    }
}

/// The recording: interleaved stereo at its own rate.
pub struct Original {
    pub rate: u32,
    pub data: Arc<Vec<f32>>,
}

impl Original {
    /// Its length in seconds.
    pub fn duration(&self) -> f64 {
        self.data.len() as f64 / 2.0 / self.rate as f64
    }
}

/// Fade at a loop wrap of the recording (10 ms).
const FADE_SECONDS: f64 = 0.01;
/// How long a start waits for the tracks' first piece before it goes ahead without them.
const STEM_WAIT_SECONDS: f64 = 0.3;

/// One stretcher and, computed ahead, the way around it.
struct Voice {
    stretch: Stretch,
    channels: usize,
    rate: u32,
    device_rate: u32,
    /// None: always through the stretcher.
    direct: Option<Direct>,
    /// Whether the last block went around the stretcher (its state is out of date then).
    around: bool,
    scratch: Vec<f32>,
}

impl Voice {
    fn new(channels: usize, rate: u32, device_rate: u32, direct: bool) -> Self {
        let stretch = Stretch::new(channels, rate);
        // What a start gives the stretcher: pre-roll and output latency (at any tempo).
        let keep = 3 * stretch.input_latency()
            + (4.0 * stretch.output_latency() as f64 * rate as f64 / device_rate as f64) as usize
            + rate as usize / 10;
        Self {
            stretch,
            channels,
            rate,
            device_rate,
            direct: direct.then(|| Direct::new(channels, rate, device_rate, keep)),
            around: false,
            scratch: Vec::new(),
        }
    }

    /// Input frames that make up the output latency at `tempo`.
    fn lead(&self, tempo: f64) -> usize {
        (self.stretch.output_latency() as f64 * tempo * self.rate as f64 / self.device_rate as f64)
            .round() as usize
    }

    fn reset(&mut self) {
        self.stretch.reset();
        if let Some(direct) = &mut self.direct {
            direct.clear();
        }
    }

    /// A start: the pre-roll (interleaved) up to where the input goes on.
    fn seek(&mut self, input: &mut [f32], tempo: f64, around: bool) {
        self.around = around && self.direct.is_some();
        if let Some(direct) = &mut self.direct {
            direct.push(input);
        }
        if !self.around {
            self.stretch.seek(input, tempo);
        }
    }

    /// After `seek`: the input for the output latency, whose output is dropped.
    fn prime(&mut self, input: &mut [f32]) {
        if let Some(direct) = &mut self.direct {
            direct.push(input);
        }
        if !self.around {
            let len = self.stretch.output_latency() * self.channels;
            grow(&mut self.scratch, len);
            self.stretch.process(input, &mut self.scratch[..len]);
        }
    }

    /// The next block; `due` is the fraction of an input frame left over before it. With
    /// `around` (own tempo and pitch) the stretcher rests. A change fades over the block.
    fn process(&mut self, input: &mut [f32], out: &mut [f32], due: f64, tempo: f64, around: bool) {
        if self.direct.is_none() {
            self.stretch.process(input, out);
            return;
        }
        if self.around && !around {
            // The stretcher takes over: as after a start at this place.
            let lead = self.lead(tempo);
            let pre = 3 * self.stretch.input_latency();
            let mut recent = self
                .direct
                .as_ref()
                .map(|d| d.recent(pre + lead))
                .unwrap_or_default();
            self.stretch.reset();
            let (roll, rest) = recent.split_at_mut(pre * self.channels);
            self.stretch.seek(roll, tempo);
            let len = self.stretch.output_latency() * self.channels;
            grow(&mut self.scratch, len);
            self.stretch.process(rest, &mut self.scratch[..len]);
            return self.process_fading(input, out, due, true);
        }
        if around && !self.around {
            return self.process_fading(input, out, due, false);
        }
        let back = self.back(input.len(), due);
        if let Some(direct) = &mut self.direct {
            direct.push(input);
            if around {
                direct.render(back, out);
                return;
            }
        }
        self.stretch.process(input, out);
    }

    /// How far before the end of the input (with this block's) the block's first frame is heard.
    fn back(&self, input: usize, due: f64) -> f64 {
        let latency = self.stretch.input_latency() as f64
            + self.stretch.output_latency() as f64 * self.rate as f64 / self.device_rate as f64;
        latency + (input / self.channels) as f64 - due
    }

    /// A block through both ways, fading to the stretcher or away from it.
    fn process_fading(&mut self, input: &mut [f32], out: &mut [f32], due: f64, to_stretch: bool) {
        self.around = !to_stretch;
        let back = self.back(input.len(), due);
        grow(&mut self.scratch, out.len());
        if let Some(direct) = &mut self.direct {
            direct.push(input);
            direct.render(back, &mut self.scratch[..out.len()]);
        }
        self.stretch.process(input, out);
        let frames = (out.len() / self.channels) as f32;
        for (i, (frame, other)) in out
            .chunks_exact_mut(self.channels)
            .zip(self.scratch.chunks_exact(self.channels))
            .enumerate()
        {
            let w = (i as f32 + 0.5) / frames;
            let stretched = if to_stretch { w } else { 1.0 - w };
            for (sample, direct) in frame.iter_mut().zip(other) {
                *sample = *sample * stretched + direct * (1.0 - stretched);
            }
        }
    }
}

struct Stems {
    source: Arc<dyn StemSource>,
    origin: f64,
    voice: Voice,
    chunk: Vec<f32>,
    chunk_pos: usize,
    /// Frames the callback went on without (an empty tape); dropped when they arrive.
    owed: usize,
    due: f64,
    /// Set by a start until the tape's first piece is there (its song time).
    pending_start: Option<f64>,
}

/// How long one block computed ahead waits for tracks still being read (ms).
const STEM_PATIENCE_MS: usize = 200;

/// One block as computed: the recording (stereo) and the tracks (stereo each), interleaved,
/// before any volume.
pub struct Block<'a> {
    pub original: &'a [f32],
    pub stems: &'a [f32],
    pub tracks: usize,
}

pub struct Song {
    device_rate: u32,
    original: Original,
    voice: Voice,
    stems: Option<Stems>,
    pub rate: f64,
    pub semitones: f64,
    pub loop_range: Option<(f64, f64)>,
    /// Song time of the next input frame of the recording, and its fractional frame debt.
    cursor: f64,
    due: f64,
    /// Seconds waited for the tracks' first piece.
    waited: f64,
    input: Vec<f32>,
    output: Vec<f32>,
    stem_input: Vec<f32>,
    stem_output: Vec<f32>,
    /// Off the audio thread: wait for tracks still being read, until this is set. None: never.
    patience: Option<Arc<AtomicBool>>,
    /// Go around the stretcher at the song's own tempo and pitch (computed ahead only).
    pub direct: bool,
}

fn grow(buffer: &mut Vec<f32>, len: usize) {
    if buffer.len() < len {
        buffer.resize(len, 0.0);
    }
}

impl Song {
    pub fn new(original: Original, device_rate: u32, patience: Option<Arc<AtomicBool>>) -> Self {
        let mut song = Self {
            device_rate,
            voice: Voice::new(2, original.rate, device_rate, patience.is_some()),
            original,
            stems: None,
            rate: 1.0,
            semitones: 0.0,
            loop_range: None,
            cursor: 0.0,
            due: 0.0,
            waited: 0.0,
            input: vec![0.0; 2 * 16384],
            output: vec![0.0; 2 * 4096],
            stem_input: Vec::new(),
            stem_output: Vec::new(),
            patience,
            direct: false,
        };
        song.transpose();
        song
    }

    /// Whether nothing is to be stretched now.
    pub fn around(&self) -> bool {
        self.direct && self.rate == 1.0 && self.semitones == 0.0
    }

    fn latency(&self) -> f64 {
        self.voice.stretch.input_latency() as f64 / self.original.rate as f64
    }

    /// The song time being heard (without the device's own latency).
    pub fn position(&self) -> f64 {
        let lag = self.latency()
            + self.voice.stretch.output_latency() as f64 / self.device_rate as f64 * self.rate;
        let mut time = self.cursor - lag;
        if let Some((a, b)) = self.loop_range {
            if time < a && self.cursor >= a && self.cursor <= b + lag {
                time = b - (a - time);
            }
        }
        time.max(0.0)
    }

    fn transpose(&mut self) {
        let shift = 2f64.powf(self.semitones / 12.0);
        let device = self.device_rate as f64;
        self.voice
            .stretch
            .set_transpose((shift * self.original.rate as f64 / device) as f32);
        if let Some(stems) = &mut self.stems {
            stems
                .voice
                .stretch
                .set_transpose((shift * STEM_RATE as f64 / device) as f32);
        }
    }

    pub fn set_semitones(&mut self, semitones: f64) {
        self.semitones = semitones;
        self.transpose();
    }

    pub fn set_loop(&mut self, range: Option<(f64, f64)>) {
        let range = range.filter(|(a, b)| b - a > 0.05);
        let changed = range != self.loop_range;
        self.loop_range = range;
        if let Some((a, b)) = range {
            if self.cursor >= b {
                self.cursor = a + (self.cursor - a).rem_euclid(b - a);
            }
        }
        // The tracks' tape holds the passes of the old loop: write it anew from here.
        if changed {
            let playhead = self.cursor - self.latency();
            if let Some(stems) = &mut self.stems {
                let latency = stems.voice.stretch.input_latency() as f64 / STEM_RATE as f64;
                let at = playhead + latency;
                Self::reset_tape(stems, at, self.loop_range);
            }
        }
    }

    /// The tracks (song time of their first frame), or none. While playing, `start` again.
    pub fn set_stems(&mut self, source: Option<(Arc<dyn StemSource>, f64)>) {
        let (device_rate, ahead) = (self.device_rate, self.patience.is_some());
        self.stems = source.map(|(source, origin)| Stems {
            voice: Voice::new(2 * source.tracks(), STEM_RATE, device_rate, ahead),
            source,
            origin,
            chunk: Vec::new(),
            chunk_pos: 0,
            owed: 0,
            due: 0.0,
            pending_start: None,
        });
        self.transpose();
    }

    fn file_frame(stems: &Stems, time: f64) -> i64 {
        ((time - stems.origin) * STEM_RATE as f64).round() as i64
    }

    fn reset_tape(stems: &mut Stems, at: f64, loop_range: Option<(f64, f64)>) {
        let frames =
            loop_range.map(|(a, b)| (Self::file_frame(stems, a), Self::file_frame(stems, b)));
        let start = Self::file_frame(stems, at);
        stems.source.reset(start, frames);
        stems.chunk.clear();
        stems.chunk_pos = 0;
        stems.owed = 0;
    }

    /// Starts the recording's tape at song time `time`, pre-rolled so the first block out is
    /// already at `time`; the tracks' tape starts there too.
    pub fn start(&mut self, time: f64) {
        let latency = self.latency();
        self.cursor = time + latency;
        self.due = 0.0;
        let around = self.around();
        self.voice.reset();
        let pre = 3 * self.voice.stretch.input_latency();
        grow(&mut self.input, 2 * pre);
        let end = (self.cursor * self.original.rate as f64).round() as i64;
        let mut input = std::mem::take(&mut self.input);
        self.read_original(end - pre as i64, &mut input[..2 * pre], false);
        self.voice.seek(&mut input[..2 * pre], self.rate, around);
        self.input = input;
        self.prime_original();
        self.waited = 0.0;
        let loop_range = self.loop_range;
        if let Some(stems) = &mut self.stems {
            stems.voice.reset();
            stems.due = 0.0;
            let latency = stems.voice.stretch.input_latency() as f64 / STEM_RATE as f64;
            let pre = 3 * stems.voice.stretch.input_latency();
            // The tape starts with the pre-roll; it may reach back before A, which is fine.
            let at = time + latency;
            let frames =
                loop_range.map(|(a, b)| (Self::file_frame(stems, a), Self::file_frame(stems, b)));
            stems
                .source
                .reset(Self::file_frame(stems, at) - pre as i64, frames);
            stems.chunk.clear();
            stems.chunk_pos = 0;
            stems.owed = 0;
            stems.pending_start = Some(at);
        }
    }

    /// Runs the recording's stretcher through its output latency and drops that output, so the
    /// first block heard is the start position, not the stretcher's silence.
    fn prime_original(&mut self) {
        let take = self.voice.lead(self.rate);
        grow(&mut self.input, 2 * take);
        let frame = (self.cursor * self.original.rate as f64).round() as i64;
        let mut input = std::mem::take(&mut self.input);
        let next = self.read_original(frame, &mut input[..2 * take], true);
        self.voice.prime(&mut input[..2 * take]);
        self.input = input;
        self.cursor = next as f64 / self.original.rate as f64;
    }

    /// Reads recording frames from `frame` on into `out` (interleaved stereo). With `tape`, a loop
    /// wraps at B with a short fade into the frames before A; otherwise straight on.
    fn read_original(&self, frame: i64, out: &mut [f32], tape: bool) -> i64 {
        let data = &self.original.data;
        let total = (data.len() / 2) as i64;
        let rate = self.original.rate as f64;
        let loop_frames = if tape {
            self.loop_range
                .map(|(a, b)| ((a * rate).round() as i64, (b * rate).round() as i64))
                .filter(|(a, b)| b > a)
        } else {
            None
        };
        let fade = (FADE_SECONDS * rate) as i64;
        let sample = |f: i64, c: usize| -> f32 {
            if f < 0 || f >= total {
                0.0
            } else {
                data[(f as usize) * 2 + c]
            }
        };
        let mut f = frame;
        for i in 0..out.len() / 2 {
            if let Some((a, b)) = loop_frames {
                if f >= b {
                    f = a + (f - a).rem_euclid(b - a);
                }
                let into = f - (b - fade);
                if into >= 0 && b - a > 2 * fade {
                    let w = (into as f32 + 0.5) / fade as f32 * std::f32::consts::FRAC_PI_2;
                    let lead = a - fade + into;
                    for c in 0..2 {
                        out[i * 2 + c] = sample(f, c) * w.cos() + sample(lead, c) * w.sin();
                    }
                    f += 1;
                    continue;
                }
            }
            out[i * 2] = sample(f, 0);
            out[i * 2 + 1] = sample(f, 1);
            f += 1;
        }
        f
    }

    /// Takes `count` frames of the tracks' tape into `out` (interleaved); missing frames are
    /// silence and owed. Returns whether all were there.
    fn take_stems(stems: &mut Stems, patience: Option<&AtomicBool>, out: &mut [f32]) -> bool {
        let channels = 2 * stems.source.tracks();
        let mut filled = 0;
        let mut waits = STEM_PATIENCE_MS;
        let count = out.len() / channels;
        while filled < count {
            if stems.chunk_pos * channels >= stems.chunk.len() {
                match stems.source.take() {
                    Some(chunk) => {
                        stems.chunk = chunk;
                        stems.chunk_pos = 0;
                    }
                    None => {
                        let hurried = patience.is_none_or(|hurry| hurry.load(Ordering::Acquire));
                        if hurried || waits == 0 || stems.source.failed().is_some() {
                            break;
                        }
                        waits -= 1;
                        std::thread::sleep(Duration::from_millis(1));
                        continue;
                    }
                }
            }
            let available = stems.chunk.len() / channels - stems.chunk_pos;
            if stems.owed > 0 {
                let skip = stems.owed.min(available);
                stems.owed -= skip;
                stems.chunk_pos += skip;
                continue;
            }
            let n = available.min(count - filled);
            out[filled * channels..(filled + n) * channels].copy_from_slice(
                &stems.chunk[stems.chunk_pos * channels..(stems.chunk_pos + n) * channels],
            );
            stems.chunk_pos += n;
            filled += n;
        }
        if filled < count {
            out[filled * channels..].fill(0.0);
            stems.owed += count - filled;
            return false;
        }
        true
    }

    /// Computes the next `frames` frames (see [`Self::block`]). False while a start waits for
    /// the tracks' first piece; `waiting` is how many seconds that call stands for.
    pub fn render(&mut self, frames: usize, waiting: f64) -> bool {
        let around = self.around();
        // A start waits a moment for the tracks' first piece, so they begin together.
        if let Some(stems) = &mut self.stems {
            if stems.pending_start.is_some() {
                let pre = 3 * stems.voice.stretch.input_latency();
                let block = 2 * stems.source.tracks() * pre;
                if stems.source.ready() > pre {
                    grow(&mut self.stem_input, block);
                    let mut pre_roll = std::mem::take(&mut self.stem_input);
                    Self::take_stems(stems, self.patience.as_deref(), &mut pre_roll[..block]);
                    stems.voice.seek(&mut pre_roll[..block], self.rate, around);
                    // Like the recording: run through the output latency and drop it.
                    let channels = 2 * stems.source.tracks();
                    let take = stems.voice.lead(self.rate);
                    grow(&mut pre_roll, channels * take);
                    Self::take_stems(
                        stems,
                        self.patience.as_deref(),
                        &mut pre_roll[..channels * take],
                    );
                    stems.voice.prime(&mut pre_roll[..channels * take]);
                    self.stem_input = pre_roll;
                    stems.pending_start = None;
                } else if self.waited < STEM_WAIT_SECONDS {
                    self.waited += waiting;
                    return false;
                } else {
                    // Go ahead without them; they join in sync once their tape arrives.
                    stems.pending_start = None;
                    stems.owed += pre;
                }
            }
        }
        let step = frames as f64 * self.rate / self.device_rate as f64;

        // The recording.
        let due = self.due;
        self.due += step * self.original.rate as f64;
        let take = self.due.floor() as usize;
        self.due -= take as f64;
        grow(&mut self.input, 2 * take);
        grow(&mut self.output, 2 * frames);
        let frame = (self.cursor * self.original.rate as f64).round() as i64;
        let mut input = std::mem::take(&mut self.input);
        let next = self.read_original(frame, &mut input[..2 * take], true);
        let mut output = std::mem::take(&mut self.output);
        self.voice.process(
            &mut input[..2 * take],
            &mut output[..2 * frames],
            due,
            self.rate,
            around,
        );
        self.input = input;
        self.cursor = next as f64 / self.original.rate as f64;
        self.output = output;

        // The tracks.
        if let Some(stems) = &mut self.stems {
            let tracks = stems.source.tracks();
            let channels = 2 * tracks;
            let due = stems.due;
            stems.due += step * STEM_RATE as f64;
            let take = stems.due.floor() as usize;
            stems.due -= take as f64;
            grow(&mut self.stem_input, channels * take);
            grow(&mut self.stem_output, channels * frames);
            Self::take_stems(
                stems,
                self.patience.as_deref(),
                &mut self.stem_input[..channels * take],
            );
            stems.voice.process(
                &mut self.stem_input[..channels * take],
                &mut self.stem_output[..channels * frames],
                due,
                self.rate,
                around,
            );
        }
        true
    }

    /// What the last `render(frames, …)` computed.
    pub fn block(&self, frames: usize) -> Block<'_> {
        let tracks = self.stems.as_ref().map_or(0, |s| s.source.tracks());
        Block {
            original: &self.output[..2 * frames],
            stems: &self.stem_output[..2 * tracks * frames],
            tracks,
        }
    }
}
