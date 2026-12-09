//! The tuner: listens to one input before its effect chain. The player copies that input's
//! samples into a ring (`TunerTap`, nothing else on the audio thread); a thread of its own finds
//! the pitch about 30 times a second and reports it. Runs only while the tuner is open: dropping
//! the `Tuner` ends the thread.

use super::pitch::{frame_size, Detector};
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
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// The pitch, or none (silence, noise, a chord).
    pub hz: Option<f32>,
    pub clarity: f32,
    /// The input's level (RMS of the last frame), in dBFS.
    pub level_db: f32,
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

/// Starts the analysis for input `slot` of the monitor feed at `rate`; `report` gets each reading.
pub fn start(
    rate: u32,
    slot: usize,
    heard: bool,
    mute: bool,
    report: impl Fn(Reading) + Send + 'static,
) -> (Tuner, TunerTap) {
    let size = frame_size(rate);
    // Room for a quarter second more than a frame: the thread reads every few milliseconds.
    let (producer, consumer) = rtrb::RingBuffer::new(size + rate as usize / 4);
    let stop = Arc::new(AtomicBool::new(false));
    let running = stop.clone();
    let _ = thread::Builder::new()
        .name("loopstudio-tuner".into())
        .spawn(move || analyse(rate, consumer, running, report));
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
    mut consumer: rtrb::Consumer<f32>,
    stop: Arc<AtomicBool>,
    report: impl Fn(Reading),
) {
    let mut detector = Detector::new(rate, frame_size(rate));
    let mut steady = Steady::default();
    let size = detector.size();
    let hop = (rate / READINGS_PER_SECOND) as usize;
    let mut history = vec![0.0f32; size];
    let mut filled = 0usize;
    let mut fresh = 0usize;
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
        for part in [first, second] {
            // Only the newest `size` samples matter.
            let part = &part[part.len().saturating_sub(size)..];
            history.copy_within(part.len().., 0);
            history[size - part.len()..].copy_from_slice(part);
        }
        chunk.commit_all();
        filled = (filled + available).min(size);
        fresh += available;
        if filled < size || fresh < hop {
            continue;
        }
        fresh = 0;
        let rms = (history.iter().map(|x| x * x).sum::<f32>() / size as f32).sqrt();
        let found = detector.detect(&history);
        report(Reading {
            hz: steady.next(found.map(|p| p.hz)),
            clarity: found.map_or(0.0, |p| p.clarity),
            level_db: 20.0 * rms.max(1e-6).log10(),
        });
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
        let (tuner, mut tap) = start(rate, 0, false, true, move |r| {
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
