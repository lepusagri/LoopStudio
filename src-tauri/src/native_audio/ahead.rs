//! The song computed ahead (everywhere but on the iPhone): the recording and the tracks run through their stretchers
//! on a thread of their own, a quarter of a second before they are heard, and the audio callback
//! only mixes the finished blocks. The stretcher works in bursts far longer than a callback of
//! 1 to 2 ms; beside a guitar chain in the same callback they were heard as crackling.
//!
//! Volumes and mutes are applied in the callback and act at once. A new tempo or pitch is heard
//! once the blocks already computed are through. A start, a jump or other tracks begin a new
//! generation: the callback throws the older blocks away.

use super::song::{Block, Original, Song, StemSource};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering},
        Arc,
    },
    thread::{self, Thread},
    time::Duration,
};

/// Frames per block.
const BLOCK: usize = 512;
/// Seconds kept ready ahead.
const AHEAD_SECONDS: f64 = 0.25;
/// Blocks that must be ready before a start (or a gap) goes on.
const PRIME: usize = 4;
/// Song seconds (at full tempo) that the stretchers' latency may add to what is ahead.
const LATENCY_MARGIN: f64 = 0.3;

/// Times the callback found no block ready while the song played, since the engine was opened.
pub static GAPS: AtomicU64 = AtomicU64::new(0);
/// Whether a song at its own tempo and pitch goes around the stretcher (to compare the load).
pub static DIRECT: AtomicBool = AtomicBool::new(true);
/// Whether it does now.
static AROUND: AtomicBool = AtomicBool::new(false);
/// The thread's processor time and the audio it computed, in microseconds, since `load` was
/// last asked.
static BUSY_US: AtomicU64 = AtomicU64::new(0);
static AUDIO_US: AtomicU64 = AtomicU64::new(0);
/// The core it ran on last.
static CORE: AtomicI32 = AtomicI32::new(-1);

/// What the thread costs, for the interface.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Load {
    /// Percent of one core, since the last call; none if nothing was computed.
    percent: Option<f64>,
    core: i32,
    /// That core's clock now (MHz), if the system tells.
    mhz: Option<u64>,
    gaps: u64,
    /// Whether going around the stretcher is allowed, and whether it does.
    direct: bool,
    around: bool,
}

pub fn load() -> Load {
    let busy = BUSY_US.swap(0, Ordering::Relaxed) as f64;
    let audio = AUDIO_US.swap(0, Ordering::Relaxed) as f64;
    let core = CORE.load(Ordering::Relaxed);
    let clock = format!("/sys/devices/system/cpu/cpu{core}/cpufreq/scaling_cur_freq");
    Load {
        percent: (audio > 0.0).then(|| busy / audio * 100.0),
        core,
        mhz: std::fs::read_to_string(clock)
            .ok()
            .and_then(|khz| khz.trim().parse::<u64>().ok())
            .map(|khz| khz / 1000),
        gaps: GAPS.load(Ordering::Relaxed),
        direct: DIRECT.load(Ordering::Relaxed),
        around: AROUND.load(Ordering::Relaxed),
    }
}

type Loop = Option<(f64, f64)>;

enum Cmd {
    /// Begins generation `.0` at song time `.1`.
    Start(u64, f64),
    Rate(f64),
    Semitones(f64),
    Loop(Loop),
    Stems(Option<(Arc<dyn StemSource>, f64)>),
}

/// A finished block and what it was computed with.
struct Piece {
    generation: u64,
    /// Song time heard at its first frame.
    position: f64,
    rate: f64,
    semitones: f64,
    loop_range: Loop,
    tracks: usize,
    /// The recording (stereo), then the tracks (interleaved).
    data: Vec<f32>,
}

/// The part of a block to mix now.
pub struct Part<'a> {
    pub position: f64,
    pub rate: f64,
    pub semitones: f64,
    pub loop_range: Loop,
    pub frames: usize,
    pub block: Block<'a>,
}

