//! Voice clean-up and MusicXML on random token sequences (`xml.json` from homr).

use loopstudio_omr::symbols::Symbol;
use loopstudio_omr::{musicxml, score};
use std::path::Path;

fn symbols(v: &serde_json::Value) -> Vec<Symbol> {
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
}

#[test]
fn musicxml_matches_homr() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/xml.json");
    let cases: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let (mut cleaned_ok, mut xml_ok, mut total) = (0, 0, 0);
    for (n, case) in cases.as_array().unwrap().iter().enumerate() {
        total += 1;
        let voices: Vec<Vec<Symbol>> = case["input"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| score::clean_up_voice(symbols(v)))
            .collect();
        let expected: Vec<Vec<Symbol>> = case["cleaned"]
            .as_array()
            .unwrap()
            .iter()
            .map(symbols)
            .collect();
        if voices == expected {
            cleaned_ok += 1;
        } else if cleaned_ok + 3 > n {
            let v: Vec<String> = voices.iter().flatten().map(|s| s.text()).collect();
            let e: Vec<String> = expected.iter().flatten().map(|s| s.text()).collect();
            let at = v
                .iter()
                .zip(&e)
                .position(|(a, b)| a != b)
                .unwrap_or(v.len().min(e.len()));
            eprintln!(
                "case {n}: clean-up differs at {at}: {:?} vs {:?}",
                &v[at.saturating_sub(2)..(at + 3).min(v.len())],
                &e[at.saturating_sub(2)..(at + 3).min(e.len())]
            );
        }
        let args = musicxml::Arguments {
            metronome: case["metronome"].as_bool().unwrap().then_some(90),
            ..Default::default()
        };
        let xml = musicxml::generate(&args, &expected, case["title"].as_str().unwrap());
        let want = case["xml"].as_str().unwrap();
        if xml == want {
            xml_ok += 1;
        } else if xml_ok + 3 > n {
            let at = xml
                .bytes()
                .zip(want.bytes())
                .position(|(a, b)| a != b)
                .unwrap_or(xml.len().min(want.len()));
            eprintln!(
                "case {n}: XML differs at {at}:\n mine {}\n want {}",
                &xml[at.saturating_sub(200)..(at + 120).min(xml.len())],
                &want[at.saturating_sub(200)..(at + 120).min(want.len())]
            );
        }
    }
    println!("clean-up {cleaned_ok}/{total}, XML {xml_ok}/{total}");
    assert_eq!((cleaned_ok, xml_ok), (total, total));
}
