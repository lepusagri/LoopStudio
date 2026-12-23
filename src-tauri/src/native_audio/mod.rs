//! The native audio engine: the same work as the browser engine (`src/audioEngine.ts`), on the
//! system's audio API, ASIO, (on Android) AAudio or (on iOS) CoreAudio instead of Web Audio. See
//! the concept "LoopStudio Native Audio und ASIO".

mod ahead;
mod decode;
pub mod devices;
mod direct;
pub mod engine;
mod feed;
pub mod fx;
mod monitor;
mod pitch;
mod player;
mod recorder;
mod song;
mod stretch;
mod take_stretch;
pub mod takes;
mod tuner;

/// AAudio keeps both streams running after an xrun or a denied low-latency request.
fn stream_still_running(error: &cpal::Error) -> bool {
    cfg!(target_os = "android")
        && matches!(
            error.kind(),
            cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied
        )
}

/// For jam sessions (`crate::jam`; not on Android yet, where the plugin cannot be started).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use player::{Command as PlayerCommand, JamLink, JamStats};
#[cfg(target_os = "ios")]
mod ios_duplex;
#[cfg(target_os = "ios")]
mod ios_session;
