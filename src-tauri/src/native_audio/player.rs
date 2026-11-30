//! What the native engine's audio callback does, without the device: the recording and the
//! separated tracks through one Signalsmith stretcher each, in step with each other.
//!
//! Both run on a "tape" in song time. Each block advances the song by `frames × rate / device
//! rate` seconds; each stretcher takes that much input at its own sample rate and gives `frames`
//! frames out, transposed so that a different input rate does not change the pitch. A loop is
//! not a jump in the stretcher: the input simply continues at A (with a short fade), so the
//! original and the tracks wrap at the same song position without a gap.

use super::feed::STEM_RATE;
use super::stretch::Stretch;
use std::sync::Arc;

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

pub enum Command {
    Play(f64),
    Pause,
    Seek(f64),
    Rate(f64),
    Semitones(f64),
    Loop(Option<(f64, f64)>),
    Volume(f32),
    StemGains(Vec<f32>),
    /// The tracks (song time of their first frame), or none.
    Stems(Option<(Arc<dyn StemSource>, f64)>),
}

/// The recording: interleaved stereo at its own rate.
pub struct Original {
    pub rate: u32,
    pub data: Arc<Vec<f32>>,
}

/// Fade at a loop wrap of the recording (10 ms).
const FADE_SECONDS: f64 = 0.01;
/// How long a start waits for the tracks' first piece before it goes ahead without them.
const STEM_WAIT_SECONDS: f64 = 0.3;

struct Stems {
    source: Arc<dyn StemSource>,
    origin: f64,
    stretch: Stretch,
    gains: Vec<f32>,
    current: Vec<f32>,
    /// The gain each track had at the end of the last block, for ramps.
    applied: Vec<f32>,
    chunk: Vec<f32>,
    chunk_pos: usize,
    /// Frames the callback went on without (an empty tape); dropped when they arrive.
    owed: usize,
    due: f64,
    /// Set by a start until the tape's first piece is there (its song time).
    pending_start: Option<f64>,
}

pub struct Player {
    device_rate: u32,
    original: Original,
    stretch: Stretch,
    stems: Option<Stems>,
    playing: bool,
    rate: f64,
    semitones: f64,
    volume: f32,
    applied_volume: f32,
    loop_range: Option<(f64, f64)>,
    /// Song time of the next input frame of the recording, and its fractional frame debt.
    cursor: f64,
    due: f64,
    /// Seconds waited for the tracks' first piece.
    waited: f64,
    input: Vec<f32>,
    output: Vec<f32>,
    stem_input: Vec<f32>,
    stem_output: Vec<f32>,
}

fn grow(buffer: &mut Vec<f32>, len: usize) {
    if buffer.len() < len {
        buffer.resize(len, 0.0);
    }
}

impl Player {
    pub fn new(original: Original, device_rate: u32) -> Self {
        let stretch = Stretch::new(2, original.rate);
        Self {
            device_rate,
            original,
            stretch,
            stems: None,
            playing: false,
            rate: 1.0,
            semitones: 0.0,
            volume: 1.0,
            applied_volume: 1.0,
            loop_range: None,
            cursor: 0.0,
            due: 0.0,
            waited: 0.0,
            input: vec![0.0; 2 * 16384],
            output: vec![0.0; 2 * 4096],
            stem_input: Vec::new(),
            stem_output: Vec::new(),
        }
    }

    pub fn duration(&self) -> f64 {
        self.original.data.len() as f64 / 2.0 / self.original.rate as f64
    }
    pub fn playing(&self) -> bool {
        self.playing
    }

    fn latency(&self) -> f64 {
        self.stretch.input_latency() as f64 / self.original.rate as f64
    }

    /// The song time being heard (without the device's own latency).
    pub fn position(&self) -> f64 {
        let lag = self.latency()
            + self.stretch.output_latency() as f64 / self.device_rate as f64 * self.rate;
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
        self.stretch
            .set_transpose((shift * self.original.rate as f64 / device) as f32);
        if let Some(stems) = &mut self.stems {
            stems
                .stretch
                .set_transpose((shift * STEM_RATE as f64 / device) as f32);
        }
    }

