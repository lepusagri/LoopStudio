//! What the native engine's audio callback does, without the device: the recording and the
//! separated tracks through one Signalsmith stretcher each, in step with each other.
//!
//! Both run on a "tape" in song time. Each block advances the song by `frames × rate / device
//! rate` seconds; each stretcher takes that much input at its own sample rate and gives `frames`
//! frames out, transposed so that a different input rate does not change the pitch. A loop is
//! not a jump in the stretcher: the input simply continues at A (with a short fade), so the
//! original and the tracks wrap at the same song position without a gap.

use super::feed::STEM_RATE;
use super::fx::switch::{self, FxSlot, Switch};
use super::fx::Chain;
use super::monitor::MonitorFeed;
use super::stretch::Stretch;
use super::take_stretch::{self, TakeStretch};
use super::tuner::TunerTap;
use crate::jam_ring::Ring;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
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
    /// Clicks first, then plays from `from`: click times (seconds from now, accented or not)
    /// and when playing starts.
    CountIn {
        from: f64,
        clicks: Vec<(f64, bool)>,
        play_at: f64,
    },
    /// A recorded take to hear along, or none.
    Take(Option<TakeSound>),
    TakeGains(Vec<f32>),
    /// Effect chains for the take's tracks, by track, at once (a dry slot: the track plays
    /// dry). Use it when the tracks change; [`Command::SwitchTakeFx`] fades.
    TakeFx(Vec<FxSlot>),
    /// Fades the take's chains to new ones, slot by slot.
    SwitchTakeFx(Vec<Switch>),
    /// The monitored inputs, as the input callback hands them over (none: no monitoring).
    Monitor(Option<MonitorFeed>),
    /// Effect chains for the monitored inputs, in the feed's channel order, at once. Use it when
    /// the feed changes; [`Command::SwitchMonitorFx`] fades.
    MonitorFx(Vec<FxSlot>),
    /// Fades the monitored inputs' chains to new ones, slot by slot.
    SwitchMonitorFx(Vec<Switch>),
    /// Silences the recording and the tracks (to hear the take alone).
    SongMuted(bool),
    /// The tuner's end of a monitored input (none: the tuner is closed).
    Tuner(Option<TunerTap>),
    /// A jam session's rings (see `crate::jam`), or none. Not sent on Android yet.
    #[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
    Jam(Option<JamLink>),
    /// Whether the jam sends the whole mix (song and playing) or only the monitored inputs.
    #[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
    JamSendSong(bool),
    /// The level of what comes from the network.
    #[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
    JamGain(f32),
    /// Frames to keep waiting from the network (the jitter buffer).
    #[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
    JamBuffer(usize),
}

/// A jam session as the player sees it: what it hears goes out through `send`, what the others
/// play comes in through `receive` (both stereo, at the device's rate).
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub struct JamLink {
    pub send: Ring,
    pub receive: Ring,
    pub stats: Arc<JamStats>,
}

/// What the interface shows about the network's side of the jam.
#[derive(Default)]
pub struct JamStats {
    /// Times the network ran dry (heard as a dropout).
    pub underruns: AtomicU64,
    /// Times too much was waiting and the oldest audio was dropped.
    pub skips: AtomicU64,
    /// Frames waiting from the network at the last block.
    pub buffered: AtomicU64,
}

/// A take as the player mixes it in: mono tracks at their own rate, laid at the song time they
/// were played at. At that tempo and pitch they play as recorded; otherwise through their own
/// stretcher, made here so the audio thread need not.
pub struct TakeSound {
    pub start: f64,
    pub tempo: f64,
    pub semitones: f64,
    pub rate: u32,
    pub tracks: Vec<Arc<Vec<f32>>>,
    stretch: Option<TakeStretch>,
}

impl TakeSound {
    pub fn new(
        start: f64,
        tempo: f64,
        semitones: f64,
        rate: u32,
        tracks: Vec<Arc<Vec<f32>>>,
    ) -> Self {
        let stretch = Some(TakeStretch::new(tracks.len(), rate));
        Self {
            start,
            tempo,
            semitones,
            rate,
            tracks,
            stretch,
        }
    }
}

struct CountIn {
    from: f64,
    /// Device frames from the start of the count-in.
    clicks: Vec<(usize, bool)>,
    play_at: usize,
    elapsed: usize,
}

