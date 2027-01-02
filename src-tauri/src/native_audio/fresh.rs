//! What a stroke adds to strings that go on sounding. Where chords are broken and left to ring,
//! the sound as a whole has no one pitch and hardly gets louder with a new note. But partials of
//! ringing strings only fade: what rises in the spectrum belongs to the string just played.

use realfft::num_complex::Complex;
use realfft::{RealFftPlanner, RealToComplex};
use std::{collections::VecDeque, sync::Arc};

/// A spectrum is worked out as often (ms).
const STEP_MS: usize = 5;
/// The frame of every spectrum (ms): three semitones apart is enough to be told apart.
const FRAME_MS: usize = 64;
/// The steps a spectrum is compared over: a little more than a frame, and as many again before
/// that, since partials close to each other waver.
const BACK: usize = 14;
const MEMORY: usize = 6;
/// What counts as new: this share of the sound before.
const RISE: f32 = 0.075;
/// The quietest sound a rise is measured against, as a share of the loudest lately.
const QUIET: f32 = 0.3;
/// The loudest is forgotten by this factor each step: half in about two seconds.
const FORGET: f32 = 0.9983;
/// Quieter frames (RMS) are taken as silence.
const SILENCE: f32 = 0.001;
/// Nothing is looked for in a frame quieter than this: not even a weak pickup is.
const NOISE: f32 = 0.0004;
/// A rise shows by so much after the stroke (ms).
const LATE_MS: usize = 22;
/// No two strokes within this time (ms).
const REST_MS: usize = 70;
/// From so long after the stroke its frame begins (ms): the pick itself has no pitch.
const ATTACK_MS: usize = 4;
/// Notes looked for: the open low string tuned down to the highest fret.
const LOWEST: u8 = 36;
const HIGHEST: u8 = 89;
/// Strings struck together are told from a longer frame (ms), with its notes up to this one.
const CHORD_MS: usize = 96;
const CHORD_HIGHEST: u8 = 80;
const CHORD_HZ: f32 = 2200.0;
/// The mixture of notes that makes up a spectrum is approached in so many rounds.
const ROUNDS: usize = 60;
/// Each overtone is weaker than the one before by this factor.
const FADING: f32 = 0.8;
const OVERTONES: usize = 10;
const LOWEST_HZ: f32 = 70.0;
const HIGHEST_HZ: f32 = 3200.0;
/// So much of the sound has to be new, else it is only the wavering of ringing strings.
const NEW: f32 = 0.15;
/// A rise below this share of the loudest partial is noise.
const SHARE: f32 = 0.01;

/// What came new with a stroke.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fresh {
    /// Samples since the stroke.
    pub ago: usize,
    /// The note (MIDI, A = 440 Hz); now and then it is an octave off.
    pub midi: u8,
    /// How much of the sound before still sounds: 0 nothing, 1 all of it.
    pub held: f32,
}

/// What sounds after a stroke, by the names of the notes: C first, the strongest is 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mixture {
    /// Samples since the stroke.
    pub ago: usize,
    pub names: [f32; 12],
}

struct Spectrum {
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    padded: Vec<f32>,
    out: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
    /// The bins looked at.
    from: usize,
    to: usize,
}