    pub fn apply(&mut self, command: Command) {
        match command {
            Command::Play(from) => {
                self.playing = true;
                self.start(self.inside(from));
            }
            Command::Pause => self.playing = false,
            Command::Seek(time) => {
                let time = if self.playing {
                    self.inside(time)
                } else {
                    time
                };
                self.start(time);
            }
            Command::Rate(rate) => self.rate = rate.clamp(0.25, 4.0),
            Command::Semitones(semitones) => {
                self.semitones = semitones;
                self.transpose();
            }
            Command::Loop(range) => {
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
                        let latency = stems.stretch.input_latency() as f64 / STEM_RATE as f64;
                        let at = playhead + latency;
                        Self::reset_tape(stems, at, self.loop_range);
                    }
                }
            }
            Command::Volume(volume) => self.volume = volume,
            Command::StemGains(gains) => {
                if let Some(stems) = &mut self.stems {
                    stems.gains = gains;
                }
            }
            Command::Stems(source) => {
                self.stems = source.map(|(source, origin)| {
                    let tracks = source.tracks();
                    Stems {
                        stretch: Stretch::new(2 * tracks, STEM_RATE),
                        gains: vec![0.0; tracks],
                        applied: vec![0.0; tracks],
                        current: Vec::new(),
                        source,
                        origin,
                        chunk: Vec::new(),
                        chunk_pos: 0,
                        owed: 0,
                        due: 0.0,
                        pending_start: None,
                    }
                });
                self.transpose();
                if self.playing {
                    let time = self.position();
                    self.start(time);
                }
            }
        }
    }

    /// A start inside the loop, like the browser engine's.
    fn inside(&self, time: f64) -> f64 {
        match self.loop_range {
            Some((a, b)) if time >= b || time < a - 0.05 => a,
            _ => time,
        }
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
    fn start(&mut self, time: f64) {
        let latency = self.latency();
        self.cursor = time + latency;
        self.due = 0.0;
        self.stretch.reset();
        let pre = 3 * self.stretch.input_latency();
        grow(&mut self.input, 2 * pre);
        let end = (self.cursor * self.original.rate as f64).round() as i64;
        let mut input = std::mem::take(&mut self.input);
        self.read_original(end - pre as i64, &mut input[..2 * pre], false);
        self.stretch.seek(&mut input[..2 * pre], self.rate);
        self.input = input;
        self.prime_original();
        self.waited = 0.0;
        let loop_range = self.loop_range;
        if let Some(stems) = &mut self.stems {
            stems.stretch.reset();
            stems.due = 0.0;
            let latency = stems.stretch.input_latency() as f64 / STEM_RATE as f64;
            let pre = 3 * stems.stretch.input_latency();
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
        let frames = self.stretch.output_latency();
        let take = (frames as f64 * self.rate * self.original.rate as f64 / self.device_rate as f64)
            .round() as usize;
        grow(&mut self.input, 2 * take);
        grow(&mut self.output, 2 * frames);
        let frame = (self.cursor * self.original.rate as f64).round() as i64;
        let mut input = std::mem::take(&mut self.input);
        let next = self.read_original(frame, &mut input[..2 * take], true);
        let mut output = std::mem::take(&mut self.output);
        self.stretch
            .process(&mut input[..2 * take], &mut output[..2 * frames]);
        self.input = input;
        self.output = output;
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
    fn take_stems(stems: &mut Stems, out: &mut [f32]) -> bool {
        let channels = 2 * stems.source.tracks();
        let mut filled = 0;
        let count = out.len() / channels;
        while filled < count {
            if stems.chunk_pos * channels >= stems.chunk.len() {
                match stems.source.take() {
                    Some(chunk) => {
                        stems.chunk = chunk;
                        stems.chunk_pos = 0;
                    }
                    None => break,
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

    /// Renders `frames` frames of interleaved stereo into `out`.
    pub fn render(&mut self, out: &mut [f32]) {
        let frames = out.len() / 2;
        out.fill(0.0);
        if !self.playing || frames == 0 {
            return;
        }
        // A start waits a moment for the tracks' first piece, so they begin together.
        if let Some(stems) = &mut self.stems {
            if stems.pending_start.is_some() {
                let pre = 3 * stems.stretch.input_latency();
                let block = 2 * stems.source.tracks() * pre;
                if stems.source.ready() > pre {
                    grow(&mut self.stem_input, block);
                    let mut pre_roll = std::mem::take(&mut self.stem_input);
                    Self::take_stems(stems, &mut pre_roll[..block]);
                    stems.stretch.seek(&mut pre_roll[..block], self.rate);
                    // Like the recording: run through the output latency and drop it.
                    let channels = 2 * stems.source.tracks();
                    let out_frames = stems.stretch.output_latency();
                    let take = (out_frames as f64 * self.rate * STEM_RATE as f64
                        / self.device_rate as f64)
                        .round() as usize;
                    grow(&mut pre_roll, channels * take);
                    grow(&mut self.stem_output, channels * out_frames);
                    Self::take_stems(stems, &mut pre_roll[..channels * take]);
                    stems.stretch.process(
                        &mut pre_roll[..channels * take],
                        &mut self.stem_output[..channels * out_frames],
                    );
                    self.stem_input = pre_roll;
                    stems.pending_start = None;
                } else if self.waited < STEM_WAIT_SECONDS {
                    self.waited += frames as f64 / self.device_rate as f64;
                    return;
                } else {
                    // Go ahead without them; they join in sync once their tape arrives.
                    stems.pending_start = None;
                    stems.owed += pre;
                }
            }
        }
        let step = frames as f64 * self.rate / self.device_rate as f64;

        // The recording.
        self.due += step * self.original.rate as f64;
        let take = self.due.floor() as usize;
        self.due -= take as f64;
        grow(&mut self.input, 2 * take);
        grow(&mut self.output, 2 * frames);
        let frame = (self.cursor * self.original.rate as f64).round() as i64;
        let mut input = std::mem::take(&mut self.input);
        let next = self.read_original(frame, &mut input[..2 * take], true);
        let mut output = std::mem::take(&mut self.output);
        self.stretch
            .process(&mut input[..2 * take], &mut output[..2 * frames]);
        self.input = input;
        self.cursor = next as f64 / self.original.rate as f64;
        let (from, to) = (self.applied_volume, self.volume);
        for i in 0..frames {
            let g = from + (to - from) * (i + 1) as f32 / frames as f32;
            out[2 * i] += output[2 * i] * g;
            out[2 * i + 1] += output[2 * i + 1] * g;
        }
        self.applied_volume = to;
        self.output = output;

        // The tracks.
        if let Some(stems) = &mut self.stems {
            let tracks = stems.source.tracks();
            let channels = 2 * tracks;
            stems.due += step * STEM_RATE as f64;
            let take = stems.due.floor() as usize;
            stems.due -= take as f64;
            grow(&mut self.stem_input, channels * take);
            grow(&mut self.stem_output, channels * frames);
            Self::take_stems(stems, &mut self.stem_input[..channels * take]);
            stems.stretch.process(
                &mut self.stem_input[..channels * take],
                &mut self.stem_output[..channels * frames],
            );
            if stems.current.len() != tracks {
                stems.current = vec![0.0; tracks];
            }
            for t in 0..tracks {
                let (from, to) = (
                    stems.applied.get(t).copied().unwrap_or(0.0),
                    stems.gains.get(t).copied().unwrap_or(0.0),
                );
                if from == 0.0 && to == 0.0 {
                    continue;
                }
                for i in 0..frames {
                    let g = from + (to - from) * (i + 1) as f32 / frames as f32;
                    out[2 * i] += self.stem_output[i * channels + 2 * t] * g;
                    out[2 * i + 1] += self.stem_output[i * channels + 2 * t + 1] * g;
                }
            }
            stems.applied = stems.gains.clone();
            stems.applied.resize(tracks, 0.0);
        }
    }

    pub fn stems_failed(&self) -> Option<String> {
        self.stems.as_ref().and_then(|s| s.source.failed())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    /// Clicks every 0.25 s: easy to find again after stretching.
    fn clicks(frames: usize, rate: u32) -> Vec<f32> {
        let period = rate as usize / 4;
        let mut data = vec![0f32; 2 * frames];
        for f in 0..frames {
            let v = if f % period < rate as usize / 200 {
                ((f as f32) * 0.7).sin() * 0.8
            } else {
                0.0
            };
            data[2 * f] = v;
            data[2 * f + 1] = v;
        }
        data
    }

    /// Next file frame, loop, and the pieces ready.
    type Tape = (i64, Option<(i64, i64)>, VecDeque<Vec<f32>>);

    /// The tracks as a tape built on the spot from a click file at 44.1 kHz (one track).
    struct FakeStems {
        data: Vec<f32>,
        tape: Mutex<Tape>,
    }
    impl FakeStems {
        fn fill(&self, state: &mut Tape) {
            while state.2.len() < 40 {
                let start = state.0;
                let count = match state.1 {
                    Some((_, b)) => 2205.min((b - start).max(1) as usize),
                    None => 2205,
                };
                let total = (self.data.len() / 2) as i64;
                let mut piece = vec![0f32; 2 * count];
                for i in 0..count {
                    let f = start + i as i64;
                    if f >= 0 && f < total {
                        piece[2 * i] = self.data[2 * f as usize];
                        piece[2 * i + 1] = self.data[2 * f as usize + 1];
                    }
                }
                state.2.push_back(piece);
                state.0 = match state.1 {
                    Some((a, b)) if start + count as i64 >= b => a,
                    _ => start + count as i64,
                };
            }
        }
    }
    impl StemSource for FakeStems {
        fn tracks(&self) -> usize {
            1
        }
        fn reset(&self, start: i64, loop_frames: Option<(i64, i64)>) {
            let mut state = self.tape.lock().unwrap();
            *state = (start, loop_frames, VecDeque::new());
        }
        fn ready(&self) -> usize {
            let mut state = self.tape.lock().unwrap();
            self.fill(&mut state);
            state.2.iter().map(|c| c.len() / 2).sum()
        }
        fn take(&self) -> Option<Vec<f32>> {
            let mut state = self.tape.lock().unwrap();
            self.fill(&mut state);
            state.2.pop_front()
        }
        fn failed(&self) -> Option<String> {
            None
        }
    }

    /// Times (s, from the start of `out`) where a click starts: the left channel rises past 0.3,
    /// at least 0.15 s after the one before.
    fn onsets(out: &[f32], rate: u32) -> Vec<f64> {
        let mut found: Vec<f64> = vec![];
        for (i, frame) in out.chunks(2).enumerate() {
            let t = i as f64 / rate as f64;
            if frame[0].abs() > 0.3 && found.last().is_none_or(|last| t - last > 0.15) {
                found.push(t);
            }
        }
        found
    }

    fn run(player: &mut Player, seconds: f64, block: usize) -> Vec<f32> {
        let frames = (seconds * player.device_rate as f64) as usize;
        let mut out = vec![0f32; 2 * frames];
        for chunk in out.chunks_mut(2 * block) {
            player.render(chunk);
        }
        out
    }

    #[test]
    fn plays_the_recording_on_time_at_another_device_rate_and_tempo() {
        let original = Original {
            rate: 44_100,
            data: Arc::new(clicks(44_100 * 6, 44_100)),
        };
        let mut player = Player::new(original, 48_000);
        player.apply(Command::Play(1.0));
        let out = run(&mut player, 2.0, 256);
        let found = onsets(&out, 48_000);
        // Clicks at song 1.0, 1.25, … arrive every 0.25 s from the start.
        assert!(found.len() >= 6, "{found:?}");
        for (k, t) in found.iter().take(6).enumerate() {
            assert!(
                (t - 0.25 * k as f64).abs() < 0.02,
                "click {k} at {t}: {found:?}"
            );
        }
        assert!(
            (player.position() - 3.0).abs() < 0.05,
            "{}",
            player.position()
        );

        // Half tempo: clicks every 0.5 s.
        player.apply(Command::Rate(0.5));
        player.apply(Command::Seek(1.0));
        let found = onsets(&run(&mut player, 2.0, 256), 48_000);
        for (k, t) in found.iter().take(4).enumerate() {
            assert!(
                (t - 0.5 * k as f64).abs() < 0.03,
                "click {k} at {t}: {found:?}"
            );
        }
    }

    #[test]
    fn loops_without_a_gap_and_the_tracks_stay_with_the_recording() {
        let rate = 44_100;
        let data = clicks(rate as usize * 8, rate);
        let original = Original {
            rate,
            data: Arc::new(data.clone()),
        };
        let mut player = Player::new(original, 48_000);
        let stems: Arc<dyn StemSource> = Arc::new(FakeStems {
            data: data.clone(),
            tape: Mutex::new((0, None, VecDeque::new())),
        });
        player.apply(Command::Stems(Some((stems, 0.0))));
        player.apply(Command::Volume(1.0));
        player.apply(Command::Loop(Some((2.0, 3.0))));
        player.apply(Command::Play(2.0));
        // Only the tracks: the original silent.
        player.apply(Command::Volume(0.0));
        player.apply(Command::StemGains(vec![1.0]));
        let out = run(&mut player, 3.5, 512);
        let found = onsets(&out, 48_000);
        // A 1 s loop with clicks every 0.25 s: one every 0.25 s throughout, across the wraps.
        assert!(found.len() >= 13, "{found:?}");
        for pair in found.windows(2).skip(1) {
            assert!(((pair[1] - pair[0]) - 0.25).abs() < 0.02, "{found:?}");
        }
        // Both the original and the tracks: the clicks coincide (no doubled onsets).
        player.apply(Command::Volume(1.0));
        let both = onsets(&run(&mut player, 1.0, 512), 48_000);
        for pair in both.windows(2) {
            assert!(pair[1] - pair[0] > 0.2, "doubled clicks: {both:?}");
        }
        let p = player.position();
        assert!((2.0..3.0).contains(&p), "{p}");
    }

    #[test]
    fn the_tracks_sound_exactly_with_the_recording_at_any_tempo_and_pitch() {
        let rate = 44_100;
        // The recording at 48 kHz, the tracks at 44.1 kHz: the same clicks.
        let original = Original {
            rate: 48_000,
            data: Arc::new(clicks(48_000 * 8, 48_000)),
        };
        let mut player = Player::new(original, 48_000);
        let stems: Arc<dyn StemSource> = Arc::new(FakeStems {
            data: clicks(rate as usize * 8, rate),
            tape: Mutex::new((0, None, VecDeque::new())),
        });
        player.apply(Command::Stems(Some((stems, 0.0))));
        player.apply(Command::Rate(0.75));
        player.apply(Command::Semitones(-2.3));
        player.apply(Command::Loop(Some((1.0, 2.5))));
        let mut heard = |volume: f32, gain: f32| {
            player.apply(Command::Volume(volume));
            player.apply(Command::StemGains(vec![gain]));
            player.apply(Command::Play(1.0));
            let found = onsets(&run(&mut player, 3.0, 333), 48_000);
            player.apply(Command::Pause);
            found
        };
        let recording = heard(1.0, 0.0);
        let tracks = heard(0.0, 1.0);
        assert!(recording.len() >= 8, "{recording:?}");
        assert_eq!(recording.len(), tracks.len(), "{recording:?} {tracks:?}");
        for (a, b) in recording.iter().zip(&tracks) {
            assert!((a - b).abs() < 0.004, "{recording:?} {tracks:?}");
        }
    }
}

#[cfg(test)]
mod bench {
    use super::*;
    /// `cargo test --release --lib native_audio::player::bench -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_time_factor_with_six_tracks() {
        let rate = 44_100u32;
        let data: Vec<f32> = (0..rate as usize * 2 * 30)
            .map(|i| ((i as f32) * 0.01).sin() * 0.3)
            .collect();
        let mut player = Player::new(
            Original {
                rate,
                data: Arc::new(data.clone()),
            },
            48_000,
        );
        struct Six(Vec<f32>);
        impl StemSource for Six {
            fn tracks(&self) -> usize {
                6
            }
            fn reset(&self, _: i64, _: Option<(i64, i64)>) {}
            fn ready(&self) -> usize {
                usize::MAX / 4
            }
            fn take(&self) -> Option<Vec<f32>> {
                Some(self.0.clone())
            }
            fn failed(&self) -> Option<String> {
                None
            }
        }
        player.apply(Command::Stems(Some((
            Arc::new(Six(vec![0.1; 12 * 4410])),
            0.0,
        ))));
        player.apply(Command::StemGains(vec![1.0; 6]));
        player.apply(Command::Rate(0.8));
        player.apply(Command::Semitones(-2.0));
        player.apply(Command::Play(0.0));
        let mut out = vec![0f32; 2 * 256];
        let started = std::time::Instant::now();
        let blocks = 48_000 * 10 / 256;
        for _ in 0..blocks {
            player.render(&mut out);
        }
        let took = started.elapsed().as_secs_f64();
        eprintln!(
            "10 s of audio in {took:.3} s: {:.1} % of real time",
            took * 10.0
        );
    }
}
