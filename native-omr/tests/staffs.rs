//! homr's staff detection (stage 3 checkpoint) against `staffs.json` from `tooling/homr_golden.py`.

use image::{GrayImage, Luma};
use loopstudio_omr::boxes::{self, BoxRect};
use loopstudio_omr::{cv, geometry, notes, np, staff, systems};
use std::path::Path;

fn same(a: &BoxRect, b: &serde_json::Value) -> bool {
    let b: Vec<f64> = b
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    let close = |x: f64, y: f64| (x - y).abs() <= 1e-6 * y.abs().max(1.);
    close(a.cx, b[0])
        && close(a.cy, b[1])
        && close(a.width, b[2])
        && close(a.height, b[3])
        && close(a.angle, b[4])
}

#[test]
fn staffs_match_homr() {
    for name in ["synth.golden", "photo.golden", "desk.golden", "piano.golden"] {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        let golden: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join("staffs.json")).unwrap()).unwrap();
        let classes = image::open(dir.join("classes.png")).unwrap().to_luma8();
        let pick = |class: u8| {
            GrayImage::from_fn(classes.width(), classes.height(), |x, y| {
                Luma([(classes.get_pixel(x, y)[0] == class) as u8])
            })
        };
        let masks = boxes::Masks {
            staff: cv::dilate_rect(&pick(4), 1, 2),
            notehead: pick(2),
            clefs_keys: pick(3),
            stems_rest: pick(1),
        };
        let symbols_mask = pick(5);
        let mut rng = geometry::Rng::default();
        let symbols = boxes::predict_symbols(&masks, &mut rng);
        let fragments = boxes::break_wide_fragments(&symbols.staff_fragments, 100.);
        let with_stems =
            notes::combine_noteheads_with_stems(&symbols.noteheads, &symbols.stems_rest);
        let expected = golden["noteheadsWithStems"].as_array().unwrap();
        assert_eq!(with_stems.len(), expected.len(), "{name}: noteheads");
        for (i, (n, e)) in with_stems.iter().zip(expected).enumerate() {
            assert!(
                same(&n.notehead.rect, &e["notehead"]),
                "{name}: notehead #{i}"
            );
            match (&n.stem, e["stem"].is_null()) {
                (Some(s), false) => assert!(same(&s.rect, &e["stem"]), "{name}: stem #{i}"),
                (None, true) => {}
                _ => panic!(
                    "{name}: stem #{i} {:?} vs {}",
                    n.stem.as_ref().map(|s| s.rect),
                    e["stem"]
                ),
            }
        }
        let heights: Vec<f64> = with_stems.iter().map(|n| n.notehead.rect.height).collect();
        let unit = np::median(&heights);
        assert_eq!(
            unit,
            golden["unitSize"].as_f64().unwrap(),
            "{name}: unit size"
        );
        let heads: Vec<_> = with_stems.iter().map(|n| n.notehead.clone()).collect();
        let stems: Vec<_> = with_stems.iter().filter_map(|n| n.stem.clone()).collect();
        let candidates: Vec<_> = symbols
            .bar_lines
            .iter()
            .filter(|l| !l.overlaps_any(&heads) && !l.overlaps_any(&stems))
            .cloned()
            .collect();
        let bar_lines = notes::detect_bar_lines(&candidates, unit);
        let expected = golden["barLines"].as_array().unwrap();
        assert_eq!(bar_lines.len(), expected.len(), "{name}: bar lines");
        assert!(
            bar_lines
                .iter()
                .zip(expected)
                .all(|(b, e)| same(&b.rect, e)),
            "{name}: bar lines"
        );

        let clef_anchors = staff::find_staff_anchors(&fragments, &symbols.clefs_keys, true);
        let expected = golden["clefAnchors"].as_array().unwrap();
        println!(
            "{name}: clef anchors {} vs {}",
            clef_anchors.len(),
            expected.len()
        );
        let mut anchors = clef_anchors.clone();
        anchors.extend(staff::find_staff_anchors(&fragments, &bar_lines, false));
        let anchors = staff::filter_unusual_anchors(anchors);
        let expected_anchors = golden["anchors"].as_array().unwrap();
        println!(
            "{name}: anchors {} vs {}",
            anchors.len(),
            expected_anchors.len()
        );
        for (i, (a, e)) in anchors.iter().zip(expected_anchors).enumerate() {
            let unit = e[5].as_f64().unwrap();
            if !same(&a.symbol.rect, e) || (a.average_unit_size - unit).abs() > 1e-9 {
                println!(
                    "{name}: anchor #{i} {:?} {} vs {e}",
                    a.symbol.rect, a.average_unit_size
                );
                break;
            }
        }
        assert_eq!(clef_anchors.len(), expected.len(), "{name}: clef anchors");
        assert_eq!(anchors.len(), expected_anchors.len(), "{name}: anchors");

        let staffs = staff::detect_staff(
            &masks.staff,
            &fragments,
            &symbols.clefs_keys,
            &bar_lines,
            &symbols_mask,
        );
        let expected = golden["staffs"].as_array().unwrap();
        assert_eq!(staffs.len(), expected.len(), "{name}: staffs");
        for (s, e) in staffs.iter().zip(expected) {
            let e = e.as_array().unwrap();
            assert_eq!(s.grid.len(), e.len(), "{name}: staff points");
            for (p, ep) in s.grid.iter().zip(e) {
                let ep: Vec<f64> = ep
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_f64().unwrap())
                    .collect();
                let mine: Vec<f64> = std::iter::once(p.x)
                    .chain(p.y.iter().copied())
                    .chain([p.angle])
                    .collect();
                assert!(
                    mine.iter().zip(&ep).all(|(a, b)| (a - b).abs() < 1e-6),
                    "{name}: {mine:?} vs {ep:?}"
                );
            }
        }
        println!(
            "{name}: {} staffs with {:?} points",
            staffs.len(),
            staffs.iter().map(|s| s.grid.len()).collect::<Vec<_>>()
        );
    }
}

#[test]
fn five_line_groups_match_homr() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let golden: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("lines.json")).unwrap()).unwrap();
    let image = image::open(dir.join("lines.png")).unwrap().to_luma8();
    let zones: Vec<(i64, i64)> = golden["zones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|z| (z[0].as_i64().unwrap(), z[1].as_i64().unwrap()))
        .collect();
    let found = staff::five_line_groups(&image, &zones, 14.);
    let expected = golden["boxes"].as_array().unwrap();
    assert_eq!(found.len(), expected.len());
    for (f, e) in found.iter().zip(expected) {
        assert!(same(&f.rect, e), "{:?} vs {e}", f.rect);
    }
}
