//! homr's transformer on the golden staff images (needs the models, see README).

use loopstudio_omr::transformer::Transformer;
use std::path::{Path, PathBuf};

#[test]
fn transformer_reads_like_homr() {
    let (Ok(models), Ok(runtime)) = (
        std::env::var("LOOPSTUDIO_OMR_TRANSFORMER"),
        std::env::var("ORT_DYLIB_PATH"),
    ) else {
        eprintln!("LOOPSTUDIO_OMR_TRANSFORMER or ORT_DYLIB_PATH not set, skipping");
        return;
    };
    let environment = loopstudio_omr::environment(Path::new(&runtime)).unwrap();
    let mut transformer = Transformer::new(&environment, &PathBuf::from(models), 2).unwrap();
    for name in [
        "synth.golden",
        "photo.golden",
        "desk.golden",
        "piano.golden",
    ] {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        let golden: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join("systems.json")).unwrap()).unwrap();
        for e in golden["images"].as_array().unwrap() {
            let image = image::open(dir.join(e["file"].as_str().unwrap()))
                .unwrap()
                .to_luma8();
            let symbols = transformer.predict(&image).unwrap();
            let expected = e["symbols"].as_array().unwrap();
            let mine: Vec<Vec<String>> = symbols
                .iter()
                .map(|s| {
                    vec![
                        s.rhythm.clone(),
                        s.pitch.clone(),
                        s.lift.clone(),
                        s.articulation.clone(),
                        s.slur.clone(),
                        s.position.clone(),
                    ]
                })
                .collect();
            let want: Vec<Vec<String>> = expected
                .iter()
                .map(|s| {
                    s.as_array().unwrap()[..6]
                        .iter()
                        .map(|v| v.as_str().unwrap().to_string())
                        .collect()
                })
                .collect();
            assert_eq!(mine, want, "{name} {}", e["file"]);
            let max_off = symbols
                .iter()
                .zip(expected)
                .filter_map(|(s, e)| {
                    let (x, y) = s.attention?;
                    Some(
                        (x as f64 - e[6].as_f64()?)
                            .abs()
                            .max((y as f64 - e[7].as_f64()?).abs()),
                    )
                })
                .fold(0f64, f64::max);
            println!(
                "{name} {}: {} symbols, attention off by at most {max_off:.4}",
                e["file"],
                symbols.len()
            );
            assert!(max_off < 0.5);
        }
    }
}
