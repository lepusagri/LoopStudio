//! The tuner: listens to one input before its effect chain. The player copies that input's
//! samples into a ring (`TunerTap`, nothing else on the audio thread); a thread of its own finds
//! the pitch about 30 times a second and reports it. Runs only while the tuner is open: dropping
//! the `Tuner` ends the thread. For learning a solo by ear it listens for played notes instead:
//! shorter frames, more reports, and the moment each string is struck.

use super::{
    fresh::{self, Fresh, Mixture},
    partials::Partials,
    pitch::{frame_size, Detector},
};
use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

/// The tuner's end in the player.
pub struct TunerTap {
    /// The tuned input's channel in the monitor feed.
    pub slot: usize,
    pub producer: rtrb::Producer<f32>,
    /// Whether that input is heard too (monitoring is on for it); if not, it only feeds the tuner.
    pub heard: bool,
    /// Silences everything that goes out while tuning.
    pub mute: bool,
}

/// What the tuner hears now.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// The pitch, or none (silence, noise, a chord).
    pub hz: Option<f32>,
    pub clarity: f32,
    /// The input's level (RMS of the last frame), in dBFS.
    pub level_db: f32,
    /// How long ago a string was struck, in milliseconds: once per stroke, only for notes.
    pub stroke_ms: Option<f32>,
    /// The level strokes are found by, every 3 ms since the last reading (dBFS, newest last): only
    /// for notes, to show the signal.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub levels: Vec<f32>,
    /// The partials heard, the loudest first: frequency and share of the loudest. Only for notes,
    /// to tell two strings struck together.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub peaks: Vec<(f32, f32)>,
    /// What a stroke added to the strings still sounding, once per stroke: how long ago it was (ms),
    /// its note, and how much of the sound before went on. Only for notes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fresh: Option<(f32, u8, f32)>,
    /// What sounds after a stroke, once per stroke: how long ago it was (ms), and how much of each
    /// note from C to B there is in it, whatever its octave. Only for notes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mixture: Option<(f32, [f32; 12])>,
}

/// The running tuner; dropping it stops its thread.
pub struct Tuner {
    stop: Arc<AtomicBool>,
}

impl Drop for Tuner {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// Reports per second.
const READINGS_PER_SECOND: u32 = 30;
/// Reports per second while listening for notes.
const NOTE_READINGS_PER_SECOND: u32 = 60;

/// What the tuner listens for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Listen {
    /// The exact pitch of a held string.
    Tuning,
    /// Notes as they are played: quicker, down to a guitar's low strings only.
    Notes,
}

impl Listen {
    fn frame(self, rate: u32) -> usize {
        match self {
            Listen::Tuning => frame_size(rate),
            // About 43 ms at 48 kHz: more than three periods of a low E.
            Listen::Notes => frame_size(rate) / 2,
        }
    }
    fn readings(self) -> u32 {
        match self {
            Listen::Tuning => READINGS_PER_SECOND,
            Listen::Notes => NOTE_READINGS_PER_SECOND,
        }
    }
}

/// Starts the analysis for input `slot` of the monitor feed at `rate`; `report` gets each reading.
pub fn start(
    rate: u32,
    slot: usize,
    heard: bool,
    mute: bool,
    listen: Listen,
    report: impl Fn(Reading) + Send + 'static,
) -> (Tuner, TunerTap) {
    let size = listen.frame(rate).max(frame_size(rate));
    // Room for a quarter second more than a frame: the thread reads every few milliseconds.
    let (producer, consumer) = rtrb::RingBuffer::new(size + rate as usize / 4);
    let stop = Arc::new(AtomicBool::new(false));
    let running = stop.clone();
    let _ = thread::Builder::new()
        .name("loopstudio-tuner".into())
        .spawn(move || analyse(rate, listen, consumer, running, report));
    (
        Tuner { stop },
        TunerTap {
            slot,
            producer,
            heard,
            mute,
        },
    )
}

fn analyse(
    rate: u32,
    listen: Listen,
    mut consumer: rtrb::Consumer<f32>,
    stop: Arc<AtomicBool>,
    report: impl Fn(Reading),
) {
    let mut ear = Ear::new(rate, listen);
    while !stop.load(Ordering::Relaxed) {
        let available = consumer.slots();
        if available == 0 {
            if consumer.is_abandoned() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
            continue;
        }
        let Ok(chunk) = consumer.read_chunk(available) else {
            continue;
        };
        let (first, second) = chunk.as_slices();
        ear.push(first);
        ear.push(second);
        chunk.commit_all();
        if let Some(reading) = ear.reading() {
            report(reading);
        }
    }
}

