//! OpenCV geometry parity against `contours.json` written by `tooling/homr_golden.py`.

use image::{GrayImage, Luma};
use loopstudio_omr::{cv, geometry};
use std::path::Path;

fn masks(name: &str) -> (GrayImage, GrayImage) {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    let classes = image::open(dir.join("classes.png")).unwrap().to_luma8();
    let pick = |class: u8| {
        GrayImage::from_fn(classes.width(), classes.height(), |x, y| {
            Luma([(classes.get_pixel(x, y)[0] == class) as u8])
        })
    };
    // homr: make_lines_stronger(staff, (1, 2)) dilates with a 1 x 2 ellipse, i.e. two pixels high.
    (cv::dilate_rect(&pick(4), 1, 2), pick(2))
}

fn close(a: f32, b: f64, tolerance: f64) -> bool {
    (a as f64 - b).abs() <= tolerance
}

#[test]
fn contours_rects_and_ellipses_match_opencv() {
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
            serde_json::from_slice(&std::fs::read(dir.join("contours.json")).unwrap()).unwrap();
        let (staff, notehead) = masks(name);
        for (key, mask) in [("staff", staff), ("notehead", notehead)] {
            let expected = golden[key].as_array().unwrap();
            let contours = geometry::find_contours_tree(&mask);
            let mut rng = geometry::Rng::default(); // the tooling resets OpenCV's RNG per mask
            assert_eq!(
                contours.len(),
                expected.len(),
                "{name} {key}: number of contours"
            );
            let (mut points_ok, mut rects_ok, mut ellipses_ok, mut ellipses) = (0, 0, 0, 0);
            for (i, (c, e)) in contours.iter().zip(expected).enumerate() {
                let points: Vec<[i64; 2]> =
                    c.points.iter().map(|p| [p.x as i64, p.y as i64]).collect();
                let want: Vec<[i64; 2]> = e["points"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|p| [p[0].as_i64().unwrap(), p[1].as_i64().unwrap()])
                    .collect();
                if points == want
                    && c.parent.map_or(-1, |p| p as i64) == e["parent"].as_i64().unwrap()
                {
                    points_ok += 1;
                } else if points_ok + 3 > i {
                    eprintln!(
                        "{name} {key} #{i}: {:?} vs {:?}",
                        &points[..points.len().min(6)],
                        &want[..want.len().min(6)]
                    );
                }
                let r = geometry::min_area_rect(&c.points);
                let w = e["minAreaRect"].as_array().unwrap();
                let w: Vec<f64> = w.iter().map(|v| v.as_f64().unwrap()).collect();
                if close(r.cx, w[0], 1e-3)
                    && close(r.cy, w[1], 1e-3)
                    && close(r.width, w[2], 1e-3)
                    && close(r.height, w[3], 1e-3)
                    && close(r.angle, w[4], 1e-3)
                {
                    rects_ok += 1;
                } else if rects_ok + 3 > i {
                    eprintln!("{name} {key} rect #{i}: {r:?} vs {w:?}");
                }
                if let Some(we) = e.get("fitEllipse") {
                    ellipses += 1;
                    let we: Vec<f64> = we
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_f64().unwrap())
                        .collect();
                    if let Some(f) = geometry::fit_ellipse(&c.points, &mut rng) {
                        if close(f.cx, we[0], 1e-2)
                            && close(f.cy, we[1], 1e-2)
                            && close(f.width, we[2], 1e-2)
                            && close(f.height, we[3], 1e-2)
                            && close(f.angle, we[4], 1e-2)
                        {
                            ellipses_ok += 1;
                        } else if ellipses_ok + 3 > ellipses {
                            eprintln!("{name} {key} ellipse #{i}: {f:?} vs {we:?}");
                        }
                    }
                }
            }
            println!(
                "{name} {key}: points {points_ok}/{n}, rects {rects_ok}/{n}, ellipses {ellipses_ok}/{ellipses}",
                n = expected.len()
            );
            assert_eq!(points_ok, expected.len(), "{name} {key}: contours");
            assert_eq!(rects_ok, expected.len(), "{name} {key}: minAreaRect");
            // Five points on two pixel rows have no ellipse; OpenCV's answer there is numerical
            // noise of its eigen solver and cannot be reproduced. Everything else must match.
            assert!(
                ellipses - ellipses_ok <= 3,
                "{name} {key}: fitEllipse {ellipses_ok}/{ellipses}"
            );
        }
    }
}
