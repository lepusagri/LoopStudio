use serde::{Deserialize, Serialize};
use std::{fs, sync::Mutex};
use tauri::Manager;
#[macro_use]
mod covers;
mod analysis;
mod band_discovery;
mod band_fetch;
mod band_sync;
mod binary_body;
mod dev_paths;
mod external_editor;
mod fingering;
mod fingering_command;
mod global_settings;
mod home_jobs;
mod home_link;
mod home_sync;
mod i18n;
mod installer;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod jam;
#[cfg(any(target_os = "android", target_os = "ios"))]
#[path = "jam_mobile.rs"]
mod jam;
// The engine's side of a jam lives in the player, which also runs on Android and iOS.
#[path = "../../shared/jam_ring.rs"]
mod jam_ring;
mod jellyfin;
mod loop_material;
mod lyrics_align;
mod midi;
mod native_audio;
mod notes_ocr;
#[cfg(any(not(target_os = "ios"), test))]
mod notes_ocr_mobile;
#[path = "../../shared/platform_paths.rs"]
mod platform_paths;
mod project_exchange;
mod project_look;
mod projects;
mod rhythm_analysis;
mod score_align;
mod score_align_command;
mod setlists;
mod sound_bank;
mod stem_audio;
mod tab;
#[cfg(not(feature = "python-tab-tools"))]
mod tab_tools;
#[cfg(feature = "python-tab-tools")]
#[path = "tab_tools_python.rs"]
mod tab_tools;
mod usb_audio;
mod web_access;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PracticeLoop {
    id: String,
    name: String,
    start: f64,
    end: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    material_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rhythm: Option<LoopRhythm>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    practice: Option<LoopPractice>,
    /// Effect presets for this loop (see native_audio/fx/presets.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sound: Option<LoopSound>,
}

/// Effect preset ids by role; none = the project's default (or no effects).
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoopSound {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    guitar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vocals: Option<String>,
}

impl LoopSound {
    fn valid(&self) -> bool {
        [&self.guitar, &self.vocals]
            .iter()
            .all(|id| id.as_ref().is_none_or(|id| id.len() <= 100))
    }
}

