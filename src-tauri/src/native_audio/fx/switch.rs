//! Changing an input's chain while it sounds. The new chain fades in while the old one fades
//! out, so a preset change neither clicks nor drops out, and the old chain is handed back instead
//! of being dropped: freeing an amp model has no place in the audio callback.
//!
//! The other half lives outside the callback: chains are built (or taken ready from
//! [`prepared`]) before they are handed over, and what comes back is freed there too.

use super::chain::{Chain, ChainSpec, ChainState};
use std::sync::Mutex;

/// How long a switch fades, in seconds.
pub const FADE_SECONDS: f64 = 0.025;

/// What a switch does to one slot.
pub enum Switch {
    /// The slot keeps its chain (and its tails and envelopes).
    Keep,
    /// The slot fades to this chain (none: dry).
    To(Option<Chain>),
    /// The slot's chain keeps running with these switches and values (a scene of the same
    /// chain): nothing is loaded, links switched on or off fade.
    Adjust(ChainState),
}

struct Fade {
    /// What fades out (none: the dry signal).
    from: Option<Chain>,
    done: usize,
    len: usize,
}

/// One input's chain as the callback runs it.
#[derive(Default)]
pub struct FxSlot {
    chain: Option<Chain>,
    fade: Option<Fade>,
}

impl From<Option<Chain>> for FxSlot {
    fn from(chain: Option<Chain>) -> Self {
        if let Some(chain) = &chain {
            chain.placed();
        }
        Self { chain, fade: None }
    }
}

/// Slots for `chains`, in their order. Allocates: call it outside the callback.
pub fn slots(chains: Vec<Option<Chain>>) -> Vec<FxSlot> {
    chains.into_iter().map(FxSlot::from).collect()
}

/// Moves every chain in `slots` to `trash`.
pub fn clear(slots: &mut [FxSlot], trash: &mut Vec<Chain>) {
    for slot in slots {
        slot.clear(trash);
    }
}

/// The smooth half of a cosine: 0 at 0, 1 at 1, flat at both ends.
fn curve(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    0.5 - 0.5 * (x * std::f32::consts::PI).cos()
}

/// Runs `chain` on the mono signal in `left`, or copies it to `right` without one.
fn run(chain: Option<&mut Chain>, left: &mut [f32], right: &mut [f32]) {
    match chain {
        Some(chain) => chain.process(left, right),
        None => right.copy_from_slice(left),
    }
}

impl FxSlot {
    /// Whether the slot only copies its input (no chain, no fade).
    pub fn is_dry(&self) -> bool {
        self.chain.is_none() && self.fade.is_none()
    }

    /// Forgets tails and envelopes; a running fade ends at once.
    pub fn reset(&mut self, trash: &mut Vec<Chain>) {
        if let Some(fade) = self.fade.take() {
            trash.extend(fade.from);
        }
        if let Some(chain) = &mut self.chain {
            chain.reset();
        }
    }

    /// Sets switches and values of the chain heard now (see [`Chain::adjust`]).
    pub fn adjust(&mut self, state: &ChainState) {
        if let Some(chain) = &mut self.chain {
            chain.adjust(state, true);
        }
    }

    /// Moves the chains out to `trash`; the slot is dry afterwards.
    pub fn clear(&mut self, trash: &mut Vec<Chain>) {
        if let Some(fade) = self.fade.take() {
            trash.extend(fade.from);
        }
        trash.extend(self.chain.take());
    }

    /// Fades from the chain heard now to `chain` over `len` frames. A switch during a fade
    /// starts from the chain fading in; the one fading out goes at once.
    pub fn switch(&mut self, chain: Option<Chain>, len: usize, trash: &mut Vec<Chain>) {
        if let Some(fade) = self.fade.take() {
            trash.extend(fade.from);
        }
        if let Some(chain) = &chain {
            chain.placed();
        }
        let from = std::mem::replace(&mut self.chain, chain);
        if from.is_none() && self.chain.is_none() {
            return;
        }
        self.fade = Some(Fade {
            from,
            done: 0,
            len: len.max(1),
        });
    }

    /// Tells the chains whether both sides are heard mixed into one.
    pub fn set_mono(&mut self, mono: bool) {
        let fading = self.fade.as_mut().and_then(|fade| fade.from.as_mut());
        for chain in self.chain.iter_mut().chain(fading) {
            chain.set_mono(mono);
        }
    }