/// Makes readings out of the samples as they come.
struct Ear {
    rate: u32,
    detector: Detector,
    steady: Steady,
    strokes: Option<Strokes>,
    partials: Option<Partials>,
    rises: Option<fresh::Listener>,
    risen: Option<Fresh>,
    mixture: Option<Mixture>,
    hop: usize,
    /// The newest samples, as many as the longest frame needs.
    history: Vec<f32>,
    filled: usize,
    fresh: usize,
}

impl Ear {
    fn new(rate: u32, listen: Listen) -> Self {
        let detector = Detector::new(rate, listen.frame(rate));
        let notes = listen == Listen::Notes;
        let partials = notes.then(|| Partials::new(rate, frame_size(rate)));
        // Partials lie too close together for the short frame the pitch is found in.
        let kept = detector
            .size()
            .max(partials.as_ref().map_or(0, Partials::size));
        Self {
            rate,
            detector,
            steady: Steady::default(),
            strokes: notes.then(|| Strokes::new(rate)),
            partials,
            rises: notes.then(|| fresh::Listener::new(rate)),
            risen: None,
            mixture: None,
            hop: (rate / listen.readings()) as usize,
            history: vec![0.0; kept],
            filled: 0,
            fresh: 0,
        }
    }

    fn push(&mut self, samples: &[f32]) {
        if let Some(strokes) = &mut self.strokes {
            for &x in samples {
                strokes.push(x);
            }
        }
        if let Some(rises) = &mut self.rises {
            if let Some(risen) = &mut self.risen {
                risen.ago += samples.len();
            }
            if let Some(mixture) = &mut self.mixture {
                mixture.ago += samples.len();
            }
            if let Some(ago) = self.strokes.as_ref().and_then(|strokes| strokes.found) {
                rises.struck(ago.saturating_sub(samples.len()));
            }
            self.risen = rises.push(samples).or(self.risen);
            self.mixture = rises.mixture().or(self.mixture);
        }
        let kept = self.history.len();
        // Only the newest samples matter.
        let part = &samples[samples.len().saturating_sub(kept)..];
        self.history.copy_within(part.len().., 0);
        self.history[kept - part.len()..].copy_from_slice(part);
        self.filled = (self.filled + samples.len()).min(self.detector.size());
        self.fresh += samples.len();
    }

    /// What is heard now, once enough has come since the last time.
    fn reading(&mut self) -> Option<Reading> {
        let size = self.detector.size();
        if self.filled < size || self.fresh < self.hop {
            return None;
        }
        self.fresh = 0;
        let newest = &self.history[self.history.len() - size..];
        let rms = (newest.iter().map(|x| x * x).sum::<f32>() / size as f32).sqrt();
        let found = self.detector.detect(newest);
        let rate = self.rate as f32;
        Some(Reading {
            hz: self.steady.next(found.map(|p| p.hz)),
            clarity: found.map_or(0.0, |p| p.clarity),
            level_db: 20.0 * rms.max(1e-6).log10(),
            stroke_ms: self
                .strokes
                .as_mut()
                .and_then(Strokes::take)
                .map(|ago| ago as f32 * 1000.0 / rate),
            levels: self
                .strokes
                .as_mut()
                .map_or_else(Vec::new, Strokes::take_levels),
            peaks: self
                .partials
                .as_mut()
                .map_or_else(Vec::new, |p| p.find(&self.history)),
            fresh: self
                .risen
                .take()
                .map(|new| (new.ago as f32 * 1000.0 / rate, new.midi, new.held)),
            mixture: self
                .mixture
                .take()
                .map(|new| (new.ago as f32 * 1000.0 / rate, new.names)),
        })
    }
}

/// Finds the moments a string is struck: the pick's bright attack lifts the level of the high
/// part of the signal suddenly, even when the same note is still ringing.
struct Strokes {
    /// Samples per step of the level.
    hop: usize,
    /// Steps a level is averaged over: a whole period of a low E, so that it does not flutter.
    window: [f32; STROKE_STEPS],
    at: usize,
    sum: f32,
    in_hop: usize,
    before: f32,
    /// The last levels, newest last.
    levels: [f32; STROKE_MEMORY],
    loudest: f32,
    /// Samples since the last stroke, and since the one not yet reported.
    since: usize,
    found: Option<usize>,
    rest: usize,
    /// Levels not yet reported (dBFS).
    fresh: Vec<f32>,
}

