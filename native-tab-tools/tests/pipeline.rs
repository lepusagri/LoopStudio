use loopstudio_tab_tools::{
    document,
    pdf::convert::{Converted, Options},
    tablature,
};
use std::path::{Path, PathBuf};

fn runtime() -> PathBuf {
    PathBuf::from(std::env::var_os("LOOPSTUDIO_TOOLS_RUNTIME").expect("runtime"))
}
fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}
fn read(source: &Path, meter: Option<(u8, u8)>) -> Converted {
    let options = Options {
        track_name: "Test",
        title: "Test",
        bpm: 120,
        meter,
        strings: None,
    };
    tablature::read(&runtime(), source, &options, |_| {}).unwrap()
}

#[test]
#[ignore = "Requires LOOPSTUDIO_TOOLS_RUNTIME with verified PDFium/OCR assets"]
fn pictures_scans_and_compositions_are_read() {
    for name in ["tab.png", "tab.pdf"] {
        let found = read(&fixture(name), None);
        assert_eq!(
            (&found.report["notes"], &found.report["bars"]),
            (&8.into(), &4.into()),
            "{name}"
        );
        assert!(found.gp5.starts_with(b"\x18FICHIER GUITAR PRO v5.10"));
    }
    let output = tempfile::tempdir().unwrap();
    let clip = output.path().join("clip.png");
    // A cropped first staff, so that two clips fit into the size limit.
    let image = document::load_image(&fixture("tab.png")).unwrap();
    image.crop_imm(110, 180, 1090, 140).save(&clip).unwrap();
    let composed = output.path().join("composed.pdf");
    document::compose(&runtime(), &[clip.clone(), clip], &composed).unwrap();
    let found = read(&composed, Some((3, 4)));
    assert_eq!(found.report["notes"], 8);
    assert_eq!(found.report["bars"], 4);
    assert_eq!(found.report["timeSignature"], "3/4");
}