    /// Runs the mono signal in `left` through the slot; `right` gets the second channel. During a
    /// fade the old chain runs on `old_left` and `old_right` (at least as long as `left`); when
    /// the fade ends, the old chain goes to `trash`.
    pub fn process(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        old_left: &mut [f32],
        old_right: &mut [f32],
        trash: &mut Vec<Chain>,
    ) {
        let Some(fade) = &mut self.fade else {
            run(self.chain.as_mut(), left, right);
            return;
        };
        let frames = left.len();
        let (old_left, old_right) = (&mut old_left[..frames], &mut old_right[..frames]);
        old_left.copy_from_slice(left);
        run(fade.from.as_mut(), old_left, old_right);
        run(self.chain.as_mut(), left, right);
        let len = fade.len as f32;
        for i in 0..frames {
            let gain = curve((fade.done + i + 1) as f32 / len);
            left[i] = left[i] * gain + old_left[i] * (1.0 - gain);
            right[i] = right[i] * gain + old_right[i] * (1.0 - gain);
        }
        fade.done += frames;
        if fade.done >= fade.len {
            if let Some(fade) = self.fade.take() {
                trash.extend(fade.from);
            }
        }
    }
}

/// Chains built ahead for what may be switched to soon (the presets of the song's loops), each
/// for one sample rate. A switch takes a ready chain instead of loading its files.
pub mod prepared {
    use super::*;

    /// Most chains kept ready.
    pub const MAX: usize = 8;

    struct Ready {
        spec: ChainSpec,
        rate: u32,
        chain: Chain,
    }

    static READY: Mutex<Vec<Ready>> = Mutex::new(Vec::new());
    /// What to keep ready, as last asked for.
    static WANTED: Mutex<Vec<ChainSpec>> = Mutex::new(Vec::new());
    /// One refill at a time, so that nothing is built twice.
    static REFILLING: Mutex<()> = Mutex::new(());

    /// A chain for `spec` at `rate`: a ready one if there is one (the same, or one of the same
    /// structure set to its switches and values, e.g. another scene), else built now.
    pub fn obtain(spec: &ChainSpec, rate: u32) -> Result<Chain, String> {
        let ready = READY.lock().ok().and_then(|mut ready| {
            let i = ready
                .iter()
                .position(|r| r.rate == rate && r.spec == *spec)
                .or_else(|| {
                    ready
                        .iter()
                        .position(|r| r.rate == rate && r.spec.same_structure(spec))
                })?;
            Some(ready.swap_remove(i))
        });
        match ready {
            Some(Ready {
                spec: was, chain, ..
            }) if was == *spec => Ok(chain),
            Some(Ready { mut chain, .. }) => {
                chain.adjust(&spec.state()?, false);
                Ok(chain)
            }
            None => Chain::build(spec, rate),
        }
    }

    /// Keeps chains for `specs` (the first [`MAX`] different ones) ready from now on.
    pub fn want(specs: Vec<ChainSpec>) {
        let mut wanted: Vec<ChainSpec> = Vec::new();
        for spec in specs {
            if wanted.len() < MAX && !wanted.contains(&spec) {
                wanted.push(spec);
            }
        }
        if let Ok(mut slot) = WANTED.lock() {
            *slot = wanted;
        }
    }