/// The level is worked out every 3 ms over 12 ms.
const STROKE_STEPS: usize = 4;
/// Levels looked back at: 45 ms.
const STROKE_MEMORY: usize = 15;
/// How much the level must rise over the quietest moment before (6 dB).
const STROKE_RISE: f32 = 2.0;
/// Quieter than this (RMS of the high part, -70 dB) nothing counts.
const STROKE_FLOOR: f32 = 0.0003;
/// Nor does what is this much quieter than the loudest stroke of the last seconds (42 dB).
const STROKE_SHARE: f32 = 0.008;
/// The loudest stroke is forgotten by this factor each step: half in about seven seconds.
const STROKE_FORGET: f32 = 0.9997;

impl Strokes {
    fn new(rate: u32) -> Self {
        Self {
            hop: (rate as usize * 3 / 1000).max(1),
            window: [0.0; STROKE_STEPS],
            at: 0,
            sum: 0.0,
            in_hop: 0,
            before: 0.0,
            levels: [0.0; STROKE_MEMORY],
            loudest: 0.0,
            since: usize::MAX,
            found: None,
            // No two strokes within 60 ms: sixteenths at 250 BPM.
            rest: rate as usize * 60 / 1000,
            fresh: Vec::new(),
        }
    }

    fn push(&mut self, x: f32) {
        // Mostly the change from sample to sample: the pick, not the string's body.
        let high = x - 0.95 * self.before;
        self.before = x;
        self.sum += high * high;
        self.in_hop += 1;
        self.since = self.since.saturating_add(1);
        if let Some(ago) = &mut self.found {
            *ago += 1;
        }
        if self.in_hop < self.hop {
            return;
        }
        self.window[self.at] = self.sum / self.hop as f32;
        self.at = (self.at + 1) % STROKE_STEPS;
        self.sum = 0.0;
        self.in_hop = 0;
        let level = (self.window.iter().sum::<f32>() / STROKE_STEPS as f32).sqrt();
        let quietest = self.levels.iter().copied().fold(f32::MAX, f32::min);
        self.levels.copy_within(1.., 0);
        self.levels[STROKE_MEMORY - 1] = level;
        self.fresh.push(20.0 * level.max(1e-5).log10());
        self.loudest = (self.loudest * STROKE_FORGET).max(level);
        let floor = STROKE_FLOOR.max(self.loudest * STROKE_SHARE);
        if level > floor && level > quietest * STROKE_RISE && self.since > self.rest {
            self.since = 0;
            // The rise shows about one step after the stroke.
            self.found = Some(self.hop);
        }
    }

    /// Samples since a stroke not reported before.
    fn take(&mut self) -> Option<usize> {
        self.found.take()
    }

    /// The levels since the last call.
    fn take_levels(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.fresh)
    }
}

/// Calms the reading: the median of the last three pitches, as long as they belong to the same
/// note (within a semitone); a new note or silence starts over.
#[derive(Default)]
struct Steady {
    recent: Vec<f32>,
}

