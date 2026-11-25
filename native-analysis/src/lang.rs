//! Language of user-facing messages. The app passes LOOPSTUDIO_LANGUAGE ("en" or "de");
//! English is the default.
use std::sync::OnceLock;

pub fn german() -> bool {
    static GERMAN: OnceLock<bool> = OnceLock::new();
    *GERMAN.get_or_init(|| std::env::var("LOOPSTUDIO_LANGUAGE").is_ok_and(|v| v == "de"))
}

/// English or German text, depending on LOOPSTUDIO_LANGUAGE.
#[macro_export]
macro_rules! tr {
    ($en:literal, $de:literal) => {
        if $crate::lang::german() { $de } else { $en }
    };
}

/// Like `format!`, with an English and a German format string.
#[macro_export]
macro_rules! trf {
    ($en:literal, $de:literal $(, $arg:expr)* $(,)?) => {
        if $crate::lang::german() {
            format!($de $(, $arg)*)
        } else {
            format!($en $(, $arg)*)
        }
    };
}
