//! The audio path between LoopStudio and the jam program (`loopstudio-jam`): two rings in one
//! shared-memory file, one per direction, each with one writer and one reader. The audio
//! callback touches them with plain copies and two atomic loads and stores, never with a lock or
//! a system call, so it stays real-time safe. The file exists only while a session runs.
//!
//! Layout: a 64-byte file header, then per ring a 64-byte ring header and its samples
//! (interleaved `f32`, `capacity` frames). Positions are frame counts since the start and never
//! wrap in practice (u64).
#![allow(dead_code)]

use std::fs::OpenOptions;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

// Its own group: the app's rustfmt (edition 2021) and the plugin's (2024) sort it differently.
use std::sync::Arc;

const MAGIC: u32 = 0x4c53_4a4d; // "LSJM"
const VERSION: u32 = 1;
const FILE_HEADER: usize = 64;
const RING_HEADER: usize = 64;

/// Which ring: the app writes `ToNet` and reads `FromNet`; the jam program the other way round.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    ToNet,
    FromNet,
}

/// The mapped file. Rings keep it alive; the app holds one more reference so that the last
/// unmapping never happens on the audio thread.
pub struct Region {
    map: memmap2::MmapMut,
    pub rate: u32,
    pub channels: [u32; 2],
    pub capacity: u32,
}

// The rings coordinate through their atomics; the mapping itself is never moved or resized.
unsafe impl Send for Region {}
unsafe impl Sync for Region {}

fn ring_bytes(channels: u32, capacity: u32) -> usize {
    let data = channels as usize * capacity as usize * 4;
    RING_HEADER + data.div_ceil(64) * 64
}

impl Region {
    /// Creates the file at `path` for `rate` with `to_net` and `from_net` channels and room for
    /// `capacity` frames per ring.
    pub fn create(
        path: &Path,
        rate: u32,
        to_net: u32,
        from_net: u32,
        capacity: u32,
    ) -> std::io::Result<Arc<Region>> {
        let size = FILE_HEADER + ring_bytes(to_net, capacity) + ring_bytes(from_net, capacity);
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)?;
        file.set_len(size as u64)?;
        let mut map = unsafe { memmap2::MmapMut::map_mut(&file)? };
        map.fill(0);
        let words = [MAGIC, VERSION, rate, to_net, from_net, capacity];
        for (i, word) in words.iter().enumerate() {
            map[4 * i..4 * i + 4].copy_from_slice(&word.to_le_bytes());
        }
        map.flush()?;
        Ok(Arc::new(Region {
            map,
            rate,
            channels: [to_net, from_net],
            capacity,
        }))
    }

    /// Opens a file made by `create`.
    pub fn open(path: &Path) -> std::io::Result<Arc<Region>> {
        let file = OpenOptions::new().read(true).write(true).open(path)?;
        let map = unsafe { memmap2::MmapMut::map_mut(&file)? };
        let word = |i: usize| -> u32 {
            map.get(4 * i..4 * i + 4)
                .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .unwrap_or(0)
        };
        let invalid = |what: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, what);
        if word(0) != MAGIC || word(1) != VERSION {
            return Err(invalid("not a LoopStudio jam file"));
        }
        let (rate, to_net, from_net, capacity) = (word(2), word(3), word(4), word(5));
        if !(1..=8).contains(&to_net) || !(1..=8).contains(&from_net) || capacity == 0 {
            return Err(invalid("bad jam file header"));
        }
        let size = FILE_HEADER + ring_bytes(to_net, capacity) + ring_bytes(from_net, capacity);
        if map.len() < size {
            return Err(invalid("jam file too short"));
        }
        Ok(Arc::new(Region {
            map,
            rate,
            channels: [to_net, from_net],
            capacity,
        }))
    }

    /// The ring for `direction`.
    pub fn ring(self: &Arc<Self>, direction: Direction) -> Ring {
        let offset = match direction {
            Direction::ToNet => FILE_HEADER,
            Direction::FromNet => FILE_HEADER + ring_bytes(self.channels[0], self.capacity),
        };
        let channels = match direction {
            Direction::ToNet => self.channels[0],
            Direction::FromNet => self.channels[1],
        } as usize;
        Ring {
            region: self.clone(),
            offset,
            channels,
            capacity: self.capacity as usize,
        }
    }
}

/// One direction: `write` on one side, `read` on the other. Each side must be used from one
/// thread at a time.
pub struct Ring {
    region: Arc<Region>,
    offset: usize,
    pub channels: usize,
    capacity: usize,
}