impl Steady {
    fn next(&mut self, hz: Option<f32>) -> Option<f32> {
        let Some(hz) = hz else {
            self.recent.clear();
            return None;
        };
        if let Some(&last) = self.recent.last() {
            if (1200.0 * (hz / last).log2()).abs() > 100.0 {
                self.recent.clear();
            }
        }
        self.recent.push(hz);
        if self.recent.len() > 3 {
            self.recent.remove(0);
        }
        let mut sorted = self.recent.clone();
        sorted.sort_by(f32::total_cmp);
        Some(sorted[sorted.len() / 2])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Instant;

    #[test]
    fn reports_the_pitch_of_what_comes_through_the_tap() {
        let rate = 48_000;
        let (sender, readings) = mpsc::channel();
        let (tuner, mut tap) = start(rate, 0, false, true, Listen::Tuning, move |r| {
            let _ = sender.send(r);
        });
        let tone: Vec<f32> = (0..rate as usize / 2)
            .map(|i| (std::f32::consts::TAU * 110.0 * i as f32 / rate as f32).sin() * 0.3)
            .collect();
        for block in tone.chunks(256) {
            while tap.producer.slots() < block.len() {
                thread::sleep(Duration::from_millis(1));
            }
            for &x in block {
                let _ = tap.producer.push(x);
            }
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut found = None;
        while Instant::now() < deadline {
            if let Ok(reading) = readings.recv_timeout(Duration::from_millis(100)) {
                if reading.hz.is_some() {
                    found = reading.hz;
                    break;
                }
            }
        }
        drop(tuner);
        let hz = found.expect("a reading with a pitch");
        assert!((1200.0 * (hz / 110.0).log2()).abs() < 1.0);
    }

    /// A plucked string: a burst of noise in a tuned delay line that loses its highs.
    fn pluck(hz: f32, rate: u32, len: usize, seed: u32) -> Vec<f32> {
        let period = (rate as f32 / hz).round() as usize;
        let mut random = seed;
        let mut out: Vec<f32> = Vec::with_capacity(len);
        for i in 0..len {
            let x = if i < period {
                random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (random >> 16) as f32 / 32768.0 - 1.0
            } else {
                let older = out[(i - period).saturating_sub(1)];
                0.497 * (out[i - period] + older)
            };
            out.push(x);
        }
        out.iter().map(|x| x * 0.2).collect()
    }

    /// Strokes in `sound`, in milliseconds from its start.
    fn strokes_in(sound: &[f32], rate: u32) -> Vec<f32> {
        let mut strokes = Strokes::new(rate);
        let mut found = Vec::new();
        for (i, &x) in sound.iter().enumerate() {
            strokes.push(x);
            if i % 800 == 799 {
                if let Some(ago) = strokes.take() {
                    found.push((i + 1 - ago) as f32 * 1000.0 / rate as f32);
                }
            }
        }
        found
    }

    #[test]
    fn finds_every_stroke_even_of_the_same_note() {
        for rate in [44_100, 48_000] {
            for hz in [82.41, 146.83, 329.63, 659.26] {
                // Six times the same note, 120 ms apart, after a tenth of a second of silence.
                let gap = rate as usize * 120 / 1000;
                let mut sound = vec![0.0; rate as usize / 10];
                for i in 0..6 {
                    sound.extend(pluck(hz, rate, gap, 7 + i));
                }
                let found = strokes_in(&sound, rate);
                assert_eq!(found.len(), 6, "{hz} Hz at {rate}: {found:?}");
                for (i, at) in found.iter().enumerate() {
                    let expected = 100.0 + 120.0 * i as f32;
                    assert!((at - expected).abs() < 8.0, "{hz} Hz: {found:?}");
                }
            }
        }
    }

    #[test]
    fn finds_the_strokes_of_a_quiet_guitar() {
        let rate = 48_000;
        let mut sound = vec![0.0; 4_800];
        for i in 0..5 {
            // Each one weaker, the last at a hundredth, over a little hiss.
            let gain = 0.03 / (1.0 + i as f32 * 0.5);
            sound.extend(pluck(329.63, rate, 12_000, 7 + i).iter().map(|x| x * gain));
        }
        let mut seed = 1u32;
        for x in &mut sound {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *x += (seed as f32 / u32::MAX as f32 - 0.5) * 0.0002;
        }
        let found = strokes_in(&sound, rate);
        assert_eq!(found.len(), 5, "{found:?}");
    }

    #[test]
    fn the_levels_show_the_stroke_and_the_string_fading() {
        let rate = 48_000;
        let mut strokes = Strokes::new(rate);
        for x in vec![0.0; 4_800]
            .into_iter()
            .chain(pluck(220.0, rate, 48_000, 4))
        {
            strokes.push(x);
        }
        let levels = strokes.take_levels();
        assert_eq!(levels.len(), 52_800 / 144);
        let struck = 4_800 / 144;
        assert!(levels[struck - 2] < -90.0);
        assert!(levels[struck + 5] > levels[levels.len() - 1] + 6.0);
        assert!(strokes.take_levels().is_empty());
    }

    #[test]
    fn a_ringing_string_is_no_new_stroke() {
        let rate = 48_000;
        for hz in [82.41, 220.0, 659.26] {
            let found = strokes_in(&pluck(hz, rate, rate as usize * 2, 3), rate);
            assert_eq!(found.len(), 1, "{hz} Hz: {found:?}");
        }
        // Quiet hum between the notes.
        let hum: Vec<f32> = (0..rate as usize)
            .map(|i| (std::f32::consts::TAU * 50.0 * i as f32 / rate as f32).sin() * 0.004)
            .collect();
        assert!(strokes_in(&hum, rate).is_empty());
    }

    #[test]
    fn the_short_frame_for_notes_still_finds_a_low_e() {
        for rate in [44_100, 48_000] {
            let size = Listen::Notes.frame(rate);
            let sound = pluck(82.41, rate, size * 3, 5);
            let pitch = Detector::new(rate, size)
                .detect(&sound[size..])
                .expect("a pitch");
            assert!((1200.0 * (pitch.hz / 82.41).log2()).abs() < 35.0);
        }
    }

    #[test]
    fn steady_takes_the_median_and_restarts_on_a_new_note() {
        let mut steady = Steady::default();
        assert_eq!(steady.next(Some(110.0)), Some(110.0));
        steady.next(Some(111.0));
        assert_eq!(steady.next(Some(150.0)), Some(150.0));
        steady.next(Some(150.5));
        assert_eq!(steady.next(Some(149.0)), Some(150.0));
        assert_eq!(steady.next(None), None);
    }
}
