//! The native audio engine: the same work as the browser engine (`src/audioEngine.ts`), on the
//! system's audio API or ASIO instead of Web Audio. See the concept "LoopStudio Native Audio und
//! ASIO". Not yet on Android: there the commands answer that the engine is unavailable, and the
//! app keeps the browser engine.

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod decode;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod devices;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod engine;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod feed;
pub mod fx;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod player;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod recorder;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod stretch;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod take_stretch;
pub mod takes;

/// For jam sessions (`crate::jam`).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use player::{Command as PlayerCommand, JamLink, JamStats};

#[cfg(any(target_os = "android", target_os = "ios"))]
#[path = "mobile_devices.rs"]
pub mod devices;
#[cfg(any(target_os = "android", target_os = "ios"))]
#[path = "mobile_engine.rs"]
pub mod engine;
