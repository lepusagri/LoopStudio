//! The iOS audio session for the native engine: record and play at the same time, so an audio
//! interface on USB-C is used for both directions and its inputs become available. Without an
//! interface the built-in microphone records and the loudspeaker plays (not the earpiece).

use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionCategoryOptions, AVAudioSessionCategoryPlayAndRecord,
    AVAudioSessionModeDefault,
};
use std::sync::atomic::{AtomicBool, Ordering};

static ACTIVE: AtomicBool = AtomicBool::new(false);

/// Sets the category once and activates the session. The buffer size follows per stream (cpal
/// asks the session for the chosen size).
pub fn prepare() -> Result<(), String> {
    if ACTIVE.load(Ordering::Acquire) {
        return Ok(());
    }
    // SAFETY: the shared session is a process-wide singleton; the constants are provided by
    // AVFAudio, which is linked into every iOS app that uses audio.
    unsafe {
        let session = AVAudioSession::sharedInstance();
        let category = AVAudioSessionCategoryPlayAndRecord
            .ok_or_else(|| "AVAudioSessionCategoryPlayAndRecord missing".to_string())?;
        let mode = AVAudioSessionModeDefault
            .ok_or_else(|| "AVAudioSessionModeDefault missing".to_string())?;
        session
            .setCategory_mode_options_error(
                category,
                mode,
                AVAudioSessionCategoryOptions::DefaultToSpeaker
                    | AVAudioSessionCategoryOptions::AllowBluetoothA2DP,
            )
            .map_err(|e| session_error("category", &e))?;
        let _ = session.setPreferredSampleRate_error(48_000.0);
        session
            .setActive_error(true)
            .map_err(|e| session_error("activate", &e))?;
    }
    ACTIVE.store(true, Ordering::Release);
    Ok(())
}

fn session_error(step: &str, error: &dyn std::fmt::Debug) -> String {
    crate::trf!(
        "The iOS audio session could not be set up ({}): {:?}",
        "Die iOS-Audiositzung ließ sich nicht einrichten ({}): {:?}",
        step,
        error
    )
}
