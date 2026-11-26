//! Voices and MusicXML (stage 4) against `voices.json` and `score.musicxml`, from homr's
//! transformer output in `systems.json`.

use loopstudio_omr::symbols::Symbol;
use loopstudio_omr::{musicxml, pipeline, transformer};
use std::path::Path;

#[test]
fn score_matches_homr() {
    for name in [
        "synth.golden",
        "photo.golden",
        "desk.golden",
        "piano.golden",
    ] {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        let read_json = |f: &str| -> serde_json::Value {
            serde_json::from_slice(&std::fs::read(dir.join(f)).unwrap()).unwrap()
        };
        let (systems, meta, voices) = (
            read_json("systems.json"),
            read_json("meta.json"),
            read_json("voices.json"),
        );
        let page = image::open(dir.join("clahe.png")).unwrap().to_luma8();
        let classes = image::open(dir.join("classes.png")).unwrap().to_luma8();
        let read_page = pipeline::read_page(&page, &classes).unwrap();
        let images = systems["images"].as_array().unwrap();
        assert_eq!(read_page.staffs.len(), images.len());
        let read: Vec<Vec<Symbol>> = read_page
            .staffs
            .iter()
            .zip(images)
            .map(|(staff, e)| {
                let symbols = e["symbols"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| {
                        let v = v.as_array().unwrap();
                        let t = |i: usize| v[i].as_str().unwrap().to_string();
                        Symbol {
                            rhythm: t(0),
                            pitch: t(1),
                            lift: t(2),
                            articulation: t(3),
                            slur: t(4),
                            position: t(5),
                            attention: Some((
                                v[6].as_f64().unwrap() as f32,
                                v[7].as_f64().unwrap() as f32,
                            )),
                            image_position: None,
                        }
                    })
                    .collect();
                transformer::keep_for_staff(symbols, staff.is_grandstaff)
            })
            .collect();
        let size = |k: &str| (meta[k][0].as_f64().unwrap(), meta[k][1].as_f64().unwrap());
        let (cropped, resized, offset) = (size("cropped"), size("resized"), size("offset"));
        let to_input = move |(x, y): (f64, f64)| {
            (
                x / (resized.0 / cropped.0) + offset.0,
                y / (resized.1 / cropped.1) + offset.1,
            )
        };
        let mine = pipeline::voices_of(&read_page, read, &to_input);
        let expected = voices.as_array().unwrap();
        assert_eq!(mine.len(), expected.len(), "{name}: voices");
        for (v, e) in mine.iter().zip(expected) {
            let e = e.as_array().unwrap();
            assert_eq!(v.len(), e.len(), "{name}: symbols in voice");
            for (s, w) in v.iter().zip(e) {
                let w = w.as_array().unwrap();
                let text: Vec<&str> = w[..6].iter().map(|x| x.as_str().unwrap()).collect();
                assert_eq!(
                    [
                        s.rhythm.as_str(),
                        &s.pitch,
                        &s.lift,
                        &s.articulation,
                        &s.slur,
                        &s.position
                    ],
                    text.as_slice(),
                    "{name}"
                );
                match (s.image_position, w.len() > 6) {
                    (Some((x, y)), true) => {
                        let (ex, ey) = (w[6].as_f64().unwrap(), w[7].as_f64().unwrap());
                        assert!(
                            (x - ex).abs() < 1e-3 && (y - ey).abs() < 1e-3,
                            "{name}: position {x},{y} vs {ex},{ey}"
                        );
                    }
                    (None, false) => {}
                    other => panic!("{name}: position {other:?} for {}", s.text()),
                }
            }
        }
        let xml = musicxml::generate(&musicxml::Arguments::default(), &mine, "");
        let want = std::fs::read_to_string(dir.join("score.musicxml")).unwrap();
        if xml != want {
            let at = xml
                .bytes()
                .zip(want.bytes())
                .position(|(a, b)| a != b)
                .unwrap_or(xml.len().min(want.len()));
            panic!(
                "{name}: XML differs at {at}:\n mine {}\n want {}",
                &xml[at.saturating_sub(150)..(at + 150).min(xml.len())],
                &want[at.saturating_sub(150)..(at + 150).min(want.len())]
            );
        }
        println!(
            "{name}: {} voices, XML identical ({} bytes)",
            mine.len(),
            xml.len()
        );
    }
}

#[test]
fn pages_are_merged_like_homr() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let cases: serde_json::Value =
        serde_json::from_slice(&std::fs::read(fixtures.join("concat.json")).unwrap()).unwrap();
    for case in cases.as_array().unwrap() {
        let pages: Vec<_> = case["pages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|name| {
                let dir = fixtures.join(format!("{}.golden", name.as_str().unwrap()));
                let voices: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(dir.join("voices.json")).unwrap())
                        .unwrap();
                let voices: Vec<Vec<Symbol>> = voices
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| {
                        v.as_array()
                            .unwrap()
                            .iter()
                            .map(|s| {
                                let t = |i: usize| s[i].as_str().unwrap().to_string();
                                Symbol {
                                    rhythm: t(0),
                                    pitch: t(1),
                                    lift: t(2),
                                    articulation: t(3),
                                    slur: t(4),
                                    position: t(5),
                                    attention: None,
                                    image_position: None,
                                }
                            })
                            .collect()
                    })
                    .collect();
                musicxml::generate_doc(&musicxml::Arguments::default(), &voices, "")
            })
            .collect();
        let merged = musicxml::concat(&pages);
        assert_eq!(merged, case["xml"].as_str().unwrap(), "{}", case["pages"]);
    }
}
