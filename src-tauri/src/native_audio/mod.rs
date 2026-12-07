//! The native audio engine: the same work as the browser engine (`src/audioEngine.ts`), on the
//! system's audio API, ASIO or (on Android) AAudio instead of Web Audio. See the concept
//! "LoopStudio Native Audio und ASIO". Not on iOS: there the commands answer that the engine is
//! unavailable, and the app keeps the browser engine.

// Android: the engine on Oboe; `engine.rs` and `recorder.rs` use it as `android_duplex`.
#[cfg(target_os = "android")]
#[path = "android_oboe.rs"]
mod android_duplex;
#[cfg(not(target_os = "ios"))]
mod decode;
#[cfg(not(target_os = "ios"))]
pub mod devices;
#[cfg(not(target_os = "ios"))]
pub mod engine;
#[cfg(not(target_os = "ios"))]
mod feed;
pub mod fx;
#[cfg(not(target_os = "ios"))]
mod player;
#[cfg(not(target_os = "ios"))]
mod recorder;
#[cfg(not(target_os = "ios"))]
mod stretch;
#[cfg(not(target_os = "ios"))]
mod take_stretch;
pub mod takes;

/// For jam sessions (`crate::jam`; not on Android yet, where the plugin cannot be started).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use player::{Command as PlayerCommand, JamLink, JamStats};

#[cfg(target_os = "ios")]
#[path = "mobile_devices.rs"]
pub mod devices;
#[cfg(target_os = "ios")]
#[path = "mobile_engine.rs"]
pub mod engine;