/// The callback's end.
pub struct Ahead {
    commands: rtrb::Producer<Cmd>,
    pieces: rtrb::Consumer<Piece>,
    /// Blocks done with, back to the thread (nothing is freed in the callback).
    empty: rtrb::Producer<Piece>,
    hurry: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    worker: Thread,
    device_rate: f64,
    /// Song seconds (at full tempo) that may be computed ahead.
    horizon: f64,
    generation: u64,
    current: Option<Piece>,
    used: usize,
    /// Song time of the next frame.
    position: f64,
    /// Where the generation starts, until its first block is heard.
    prepared: Option<f64>,
    /// Whether enough is ready to go on.
    primed: bool,
    rate: f64,
    heard_rate: f64,
    loop_range: Loop,
}

/// Song time `time` in `range`: past B it goes on from A.
fn wrap(time: f64, range: Loop) -> f64 {
    match range {
        Some((a, b)) if time >= b => a + (time - a).rem_euclid(b - a),
        _ => time,
    }
}

impl Ahead {
    pub fn new(original: Original, device_rate: u32) -> Self {
        let count = (AHEAD_SECONDS * device_rate as f64 / BLOCK as f64).ceil() as usize;
        let (commands, inbox) = rtrb::RingBuffer::new(256);
        let (outbox, pieces) = rtrb::RingBuffer::new(count);
        let (mut empty, spare) = rtrb::RingBuffer::new(count);
        for _ in 0..count {
            let _ = empty.push(Piece {
                generation: 0,
                position: 0.0,
                rate: 1.0,
                semitones: 0.0,
                loop_range: None,
                tracks: 0,
                data: Vec::new(),
            });
        }
        let hurry = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        GAPS.store(0, Ordering::Relaxed);
        let worker = Worker {
            song: Song::new(original, device_rate, Some(hurry.clone())),
            inbox,
            outbox,
            spare,
            hurry: hurry.clone(),
            stop: stop.clone(),
            generation: 0,
            block_us: BLOCK as u64 * 1_000_000 / device_rate as u64,
        };
        let handle = thread::Builder::new()
            .name("loopstudio-song-ahead".into())
            .spawn(move || worker.run())
            .expect("song thread");
        Self {
            commands,
            pieces,
            empty,
            hurry,
            stop,
            worker: handle.thread().clone(),
            device_rate: device_rate as f64,
            horizon: (count + 1) as f64 * BLOCK as f64 / device_rate as f64 + LATENCY_MARGIN,
            generation: 0,
            current: None,
            used: 0,
            position: 0.0,
            prepared: None,
            primed: false,
            rate: 1.0,
            heard_rate: 1.0,
            loop_range: None,
        }
    }

    pub fn position(&self) -> f64 {
        self.position.max(0.0)
    }

    fn send(&mut self, command: Cmd) {
        let _ = self.commands.push(command);
        self.hurry.store(true, Ordering::Release);
        self.worker.unpark();
    }

    /// The song from `time` on; already being computed if a count-in announced it.
    pub fn start(&mut self, time: f64) {
        if self.prepared == Some(time) {
            return;
        }
        self.restart(time);
    }

    fn restart(&mut self, time: f64) {
        self.generation += 1;
        self.position = time;
        self.prepared = Some(time);
        self.primed = false;
        self.send(Cmd::Start(self.generation, time));
    }

    /// What was changed before the first block is heard holds from that block on.
    fn prepare_again(&mut self) {
        if let Some(time) = self.prepared {
            self.restart(time);
        }
    }

    pub fn set_rate(&mut self, rate: f64) {
        if rate != self.rate {
            self.rate = rate;
            self.send(Cmd::Rate(rate));
            self.prepare_again();
        }
    }

    pub fn set_semitones(&mut self, semitones: f64) {
        self.send(Cmd::Semitones(semitones));
        self.prepare_again();
    }

    /// A new loop. What is computed already stays if it is right for the new loop too;
    /// otherwise the song starts anew where it is.
    pub fn set_loop(&mut self, range: Loop, playing: bool) {
        if range == self.loop_range {
            return;
        }
        let old = self.loop_range;
        self.loop_range = range;
        self.send(Cmd::Loop(range));
        if let Some(time) = self.prepared {
            self.restart(wrap(time, range));
        } else if playing {
            let end = self.position + self.horizon * self.rate.max(self.heard_rate);
            let straight = |range: Loop| range.is_none_or(|(_, b)| end < b);
            if !straight(old) || !straight(range) {
                self.restart(wrap(self.position, range));
            }
        }
    }

