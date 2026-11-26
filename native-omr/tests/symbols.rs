//! homr's symbol boxes (stage 2 checkpoint) against `symbols.json` from `tooling/homr_golden.py`.

use image::{GrayImage, Luma};
use loopstudio_omr::boxes::{self, BoxRect, SymbolBox};
use loopstudio_omr::{cv, geometry};
use std::path::Path;

fn masks(name: &str) -> boxes::Masks {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    let classes = image::open(dir.join("classes.png")).unwrap().to_luma8();
    let pick = |class: u8| {
        GrayImage::from_fn(classes.width(), classes.height(), |x, y| {
            Luma([(classes.get_pixel(x, y)[0] == class) as u8])
        })
    };
    boxes::Masks {
        staff: cv::dilate_rect(&pick(4), 1, 2),
        notehead: pick(2),
        clefs_keys: pick(3),
        stems_rest: pick(1),
    }
}

fn same(a: &BoxRect, b: &[f64]) -> bool {
    let close = |x: f64, y: f64| (x - y).abs() <= 1e-3 * y.abs().max(1.);
    close(a.cx, b[0])
        && close(a.cy, b[1])
        && close(a.width, b[2])
        && close(a.height, b[3])
        && close(a.angle, b[4])
}

/// Counts boxes found in the same order with the same geometry; prints the first differences.
fn compare(label: &str, found: &[SymbolBox], expected: &serde_json::Value) -> (usize, usize) {
    let expected: Vec<Vec<f64>> = expected
        .as_array()
        .unwrap()
        .iter()
        .map(|b| {
            b.as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap())
                .collect()
        })
        .collect();
    let mut ok = 0;
    let mut shown = 0;
    for (i, e) in expected.iter().enumerate() {
        match found.get(i) {
            Some(f) if same(&f.rect, e) => ok += 1,
            other => {
                if shown < 3 {
                    shown += 1;
                    eprintln!("{label} #{i}: {:?} vs {e:?}", other.map(|f| f.rect));
                }
            }
        }
    }
    println!("{label}: {ok}/{} (found {})", expected.len(), found.len());
    (ok, expected.len().max(found.len()))
}

#[test]
fn symbol_boxes_match_homr() {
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
            serde_json::from_slice(&std::fs::read(dir.join("symbols.json")).unwrap()).unwrap();
        let mut rng = geometry::Rng::default();
        let symbols = boxes::predict_symbols(&masks(name), &mut rng);
        let broken = boxes::break_wide_fragments(&symbols.staff_fragments, 100.);
        let results = [
            compare(
                &format!("{name} noteheads"),
                &symbols.noteheads,
                &golden["noteheads"],
            ),
            compare(
                &format!("{name} staff"),
                &symbols.staff_fragments,
                &golden["staffFragments"],
            ),
            compare(
                &format!("{name} broken staff"),
                &broken,
                &golden["brokenStaffFragments"],
            ),
            compare(
                &format!("{name} clefs/keys"),
                &symbols.clefs_keys,
                &golden["clefsKeys"],
            ),
            compare(
                &format!("{name} stems/rests"),
                &symbols.stems_rest,
                &golden["stemsRest"],
            ),
            compare(
                &format!("{name} bar lines"),
                &symbols.bar_lines,
                &golden["barLines"],
            ),
        ];
        for (ok, total) in results {
            assert_eq!(ok, total, "{name}: every box must match homr");
        }
    }
}

#[test]
fn noise_mask_matches_homr() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let staff = image::open(dir.join("noise.staff.png")).unwrap().to_luma8();
    let staff = GrayImage::from_fn(staff.width(), staff.height(), |x, y| {
        Luma([(staff.get_pixel(x, y)[0] > 0) as u8])
    });
    let expected = image::open(dir.join("noise.mask.png")).unwrap().to_luma8();
    let mask = loopstudio_omr::noise::noise_mask(&staff).expect("homr filters this image");
    assert_eq!(mask.as_raw(), expected.as_raw());
}