/// Length of a count-in click.
const CLICK_SECONDS: f64 = 0.04;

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
    count_in: Option<CountIn>,
    take: Option<TakeSound>,
    take_gains: Vec<f32>,
    take_applied: Vec<f32>,
    take_fx: Vec<FxSlot>,
    take_stretch: Option<TakeStretch>,
    /// One take track before and after its chain.
    fx_left: Vec<f32>,
    fx_right: Vec<f32>,
    /// The same through the chain fading out after a switch.
    fx_old_left: Vec<f32>,
    fx_old_right: Vec<f32>,
    /// Chains done with, to be freed outside the callback (see [`Player::hand_trash`]).
    trash: Vec<Chain>,
    monitor: Option<MonitorFeed>,
    monitor_fx: Vec<FxSlot>,
    monitor_input: Vec<f32>,
    song_muted: bool,
    tuner: Option<TunerTap>,
    jam: Option<JamLink>,
    jam_send_song: bool,
    jam_gain: f32,
    jam_buffer: usize,
    /// Whether enough has come from the network to start hearing it.
    jam_primed: bool,
    /// The monitored inputs alone, while a jam sends only them.
    monitor_mix: Vec<f32>,
    jam_input: Vec<f32>,
}

fn grow(buffer: &mut Vec<f32>, len: usize) {
    if buffer.len() < len {
        buffer.resize(len, 0.0);
    }
}

