//! Language of messages sent to the user interface. The frontend sets it at startup and on
//! every change; English is the default.
use std::sync::atomic::{AtomicBool, Ordering};

static GERMAN: AtomicBool = AtomicBool::new(false);

pub fn german() -> bool {
    GERMAN.load(Ordering::Relaxed)
}

/// Language code passed to helper processes as LOOPSTUDIO_LANGUAGE.
pub fn code() -> &'static str {
    if german() {
        "de"
    } else {
        "en"
    }
}

#[tauri::command]
pub fn set_language(language: String) {
    GERMAN.store(language == "de", Ordering::Relaxed);
}

/// English or German text, depending on the interface language.
#[macro_export]
macro_rules! tr {
    ($en:literal, $de:literal) => {
        if $crate::i18n::german() {
            $de
        } else {
            $en
        }
    };
}

/// Like `format!`, with an English and a German format string.
#[macro_export]
macro_rules! trf {
    ($en:literal, $de:literal $(, $arg:expr)* $(,)?) => {
        if $crate::i18n::german() {
            format!($de $(, $arg)*)
        } else {
            format!($en $(, $arg)*)
        }
    };
}

#[cfg(test)]
mod tests {
    // Only the default language is checked here: switching it would race with other tests
    // running in parallel that read the same global setting.
    #[test]
    fn messages_default_to_english() {
        let count = 3;
        assert_eq!(super::code(), "en");
        assert_eq!(tr!("Saved", "Gespeichert"), "Saved");
        assert_eq!(trf!("{count} notes", "{count} Noten"), "3 notes");
    }
}
