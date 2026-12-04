//! Interleaved live input handed from the capture callback to the playback callback.

pub struct MonitorFeed {
    consumer: rtrb::Consumer<f32>,
    pub channels: usize,
    primed: bool,
    measured_frames: usize,
    min_spare: usize,
}

impl MonitorFeed {
    pub fn new(consumer: rtrb::Consumer<f32>, channels: usize) -> Self {
        assert!(channels > 0);
        Self {
            consumer,
            channels,
            primed: false,
            measured_frames: 0,
            min_spare: usize::MAX,
        }
    }

    pub fn read(&mut self, input: &mut [f32]) -> bool {
        let frames = input.len() / self.channels;
        let mut available = self.consumer.slots() / self.channels;
        if !self.primed && available < frames {
            return false;
        }

        // A USB capture burst can span many output callbacks. Only trim audio that
        // stayed queued throughout one ring's worth of playback (independent device clocks).
        self.min_spare = self.min_spare.min(available.saturating_sub(frames));
        self.measured_frames += frames;
        if self.measured_frames >= self.consumer.buffer().capacity() / self.channels {
            if self.min_spare > 2 * frames {
                let discard = self.min_spare - frames;
                if let Ok(chunk) = self.consumer.read_chunk(discard * self.channels) {
                    chunk.commit_all();
                    available -= discard;
                }
            }
            self.measured_frames = 0;
            self.min_spare = usize::MAX;
        }

        self.primed = available >= frames;
        let count = available.min(frames) * self.channels;
        let Ok(chunk) = self.consumer.read_chunk(count) else {
            return false;
        };
        let (first, second) = chunk.as_slices();
        input[..first.len()].copy_from_slice(first);
        input[first.len()..count].copy_from_slice(second);
        chunk.commit_all();
        input[count..].fill(0.0);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usb_bursts_play_in_order_at_128_frames() {
        let (mut producer, consumer) = rtrb::RingBuffer::new(8192);
        let mut feed = MonitorFeed::new(consumer, 2);
        let mut out = [0.0; 256];
        assert!(!feed.read(&mut out));
        let mut index = 0;
        for frames in [2048, 1024, 128, 512, 2048, 1024, 2048] {
            for sample in index..index + frames * 2 {
                producer.push(sample as f32).unwrap();
            }
            for _ in 0..frames / 128 {
                assert!(feed.read(&mut out));
                for sample in out {
                    assert_eq!(sample, index as f32);
                    index += 1;
                }
            }
        }
    }

    #[test]
    fn sustained_backlog_is_trimmed() {
        let (mut producer, consumer) = rtrb::RingBuffer::new(4096);
        let mut feed = MonitorFeed::new(consumer, 1);
        let mut out = [0.0; 128];
        for i in 0..768 {
            producer.push(i as f32).unwrap();
        }
        for block in 0..32 {
            for i in 0..128 {
                producer.push((768 + block * 128 + i) as f32).unwrap();
            }
            assert!(feed.read(&mut out));
        }
        assert_eq!(feed.consumer.slots(), 128);
        assert_eq!(out[127], (768 + 4096 - 128 - 1) as f32);
    }
}
