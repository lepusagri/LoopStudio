//! The native audio engine: the same work as the browser engine (`src/audioEngine.ts`), on the
//! system's audio API, ASIO, (on Android) AAudio or (on iOS) CoreAudio instead of Web Audio. See
//! the concept "LoopStudio Native Audio und ASIO".

mod ahead;
mod decode;
pub mod devices;
mod direct;
pub mod engine;
mod feed;
mod fresh;
pub mod fx;
mod monitor;
mod partials;
mod pitch;
mod player;
mod recorder;
mod song;
mod stretch;
mod take_stretch;
pub mod takes;
mod tuner;

/// A late callback (xrun) or a refused real-time priority is a report, not the stream's end: the
/// stream goes on, on every system. CoreAudio reports an xrun each time a callback takes too long.
fn stream_still_running(error: &cpal::Error) -> bool {
    matches!(
        error.kind(),
        cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied
    )
}

#[cfg(test)]
mod tests {
    use super::stream_still_running;
    use cpal::{Error, ErrorKind};

    #[test]
    fn a_late_callback_does_not_end_the_stream_but_a_lost_device_does() {
        assert!(stream_still_running(&Error::new(ErrorKind::Xrun)));
        assert!(stream_still_running(&Error::new(ErrorKind::RealtimeDenied)));
        assert!(!stream_still_running(&Error::new(
            ErrorKind::DeviceNotAvailable
        )));
        assert!(!stream_still_running(&Error::new(
            ErrorKind::StreamInvalidated
        )));
    }
}

/// For jam sessions (`crate::jam`; not on Android yet, where the plugin cannot be started).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use player::{Command as PlayerCommand, JamLink, JamStats};
#[cfg(target_os = "ios")]
mod ios_duplex;
#[cfg(target_os = "ios")]
mod ios_session;