impl Ring {
    fn base(&self) -> *mut u8 {
        // The mapping is shared memory: writes through this pointer are what the other process
        // reads. `as_ptr` of the map is stable for the region's life.
        unsafe { (self.region.map.as_ptr() as *mut u8).add(self.offset) }
    }
    fn written(&self) -> &AtomicU64 {
        unsafe { &*(self.base() as *const AtomicU64) }
    }
    fn read_pos(&self) -> &AtomicU64 {
        unsafe { &*(self.base().add(8) as *const AtomicU64) }
    }
    fn data(&self) -> *mut f32 {
        unsafe { self.base().add(RING_HEADER) as *mut f32 }
    }

    /// Frames waiting to be read.
    pub fn available(&self) -> usize {
        let written = self.written().load(Ordering::Acquire);
        let read = self.read_pos().load(Ordering::Acquire);
        written.saturating_sub(read).min(self.capacity as u64) as usize
    }

    /// Frames that can be written without overtaking the reader.
    pub fn free(&self) -> usize {
        self.capacity - self.available()
    }

    /// Writes whole frames of `samples` (interleaved, `channels` per frame) as far as there is
    /// room; returns the frames written. A full ring drops the rest: the reader fell behind.
    pub fn write(&self, samples: &[f32]) -> usize {
        let written = self.written().load(Ordering::Relaxed);
        let read = self.read_pos().load(Ordering::Acquire);
        let free = self.capacity - written.saturating_sub(read).min(self.capacity as u64) as usize;
        let frames = (samples.len() / self.channels).min(free);
        let start = (written % self.capacity as u64) as usize;
        let first = frames.min(self.capacity - start);
        let data = self.data();
        unsafe {
            std::ptr::copy_nonoverlapping(
                samples.as_ptr(),
                data.add(start * self.channels),
                first * self.channels,
            );
            std::ptr::copy_nonoverlapping(
                samples.as_ptr().add(first * self.channels),
                data,
                (frames - first) * self.channels,
            );
        }
        self.written()
            .store(written + frames as u64, Ordering::Release);
        frames
    }

    /// Reads up to `out.len() / channels` frames into `out`; returns the frames read.
    pub fn read(&self, out: &mut [f32]) -> usize {
        let read = self.read_pos().load(Ordering::Relaxed);
        let written = self.written().load(Ordering::Acquire);
        let available = written.saturating_sub(read) as usize;
        // The writer lapped the reader (it never should): start at the oldest frame kept.
        let read = if available > self.capacity {
            written - self.capacity as u64
        } else {
            read
        };
        let available = available.min(self.capacity);
        let frames = (out.len() / self.channels).min(available);
        let start = (read % self.capacity as u64) as usize;
        let first = frames.min(self.capacity - start);
        let data = self.data();
        unsafe {
            std::ptr::copy_nonoverlapping(
                data.add(start * self.channels),
                out.as_mut_ptr(),
                first * self.channels,
            );
            std::ptr::copy_nonoverlapping(
                data,
                out.as_mut_ptr().add(first * self.channels),
                (frames - first) * self.channels,
            );
        }
        self.read_pos()
            .store(read + frames as u64, Ordering::Release);
        frames
    }

    /// Drops all but the newest `keep` frames waiting (reader side).
    pub fn skip_to(&self, keep: usize) {
        let written = self.written().load(Ordering::Acquire);
        let read = self.read_pos().load(Ordering::Relaxed);
        if written.saturating_sub(read) > keep as u64 {
            self.read_pos()
                .store(written - keep as u64, Ordering::Release);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_sides_see_the_same_samples_across_the_wrap() {
        let dir = std::env::temp_dir().join(format!("jam-ring-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ring.shm");
        let app = Region::create(&path, 48000, 2, 1, 8).unwrap();
        let jam = Region::open(&path).unwrap();
        assert_eq!((jam.rate, jam.channels, jam.capacity), (48000, [2, 1], 8));

        let send = app.ring(Direction::ToNet);
        let take = jam.ring(Direction::ToNet);
        let mut out = [0f32; 16];
        for round in 0..5 {
            let frames: Vec<f32> = (0..12).map(|i| (round * 100 + i) as f32).collect();
            assert_eq!(send.write(&frames), 6);
            assert_eq!(take.available(), 6);
            assert_eq!(take.read(&mut out[..12]), 6);
            assert_eq!(&out[..12], &frames[..]);
        }
        // Full: the rest is dropped, nothing overwritten.
        assert_eq!(send.write(&[1.0; 20]), 8);
        assert_eq!(send.write(&[2.0; 4]), 0);
        take.skip_to(2);
        assert_eq!(take.read(&mut out), 2);
        assert_eq!(&out[..4], &[1.0; 4]);

        let back = jam.ring(Direction::FromNet);
        let hear = app.ring(Direction::FromNet);
        assert_eq!(back.write(&[0.5, 0.25, 0.125]), 3);
        assert_eq!(hear.read(&mut out[..2]), 2);
        assert_eq!(&out[..2], &[0.5, 0.25]);
        drop((app, jam, send, take, back, hear));
        let _ = std::fs::remove_dir_all(dir);
    }
}
