//! What a `.nam` file says about itself: who captured which gear, when and with what. Shown as
//! it stands. Nothing is sorted by it, since whole packs often carry one label for every file.

use super::store::{list_library, FileKind};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{LazyLock, Mutex},
};

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub name: Option<String>,
    /// Maker and model of the gear.
    pub gear: Option<String>,
    pub modeled_by: Option<String>,
    /// As written in the file: "amp", "pedal", "amp_cab" …
    pub gear_type: Option<String>,
    /// As written in the file: "clean", "crunch", "hi_gain" …
    pub tone_type: Option<String>,
    /// `YYYY-MM-DD`.
    pub date: Option<String>,
    pub trainer: Option<String>,
    /// From 0 to 1, how much the capture distorts by the trainer's reckoning.
    pub gain: Option<f64>,
    /// In dB.
    pub loudness: Option<f64>,
    /// Error of the capture against the real gear (0: none).
    pub esr: Option<f64>,
}

/// Only what is needed: the weights are skipped, not kept.
#[derive(Deserialize)]
struct Labelled {
    #[serde(default)]
    metadata: Option<Value>,
    #[serde(default)]
    config: Option<Container>,
}
#[derive(Deserialize)]
struct Container {
    #[serde(default)]
    submodels: Vec<Submodel>,
}
#[derive(Deserialize)]
struct Submodel {
    model: Labels,
}
#[derive(Deserialize)]
struct Labels {
    #[serde(default)]
    metadata: Option<Value>,
}

fn text(value: Option<&Value>) -> Option<String> {
    let text: String = value?.as_str()?.trim().chars().take(200).collect();
    (!text.is_empty()).then_some(text)
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|n| n.is_finite())
}

fn date(value: Option<&Value>) -> Option<String> {
    let value = value?;
    let part = |name: &str| value.get(name)?.as_u64();
    let (year, month, day) = (part("year")?, part("month")?, part("day")?);
    ((1..=12).contains(&month) && (1..=31).contains(&day))
        .then(|| format!("{year:04}-{month:02}-{day:02}"))
}

/// Maker and model; packs often repeat one in the other.
fn gear(make: Option<String>, model: Option<String>) -> Option<String> {
    match (make, model) {
        (Some(make), Some(model)) => {
            let starts = model.to_lowercase().starts_with(&make.to_lowercase());
            Some(if starts {
                model
            } else {
                format!("{make} {model}")
            })
        }
        (make, model) => make.or(model),
    }
}

/// Reads the facts from a file's content; empty where it has none.
pub fn read(bytes: &[u8]) -> Facts {
    let Ok(file) = serde_json::from_slice::<Labelled>(bytes) else {
        return Facts::default();
    };
    let filled = |m: &Value| m.as_object().is_some_and(|m| !m.is_empty());
    // A container (A2) keeps them with its models; the last is the full one.
    let inner = file
        .config
        .and_then(|config| config.submodels.into_iter().last());
    let Some(m) = file
        .metadata
        .filter(filled)
        .or_else(|| inner?.model.metadata.filter(filled))
    else {
        return Facts::default();
    };
    Facts {
        name: text(m.get("name")),
        gear: gear(text(m.get("gear_make")), text(m.get("gear_model"))),
        modeled_by: text(m.get("modeled_by")),
        gear_type: text(m.get("gear_type")),
        tone_type: text(m.get("tone_type")),
        date: date(m.get("date")),
        trainer: text(m.get("trainer")),
        gain: number(m.get("gain")),
        loudness: number(m.get("loudness")),
        esr: number(m.pointer("/training/validation_esr")),
    }
}

/// Facts by file id. A file is named by its content, so what was read once stays true.
static READ: LazyLock<Mutex<HashMap<String, Facts>>> = LazyLock::new(Default::default);

/// The facts of all amp models in the library, by id. Slow the first time.
pub fn of_library(dir: &Path) -> HashMap<String, Facts> {
    list_library(dir)
        .into_iter()
        .filter(|item| item.kind == FileKind::Model)
        .map(|item| {
            let known = READ
                .lock()
                .ok()
                .and_then(|read| read.get(&item.id).cloned());
            let facts = known.unwrap_or_else(|| match fs::read(&item.file) {
                Ok(bytes) => {
                    let facts = read(&bytes);
                    if let Ok(mut kept) = READ.lock() {
                        kept.insert(item.id.clone(), facts.clone());
                    }
                    facts
                }
                Err(_) => Facts::default(),
            });
            (item.id, facts)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_tells_what_it_says_about_itself() {
        let facts = read(include_bytes!("testdata/wavenet.nam"));
        assert_eq!(
            facts.gear.as_deref(),
            Some("Darkglass Electronics Microtubes 900 v2")
        );
        assert_eq!(facts.modeled_by.as_deref(), Some("Steve"));
        assert_eq!(facts.date.as_deref(), Some("2024-10-09"));
        assert_eq!(facts.tone_type.as_deref(), Some("clean"));
        assert!(facts.esr.is_some_and(|e| (e - 0.1334).abs() < 0.001));
        // A container: from its full model.
        let facts = read(include_bytes!("testdata/slimmable_container.nam"));
        assert_eq!(facts.modeled_by.as_deref(), Some("tone3000"));
    }

    #[test]
    fn missing_or_odd_labels_are_left_out() {
        for none in [
            "{}",
            "no json",
            r#"{"metadata":null}"#,
            r#"{"metadata":{}}"#,
        ] {
            assert_eq!(read(none.as_bytes()), Facts::default(), "{none}");
        }
        let odd = r#"{"metadata":{"name":" ","gear_make":"PEAVEY 6505","gear_model":"Peavey 6505 PLUS",
            "gain":"0.5","loudness":null,"date":{"year":2026,"month":13,"day":1}},
            "config":{"layers":[]},"weights":[1,2]}"#;
        assert_eq!(
            read(odd.as_bytes()),
            Facts {
                gear: Some("Peavey 6505 PLUS".into()),
                gain: Some(0.5),
                ..Default::default()
            }
        );
    }
}