    /// Other tracks (or none). While playing, `start` again.
    pub fn set_stems(&mut self, source: Option<(Arc<dyn StemSource>, f64)>, playing: bool) {
        self.send(Cmd::Stems(source));
        if playing {
            self.restart(self.position());
        } else {
            self.prepare_again();
        }
    }

    /// Hands `current` back.
    fn release(&mut self) {
        if let Some(piece) = self.current.take() {
            // There is room for every block there is.
            let _ = self.empty.push(piece);
        }
        self.used = 0;
    }

    #[cfg(test)]
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Tests render faster than real time: waits until the next block is there.
    #[cfg(test)]
    pub fn settle(&mut self) {
        for _ in 0..5000 {
            let generation = self.generation;
            while self.pieces.peek().is_ok_and(|p| p.generation != generation) {
                if let Ok(piece) = self.pieces.pop() {
                    let _ = self.empty.push(piece);
                }
            }
            if self.pieces.slots() >= PRIME {
                return;
            }
            self.worker.unpark();
            thread::sleep(Duration::from_millis(1));
        }
        panic!("the song thread stands still");
    }

    /// The next frames to mix, at most `frames`; none while nothing is ready.
    pub fn next(&mut self, frames: usize) -> Option<Part<'_>> {
        let generation = self.generation;
        if self
            .current
            .as_ref()
            .is_some_and(|p| p.generation != generation || self.used >= BLOCK)
        {
            self.release();
        }
        if self.current.is_none() {
            while self.pieces.peek().is_ok_and(|p| p.generation != generation) {
                self.current = self.pieces.pop().ok();
                self.release();
            }
            if !self.primed && self.pieces.slots() < PRIME {
                return None;
            }
            match self.pieces.pop() {
                Ok(piece) => {
                    self.primed = true;
                    self.prepared = None;
                    self.position = piece.position;
                    self.heard_rate = piece.rate;
                    self.current = Some(piece);
                }
                Err(_) => {
                    if self.primed {
                        GAPS.fetch_add(1, Ordering::Relaxed);
                    }
                    self.primed = false;
                    return None;
                }
            }
            self.worker.unpark();
        }
        let piece = self.current.as_ref()?;
        let from = self.used;
        let frames = frames.min(BLOCK - from);
        let position = self.position;
        self.used += frames;
        self.position = wrap(
            position + frames as f64 * piece.rate / self.device_rate,
            // Before the loop, or playing on behind it: straight on.
            piece.loop_range.filter(|(_, b)| position < *b),
        );
        let (original, stems) = piece.data.split_at(2 * BLOCK);
        let width = 2 * piece.tracks;
        Some(Part {
            position: position.max(0.0),
            rate: piece.rate,
            semitones: piece.semitones,
            loop_range: piece.loop_range,
            frames,
            block: Block {
                original: &original[2 * from..2 * (from + frames)],
                stems: &stems[width * from..width * (from + frames)],
                tracks: piece.tracks,
            },
        })
    }
}

impl Drop for Ahead {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.hurry.store(true, Ordering::Release);
        self.worker.unpark();
    }
}

/// The thread's end.
struct Worker {
    song: Song,
    inbox: rtrb::Consumer<Cmd>,
    outbox: rtrb::Producer<Piece>,
    spare: rtrb::Consumer<Piece>,
    hurry: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    /// 0: nothing to play yet.
    generation: u64,
    /// A block's length in microseconds.
    block_us: u64,
}

impl Worker {
    fn run(mut self) {
        prefer_audio();
        while !self.stop.load(Ordering::Acquire) {
            self.hurry.store(false, Ordering::Release);
            while let Ok(command) = self.inbox.pop() {
                self.apply(command);
            }
            if self.generation == 0 || self.spare.is_empty() {
                thread::park_timeout(Duration::from_millis(20));
                continue;
            }
            self.song.direct = DIRECT.load(Ordering::Relaxed);
            let position = self.song.position();
            let before = thread_time();
            // Waiting for the tracks' first piece.
            if !self.song.render(BLOCK, 0.002) {
                thread::sleep(Duration::from_millis(2));
                continue;
            }
            let Ok(mut piece) = self.spare.pop() else {
                continue;
            };
            let block = self.song.block(BLOCK);
            piece.data.clear();
            piece.data.extend_from_slice(block.original);
            piece.data.extend_from_slice(block.stems);
            piece.tracks = block.tracks;
            piece.generation = self.generation;
            piece.position = position;
            piece.rate = self.song.rate;
            piece.semitones = self.song.semitones;
            piece.loop_range = self.song.loop_range;
            let _ = self.outbox.push(piece);
            AROUND.store(self.song.around(), Ordering::Relaxed);
            CORE.store(core(), Ordering::Relaxed);
            BUSY_US.fetch_add(
                (thread_time() - before).as_micros() as u64,
                Ordering::Relaxed,
            );
            AUDIO_US.fetch_add(self.block_us, Ordering::Relaxed);
        }
    }