/// Tempo, pitch, speed trainer and count-in last used with a loop.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoopPractice {
    speed: f64,
    semitones: i8,
    trainer: SpeedTrainer,
    count_in: CountIn,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpeedTrainer {
    enabled: bool,
    start: f64,
    target: f64,
    step: f64,
    every: u8,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CountIn {
    enabled: bool,
    bars: u8,
}

impl LoopPractice {
    fn valid(&self) -> bool {
        let rate = |v: f64| v.is_finite() && (0.25..=2.0).contains(&v);
        rate(self.speed)
            && (-12..=12).contains(&self.semitones)
            && rate(self.trainer.start)
            && rate(self.trainer.target)
            && self.trainer.step.is_finite()
            && (0.01..=0.5).contains(&self.trainer.step)
            && (1..=20).contains(&self.trainer.every)
            && (1..=4).contains(&self.count_in.bars)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoopRhythm {
    bpm: Option<f64>,
    beats_per_bar: u8,
    beat_unit: u8,
    bars: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_beat: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confidence: Option<f64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PracticeSession {
    key: String,
    loops: Vec<PracticeLoop>,
    speed: f64,
    offset: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tempo: Option<SongTempo>,
    /// Lyrics with sync markers as LRC text (see src/lyrics.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lyrics: Option<String>,
    /// Fine tuning of the recording in cents (see src/music.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cents: Option<f64>,
    /// Capo fret for the chord shapes (see src/music.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    capo: Option<u8>,
    /// Whose tuning the solo games sound in; none: the song's (see src/earPrefs.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ear_voice: Option<String>,
    /// The project's default effect presets (loops without their own use these).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sound: Option<LoopSound>,
    /// MIDI tracks sent to external devices with the song (see src/midiSong.ts); kept as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    midi: Option<serde_json::Value>,
}

/// Upper bound for the MIDI tracks of one song, as JSON.
const MAX_MIDI_BYTES: usize = 4 * 1024 * 1024;

/// Upper bound for stored lyrics; the editor allows 100 000 characters.
const MAX_LYRICS_BYTES: usize = 400_000;

/// Tempo of the recording at original speed; loops follow it unless they set their own BPM.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SongTempo {
    bpm: Option<f64>,
    beats_per_bar: u8,
    beat_unit: u8,
    #[serde(default = "snap_default")]
    snap: bool,
}

fn snap_default() -> bool {
    true
}

impl SongTempo {
    fn valid(&self) -> bool {
        self.bpm
            .is_none_or(|bpm| bpm.is_finite() && (20.0..=400.0).contains(&bpm))
            && (1..=32).contains(&self.beats_per_bar)
            && [1, 2, 4, 8, 16, 32].contains(&self.beat_unit)
    }
}

#[derive(Default)]
struct StorageLock(Mutex<()>);

fn validate_session(session: &PracticeSession) -> Result<(), String> {
    if session.key.len() > 4096
        || session.loops.len() > 500
        || !(0.25..=2.0).contains(&session.speed)
        || !session.offset.is_finite()
        || session.offset.abs() > 86400.0
        || session.tempo.as_ref().is_some_and(|t| !t.valid())
        || session
            .lyrics
            .as_ref()
            .is_some_and(|l| l.len() > MAX_LYRICS_BYTES)
        || session.sound.as_ref().is_some_and(|s| !s.valid())
        || session.midi.as_ref().is_some_and(|m| {
            !m.is_object()
                || serde_json::to_vec(m).map_or(true, |bytes| bytes.len() > MAX_MIDI_BYTES)
        })
    {
        return Err(
            crate::tr!("Invalid practice settings", "Ungültige Übungseinstellungen").into(),
        );
    }
    for item in &session.loops {
        if !item.start.is_finite()
            || !item.end.is_finite()
            || item.start < 0.0
            || item.end <= item.start
            || item.name.len() > 200
            || item.id.len() > 100
            || item
                .material_id
                .as_ref()
                .is_some_and(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
            || item.sound.as_ref().is_some_and(|s| !s.valid())
            || item.rhythm.as_ref().is_some_and(|r| {
                r.bpm
                    .is_some_and(|bpm| !bpm.is_finite() || !(20.0..=400.0).contains(&bpm))
                    || !(1..=32).contains(&r.beats_per_bar)
                    || ![1, 2, 4, 8, 16, 32].contains(&r.beat_unit)
                    || r.first_beat
                        .is_some_and(|v| !v.is_finite() || v < 0.0 || v > item.end - item.start)
                    || r.confidence
                        .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
                    || r.bars.is_some_and(|bars| bars == 0 || bars > 512)
            })
            || item.practice.as_ref().is_some_and(|p| !p.valid())
        {
            return Err(crate::tr!("Invalid loop", "Ungültiger Loop").into());
        }
    }
    Ok(())
}

#[tauri::command]
fn load_sessions(
    app: tauri::AppHandle,
    state: tauri::State<StorageLock>,
) -> Result<Vec<PracticeSession>, String> {
    let _guard = state.0.lock().map_err(|e| e.to_string())?;
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("sessions.json");
    if !path.exists() {
        return Ok(vec![]);
    }
    let data = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&data).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_sessions(
    app: tauri::AppHandle,
    state: tauri::State<StorageLock>,
    sessions: Vec<PracticeSession>,
) -> Result<(), String> {
    if sessions.len() > 100 {
        return Err(crate::tr!("At most 100 practice files", "Maximal 100 Übungsdateien").into());
    }
    for session in &sessions {
        validate_session(session)?;
    }
    let _guard = state.0.lock().map_err(|e| e.to_string())?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("sessions.json");
    let temporary = dir.join("sessions.tmp");
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(&sessions).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(temporary, path).map_err(|e| e.to_string())
}

/// Lines from the interface's playback log (`src/debugLog.ts`), appended to
/// Documents/LoopStudio-debug.txt so they can be read in the Files app. Only iOS writes; a
/// file over 2 MB starts over.
#[tauri::command]
fn debug_log(lines: Vec<String>) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        use std::io::Write;
        let Some(home) = std::env::var_os("HOME") else {
            return Ok(());
        };
        let folder = std::path::Path::new(&home).join("Documents");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let path = folder.join("LoopStudio-debug.txt");
        let fresh = std::fs::metadata(&path).is_ok_and(|m| m.len() > 2 * 1024 * 1024);
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(!fresh)
            .truncate(fresh)
            .open(path)
            .map_err(|e| e.to_string())?;
        for line in lines.iter().take(500) {
            writeln!(file, "{}", line.chars().take(2000).collect::<String>())
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(target_os = "ios"))]
    let _ = lines;
    Ok(())
}

/// Keeps the screen on while someone practises (`src/keepAwake.ts`). The iOS app switches off the
/// system's idle timer; elsewhere the interface uses the browser's wake lock and this does nothing.
#[tauri::command]
fn keep_screen_awake(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    set_idle_timer(&app, on)
}

#[cfg(target_os = "ios")]
fn set_idle_timer(app: &tauri::AppHandle, on: bool) -> Result<(), String> {
    // UIKit wants its objects touched on the main thread only.
    app.run_on_main_thread(move || {
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        let Some(class) = AnyClass::get(c"UIApplication") else {
            return;
        };
        // SAFETY: `sharedApplication` and `setIdleTimerDisabled:` are UIApplication's own
        // methods with these signatures; this runs on the main thread, as UIKit requires.
        unsafe {
            let shared: *mut AnyObject = objc2::msg_send![class, sharedApplication];
            if let Some(shared) = shared.as_ref() {
                let _: () = objc2::msg_send![shared, setIdleTimerDisabled: Bool::new(on)];
            }
        }
    })
    .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "ios"))]
