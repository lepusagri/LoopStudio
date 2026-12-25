use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Note {
    pub string: u8,
    pub fret: u8,
    pub dead: bool,
    /// Continues the same note from the previous beat (tie destination), e.g. "(13)".
    #[serde(default)]
    pub tied: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Beat {
    pub value: u8,
    pub dotted: bool,
    pub tuplet: Option<(u8, u8)>,
    pub notes: Vec<Note>,
}
impl Default for Beat {
    fn default() -> Self {
        Self {
            value: 4,
            dotted: false,
            tuplet: None,
            notes: vec![],
        }
    }
}
impl Beat {
    pub fn ticks(&self) -> f64 {
        3840. / self.value as f64
            * if self.dotted { 1.5 } else { 1. }
            * self
                .tuplet
                .map_or(1., |(enters, times)| times as f64 / enters as f64)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Bar {
    pub numerator: u8,
    pub denominator: u8,
    pub beats: Vec<Beat>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Score {
    pub title: String,
    pub tempo: u16,
    pub capo: u8,
    /// Number of strings (lines) of the tablature: 4 or 5 for bass, 6 or 7 for guitar.
    #[serde(default = "six")]
    pub strings: u8,
    pub bars: Vec<Bar>,
    pub warnings: Vec<String>,
}
fn six() -> u8 {
    6
}
/// Standard tuning as MIDI notes, highest string first.
pub fn tuning(strings: u8) -> &'static [i32] {
    match strings {
        4 => &[43, 38, 33, 28],
        5 => &[43, 38, 33, 28, 23],
        7 => &[64, 59, 55, 50, 45, 40, 35],
        _ => &[64, 59, 55, 50, 45, 40],
    }
}
/// Bass tablature (4 or 5 strings)?
pub fn is_bass(strings: u8) -> bool {
    strings <= 5
}
/// Choose the line count of the tablature from the systems found (`found`, one entry per
/// system). With a fixed choice only systems with exactly that many lines are kept; automatic
/// detection takes the most frequent count (ties: 6, 7, 4, 5). Returns the count and how many
/// systems were left out. Never invents a missing string.
pub fn choose_strings(found: &[usize], wanted: Option<u8>) -> Result<(u8, usize)> {
    let usable = |n: usize| (4..=7).contains(&n);
    let chosen = match wanted {
        Some(w) => {
            validate_strings(w)?;
            w
        }
        None => {
            let Some(best) = [6u8, 7, 4, 5]
                .into_iter()
                .map(|s| (s, found.iter().filter(|&&n| n == s as usize).count()))
                .filter(|(_, count)| *count > 0)
                .max_by_key(|(s, count)| (*count, [5u8, 4, 7, 6].iter().position(|p| p == s)))
            else {
                bail!(crate::tr!(
                    "No tablature recognised. Please crop all string lines including the numbers and a little free margin.",
                    "Keine Tabulatur erkannt. Bitte alle Saitenlinien einschließlich Zahlen und etwas freien Randes ausschneiden."
                ));
            };
            best.0
        }
    };
    let kept = found.iter().filter(|&&n| n == chosen as usize).count();
    if kept == 0 {
        bail!(crate::trf!(
            "No tablature with {chosen} strings found. Please crop all string lines completely or change the string choice.",
            "Keine Tabulatur mit {chosen} Saiten gefunden. Bitte alle Saitenlinien vollständig ausschneiden oder die Saitenauswahl ändern."
        ));
    }
    let ignored = found
        .iter()
        .filter(|&&n| usable(n) && n != chosen as usize)
        .count();
    Ok((chosen, ignored))
}
pub fn validate_strings(strings: u8) -> Result<()> {
    ensure!(
        (4..=7).contains(&strings),
        "{}",
        crate::trf!(
            "Please choose automatic detection or 4 to 7 strings.",
            "Bitte automatische Erkennung oder 4 bis 7 Saiten wählen."
        )
    );
    Ok(())
}
/// Warning for systems with another line count that were left out.
pub fn ignored_warning(strings: u8, ignored: usize) -> Option<String> {
    (ignored > 0).then(|| crate::trf!(
        "{strings} strings: {ignored} systems with a different number of lines left out (e.g. normal staves).",
        "{strings} Saiten: {ignored} Systeme mit anderer Linienzahl ausgeschlossen (z. B. normale Notensysteme)."
    ))
}
impl Score {
    pub fn new(title: &str, tempo: u16) -> Result<Self> {
        ensure!(
            (20..=400).contains(&tempo),
            "{}",
            crate::trf!(
                "The tempo must be between 20 and 400 BPM.",
                "Tempo muss zwischen 20 und 400 BPM liegen."
            )
        );
        Ok(Self {
            title: title.into(),
            tempo,
            capo: 0,
            strings: 6,
            bars: vec![],
            warnings: vec![],
        })
    }
    pub fn note_count(&self) -> usize {
        self.bars
            .iter()
            .flat_map(|b| &b.beats)
            .map(|b| b.notes.len())
            .sum()
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.bars.is_empty() && self.bars.len() <= 500,
            "{}",
            crate::trf!(
                "At most 500 bars per job.",
                "Maximal 500 Takte pro Auftrag."
            )
        );
        ensure!(
            (20..=400).contains(&self.tempo) && self.capo <= 24 && (4..=7).contains(&self.strings),
            "{}",
            crate::trf!(
                "Invalid tempo or capo.",
                "Ungültiges Tempo oder Kapodaster."
            )
        );
        ensure!(
            (1..=10000).contains(&self.note_count()),
            "{}",
            crate::trf!(
                "No playable notes or more than 10,000 notes recognised.",
                "Keine spielbaren Noten oder mehr als 10.000 Noten erkannt."
            )
        );
        let mut events = 0;
        for bar in &self.bars {
            validate_meter(bar.numerator, bar.denominator)?;
            events += bar.beats.len();
            ensure!(
                events <= 10000,
                "{}",
                crate::trf!(
                    "At most 10,000 events per job.",
                    "Maximal 10.000 Ereignisse pro Auftrag."
                )
            );
            for beat in &bar.beats {
                ensure!(
                    [1, 2, 4, 8, 16, 32, 64].contains(&beat.value),
                    "{}",
                    crate::trf!("Unsupported note value.", "Nicht unterstützter Notenwert.")
                );
                if let Some((n, d)) = beat.tuplet {
                    ensure!(
                        matches!(
                            (n, d),
                            (3, 2)
                                | (5, 4)
                                | (6, 4)
                                | (7, 4)
                                | (9, 8)
                                | (10, 8)
                                | (11, 8)
                                | (12, 8)
                                | (13, 8)
                        ),
                        "{}",
                        crate::trf!(
                            "Unsupported tuplet division.",
                            "Nicht unterstützte Tuplet-Aufteilung."
                        )
                    );
                }
                let mut used = BTreeSet::new();
                for note in &beat.notes {
                    ensure!(
                        (1..=self.strings).contains(&note.string)
                            && note.fret <= 36
                            && used.insert(note.string),
                        "{}",
                        crate::trf!(
                            "Invalid or duplicate string position in the result.",
                            "Ungültige oder doppelte Saitenposition im Ergebnis."
                        )
                    );
                }
            }
        }
        Ok(())
    }
    pub fn report(&self) -> serde_json::Value {
        let mut warnings = self.warnings.clone();
        let incomplete: Vec<_> = self
            .bars
            .iter()
            .enumerate()
            .filter(|(_, bar)| {
                (bar.beats.iter().map(Beat::ticks).sum::<f64>()
                    - bar.numerator as f64 * 3840. / bar.denominator as f64)
                    .abs()
                    > 0.5
            })
            .map(|(i, _)| (i + 1).to_string())
            .collect();
        if !incomplete.is_empty() {
            warnings.push(crate::trf!(
                "Bars {} are not filled correctly: check the result against the image.",
                "Abweichende Taktfüllung in Takten {}: Ergebnis gegen das Bild prüfen.",
                incomplete.join(", ")
            ));
        }
        serde_json::json!({"notes":self.note_count(),"bars":self.bars.len(),"measures":self.bars.len(),"warnings":warnings})
    }
}
pub fn validate_meter(n: u8, d: u8) -> Result<()> {
    ensure!(
        (1..=32).contains(&n) && [1, 2, 4, 8, 16, 32].contains(&d),
        "{}",
        crate::trf!("Invalid time signature.", "Ungültige Taktart.")
    );
    Ok(())
}

// Tabbox numbers strings from low to high; GP5 numbers them from high to low.
pub fn tokens_to_score(tokens: &[String], bpm: u16, title: &str) -> Result<Score> {
    ensure!(
        tokens.len() <= 10000,
        "{}",
        crate::trf!("Too many OMR symbols.", "Zu viele OMR-Symbole.")
    );
    let mut score = Score::new(title, bpm)?;
    let (mut numerator, mut denominator) = (4, 4);
    let mut bar: Option<Bar> = None;
    let mut beat: Option<Beat> = None;
    let mut unknown = BTreeSet::new();
    fn flush_beat(beat: &mut Option<Beat>, bar: &mut Option<Bar>, n: u8, d: u8) {
        if let Some(beat) = beat.take() {
            bar.get_or_insert_with(|| Bar {
                numerator: n,
                denominator: d,
                beats: vec![],
            })
            .beats
            .push(beat);
        }
    }
    for token in tokens {
        if token == "<UNK>" {
            bail!(crate::tr!(
                "The OMR model recognised an unknown symbol. Check the raw data.",
                "Das OMR-Modell hat ein unbekanntes Symbol erkannt. Rohdaten prüfen."
            ));
        }
        if token.starts_with('<') {
            continue;
        }
        match token.as_str() {
            "BAR" | "END_BAR" => {
                flush_beat(&mut beat, &mut bar, numerator, denominator);
                if let Some(bar) = bar.take() {
                    score.bars.push(bar);
                }
                if token == "BAR" {
                    bar = Some(Bar {
                        numerator,
                        denominator,
                        beats: vec![],
                    });
                }
                ensure!(
                    score.bars.len() <= 500,
                    "{}",
                    crate::trf!("At most 500 bars.", "Maximal 500 Takte.")
                );
            }
            "BEAT" => {
                flush_beat(&mut beat, &mut bar, numerator, denominator);
                beat = Some(Beat::default());
            }
            "REST" => {
                ensure!(
                    beat.as_ref().is_none_or(|b| b.notes.is_empty()),
                    "{}",
                    crate::trf!(
                        "Rest and notes in the same beat.",
                        "Pause und Noten im selben Beat."
                    )
                );
                beat.get_or_insert_default();
            }
            _ => {
                if let Some(v) = token.strip_prefix("TS_") {
                    flush_beat(&mut beat, &mut bar, numerator, denominator);
                    let (n, d) = v.split_once('_').ok_or_else(|| {
                        anyhow::anyhow!(crate::tr!("Invalid time signature.", "Ungültige Taktart."))
                    })?;
                    numerator = n.parse()?;
                    denominator = d.parse()?;
                    validate_meter(numerator, denominator)?;
                    if let Some(bar) = bar.as_mut() {
                        if bar.beats.is_empty() {
                            bar.numerator = numerator;
                            bar.denominator = denominator;
                        }
                    }
                } else if let Some(v) = token.strip_prefix("CAPO_") {
                    score.capo = v.parse()?;
                } else if let Some(v) = token
                    .strip_prefix("TEMPO_")
                    .filter(|v| v.chars().all(|c| c.is_ascii_digit()))
                {
                    score.tempo = v.parse()?;
                } else if let Some(v) = token.strip_prefix("DUR_") {
                    beat.get_or_insert_default().value = v.parse()?;
                } else if let Some(v) = token.strip_prefix("DOTS_") {
                    let dots: u8 = v.parse()?;
                    ensure!(
                        dots <= 1,
                        "{}",
                        crate::trf!(
                            "Unsupported note value: multiple dots.",
                            "Nicht unterstützter Notenwert: mehrere Punktierungen."
                        )
                    );
                    beat.get_or_insert_default().dotted = dots == 1;
                } else if let Some(v) = token.strip_prefix("TUPLET_") {
                    let (n, d) = v.split_once('_').ok_or_else(|| {
                        anyhow::anyhow!(crate::tr!("Invalid tuplet.", "Ungültiges Tuplet."))
                    })?;
                    beat.get_or_insert_default().tuplet = Some((n.parse()?, d.parse()?));
                } else if let Some(v) = token.strip_prefix("N_S") {
                    let (string, fret) = v.split_once("_F").ok_or_else(|| {
                        anyhow::anyhow!(crate::tr!("Invalid note.", "Ungültige Note."))
                    })?;
                    let string: u8 = string.parse()?;
                    ensure!(
                        (1..=6).contains(&string),
                        "{}",
                        crate::trf!("Invalid string.", "Ungültige Saite.")
                    );
                    beat.get_or_insert_default().notes.push(Note {
                        string: 7 - string,
                        fret: if fret == "X" { 0 } else { fret.parse()? },
                        dead: fret == "X",
                        tied: false,
                    });
                } else {
                    unknown.insert(token.clone());
                }
            }
        }
    }
    flush_beat(&mut beat, &mut bar, numerator, denominator);
    if let Some(bar) = bar {
        score.bars.push(bar);
    }
    score.warnings.push(crate::tr!("Experimental image recognition: check the result before using it. The tuning is standard tuning unless a capo was recognised.", "Experimentelle Bilderkennung: Ergebnis vor Verwendung prüfen. Stimmung ist Standardstimmung, sofern kein Kapodaster erkannt wurde.").into());
    if !unknown.is_empty() {
        score.warnings.push(crate::trf!(
            "Playing techniques/repeats not fully taken over: {}",
            "Nicht vollständig übernommene Spieltechniken/Wiederholungen: {}",
            unknown.into_iter().collect::<Vec<_>>().join(", ")
        ));
    }
    score.validate()?;
    Ok(score)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(s: &str) -> Result<Score> {
        tokens_to_score(
            &s.split_whitespace().map(str::to_owned).collect::<Vec<_>>(),
            120,
            "Test",
        )
    }
    #[test]
    fn string_mapping_and_dead_notes() {
        let s = parse("BAR BEAT DUR_1 N_S1_F3 N_S2_FX N_S6_F2 END_BAR").unwrap();
        assert_eq!(
            s.bars[0].beats[0].notes,
            vec![
                Note {
                    string: 6,
                    fret: 3,
                    dead: false,
                    tied: false
                },
                Note {
                    string: 5,
                    fret: 0,
                    dead: true,
                    tied: false
                },
                Note {
                    string: 1,
                    fret: 2,
                    dead: false,
                    tied: false
                }
            ]
        );
        assert_eq!(s.report()["notes"], 3);
        assert_eq!(s.report()["warnings"].as_array().unwrap().len(), 1);
    }
    #[test]
    fn rejects_invalid_output() {
        for s in [
            "BAR BEAT DUR_4 N_S7_F0",
            "BAR BEAT DUR_4 N_S1_F40",
            "BAR BEAT DUR_4 N_S1_F2 N_S1_F3",
            "BAR BEAT DUR_4 DOTS_2 N_S1_F0",
            "BAR BEAT DUR_4 REST",
            "<UNK>",
            "BAR BEAT DUR_4 TUPLET_0_2 N_S1_F0",
        ] {
            assert!(parse(s).is_err(), "{s}");
        }
    }
    #[test]
    fn reports_incomplete_bars_and_techniques() {
        let s = parse("BAR BEAT DUR_4 DOTS_1 N_S1_F3 NTECH_SLIDE END_BAR").unwrap();
        let warnings = s.report()["warnings"].to_string();
        assert!(warnings.contains("not filled correctly"));
        assert!(warnings.contains("NTECH_SLIDE"));
    }
    #[test]
    fn string_count_choice() {
        // Fixed choice keeps only matching systems; a five-line staff is left out.
        assert_eq!(choose_strings(&[6, 5, 6], Some(6)).unwrap(), (6, 1));
        assert_eq!(choose_strings(&[4, 5, 4], Some(4)).unwrap(), (4, 1));
        assert!(choose_strings(&[6, 5], Some(7)).is_err());
        assert!(choose_strings(&[6], Some(3)).is_err());
        // Automatic: majority, ties prefer guitar (6, then 7) over bass.
        assert_eq!(choose_strings(&[7, 7, 5], None).unwrap(), (7, 1));
        assert_eq!(choose_strings(&[5, 6], None).unwrap(), (6, 1));
        assert_eq!(choose_strings(&[5, 4], None).unwrap(), (4, 1));
        assert_eq!(choose_strings(&[5, 5, 9], None).unwrap(), (5, 0));
        assert!(choose_strings(&[3, 9], None).is_err());
    }
    #[test]
    fn notes_must_fit_the_string_count() {
        let mut s = parse("BAR BEAT DUR_1 N_S1_F3 END_BAR").unwrap();
        s.strings = 4;
        assert!(s.validate().is_err(), "string 6 on a four-string bass");
        s.bars[0].beats[0].notes[0].string = 4;
        assert!(s.validate().is_ok());
        s.strings = 8;
        assert!(s.validate().is_err());
    }
    #[test]
    fn meter_and_tuplets() {
        let s = parse("TS_6_8 BAR BEAT DUR_4 DOTS_1 N_S1_F0 BEAT DUR_4 DOTS_1 N_S2_F0 END_BAR")
            .unwrap();
        assert_eq!(s.bars[0].numerator, 6);
        assert!(!s.report()["warnings"].to_string().contains("Taktfüllung"));
    }
}
