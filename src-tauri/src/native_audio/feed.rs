//! The separated tracks for the native engine, read from disk by a thread of their own and handed
//! to the audio callback as a tape: the tracks in the order they will sound, a loop written out
//! pass after pass (with a short fade into the frames before A at every wrap), a few seconds
//! ahead. The callback never waits for the disk.

use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::Duration,
};

/// The tracks' rate (see `stem_audio.rs`).
pub const STEM_RATE: u32 = 44_100;
/// Frames per piece read from disk.
const PIECE: usize = STEM_RATE as usize / 4;
/// Frames kept ready ahead.
const AHEAD: usize = 6 * STEM_RATE as usize;
/// Fade at a loop wrap (10 ms).
pub const FADE: usize = STEM_RATE as usize / 100;

#[derive(Default)]
pub struct FeedState {
    generation: u64,
    /// File frame the next piece starts at, and the loop in file frames.
    next: i64,
    loop_frames: Option<(i64, i64)>,
    /// Interleaved pieces (2 channels per track) of the current generation.
    chunks: VecDeque<Vec<f32>>,
    queued: usize,
    closed: bool,
    failed: Option<String>,
}

pub struct Feed {
    pub tracks: usize,
    state: Mutex<FeedState>,
    wake: Condvar,
}

/// Fades the last `fade` frames of `tail` (interleaved, `channels`) into `lead` with equal power.
pub fn crossfade(tail: &mut [f32], lead: &[f32], channels: usize) {
    let fade = lead.len() / channels;
    let frames = tail.len() / channels;
    for i in 0..fade.min(frames) {
        let w = (i as f32 + 0.5) / fade as f32 * std::f32::consts::FRAC_PI_2;
        for c in 0..channels {
            let at = (frames - fade + i) * channels + c;
            tail[at] = tail[at] * w.cos() + lead[i * channels + c] * w.sin();
        }
    }
}

impl Feed {
    /// Starts reading `paths` on a thread of its own; it ends with `close`.
    pub fn start(paths: Vec<PathBuf>) -> Arc<Feed> {
        let feed = Arc::new(Feed {
            tracks: paths.len(),
            state: Mutex::new(FeedState::default()),
            wake: Condvar::new(),
        });
        let worker = feed.clone();
        thread::Builder::new()
            .name("loopstudio-stem-feed".into())
            .spawn(move || worker.run(paths))
            .expect("stem feed thread");
        feed
    }

    pub fn close(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.closed = true;
        }
        self.wake.notify_all();
    }

    /// A new tape from file frame `start` on; discards everything read for the old one.
    pub fn reset(&self, start: i64, loop_frames: Option<(i64, i64)>) {
        if let Ok(mut state) = self.state.lock() {
            state.generation += 1;
            state.next = match loop_frames {
                Some((a, b)) if start >= b => a + (start - a).rem_euclid(b - a),
                _ => start,
            };
            state.loop_frames = loop_frames;
            state.chunks.clear();
            state.queued = 0;
        }
        self.wake.notify_all();
    }

    /// Frames ready to be taken.
    pub fn ready(&self) -> usize {
        self.state.try_lock().map(|s| s.queued).unwrap_or(0)
    }

    pub fn failed(&self) -> Option<String> {
        self.state.try_lock().ok().and_then(|s| s.failed.clone())
    }

    /// Takes the next piece without blocking (None when there is none or the lock is busy).
    pub fn take(&self) -> Option<Vec<f32>> {
        let mut state = self.state.try_lock().ok()?;
        let chunk = state.chunks.pop_front()?;
        state.queued -= chunk.len() / (2 * self.tracks);
        drop(state);
        self.wake.notify_all();
        Some(chunk)
    }

    fn run(&self, paths: Vec<PathBuf>) {
        let mut readers = HashMap::new();
        let channels = 2 * paths.len();
        loop {
            let (generation, start, loop_frames) = {
                let mut state = match self.state.lock() {
                    Ok(state) => state,
                    Err(_) => return,
                };
                loop {
                    if state.closed {
                        return;
                    }
                    if state.queued < AHEAD && state.failed.is_none() {
                        break;
                    }
                    state = match self.wake.wait_timeout(state, Duration::from_millis(100)) {
                        Ok((state, _)) => state,
                        Err(_) => return,
                    };
                }
                (state.generation, state.next, state.loop_frames)
            };
            let count = match loop_frames {
                Some((_, b)) => PIECE.min((b - start).max(1) as usize),
                None => PIECE,
            };
            let piece = crate::stem_audio::read_stems(&mut readers, &paths, start, count).and_then(
                |planar| {
                    let mut data = interleave(&planar, channels, count);
                    if let Some((a, b)) = loop_frames {
                        if start + count as i64 >= b {
                            let fade = FADE.min(count);
                            let lead = crate::stem_audio::read_stems(
                                &mut readers,
                                &paths,
                                a - fade as i64,
                                fade,
                            )?;
                            crossfade(&mut data, &interleave(&lead, channels, fade), channels);
                        }
                    }
                    Ok(data)
                },
            );
            let mut state = match self.state.lock() {
                Ok(state) => state,
                Err(_) => return,
            };
            if state.generation != generation {
                continue;
            }
            match piece {
                Ok(data) => {
                    state.chunks.push_back(data);
                    state.queued += count;
                    let next = start + count as i64;
                    state.next = match loop_frames {
                        Some((a, b)) if next >= b => a,
                        _ => next,
                    };
                }
                Err(error) => state.failed = Some(error),
            }
        }
    }
}

/// Planar (channel after channel, `frames` each) to interleaved.
fn interleave(planar: &[f32], channels: usize, frames: usize) -> Vec<f32> {
    let mut out = vec![0f32; channels * frames];
    for c in 0..channels {
        for i in 0..frames {
            out[i * channels + c] = planar[c * frames + i];
        }
    }
    out
}
