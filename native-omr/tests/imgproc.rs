//! OpenCV image operations against `opencv.json` from `tooling/homr_golden.py`.

use image::{GrayImage, Luma};
use loopstudio_omr::{delaunay::Subdiv2D, imgproc};
use serde_json::Value;
use std::path::Path;

fn data() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/opencv.json");
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn image(v: &Value) -> GrayImage {
    let rows = v.as_array().unwrap();
    let (h, w) = (rows.len() as u32, rows[0].as_array().unwrap().len() as u32);
    GrayImage::from_fn(w, h, |x, y| {
        Luma([rows[y as usize][x as usize].as_u64().unwrap() as u8])
    })
}

fn pair(v: &Value) -> (f64, f64) {
    (v[0].as_f64().unwrap(), v[1].as_f64().unwrap())
}

#[test]
fn resize_matches_opencv() {
    for (i, case) in data()["resize"].as_array().unwrap().iter().enumerate() {
        let (w, h) = pair(&case["size"]);
        let out = imgproc::resize_linear(&image(&case["image"]), w as u32, h as u32);
        assert_eq!(out, image(&case["out"]), "resize case {i}");
    }
}

#[test]
fn affine_warp_matches_opencv() {
    for (i, case) in data()["warp"].as_array().unwrap().iter().enumerate() {
        let tri = |key: &str| -> [(f32, f32); 3] {
            let p: Vec<(f32, f32)> = case[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| {
                    let (x, y) = pair(v);
                    (x as f32, y as f32)
                })
                .collect();
            [p[0], p[1], p[2]]
        };
        let m = imgproc::affine_transform(&tri("src"), &tri("dst")).unwrap();
        let want: Vec<f64> = case["m"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect();
        for (a, b) in m.iter().zip(&want) {
            assert!(
                (a - b).abs() <= 1e-9 * b.abs().max(1.),
                "matrix case {i}: {m:?} vs {want:?}"
            );
        }
        let (w, h) = pair(&case["size"]);
        let out = imgproc::warp_affine(&image(&case["image"]), &m, w as u32, h as u32, 1);
        assert_eq!(out, image(&case["out"]), "warp case {i}");
    }
}

#[test]
fn fill_convex_poly_matches_opencv() {
    for (i, case) in data()["fill"].as_array().unwrap().iter().enumerate() {
        let (w, h) = pair(&case["size"]);
        let mut mask = GrayImage::new(w as u32, h as u32);
        let pts: Vec<(i64, i64)> = case["points"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| {
                let (x, y) = pair(v);
                (x as i64, y as i64)
            })
            .collect();
        imgproc::fill_convex_poly(&mut mask, &pts, 255);
        assert_eq!(mask, image(&case["out"]), "fill case {i}: {pts:?}");
    }
}

#[test]
fn delaunay_matches_opencv() {
    for (i, case) in data()["delaunay"].as_array().unwrap().iter().enumerate() {
        let r: Vec<i64> = case["rect"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap())
            .collect();
        let mut subdiv = Subdiv2D::new((r[0], r[1], r[2], r[3]));
        for p in case["points"].as_array().unwrap() {
            let (x, y) = pair(p);
            subdiv.insert((x as f32, y as f32));
        }
        let mine: Vec<[f64; 6]> = subdiv
            .triangles()
            .iter()
            .map(|t| {
                [
                    t[0].0 as f64,
                    t[0].1 as f64,
                    t[1].0 as f64,
                    t[1].1 as f64,
                    t[2].0 as f64,
                    t[2].1 as f64,
                ]
            })
            .collect();
        let want: Vec<[f64; 6]> = case["triangles"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                let v: Vec<f64> = t
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_f64().unwrap())
                    .collect();
                [v[0], v[1], v[2], v[3], v[4], v[5]]
            })
            .collect();
        assert_eq!(mine, want, "delaunay case {i}");
    }
}