    /// Builds what is wanted and not ready at `rate`, and lets go of the rest. Slow (loads
    /// files): run it on a thread of its own. Returns the first error.
    pub fn refill(rate: u32) -> Result<(), String> {
        let _one = REFILLING.lock();
        let wanted = WANTED.lock().map(|w| w.clone()).unwrap_or_default();
        // Freed here, not under the lock.
        let unwanted: Vec<Ready> = match READY.lock() {
            Ok(mut ready) => {
                let (keep, gone): (Vec<Ready>, Vec<Ready>) = ready
                    .drain(..)
                    .partition(|r| r.rate == rate && wanted.contains(&r.spec));
                *ready = keep;
                gone
            }
            Err(_) => Vec::new(),
        };
        drop(unwanted);
        let mut first_error = None;
        for spec in wanted {
            let have = READY
                .lock()
                .map(|ready| ready.iter().any(|r| r.rate == rate && r.spec == spec))
                .unwrap_or(true);
            if have {
                continue;
            }
            match Chain::build(&spec, rate) {
                Ok(chain) => {
                    if let Ok(mut ready) = READY.lock() {
                        ready.push(Ready { spec, rate, chain });
                    }
                }
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    /// Lets go of every ready chain (e.g. when the engine closes).
    pub fn forget() {
        let all = READY.lock().map(|mut r| std::mem::take(&mut *r));
        drop(all);
    }

    #[cfg(test)]
    pub fn count() -> usize {
        READY.lock().map(|r| r.len()).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_audio::fx::chain::LinkSpec;

    fn gain(db: f64) -> Option<Chain> {
        let spec = ChainSpec {
            links: Vec::new(),
            level_db: db,
        };
        Some(Chain::build(&spec, 48_000).unwrap())
    }

    fn block(slot: &mut FxSlot, value: f32, frames: usize, trash: &mut Vec<Chain>) -> Vec<f32> {
        let mut left = vec![value; frames];
        let mut right = vec![0.0; frames];
        let (mut old_left, mut old_right) = (vec![0.0; frames], vec![0.0; frames]);
        slot.process(&mut left, &mut right, &mut old_left, &mut old_right, trash);
        assert_eq!(left, right, "a mono chain sounds the same on both sides");
        left
    }

    #[test]
    fn a_switch_fades_smoothly_and_hands_the_old_chain_back() {
        // Old chain: −6 dB (about 0.5), new one: 0 dB (1.0); the input is a constant 1.0.
        let mut slot = FxSlot::from(gain(-6.0206));
        let mut trash = Vec::new();
        assert!((block(&mut slot, 1.0, 64, &mut trash)[0] - 0.5).abs() < 1e-3);
        slot.switch(gain(0.0), 100, &mut trash);
        let first = block(&mut slot, 1.0, 64, &mut trash);
        let second = block(&mut slot, 1.0, 64, &mut trash);
        let all: Vec<f32> = first.iter().chain(&second).copied().collect();
        // From 0.5 to 1.0 without a jump: rising, in small steps.
        assert!(all
            .windows(2)
            .all(|w| w[1] >= w[0] - 1e-6 && w[1] - w[0] < 0.02));
        assert!(all[0] < 0.51 && (all[99] - 1.0).abs() < 1e-4 && (all[127] - 1.0).abs() < 1e-6);
        assert_eq!(trash.len(), 1, "the old chain is handed back, not dropped");
        assert!(block(&mut slot, 1.0, 64, &mut trash)
            .iter()
            .all(|v| (v - 1.0).abs() < 1e-6));
    }

    #[test]
    fn switching_to_dry_and_back_fades_too() {
        let mut slot = FxSlot::from(gain(-6.0206));
        let mut trash = Vec::new();
        slot.switch(None, 32, &mut trash);
        let out = block(&mut slot, 1.0, 64, &mut trash);
        assert!(out[0] < 0.55 && (out[63] - 1.0).abs() < 1e-6);
        assert!(slot.is_dry() && trash.len() == 1);
        slot.switch(gain(-6.0206), 32, &mut trash);
        assert!(!slot.is_dry());
        let out = block(&mut slot, 1.0, 64, &mut trash);
        assert!(out[0] > 0.95 && (out[63] - 0.5).abs() < 1e-3);
        // Dry to dry is no switch at all.
        let mut dry = FxSlot::default();
        dry.switch(None, 32, &mut trash);
        assert!(dry.is_dry());
    }

    #[test]
    fn a_switch_during_a_fade_starts_from_the_chain_fading_in() {
        let mut slot = FxSlot::from(gain(-12.0));
        let mut trash = Vec::new();
        slot.switch(gain(-6.0), 1000, &mut trash);
        block(&mut slot, 1.0, 16, &mut trash);
        slot.switch(gain(0.0), 1000, &mut trash);
        assert_eq!(trash.len(), 1, "the chain fading out went at once");
        slot.clear(&mut trash);
        assert_eq!(trash.len(), 3);
        assert!(slot.is_dry());
    }

    #[test]
    fn prepared_chains_are_taken_once_and_refilled() {
        let spec = ChainSpec {
            links: vec![LinkSpec {
                kind: "eq".into(),
                ..Default::default()
            }],
            level_db: -1.5,
        };
        prepared::want(vec![spec.clone(), spec.clone()]);
        prepared::refill(44_100).unwrap();
        assert_eq!(prepared::count(), 1, "the same chain is kept ready once");
        prepared::obtain(&spec, 44_100).unwrap();
        assert_eq!(prepared::count(), 0);
        // Another scene of the same chain takes the ready one too.
        prepared::refill(44_100).unwrap();
        let mut scene = spec.clone();
        scene.links[0].bypass = true;
        prepared::obtain(&scene, 44_100).unwrap();
        assert_eq!(prepared::count(), 0);
        // Built anyway when nothing is ready, and at another rate.
        prepared::obtain(&spec, 48_000).unwrap();
        prepared::refill(44_100).unwrap();
        assert_eq!(prepared::count(), 1);
        prepared::want(Vec::new());
        prepared::refill(44_100).unwrap();
        assert_eq!(prepared::count(), 0);
        prepared::forget();
    }
}