    fn apply(&mut self, command: Cmd) {
        match command {
            Cmd::Start(generation, time) => {
                self.generation = generation;
                // Overtaken already by a newer start.
                if !self.newer_start() {
                    self.song.start(time);
                }
            }
            Cmd::Rate(rate) => self.song.rate = rate,
            Cmd::Semitones(semitones) => self.song.set_semitones(semitones),
            Cmd::Loop(range) => self.song.set_loop(range),
            Cmd::Stems(source) => self.song.set_stems(source),
        }
    }

    fn newer_start(&mut self) -> bool {
        let waiting = self.inbox.slots();
        self.inbox.read_chunk(waiting).is_ok_and(|chunk| {
            let (first, second) = chunk.as_slices();
            first
                .iter()
                .chain(second)
                .any(|c| matches!(c, Cmd::Start(..)))
        })
    }
}

/// Processor time this thread has used (waiting does not count).
fn thread_time() -> Duration {
    #[cfg(all(
        any(target_os = "android", target_os = "linux"),
        target_pointer_width = "64"
    ))]
    {
        #[repr(C)]
        struct Timespec {
            sec: i64,
            nsec: i64,
        }
        extern "C" {
            fn clock_gettime(clock: std::ffi::c_int, time: *mut Timespec) -> std::ffi::c_int;
        }
        const CLOCK_THREAD_CPUTIME_ID: std::ffi::c_int = 3;
        let mut time = Timespec { sec: 0, nsec: 0 };
        // SAFETY: fills the struct, which has the 64-bit systems' layout.
        unsafe { clock_gettime(CLOCK_THREAD_CPUTIME_ID, &mut time) };
        Duration::new(time.sec as u64, time.nsec as u32)
    }
    #[cfg(not(all(
        any(target_os = "android", target_os = "linux"),
        target_pointer_width = "64"
    )))]
    Duration::ZERO
}

/// The core this thread runs on, -1 where that is not asked.
fn core() -> i32 {
    #[cfg(target_os = "android")]
    {
        extern "C" {
            fn sched_getcpu() -> std::ffi::c_int;
        }
        // SAFETY: a plain system call.
        unsafe { sched_getcpu() }
    }
    #[cfg(not(target_os = "android"))]
    -1
}

/// Ahead of the interface's threads, behind the audio callback's; on Android also on the fast
/// cores like the USB driver.
fn prefer_audio() {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn pthread_set_qos_class_self_np(
                class: u32,
                relative: std::ffi::c_int,
            ) -> std::ffi::c_int;
        }
        const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
        // SAFETY: a plain system call for this thread; a refusal leaves its class as it was.
        unsafe { pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0) };
    }
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentThread() -> *mut std::ffi::c_void;
            fn SetThreadPriority(
                thread: *mut std::ffi::c_void,
                priority: std::ffi::c_int,
            ) -> std::ffi::c_int;
        }
        const THREAD_PRIORITY_HIGHEST: std::ffi::c_int = 2;
        // SAFETY: a plain system call for this thread; a refusal leaves its priority as it was.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) };
    }
    #[cfg(target_os = "android")]
    {
        extern "C" {
            fn setpriority(
                which: std::ffi::c_int,
                who: u32,
                prio: std::ffi::c_int,
            ) -> std::ffi::c_int;
            fn ua_hold_to_fast_cores() -> u64;
        }
        // PRIO_PROCESS, this thread, THREAD_PRIORITY_AUDIO.
        // SAFETY: a plain system call; a refusal leaves the priority as it was.
        unsafe {
            setpriority(0, 0, -16);
            ua_hold_to_fast_cores();
        }
    }
}
