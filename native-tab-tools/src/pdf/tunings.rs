//! Tuning presets (MIDI notes, string 1 = highest) and tuning labels.

/// Preset name and MIDI notes.
pub const TUNINGS: [(&str, &[i32]); 11] = [
    ("standard", &[64, 59, 55, 50, 45, 40]),
    ("drop_d", &[64, 59, 55, 50, 45, 38]),
    ("eb_standard", &[63, 58, 54, 49, 44, 39]),
    ("d_standard", &[62, 57, 53, 48, 43, 38]),
    ("drop_c", &[62, 57, 53, 48, 43, 36]),
    ("open_g", &[62, 59, 55, 50, 43, 38]),
    ("open_d", &[62, 57, 54, 50, 45, 38]),
    ("dadgad", &[62, 57, 55, 50, 45, 38]),
    ("standard_7", &[64, 59, 55, 50, 45, 40, 35]),
    ("bass_4", &[43, 38, 33, 28]),
    ("bass_5", &[43, 38, 33, 28, 23]),
];
/// Names printed instead of note letters ("Tuning: Drop D", "Stimmung: Halbton tiefer").
const NAMES: [(&str, &str); 28] = [
    ("standard", "standard"),
    ("standard tuning", "standard"),
    ("e standard", "standard"),
    ("padrão", "standard"),
    ("normal", "standard"),
    ("drop d", "drop_d"),
    ("dropped d", "drop_d"),
    ("eb standard", "eb_standard"),
    ("e flat standard", "eb_standard"),
    ("half step down", "eb_standard"),
    ("1/2 step down", "eb_standard"),
    ("½ step down", "eb_standard"),
    ("meio tom abaixo", "eb_standard"),
    ("halbton tiefer", "eb_standard"),
    ("einen halbton tiefer", "eb_standard"),
    ("1/2 ton tiefer", "eb_standard"),
    ("d standard", "d_standard"),
    ("whole step down", "d_standard"),
    ("full step down", "d_standard"),
    ("1 step down", "d_standard"),
    ("um tom abaixo", "d_standard"),
    ("ganzton tiefer", "d_standard"),
    ("einen ganzton tiefer", "d_standard"),
    ("1 ton tiefer", "d_standard"),
    ("drop c", "drop_c"),
    ("open g", "open_g"),
    ("open d", "open_d"),
    ("dadgad", "dadgad"),
];

fn preset(name: &str) -> &'static [i32] {
    TUNINGS.iter().find(|t| t.0 == name).map_or(&[], |t| t.1)
}
pub fn default_for(strings: usize) -> &'static [i32] {
    crate::score::tuning(strings as u8)
}
/// Labels (string 1 first) of a tuning given by name.
pub fn labels_of_name(name: &str) -> Option<Vec<String>> {
    const NOTES: [&str; 12] = [
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
    ];
    let found = NAMES.iter().find(|n| n.0 == name)?;
    Some(
        preset(found.1)
            .iter()
            .map(|m| NOTES[(m % 12) as usize].to_owned())
            .collect(),
    )
}

/// Pitch class of a label such as `e`, `Bb`, `F#` or the German `H`.
pub fn pitch_class(label: &str) -> Option<i32> {
    let mut chars = label.chars();
    let mut pitch: i32 = match chars.next()?.to_ascii_uppercase() {
        'C' => 0,
        'D' => 2,
        'E' => 4,
        'F' => 5,
        'G' => 7,
        'A' => 9,
        'B' | 'H' => 11,
        _ => return None,
    };
    for accidental in chars {
        pitch += match accidental {
            '#' => 1,
            'b' => -1,
            _ => return None,
        };
    }
    Some(pitch.rem_euclid(12))
}

/// MIDI notes for labels (string 1 first): a preset, or the nearest octave to standard tuning.
fn labels_to_midi(labels: &[String]) -> Option<Vec<i32>> {
    let classes: Vec<i32> = labels
        .iter()
        .map(|l| pitch_class(l))
        .collect::<Option<_>>()?;
    let known = TUNINGS.iter().find(|(_, midi)| {
        midi.len() == classes.len() && midi.iter().zip(&classes).all(|(m, c)| m % 12 == *c)
    });
    if let Some((_, midi)) = known {
        return Some(midi.to_vec());
    }
    if !(4..=7).contains(&labels.len()) {
        return None;
    }
    let nearest = |(base, class): (&i32, &i32)| {
        (base - 6..=base + 6)
            .filter(|m| m.rem_euclid(12) == *class)
            .min_by_key(|m| ((m - base).abs(), *m))
    };
    default_for(labels.len())
        .iter()
        .zip(&classes)
        .map(nearest)
        .collect()
}

/// Tuning for the labels found in the PDF; without usable labels standard tuning.
pub fn resolve(strings: usize, labels: &[String]) -> (Vec<i32>, Option<String>) {
    if labels.is_empty() {
        return (default_for(strings).to_vec(), None);
    }
    if labels.len() == strings
        && let Some(midi) = labels_to_midi(labels)
    {
        return (midi, None);
    }
    let printed = labels.join(" ");
    let warning = crate::trf!(
        "The tuning given in the PDF ({printed}) does not match the {strings} strings; standard tuning used.",
        "Die im PDF angegebene Stimmung ({printed}) passt nicht zu den {strings} Saiten; Standardstimmung verwendet."
    );
    (default_for(strings).to_vec(), Some(warning))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn labels(text: &str) -> Vec<String> {
        text.split(' ').map(str::to_owned).collect()
    }
    #[test]
    fn labels_give_presets_and_free_tunings() {
        assert_eq!(resolve(6, &labels("e B G D A D")).0, preset("drop_d"));
        assert_eq!(resolve(6, &labels("e H G D A E")).0, preset("standard"));
        assert_eq!(resolve(4, &labels("G D A E")).0, preset("bass_4"));
        assert_eq!(
            resolve(6, &labels("E C G D A E")).0,
            [64, 60, 55, 50, 45, 40]
        );
        assert!(resolve(6, &labels("G D A E")).1.is_some());
        assert_eq!(labels_of_name("drop d").unwrap()[5], "D");
    }
}