impl Spectrum {
    fn new(rate: u32, size: usize, pad: usize, highest: f32) -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(size * pad);
        let turn = std::f32::consts::TAU / (size - 1) as f32;
        let step = rate as f32 / (size * pad) as f32;
        Self {
            window: (0..size)
                .map(|i| 0.5 - 0.5 * (turn * i as f32).cos())
                .collect(),
            padded: fft.make_input_vec(),
            out: fft.make_output_vec(),
            scratch: fft.make_scratch_vec(),
            fft,
            from: (LOWEST_HZ / step) as usize,
            to: (highest / step) as usize,
        }
    }

    fn of(&mut self, samples: &[f32]) -> Vec<f32> {
        for ((to, x), w) in self.padded.iter_mut().zip(samples).zip(&self.window) {
            *to = x * w;
        }
        self.padded[self.window.len()..].fill(0.0);
        let done =
            self.fft
                .process_with_scratch(&mut self.padded, &mut self.out, &mut self.scratch);
        self.out[self.from..self.to]
            .iter()
            .map(|x| if done.is_ok() { x.norm() } else { 0.0 })
            .collect()
    }

    /// The spectrum a string of this pitch has, more or less, of length 1.
    fn note(&mut self, midi: u8, rate: u32) -> Vec<f32> {
        let hz = 440.0 * ((f32::from(midi) - 69.0) / 12.0).exp2();
        let highest = self.to as f32 * rate as f32 / (self.padded.len() as f32);
        let mut sum = vec![0.0f32; self.to - self.from];
        for k in (1..=OVERTONES).take_while(|k| hz * (*k as f32) < highest) {
            let turn = std::f32::consts::TAU * hz * k as f32 / rate as f32;
            let tone: Vec<f32> = (0..self.window.len())
                .map(|i| (turn * i as f32).sin())
                .collect();
            let share = FADING.powi(k as i32 - 1);
            for (all, x) in sum.iter_mut().zip(self.of(&tone)) {
                *all += x * share;
            }
        }
        unit(sum)
    }
}

pub struct Listener {
    /// Samples per millisecond.
    ms: usize,
    size: usize,
    coarse: Spectrum,
    fine: Spectrum,
    /// The spectrum of each note, of length 1.
    notes: Vec<Vec<f32>>,
    wide: Spectrum,
    chord_notes: Vec<Vec<f32>>,
    /// How alike each two of them are.
    alike: Vec<Vec<f32>>,
    history: Vec<f32>,
    in_step: usize,
    /// The last spectra, oldest first.
    before: VecDeque<Vec<f32>>,
    loudest: f32,
    /// The rise is over, the next one counts again.
    ready: bool,
    /// Samples since the last stroke, and whether its note is still to be found.
    stroke: usize,
    open: bool,
    open_chord: bool,
    mixture: Option<Mixture>,
}

impl Listener {
    pub fn new(rate: u32) -> Self {
        let ms = rate as usize / 1000;
        let size = ms * FRAME_MS;
        let mut fine = Spectrum::new(rate, size, 4, HIGHEST_HZ);
        let notes = (LOWEST..=HIGHEST)
            .map(|midi| fine.note(midi, rate))
            .collect();
        let mut wide = Spectrum::new(rate, ms * CHORD_MS, 2, CHORD_HZ);
        let chord_notes: Vec<_> = (LOWEST..=CHORD_HIGHEST)
            .map(|midi| wide.note(midi, rate))
            .collect();
        let alike = chord_notes
            .iter()
            .map(|a| chord_notes.iter().map(|b| product(a, b)).collect())
            .collect();
        Self {
            ms,
            size,
            coarse: Spectrum::new(rate, size, 1, 4000.0),
            fine,
            notes,
            wide,
            chord_notes,
            alike,
            history: vec![0.0; 3 * size],
            in_step: 0,
            before: VecDeque::new(),
            loudest: 0.0,
            ready: true,
            stroke: usize::MAX / 2,
            open: false,
            open_chord: false,
            mixture: None,
        }
    }

    /// What sounds after the last stroke, once it can be told.
    pub fn mixture(&mut self) -> Option<Mixture> {
        self.mixture.take()
    }

    /// A stroke found in another way, so many samples ago.
    pub fn struck(&mut self, ago: usize) {
        // The level tells the moment better than the spectrum.
        if self.open || self.stroke > ago + REST_MS * self.ms {
            self.stroke = ago;
            self.open = true;
            self.open_chord = true;
        }
    }

    pub fn push(&mut self, mut samples: &[f32]) -> Option<Fresh> {
        let mut found = None;
        while !samples.is_empty() {
            let (part, rest) =
                samples.split_at(samples.len().min(STEP_MS * self.ms - self.in_step));
            samples = rest;
            let kept = self.history.len();
            self.history.copy_within(part.len().., 0);
            self.history[kept - part.len()..].copy_from_slice(part);
            self.stroke = self.stroke.saturating_add(part.len());
            self.in_step += part.len();
            if self.in_step == STEP_MS * self.ms {
                self.in_step = 0;
                self.step();
                if self.open && self.stroke >= (ATTACK_MS + FRAME_MS) * self.ms {
                    self.open = false;
                    found = self.fresh().or(found);
                }
                if self.open_chord && self.stroke >= (ATTACK_MS + CHORD_MS) * self.ms {
                    self.open_chord = false;
                    self.mixture = self.mix();
                }
            }
        }
        found
    }