fn set_idle_timer(_app: &tauri::AppHandle, _on: bool) -> Result<(), String> {
    Ok(())
}

/// iOS shows no panic message anywhere: write it with its backtrace to
/// Documents/LoopStudio-crash.txt, which the Files app shows under "On My iPhone".
#[cfg(target_os = "ios")]
fn write_panics_to_documents() {
    use std::io::Write;
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(home) = std::env::var_os("HOME") {
            let folder = std::path::Path::new(&home).join("Documents");
            let _ = std::fs::create_dir_all(&folder);
            let time = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or_default();
            let thread = std::thread::current();
            let text = format!(
                "LoopStudio {} panic at unix time {time} in thread {:?}:\n{info}\n\n{}\n\n",
                env!("CARGO_PKG_VERSION"),
                thread.name().unwrap_or("?"),
                std::backtrace::Backtrace::force_capture()
            );
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(folder.join("LoopStudio-crash.txt"))
            {
                let _ = file.write_all(text.as_bytes());
            }
        }
        default(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The app started to look into one plugin file (see `fx::external`).
    if native_audio::fx::external::scan_main() {
        return;
    }
    #[cfg(target_os = "ios")]
    write_panics_to_documents();
    let builder = tauri::Builder::default();
    // Only for the Rust side (exports); the web view gets no permission for its commands.
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_fs::init());
    builder
        .setup(|app| {
            if let Ok(dir) = native_audio::fx::commands::library_dir(app.handle()) {
                native_audio::fx::store::set_library_dir(dir);
            }
            // iOS has no resource folder for Tauri ("unknown path"); no runtimes ship there.
            if let Ok(resources) = app.path().resource_dir() {
                platform_paths::install_resources(&resources, &app.path().app_data_dir()?)?;
            }
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(StorageLock::default())
        .manage(projects::ProjectsState::default())
        .manage(analysis::AnalysisState::default())
        .manage(tab_tools::ToolsState::default())
        .manage(notes_ocr::NotesState::default())
        .manage(jellyfin::JellyfinState::default())
        .manage(midi::MidiState::default())
        .manage(band_sync::BandState::default())
        .manage(band_fetch::FetchState::default())
        .manage(band_discovery::DiscoveryState::default())
        .manage(web_access::WebAccessState::default())
        .manage(stem_audio::StemAudioState::default())
        .manage(native_audio::engine::NativeEngineState::default())
        .manage(jam::JamState::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                analysis::stop(window.state::<analysis::AnalysisState>());
                tab_tools::stop(window.state::<tab_tools::ToolsState>());
                notes_ocr::stop(window.state::<notes_ocr::NotesState>());
                band_sync::stop(window.state::<band_sync::BandState>());
                band_discovery::stop(window.state::<band_discovery::DiscoveryState>());
                web_access::stop(window.state::<web_access::WebAccessState>());
            }
        })
        .invoke_handler(tauri::generate_handler![
            sound_bank::sound_bank_path,
            sound_bank::install_sound_bank,
            installer::install_standard_models,
            external_editor::guitar_pro_path,
            external_editor::set_guitar_pro_path,
            external_editor::export_external_score,
            external_editor::read_external_score,
            external_editor::launch_external_score,
            global_settings::load_global_settings,
            global_settings::save_global_settings,
            rhythm_analysis::analyze_loop_rhythm,
            rhythm_analysis::estimate_rhythm_samples,
            load_sessions,
            save_sessions,
            projects::list_projects,
            projects::forget_projects,
            covers::search_covers,
            covers::cover_picture,
            project_look::project_look,
            project_look::save_project_picture,
            project_look::set_project_cover,
            project_look::project_jellyfin_cover,
            projects::project_size,
            projects::delete_project,
            projects::default_project_dir,
            projects::open_project,
            projects::create_project,
            projects::replace_recording,
            projects::restore_recording,
            projects::lock_project,
            projects::save_project,
            projects::save_project_material,
            projects::load_project_material,
            project_exchange::export_estimate,
            project_exchange::export_pack,
            project_exchange::mobile_export_path,
            project_exchange::inspect_pack,
            project_exchange::import_pack,
            tab_tools::tab_tools_status,
            tab_tools::stage_tab_input,
            tab_tools::prepare_tab_video,
            tab_tools::extract_tab_frame,
            tab_tools::compose_tab_pdf,
            tab_tools::run_tab_tool,
            tab_tools::cancel_tab_tool,
            tab_tools::save_tab_artifact,
            i18n::set_language,
            debug_log,
            keep_screen_awake,
            midi::midi_expression_message,
            midi::midi_expression_source,
            midi::midi_start,
            midi::midi_stop,
            midi::midi_outputs,
            midi::midi_send,
            midi::midi_export_file,
            lyrics_align::lyrics_model_status,
            lyrics_align::lyrics_model_download,
            lyrics_align::lyrics_align,
            score_align_command::score_align,
            score_align_command::score_align_report,
            band_sync::band_host_start,
            band_sync::band_host_stop,
            band_sync::band_host_status,
            band_sync::band_share_project,
            band_sync::band_share_setlist,
            band_sync::band_peer_command,
            band_fetch::band_fetch_project,
            band_discovery::band_announce,
            band_discovery::band_announce_stop,
            band_discovery::band_discover,
            band_discovery::home_discover,
            web_access::web_access_start,
            web_access::web_access_stop,
            web_access::web_access_status,
            web_access::web_access_new_code,
            web_access::web_access_remove,
            web_access::home_service_start,
            web_access::home_service_stop,
            web_access::home_service_status,
            web_access::home_service_new_code,
            web_access::home_service_remove,
            web_access::home_service_accept_jobs,
            web_access::home_service_cancel_job,
            web_access::home_service_allow_sync,
            home_link::home_link_status,
            home_link::home_link_pair,
            home_link::home_link_check,
            home_link::home_link_unpair,
            home_link::home_analyze,
            home_link::home_analysis_cancel,
            home_link::home_analysis_pending,
            home_sync::home_sync,
            setlists::setlists_load,
            setlists::setlist_save,
            home_sync::home_sync_status,
            jellyfin::jellyfin_status,
            jellyfin::jellyfin_login,
            jellyfin::jellyfin_logout,
            jellyfin::jellyfin_items,
            jellyfin::jellyfin_fetch,
            jellyfin::jellyfin_cancel,
            jellyfin::jellyfin_cache_size,
            jellyfin::jellyfin_clear_cache,
            notes_ocr::notes_ocr_status,
            #[cfg(not(target_os = "ios"))]
            notes_ocr::install_notes_ocr_models,
            notes_ocr::run_notes_ocr,
            notes_ocr::cancel_notes_ocr,
            notes_ocr::save_notes_ocr_result,
            loop_material::save_loop_material,
            loop_material::load_loop_material,
            analysis::find_cached_analysis,
            fingering_command::assign_fingerings,
            analysis::analysis_ready,
            analysis::stage_media,
            analysis::stage_media_chunk,
            analysis::discard_staged,
            analysis::analyze_passage,
            analysis::cancel_analysis,
            stem_audio::stem_audio,
            stem_audio::stem_audio_close,
            native_audio::devices::native_audio_devices,
            native_audio::devices::native_audio_settings,
            native_audio::devices::set_native_audio_settings,
            native_audio::engine::native_engine_open,
            native_audio::engine::native_engine_close,
            native_audio::engine::native_engine_status,
            native_audio::engine::native_nam_accelerate,
            native_audio::engine::native_ahead_load,
            native_audio::engine::native_ahead_direct,
            native_audio::engine::native_engine_command,
            native_audio::engine::native_engine_stems,
            native_audio::engine::native_engine_take,
            native_audio::engine::native_engine_fx,
            native_audio::engine::native_fx_prepare,
            native_audio::engine::native_monitor,
            native_audio::engine::native_tuner,
            native_audio::engine::native_monitor_levels,
            usb_audio::usb_audio_start,
            usb_audio::usb_audio_stop,
            usb_audio::usb_audio_status,
            usb_audio::usb_audio_attach,
            native_audio::fx::commands::native_fx_builtins,
            native_audio::fx::external::commands::fx_plugins,
            native_audio::fx::external::commands::fx_plugins_scan,
            native_audio::fx::external::commands::fx_plugin_state,
            native_audio::fx::external::commands::fx_plugin_window,
            native_audio::fx::commands::fx_presets,
            native_audio::fx::commands::fx_preset_save,
            native_audio::fx::commands::fx_preset_delete,
            native_audio::fx::commands::fx_tones,
            native_audio::fx::commands::fx_library,
            native_audio::fx::commands::fx_library_facts,
            native_audio::fx::commands::fx_library_scan,
            native_audio::fx::commands::fx_library_add,
            native_audio::fx::commands::fx_library_sort,
            native_audio::fx::commands::fx_library_tell,
            native_audio::fx::commands::fx_library_hear,
            native_audio::fx::commands::fx_library_remove,
            native_audio::engine::native_record_start,
            native_audio::engine::native_record_stop,
            native_audio::takes::list_takes,
            native_audio::takes::set_take_good,
            native_audio::takes::delete_take,
            jam::jam_available,
            jam::jam_start,
            jam::jam_stop,
            jam::jam_settings
        ])
        .run(tauri::generate_context!())
        .expect(crate::tr!(
            "LoopStudio could not be started",
            "LoopStudio konnte nicht gestartet werden"
        ));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn song_tempo_is_optional_and_validated() {
        let old = r#"{"key":"song.mp4","loops":[],"speed":1,"offset":0}"#;
        let mut session: PracticeSession = serde_json::from_str(old).unwrap();
        assert!(session.tempo.is_none());
        let with = r#"{"key":"song.mp4","loops":[],"speed":1,"offset":0,"tempo":{"bpm":96.5,"beatsPerBar":3,"beatUnit":4}}"#;
        let parsed: PracticeSession = serde_json::from_str(with).unwrap();
        let tempo = parsed.tempo.as_ref().unwrap();
        assert!(tempo.snap && validate_session(&parsed).is_ok());
        session.tempo = Some(SongTempo {
            bpm: Some(500.0),
            beats_per_bar: 4,
            beat_unit: 4,
            snap: true,
        });
        assert!(validate_session(&session).is_err());
        session.tempo = Some(SongTempo {
            bpm: None,
            beats_per_bar: 4,
            beat_unit: 3,
            snap: false,
        });
        assert!(validate_session(&session).is_err());
        session.tempo = Some(SongTempo {
            bpm: None,
            beats_per_bar: 7,
            beat_unit: 8,
            snap: false,
        });
        assert!(validate_session(&session).is_ok());
    }
    #[test]
    fn existing_loop_sessions_load_without_attachment_and_new_links_survive_roundtrip() {
        let old = r#"{"key":"song.mp4","loops":[{"id":"loop","name":"Verse","start":8,"end":10}],"speed":1,"offset":0}"#;
        let mut session: PracticeSession = serde_json::from_str(old).unwrap();
        assert!(session.loops[0].material_id.is_none());
        session.loops[0].material_id = Some("a".repeat(64));
        assert!(validate_session(&session).is_ok());
        let restored: PracticeSession =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        assert_eq!(restored.loops[0].material_id, Some("a".repeat(64)));
    }
    #[test]
    fn lyrics_are_optional_and_survive_roundtrip() {
        let old = r#"{"key":"song.mp4","loops":[],"speed":1,"offset":0}"#;
        let mut session: PracticeSession = serde_json::from_str(old).unwrap();
        assert!(session.lyrics.is_none());
        assert!(!serde_json::to_string(&session).unwrap().contains("lyrics"));
        session.lyrics = Some("[00:01.00]Erste Zeile".into());
        let restored: PracticeSession =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        assert_eq!(restored.lyrics.as_deref(), Some("[00:01.00]Erste Zeile"));
        assert!(validate_session(&restored).is_ok());
        session.lyrics = Some("a".repeat(MAX_LYRICS_BYTES + 1));
        assert!(validate_session(&session).is_err());
    }
    #[test]
    fn midi_tracks_survive_roundtrip_and_are_bounded() {
        let old = r#"{"key":"song.mp4","loops":[],"speed":1,"offset":0}"#;
        let mut session: PracticeSession = serde_json::from_str(old).unwrap();
        assert!(session.midi.is_none());
        assert!(!serde_json::to_string(&session).unwrap().contains("midi"));
        session.midi = Some(serde_json::json!({"version":1,"ppq":480,"tracks":[]}));
        let restored: PracticeSession =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        assert_eq!(restored.midi.as_ref().unwrap()["ppq"], 480);
        assert!(validate_session(&restored).is_ok());
        session.midi = Some(serde_json::json!("not an object"));
        assert!(validate_session(&session).is_err());
        session.midi = Some(serde_json::json!({ "big": "a".repeat(MAX_MIDI_BYTES) }));
        assert!(validate_session(&session).is_err());
    }
    #[test]
    fn standard_build_uses_native_tab_tools() {
        let expected = if cfg!(feature = "python-tab-tools") {
            "Python"
        } else {
            "Rust"
        };
        assert_eq!(tab_tools::tab_tools_status()["backend"], expected);
    }
    #[test]
    fn invalid_loop_is_rejected() {
        let mut session = PracticeSession {
            key: "song".into(),
            speed: 1.0,
            offset: 0.0,
            tempo: None,
            lyrics: None,
            cents: None,
            capo: None,
            ear_voice: None,
            midi: None,
            sound: None,
            loops: vec![PracticeLoop {
                id: "1".into(),
                name: "Intro".into(),
                start: 3.0,
                end: 2.0,
                material_id: None,
                rhythm: None,
                practice: None,
                sound: None,
            }],
        };
        assert!(validate_session(&session).is_err());
        session.loops[0].end = 5.0;
        assert!(validate_session(&session).is_ok());
        session.speed = f64::NAN;
        assert!(validate_session(&session).is_err());
    }
    #[test]
    fn loop_rhythm_survives_session_roundtrip() {
        let old = r#"{"key":"song.mp4","loops":[{"id":"one","name":"Verse","start":1,"end":9}],"speed":1,"offset":0}"#;
        let mut session: PracticeSession = serde_json::from_str(old).unwrap();
        assert!(session.loops[0].rhythm.is_none());
        session.loops[0].rhythm = Some(LoopRhythm {
            bpm: Some(120.0),
            beats_per_bar: 4,
            beat_unit: 4,
            bars: Some(4),
            first_beat: Some(0.25),
            confidence: Some(0.8),
        });
        let restored: PracticeSession =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        assert_eq!(restored.loops[0].rhythm.as_ref().unwrap().bars, Some(4));
        assert!(validate_session(&restored).is_ok());
    }
    #[test]
    fn loop_practice_survives_session_roundtrip_and_is_validated() {
        let json = r#"{"key":"song.mp4","speed":1,"offset":0,"loops":[{"id":"one","name":"Solo","start":1,"end":9,
            "practice":{"speed":0.8,"semitones":-2,"countIn":{"enabled":true,"bars":2},
            "trainer":{"enabled":true,"start":0.7,"target":1,"step":0.05,"every":2}}}]}"#;
        let session: PracticeSession = serde_json::from_str(json).unwrap();
        assert!(validate_session(&session).is_ok());
        let restored: PracticeSession =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        let practice = restored.loops[0].practice.as_ref().unwrap();
        assert_eq!(practice.semitones, -2);
        assert_eq!(practice.count_in.bars, 2);
        assert!(practice.trainer.enabled);
        let mut broken = restored.clone();
        broken.loops[0].practice.as_mut().unwrap().speed = 5.0;
        assert!(validate_session(&broken).is_err());
        let mut broken = restored;
        broken.loops[0].practice.as_mut().unwrap().semitones = 13;
        assert!(validate_session(&broken).is_err());
    }
}
