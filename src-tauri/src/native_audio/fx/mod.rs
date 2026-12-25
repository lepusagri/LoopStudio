//! Effect chains for the native engine: what the guitar runs through when it is heard. See the
//! concept "LoopStudio – Audio-Eingang, Aufnahme & Effektkette".
//!
//! A chain is a plugin host from the start. Each link speaks the small interface in `plugin.rs`,
//! shaped after CLAP: activated at a rate, then fed blocks, with named parameters. The built-in
//! plugins (`builtin/`) implement it directly; VST3 plugins installed on the PC come in through
//! the adapter in `external/`, and the rest of the engine does not see the difference.
//!
//! Chains are built and activated outside the audio callback and handed to it ready, so the
//! callback never waits for memory or files.

pub mod builtin;
pub mod chain;
pub mod commands;
mod convolver;
pub mod external;
mod facts;
pub mod plugin;
pub mod store;
pub mod switch;
pub mod tone;
pub mod wav;

pub use chain::{Chain, ChainSpec};
pub use switch::{FxSlot, Switch};