    /// Looks whether something new has begun.
    fn step(&mut self) {
        let newest = &self.history[self.history.len() - self.size..];
        let energy = newest.iter().map(|x| x * x).sum::<f32>() / self.size as f32;
        let mut now = self.coarse.of(newest);
        for x in &mut now {
            *x = x.sqrt();
        }
        let all: f32 = now.iter().sum();
        self.loudest = (self.loudest * FORGET).max(all);
        if self.before.len() == BACK + MEMORY {
            let (mut rise, mut base) = (0.0, 0.0);
            for (i, x) in now.iter().enumerate() {
                let most = self
                    .before
                    .iter()
                    .take(MEMORY + 1)
                    .fold(0.0f32, |most, old| most.max(old[i]));
                rise += (x - most).max(0.0);
                base += most;
            }
            let share = rise / (base + QUIET * self.loudest).max(1e-9);
            if share < RISE * 0.7 {
                self.ready = true;
            } else if share > RISE && self.ready && energy.sqrt() > SILENCE {
                self.ready = false;
                self.struck(LATE_MS * self.ms);
            }
            self.before.pop_front();
        }
        self.before.push_back(now);
    }

    /// Which notes together make up the sound since the stroke.
    fn mix(&mut self) -> Option<Mixture> {
        let end = self.history.len() + (ATTACK_MS + CHORD_MS) * self.ms - self.stroke;
        let frame = self.history.get(end - CHORD_MS * self.ms..end)?.to_vec();
        let energy = frame.iter().map(|x| x * x).sum::<f32>() / frame.len() as f32;
        if energy.sqrt() < NOISE {
            return None;
        }
        let sound = unit(self.wide.of(&frame));
        let wanted: Vec<f32> = self
            .chord_notes
            .iter()
            .map(|note| product(note, &sound))
            .collect();
        let mut shares = vec![0.1f32; wanted.len()];
        for _ in 0..ROUNDS {
            let now: Vec<f32> = self.alike.iter().map(|row| product(row, &shares)).collect();
            for ((share, want), now) in shares.iter_mut().zip(&wanted).zip(now) {
                *share *= want / (now + 0.02);
            }
        }
        let mut names = [0.0f32; 12];
        for (midi, share) in (LOWEST..).zip(shares) {
            names[usize::from(midi % 12)] += share;
        }
        let most = names.iter().copied().fold(1e-9, f32::max);
        Some(Mixture {
            ago: self.stroke,
            names: names.map(|x| x / most),
        })
    }

    /// The note whose partials have risen since before the stroke.
    fn fresh(&mut self) -> Option<Fresh> {
        let at = self.history.len().checked_sub(self.stroke)?;
        let frame = |end: usize| {
            end.checked_sub(self.size)
                .and_then(|from| self.history.get(from..end))
                .map(<[f32]>::to_vec)
        };
        let newest = frame(at + (ATTACK_MS + FRAME_MS) * self.ms)?;
        let energy = newest.iter().map(|x| x * x).sum::<f32>() / self.size as f32;
        if energy.sqrt() < NOISE {
            return None;
        }
        let after = self.fine.of(&newest);
        let [late, early] = [5, 20].map(|ms| frame(at - ms * self.ms));
        let (late, early) = (self.fine.of(&late?), self.fine.of(&early?));
        let most = after.iter().copied().fold(0.0, f32::max);
        let (mut held, mut base) = (0.0, 0.0);
        let risen: Vec<f32> = after
            .iter()
            .zip(late.iter().zip(&early))
            .map(|(x, (a, b))| {
                let old = a.max(*b);
                held += x.min(old);
                base += old;
                if x - old > SHARE * most {
                    x - old
                } else {
                    0.0
                }
            })
            .collect();
        if risen.iter().sum::<f32>() < NEW * after.iter().sum::<f32>() {
            return None;
        }
        let risen = unit(risen);
        let (midi, _) = (LOWEST..=HIGHEST)
            .zip(&self.notes)
            .map(|(midi, note)| (midi, product(note, &risen)))
            .filter(|(_, score): &(u8, f32)| *score > 0.0)
            .max_by(|a, b| a.1.total_cmp(&b.1))?;
        Some(Fresh {
            ago: self.stroke,
            midi,
            held: held / base.max(1e-9),
        })
    }
}

