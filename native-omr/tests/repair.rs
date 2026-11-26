//! `repair_systems` on random pages (`repair.json` from `tooling/homr_golden.py`).

use loopstudio_omr::staff::{Staff, StaffPoint};
use loopstudio_omr::systems::{self, System};
use std::path::Path;

#[test]
fn repair_matches_homr() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/repair.json");
    let cases: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let mut failed = 0;
    for (n, case) in cases.as_array().unwrap().iter().enumerate() {
        let staffs: Vec<Staff> = case["staffs"]
            .as_array()
            .unwrap()
            .iter()
            .zip(case["grand"].as_array().unwrap())
            .map(|(grid, grand)| {
                let points = grid
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|p| {
                        let v: Vec<f64> = p
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v.as_f64().unwrap())
                            .collect();
                        StaffPoint::new(v[0], v[1..].to_vec(), 0.)
                    })
                    .collect();
                let mut staff = Staff::new(points);
                staff.is_grandstaff = grand.as_bool().unwrap();
                staff
            })
            .collect();
        let rows: Vec<System> = case["systems"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                System::new(
                    r.as_array()
                        .unwrap()
                        .iter()
                        .map(|i| staffs[i.as_u64().unwrap() as usize].clone())
                        .collect(),
                    Vec::new(),
                )
            })
            .collect();
        let repaired = systems::repair_systems(rows);
        let mine: Vec<Vec<(bool, usize, i64, i64)>> = repaired
            .iter()
            .map(|r| {
                r.staffs
                    .iter()
                    .map(|s| {
                        let source = staffs
                            .iter()
                            .position(|t| t.id == s.id)
                            .map_or(-1, |i| i as i64);
                        (
                            s.is_grandstaff,
                            s.grid.len(),
                            (s.min_y * 1000.).round() as i64,
                            source,
                        )
                    })
                    .collect()
            })
            .collect();
        let want: Vec<Vec<(bool, usize, i64, i64)>> = case["after"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                r.as_array()
                    .unwrap()
                    .iter()
                    .map(|s| {
                        (
                            s["grand"].as_bool().unwrap(),
                            s["points"].as_u64().unwrap() as usize,
                            (s["minY"].as_f64().unwrap() * 1000.).round() as i64,
                            s["source"].as_i64().unwrap(),
                        )
                    })
                    .collect()
            })
            .collect();
        if mine != want {
            failed += 1;
            if failed <= 3 {
                eprintln!("case {n}: {mine:?}\n   vs {want:?}");
            }
        }
    }
    assert_eq!(
        failed,
        0,
        "{failed} of {} cases differ",
        cases.as_array().unwrap().len()
    );
}