/// Fades each slot of `slots` as `switches` says; a chain for a slot that is not there any more
/// (the inputs changed meanwhile) goes to `trash`.
fn apply_switches(slots: &mut [FxSlot], switches: Vec<Switch>, len: usize, trash: &mut Vec<Chain>) {
    for (i, change) in switches.into_iter().enumerate() {
        match change {
            Switch::Keep => {}
            Switch::To(chain) => match slots.get_mut(i) {
                Some(slot) => slot.switch(chain, len, trash),
                None => trash.extend(chain),
            },
            Switch::Adjust(state) => {
                if let Some(slot) = slots.get_mut(i) {
                    slot.adjust(&state);
                }
            }
        }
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
            count_in: None,
            take: None,
            take_gains: Vec::new(),
            take_applied: Vec::new(),
            take_fx: Vec::new(),
            take_stretch: None,
            fx_left: vec![0.0; 4096],
            fx_right: vec![0.0; 4096],
            fx_old_left: vec![0.0; 4096],
            fx_old_right: vec![0.0; 4096],
            trash: Vec::with_capacity(16),
            monitor: None,
            monitor_fx: Vec::new(),
            monitor_input: vec![0.0; 2 * 4096],
            song_muted: false,
            tuner: None,
            jam: None,
            jam_send_song: false,
            jam_gain: 1.0,
            jam_buffer: 256,
            jam_primed: false,
            monitor_mix: Vec::new(),
            jam_input: Vec::new(),
        }
    }

    /// Frames a chain switch fades over.
    fn fade_frames(&self) -> usize {
        (switch::FADE_SECONDS * self.device_rate as f64) as usize
    }

    /// Whether chains wait to be freed (see [`Self::hand_trash`]).
    pub fn has_trash(&self) -> bool {
        !self.trash.is_empty()
    }

    /// Moves the chains done with into `bin`, which is emptied outside the callback.
    pub fn hand_trash(&mut self, bin: &mut Vec<Chain>) {
        bin.append(&mut self.trash);
    }

    pub fn duration(&self) -> f64 {
        self.original.data.len() as f64 / 2.0 / self.original.rate as f64
    }
    pub fn playing(&self) -> bool {
        self.playing
    }
    pub fn rate(&self) -> f64 {
        self.rate
    }
    pub fn semitones(&self) -> f64 {
        self.semitones
    }
    pub fn loop_range(&self) -> Option<(f64, f64)> {
        self.loop_range
    }
    /// Clicks still to come in a running count-in.
    pub fn count_in_left(&self) -> u32 {
        self.count_in
            .as_ref()
            .map(|c| c.clicks.iter().filter(|(at, _)| *at >= c.elapsed).count() as u32)
            .unwrap_or(0)
    }
    /// Whether the take can be heard now: at its tempo and transposition.
    /// Whether a take is there to hear (at any tempo and pitch).
    pub fn take_audible(&self) -> bool {
        self.take.is_some()
    }

    /// Whether the take plays as recorded: at the tempo and pitch it was played at.
    fn take_raw(&self) -> bool {
        self.take.as_ref().is_some_and(|take| {
            (take.tempo - self.rate).abs() < 0.0005
                && (take.semitones - self.semitones).abs() < 0.001
        })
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
                // The interface follows a start the engine made itself after a count-in.
                if self.playing && (self.position() - from).abs() < 0.3 {
                    return;
                }
                self.count_in = None;
                self.playing = true;
                self.start(self.inside(from));
            }
            Command::Pause => {
                self.count_in = None;
                self.playing = false;
            }
            Command::CountIn {
                from,
                clicks,
                play_at,
            } => {
                let frames = |seconds: f64| (seconds.max(0.0) * self.device_rate as f64) as usize;
                self.playing = false;
                self.count_in = Some(CountIn {
                    from,
                    clicks: clicks
                        .iter()
                        .map(|&(at, accent)| (frames(at), accent))
                        .collect(),
                    play_at: frames(play_at),
                    elapsed: 0,
                });
            }
            Command::Take(mut take) => {
                self.take_applied = vec![0.0; take.as_ref().map_or(0, |t| t.tracks.len())];
                self.take_stretch = take.as_mut().and_then(|t| t.stretch.take());
                self.take = take;
            }
            Command::TakeGains(gains) => self.take_gains = gains,
            Command::TakeFx(slots) => {
                switch::clear(&mut self.take_fx, &mut self.trash);
                self.take_fx = slots;
            }
            Command::SwitchTakeFx(switches) => {
                let len = self.fade_frames();
                apply_switches(&mut self.take_fx, switches, len, &mut self.trash);
            }
            Command::Monitor(feed) => self.monitor = feed,
            Command::MonitorFx(slots) => {
                switch::clear(&mut self.monitor_fx, &mut self.trash);
                self.monitor_fx = slots;
            }
            Command::SwitchMonitorFx(switches) => {
                let len = self.fade_frames();
                apply_switches(&mut self.monitor_fx, switches, len, &mut self.trash);
            }
            Command::SongMuted(muted) => self.song_muted = muted,
            Command::Tuner(tap) => self.tuner = tap,
            Command::Jam(link) => {
                if link.is_some() {
                    // Room to work in now, not in the first blocks of the session.
                    grow(&mut self.monitor_mix, 2 * 4096);
                    grow(&mut self.jam_input, 2 * 4096);
                }
                self.jam = link;
                self.jam_primed = false;
            }
            Command::JamSendSong(send) => self.jam_send_song = send,
            Command::JamGain(gain) => self.jam_gain = gain.clamp(0.0, 4.0),
            Command::JamBuffer(frames) => {
                self.jam_buffer = frames.clamp(32, 16384);
                self.jam_primed = false;
            }
            Command::Seek(time) => {
                // A jump in the song: no tail of the old place in the take's chains.
                for slot in &mut self.take_fx {
                    slot.reset(&mut self.trash);
                }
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
        out.fill(0.0);
        if self.count_in.is_some() {
            let done = self.render_count_in(out);
            if done * 2 < out.len() {
                self.render_song(&mut out[2 * done..]);
            }
        } else {
            self.render_song(out);
        }
        // The monitored inputs sound whether the song plays or not.
        if self.jam.is_none() {
            self.mix_monitor(out);
            self.mute_for_tuner(out);
            return;
        }
        // A jam: the monitored inputs apart first, so that they can go out alone.
        let mut monitored = std::mem::take(&mut self.monitor_mix);
        grow(&mut monitored, out.len());
        let monitored_part = &mut monitored[..out.len()];
        monitored_part.fill(0.0);
        self.mix_monitor(monitored_part);
        for (sample, played) in out.iter_mut().zip(monitored_part.iter()) {
            *sample += *played;
        }
        if let Some(jam) = &self.jam {
            // What the others hear: never what came from them (no echo).
            jam.send.write(if self.jam_send_song {
                &*out
            } else {
                &*monitored_part
            });
        }
        self.monitor_mix = monitored;
        self.mix_jam(out);
        self.mute_for_tuner(out);
    }

    /// While tuning with "mute", nothing goes out (the song and everything else go on).
    fn mute_for_tuner(&self, out: &mut [f32]) {
        if self.tuner.as_ref().is_some_and(|tuner| tuner.mute) {
            out.fill(0.0);
        }
    }

    /// Adds what comes from the network, after `jam_buffer` frames of waiting.
    fn mix_jam(&mut self, out: &mut [f32]) {
        let Some(jam) = &self.jam else {
            return;
        };
        let frames = out.len() / 2;
        let target = self.jam_buffer;
        let available = jam.receive.available();
        jam.stats
            .buffered
            .store(available as u64, Ordering::Relaxed);
        if !self.jam_primed {
            if available < target + frames {
                return;
            }
            self.jam_primed = true;
        }
        // A burst, or the other computer's clock runs faster: back to the buffer's size.
        if available > 2 * (target + frames) {
            jam.receive.skip_to(target + frames);
            jam.stats.skips.fetch_add(1, Ordering::Relaxed);
        }
        grow(&mut self.jam_input, out.len());
        let input = &mut self.jam_input[..out.len()];
        input.fill(0.0);
        let read = jam.receive.read(input);
        if read < frames {
            // Ran dry: wait until the buffer is full again.
            jam.stats.underruns.fetch_add(1, Ordering::Relaxed);
            self.jam_primed = false;
        }
        let gain = self.jam_gain;
        for (sample, heard) in out.iter_mut().zip(input.iter()) {
            *sample += *heard * gain;
        }
    }

    /// Adds the monitored inputs, each through its chain.
    fn mix_monitor(&mut self, out: &mut [f32]) {
        let Some(feed) = &mut self.monitor else {
            return;
        };
        let frames = out.len() / 2;
        let channels = feed.channels;
        grow(&mut self.monitor_input, frames * channels);
        let input = &mut self.monitor_input[..frames * channels];
        if !feed.read(input) {
            return;
        }
        // The tuner hears its input dry, before the chain.
        if let Some(tuner) = &mut self.tuner {
            if tuner.slot < channels {
                let room = frames.min(tuner.producer.slots());
                if let Ok(chunk) = tuner.producer.write_chunk_uninit(room) {
                    let slot = tuner.slot;
                    chunk.fill_from_iter((0..room).map(|i| input[i * channels + slot]));
                }
            }
        }
        grow(&mut self.fx_left, frames);
        grow(&mut self.fx_right, frames);
        grow(&mut self.fx_old_left, frames);
        grow(&mut self.fx_old_right, frames);
        for c in 0..channels {
            // An input opened only for the tuner is not heard and costs no chain.
            if self
                .tuner
                .as_ref()
                .is_some_and(|tuner| tuner.slot == c && !tuner.heard)
            {
                continue;
            }
            let left = &mut self.fx_left[..frames];
            for (i, sample) in left.iter_mut().enumerate() {
                *sample = input[i * channels + c];
            }
            let right = &mut self.fx_right[..frames];
            match self.monitor_fx.get_mut(c) {
                Some(slot) => slot.process(
                    left,
                    right,
                    &mut self.fx_old_left,
                    &mut self.fx_old_right,
                    &mut self.trash,
                ),
                None => right.copy_from_slice(left),
            }
            for i in 0..frames {
                out[2 * i] += left[i];
                out[2 * i + 1] += right[i];
            }
        }
    }

    /// The count-in's clicks; when it ends, starts playing. Returns the frames it used.
    fn render_count_in(&mut self, out: &mut [f32]) -> usize {
        let Some(count) = &mut self.count_in else {
            return 0;
        };
        let frames = out.len() / 2;
        let rate = self.device_rate as f64;
        let click_frames = (CLICK_SECONDS * rate) as usize;
        let used = frames.min(count.play_at.saturating_sub(count.elapsed));
        for i in 0..used {
            let now = count.elapsed + i;
            let mut value = 0.0;
            for &(at, accent) in &count.clicks {
                if now >= at && now < at + click_frames {
                    let t = (now - at) as f64 / rate;
                    let pitch = if accent { 1500.0 } else { 1000.0 };
                    let level = if accent { 0.5 } else { 0.32 };
                    value += ((t * pitch * std::f64::consts::TAU).sin()
                        * level
                        * (1.0 - t / CLICK_SECONDS).powi(2)) as f32;
                }
            }
            out[2 * i] = value * self.volume;
            out[2 * i + 1] = value * self.volume;
        }
        count.elapsed += used;
        if count.elapsed >= count.play_at {
            let from = count.from;
            self.count_in = None;
            self.playing = true;
            self.start(self.inside(from));
        }
        used
    }

    fn render_song(&mut self, out: &mut [f32]) {
        let frames = out.len() / 2;
        if !self.playing || frames == 0 {
            return;
        }
        let heard = self.position();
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
        let song = if self.song_muted { 0.0 } else { 1.0 };
        let (from, to) = (self.applied_volume, self.volume * song);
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
                    stems.gains.get(t).copied().unwrap_or(0.0) * song,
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
            stems.applied = stems.gains.iter().map(|g| g * song).collect();
            stems.applied.resize(tracks, 0.0);
        }
        self.mix_take(heard, out);
    }

    /// Adds the take at the song times heard in this block (`heard`: at its first frame). Each
    /// track runs through the chain of its input, if it has one.
    fn mix_take(&mut self, heard: f64, out: &mut [f32]) {
        let audible = self.take_audible();
        let raw = self.take_raw();
        let Some(take) = &self.take else {
            return;
        };
        let frames = out.len() / 2;
        let step = self.rate / self.device_rate as f64;
        let per_song_second = take.rate as f64 / take.tempo;
        grow(&mut self.fx_left, frames);
        grow(&mut self.fx_right, frames);
        grow(&mut self.fx_old_left, frames);
        grow(&mut self.fx_old_right, frames);
        // At another tempo or pitch: all tracks through the stretcher at once.
        let stretched = match (&mut self.take_stretch, raw) {
            (Some(stretch), false) => Some(stretch.render(
                &take_stretch::Placement {
                    start: take.start,
                    tempo: take.tempo,
                    semitones: take.semitones,
                    rate: take.rate,
                },
                &take_stretch::Now {
                    heard,
                    rate: self.rate,
                    semitones: self.semitones,
                    device_rate: self.device_rate,
                },
                &take.tracks,
                frames,
            )),
            (Some(stretch), true) => {
                stretch.lose_place();
                None
            }
            _ => None,
        };
        let count = take.tracks.len();
        for (t, track) in take.tracks.iter().enumerate() {
            let from = self.take_applied.get(t).copied().unwrap_or(0.0);
            let to = if audible {
                self.take_gains.get(t).copied().unwrap_or(1.0) * self.volume
            } else {
                0.0
            };
            if from == 0.0 && to == 0.0 {
                continue;
            }
            let len = track.len();
            let left = &mut self.fx_left[..frames];
            if let Some(block) = stretched {
                for (i, sample) in left.iter_mut().enumerate() {
                    *sample = block[i * count + t];
                }
            }
            for (i, sample) in left.iter_mut().enumerate() {
                if stretched.is_some() {
                    break;
                }
                *sample = 0.0;
                let mut time = heard + i as f64 * step;
                if let Some((a, b)) = self.loop_range {
                    if time >= b {
                        time = a + (time - a).rem_euclid(b - a);
                    }
                }
                let at = (time - take.start) * per_song_second;
                if at < 0.0 {
                    continue;
                }
                let f = at.floor() as usize;
                if f + 1 >= len {
                    continue;
                }
                let frac = (at - f as f64) as f32;
                *sample = track[f] + (track[f + 1] - track[f]) * frac;
            }
            let right = &mut self.fx_right[..frames];
            match self.take_fx.get_mut(t) {
                Some(slot) => slot.process(
                    left,
                    right,
                    &mut self.fx_old_left,
                    &mut self.fx_old_right,
                    &mut self.trash,
                ),
                None => right.copy_from_slice(left),
            }
            for i in 0..frames {
                let g = from + (to - from) * (i + 1) as f32 / frames as f32;
                out[2 * i] += left[i] * g;
                out[2 * i + 1] += right[i] * g;
            }
        }
        if self.take_applied.len() != take.tracks.len() {
            self.take_applied = vec![0.0; take.tracks.len()];
        }
        for t in 0..take.tracks.len() {
            self.take_applied[t] = if audible {
                self.take_gains.get(t).copied().unwrap_or(1.0) * self.volume
            } else {
                0.0
            };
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
    fn counts_in_then_plays_and_mixes_the_take_where_it_was_played() {
        let rate = 48_000;
        let original = Original {
            rate,
            data: Arc::new(vec![0.0; 2 * rate as usize * 10]),
        };
        let mut player = Player::new(original, rate);
        player.apply(Command::Rate(0.5));
        // A take with one click at song time 3.0 (played at half tempo from 2.0).
        let mut track = vec![0f32; rate as usize * 4];
        let at = (1.0 / 0.5 * rate as f64) as usize;
        for f in at..at + 48 {
            track[f] = 0.9;
        }
        player.apply(Command::Take(Some(TakeSound::new(
            2.0,
            0.5,
            0.0,
            rate,
            vec![Arc::new(track)],
        ))));
        player.apply(Command::CountIn {
            from: 2.0,
            clicks: vec![(0.0, true), (0.25, true)],
            play_at: 0.5,
        });
        assert!(!player.playing());
        assert_eq!(player.count_in_left(), 2);
        let out = run(&mut player, 3.0, 480);
        assert!(player.playing());
        assert!(player.take_audible());
        // Clicks at 0 and 0.25 s; the take's click 0.5 s (count-in) + 2 s (one song second at
        // half tempo) in.
        let found = onsets(&out, rate);
        assert!(found.len() >= 3, "{found:?}");
        assert!(
            found[0].abs() < 0.002 && (found[1] - 0.25).abs() < 0.002,
            "{found:?}"
        );
        let take = found.iter().find(|t| **t > 1.0).expect("take heard");
        assert!((take - 2.5).abs() < 0.003, "{found:?}");
    }

    #[test]
    fn a_take_played_slowly_sounds_in_time_at_full_tempo() {
        let rate = 48_000;
        let original = Original {
            rate,
            data: Arc::new(vec![0.0; 2 * rate as usize * 10]),
        };
        let mut player = Player::new(original, rate);
        // Played at 80 % from song time 2.0; clicks at song times 3.0 and 4.0.
        let mut track = vec![0f32; rate as usize * 4];
        for song in [3.0, 4.0] {
            let at = ((song - 2.0) / 0.8 * rate as f64) as usize;
            for f in at..at + 96 {
                track[f] = 0.9 * ((f - at) as f32 * 0.3).sin();
            }
        }
        player.apply(Command::Take(Some(TakeSound::new(
            2.0,
            0.8,
            0.0,
            rate,
            vec![Arc::new(track)],
        ))));
        player.apply(Command::Rate(1.0));
        player.apply(Command::Semitones(-1.0));
        player.apply(Command::Play(2.0));
        assert!(player.take_audible() && !player.take_raw());
        let out = run(&mut player, 2.6, 480);
        let found = onsets(&out, rate);
        assert_eq!(found.len(), 2, "{found:?}");
        assert!((found[0] - 1.0).abs() < 0.006, "{found:?}");
        assert!((found[1] - 2.0).abs() < 0.006, "{found:?}");
    }

    #[test]
    fn a_stretched_take_comes_back_with_the_loop() {
        let rate = 48_000;
        let original = Original {
            rate,
            data: Arc::new(vec![0.0; 2 * rate as usize * 10]),
        };
        let mut player = Player::new(original, rate);
        let mut track = vec![0f32; rate as usize * 3];
        let at = (0.5 / 0.75 * rate as f64) as usize;
        for f in at..at + 96 {
            track[f] = 0.9 * ((f - at) as f32 * 0.3).sin();
        }
        player.apply(Command::Take(Some(TakeSound::new(
            2.0,
            0.75,
            0.0,
            rate,
            vec![Arc::new(track)],
        ))));
        player.apply(Command::Loop(Some((2.0, 4.0))));
        player.apply(Command::Play(2.0));
        let out = run(&mut player, 4.8, 480);
        let found = onsets(&out, rate);
        // Click at song time 2.5: 0.5 s in, then once per 2-second pass.
        assert_eq!(found.len(), 3, "{found:?}");
        for (pass, t) in found.iter().enumerate() {
            assert!((t - (0.5 + 2.0 * pass as f64)).abs() < 0.006, "{found:?}");
        }
    }

    #[test]
    fn a_jam_sends_what_is_played_and_hears_the_others_after_the_buffer() {
        use crate::jam_ring::{Direction, Region};
        let dir = tempfile::tempdir().unwrap();
        let rate = 48_000;
        let region = Region::create(&dir.path().join("jam.shm"), rate, 2, 2, 8192).unwrap();
        // The jam program's ends.
        let to_net = region.ring(Direction::ToNet);
        let from_net = region.ring(Direction::FromNet);
        let original = Original {
            rate,
            data: Arc::new(vec![0.25; 2 * rate as usize]),
        };
        let mut player = Player::new(original, rate);
        let (mut producer, consumer) = rtrb::RingBuffer::new(8192);
        player.apply(Command::Monitor(Some(MonitorFeed::new(consumer, 1))));
        player.apply(Command::MonitorFx(switch::slots(vec![None])));
        let stats = Arc::new(JamStats::default());
        player.apply(Command::Jam(Some(JamLink {
            send: region.ring(Direction::ToNet),
            receive: region.ring(Direction::FromNet),
            stats: stats.clone(),
        })));
        player.apply(Command::JamBuffer(256));
        let mut out = vec![0f32; 2 * 128];
        let mut sent = vec![0f32; 2 * 4096];

        // The other side: heard once the buffer (256) and a block are waiting.
        from_net.write(&[0.5; 2 * 256]);
        player.render(&mut out);
        assert!(out.iter().all(|v| *v == 0.0), "still filling the buffer");
        from_net.write(&[0.5; 2 * 128]);
        player.render(&mut out);
        assert!(out.iter().all(|v| (*v - 0.5).abs() < 1e-6));
        player.render(&mut out);
        player.render(&mut out);
        assert!(out.iter().all(|v| (*v - 0.5).abs() < 1e-6));
        assert_eq!(stats.underruns.load(Ordering::Relaxed), 0);
        player.render(&mut out);
        assert_eq!(stats.underruns.load(Ordering::Relaxed), 1);

        // Sending the whole mix (a lesson), louder: never what came in (no echo).
        player.apply(Command::JamSendSong(true));
        player.apply(Command::JamGain(2.0));
        to_net.skip_to(0);
        from_net.write(&[0.5; 2 * 2000]);
        player.render(&mut out);
        assert_eq!(stats.skips.load(Ordering::Relaxed), 1, "too much waiting");
        assert!(out.iter().all(|v| (*v - 1.0).abs() < 1e-6));
        let n = to_net.read(&mut sent);
        assert!(n > 0 && sent[..2 * n].iter().all(|v| *v == 0.0));

        // Playing along with the song, sending only the guitar: the song stays here.
        player.apply(Command::JamSendSong(false));
        player.apply(Command::JamGain(0.0));
        player.apply(Command::Play(0.0));
        let mut loudest = 0f32;
        for _ in 0..40 {
            for _ in 0..128 {
                producer.push(0.1).unwrap();
            }
            player.render(&mut out);
            loudest = out.iter().fold(loudest, |a, v| a.max(*v));
            let n = to_net.read(&mut sent);
            assert_eq!(n, 128);
            assert!(sent[..2 * n].iter().all(|v| (*v - 0.1).abs() < 1e-6));
        }
        assert!(loudest > 0.3, "the song plays here: {loudest}");

        // Session over: nothing more goes out.
        player.apply(Command::Jam(None));
        player.render(&mut out);
        assert_eq!(to_net.available(), 0);
    }

    #[test]
    fn monitored_inputs_sound_a_block_later_through_their_chains() {
        let rate = 48_000;
        let original = Original {
            rate,
            data: Arc::new(vec![0.0; 2 * rate as usize]),
        };
        let mut player = Player::new(original, rate);
        let (mut producer, consumer) = rtrb::RingBuffer::new(4096);
        player.apply(Command::Monitor(Some(MonitorFeed::new(consumer, 2))));
        let spec = super::super::fx::ChainSpec {
            links: Vec::new(),
            level_db: -6.0206,
        };
        player.apply(Command::MonitorFx(switch::slots(vec![
            Some(Chain::build(&spec, rate).unwrap()),
            None,
        ])));
        let mut out = vec![0f32; 2 * 128];
        // Nothing waiting yet: silence, not a half block.
        player.render(&mut out);
        assert!(out.iter().all(|v| *v == 0.0));
        // One block of input 1 at 0.4 (through −6 dB) and input 2 at 0.1 (dry).
        for _ in 0..128 {
            producer.push(0.4).unwrap();
            producer.push(0.1).unwrap();
        }
        player.render(&mut out);
        assert!((out[10] - 0.3).abs() < 1e-3, "{}", out[10]);
        assert!((out[11] - 0.3).abs() < 1e-3, "{}", out[11]);
        // A larger input burst plays from the beginning through the same chain.
        for i in 0..1024 {
            producer.push(if i < 128 { 0.2 } else { 0.6 }).unwrap();
            producer.push(0.0).unwrap();
        }
        player.render(&mut out);
        assert!((out[0] - 0.1).abs() < 1e-3, "{}", out[0]);
        // Without a feed nothing is mixed in.
        player.apply(Command::Monitor(None));
        player.render(&mut out);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn the_tuner_gets_its_input_dry_and_can_silence_the_output() {
        let rate = 48_000;
        let original = Original {
            rate,
            data: Arc::new(vec![0.0; 2 * rate as usize]),
        };
        let mut player = Player::new(original, rate);
        let (mut producer, consumer) = rtrb::RingBuffer::new(4096);
        player.apply(Command::Monitor(Some(MonitorFeed::new(consumer, 2))));
        let spec = super::super::fx::ChainSpec {
            links: Vec::new(),
            level_db: -6.0206,
        };
        player.apply(Command::MonitorFx(switch::slots(vec![
            Some(Chain::build(&spec, rate).unwrap()),
            None,
        ])));
        // Input 2 is open only for the tuner: not heard.
        let (tap_producer, mut tap_consumer) = rtrb::RingBuffer::new(1024);
        player.apply(Command::Tuner(Some(TunerTap {
            slot: 1,
            producer: tap_producer,
            heard: false,
            mute: false,
        })));
        let mut out = vec![0f32; 2 * 128];
        for _ in 0..128 {
            producer.push(0.4).unwrap();
            producer.push(0.1).unwrap();
        }
        player.render(&mut out);
        assert!((out[10] - 0.2).abs() < 1e-3, "{}", out[10]);
        assert_eq!(tap_consumer.slots(), 128);
        assert_eq!(tap_consumer.pop(), Ok(0.1));
        // Muted while tuning: nothing goes out, the tuner still hears.
        let (tap_producer, mut tap_consumer) = rtrb::RingBuffer::new(1024);
        player.apply(Command::Tuner(Some(TunerTap {
            slot: 0,
            producer: tap_producer,
            heard: true,
            mute: true,
        })));
        for _ in 0..128 {
            producer.push(0.4).unwrap();
            producer.push(0.1).unwrap();
        }
        player.render(&mut out);
        assert!(out.iter().all(|v| *v == 0.0));
        assert_eq!(tap_consumer.pop(), Ok(0.4));
    }

    #[test]
    fn the_take_runs_through_the_chain_of_its_track() {
        let rate = 48_000;
        let original = Original {
            rate,
            data: Arc::new(vec![0.0; 2 * rate as usize * 4]),
        };
        let mut player = Player::new(original, rate);
        player.apply(Command::Take(Some(TakeSound::new(
            0.0,
            1.0,
            0.0,
            rate,
            vec![Arc::new(vec![0.5; rate as usize * 3])],
        ))));
        let spec = super::super::fx::ChainSpec {
            links: Vec::new(),
            level_db: -6.0206,
        };
        let chain = Chain::build(&spec, rate).unwrap();
        player.apply(Command::TakeFx(switch::slots(vec![Some(chain)])));
        player.apply(Command::Play(0.0));
        let out = run(&mut player, 1.0, 480);
        let middle = (out.len() / 2) & !1;
        assert!((out[middle] - 0.25).abs() < 0.01, "{}", out[middle]);
        assert!((out[middle + 1] - 0.25).abs() < 0.01, "{}", out[middle + 1]);
        // Without a chain the track plays dry again.
        player.apply(Command::TakeFx(switch::slots(vec![None])));
        assert!(
            player.has_trash(),
            "the chain is freed outside the callback"
        );
        let out = run(&mut player, 0.5, 480);
        let middle = (out.len() / 2) & !1;
        assert!((out[middle] - 0.5).abs() < 0.01, "{}", out[middle]);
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
