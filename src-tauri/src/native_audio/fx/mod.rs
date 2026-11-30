//! Effect chains for the native engine: what the guitar runs through when it is heard. See the
//! concept "LoopStudio – Audio-Eingang, Aufnahme & Effektkette".
//!
//! A chain is a plugin host from the start. Each link speaks the small interface in `plugin.rs`,
//! shaped after CLAP: activated at a rate, then fed blocks, with named parameters. The built-in
//! plugins (`builtin/`) implement it directly; external CLAP and VST3 plugins come later through
//! adapters, and the rest of the engine will not see the difference.
//!
//! Chains are built and activated outside the audio callback and handed to it ready, so the
//! callback never waits for memory or files.

pub mod builtin;
pub mod chain;
mod convolver;
pub mod plugin;
pub mod wav;

pub use chain::{Chain, ChainSpec, LinkSpec};

/// The built-in plugins with their parameters, for the interface.
#[tauri::command]
pub fn native_fx_builtins() -> Vec<builtin::BuiltinInfo> {
    builtin::list()
}
