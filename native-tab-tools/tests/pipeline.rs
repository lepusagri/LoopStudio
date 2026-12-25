use loopstudio_tab_tools::document;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

fn runtime() -> PathBuf {
    PathBuf::from(std::env::var_os("LOOPSTUDIO_TOOLS_RUNTIME").expect("runtime"))
}
fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}
/// Runs the program as the app does and returns its report.
fn read(source: &Path, options: &[&str]) -> Value {
    let output = tempfile::tempdir().unwrap();
    let run = Command::new(env!("CARGO_BIN_EXE_loopstudio-tab-tools"))
        .args(["--engine", "pdf", "--source"])
        .arg(source)
        .arg("--runtime")
        .arg(runtime())
        .arg("--output")
        .arg(output.path())
        .args(options)
        .output()
        .unwrap();
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    let gp5 = std::fs::read(output.path().join("result.gp5")).unwrap();
    assert!(gp5.starts_with(b"\x18FICHIER GUITAR PRO v5.10"));
    let result = std::fs::read(output.path().join("result.json")).unwrap();
    serde_json::from_slice::<Value>(&result).unwrap()["report"].take()
}

#[test]
#[ignore = "Requires LOOPSTUDIO_TOOLS_RUNTIME with verified PDFium/OCR assets"]
fn pictures_scans_and_compositions_are_read() {
    for name in ["tab.png", "tab.pdf"] {
        let report = read(&fixture(name), &[]);
        assert_eq!(report["notes"], 8, "{name}");
        assert_eq!(report["bars"], 4, "{name}");
    }
    let output = tempfile::tempdir().unwrap();
    let clip = output.path().join("clip.png");
    // A cropped first staff, so that two clips fit into the size limit.
    let image = document::load_image(&fixture("tab.png")).unwrap();
    image.crop_imm(110, 180, 1090, 140).save(&clip).unwrap();
    let composed = output.path().join("composed.pdf");
    document::compose(&runtime(), &[clip.clone(), clip], &composed).unwrap();
    let report = read(&composed, &["--numerator", "3", "--denominator", "4"]);
    assert_eq!(report["notes"], 8);
    assert_eq!(report["bars"], 4);
    assert_eq!(report["timeSignature"], "3/4");
}

/// The note values stand only in the notation above the tab; MuseScore prints them on both.
#[test]
#[ignore = "Requires LOOPSTUDIO_TOOLS_RUNTIME with verified PDFium/OCR assets"]
fn rhythm_and_metre_come_from_the_notation_above_the_tab() {
    for name in ["notation-tab.pdf", "musescore-tab.pdf"] {
        let report = read(&fixture(name), &[]);
        assert_eq!(report["bars"], 13, "{name}");
        assert_eq!(report["notes"], 50, "{name}");
        assert_eq!(report["rhythmEstimated"], 0, "{name}");
        assert_eq!(report["warnings"], serde_json::json!([]), "{name}");
    }
}