fn product(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// The square roots, so that weak partials count too, scaled to length 1.
fn unit(mut spectrum: Vec<f32>) -> Vec<f32> {
    let length = spectrum.iter().sum::<f32>().sqrt().max(1e-9);
    for x in &mut spectrum {
        *x = x.sqrt() / length;
    }
    spectrum
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A string struck `from` seconds after the start, with its overtones, fading.
    fn ring(sound: &mut [f32], rate: u32, midi: u8, from: f32, level: f32) {
        let hz = 440.0 * ((f32::from(midi) - 69.0) / 12.0).exp2();
        for (i, x) in sound.iter_mut().enumerate() {
            let t = i as f32 / rate as f32 - from;
            if t < 0.0 {
                continue;
            }
            for k in 1..=6 {
                let k = k as f32;
                let turn = std::f32::consts::TAU * hz * k * t;
                *x += level * turn.sin() * (-t * (0.8 + 0.3 * k)).exp() * 0.75f32.powf(k);
            }
        }
    }
    /// The strokes heard: when (ms), which note, and how much went on before.
    fn heard(sound: &[f32], rate: u32) -> (Vec<(f32, u8, f32)>, Vec<[f32; 12]>) {
        let mut listener = Listener::new(rate);
        let (mut notes, mut mixtures) = (Vec::new(), Vec::new());
        for (i, part) in sound.chunks(200).enumerate() {
            let now = ((i + 1) * 200) as f32;
            if let Some(new) = listener.push(part) {
                let at = (now - new.ago as f32) * 1000.0 / rate as f32;
                notes.push((at, new.midi, new.held));
            }
            mixtures.extend(listener.mixture().map(|mixture| mixture.names));
        }
        (notes, mixtures)
    }

    #[test]
    fn hears_each_note_of_a_broken_chord_that_rings() {
        for rate in [44_100, 48_000] {
            let mut sound = vec![0.0; rate as usize * 2];
            let chord = [48, 52, 55, 60, 64];
            for (i, midi) in chord.into_iter().enumerate() {
                ring(&mut sound, rate, midi, 0.2 + 0.3 * i as f32, 0.05);
            }
            let (notes, _) = heard(&sound, rate);
            let midis: Vec<u8> = notes.iter().map(|note| note.1).collect();
            assert_eq!(midis, chord, "{notes:?}");
            for (i, (at, _, held)) in notes.iter().enumerate() {
                assert!((at - 200.0 - 300.0 * i as f32).abs() < 35.0, "{notes:?}");
                assert!(i == 0 || *held > 0.5, "{notes:?}");
            }
        }
    }

    #[test]
    fn a_ringing_string_alone_brings_nothing_new() {
        let mut sound = vec![0.0; 96_000];
        ring(&mut sound, 48_000, 57, 0.2, 0.1);
        ring(&mut sound, 48_000, 64, 0.2, 0.1);
        assert_eq!(heard(&sound, 48_000).0.len(), 1);
    }

    #[test]
    fn tells_which_notes_a_chord_has() {
        let mut sound = vec![0.0; 48_000];
        for midi in [40, 47, 52] {
            ring(&mut sound, 48_000, midi, 0.2, 0.05);
        }
        let (_, mixtures) = heard(&sound, 48_000);
        let [names] = mixtures[..] else {
            panic!("{mixtures:?}")
        };
        // E and B, and nothing else as strong.
        assert!(names[4] > 0.3 && names[11] > 0.3, "{names:?}");
        for (i, share) in names.iter().enumerate() {
            assert!(i == 4 || i == 11 || *share < 0.5, "{names:?}");
        }
    }
}
