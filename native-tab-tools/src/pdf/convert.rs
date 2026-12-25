//! From the pages of a PDF to a GP5 file and its report.
use super::gp5::{self, DEFAULT_VELOCITY, SongInfo};
use super::metadata::{self, Metadata};
use super::model::*;
use super::reader::{DocumentInfo, Page};
use super::{engraved, rhythm, text_tab, tunings};
use anyhow::{Result, ensure};
use rhythm::{rest_bar, rest_count_at, rests, signature_units};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const MAX_EVENTS: usize = 10_000;
const MAX_MEASURES: usize = 500;

/// Choices made in the app; `None` means "as printed".
#[derive(Clone, Copy, Debug)]
pub struct Options<'a> {
    pub track_name: &'a str,
    /// Title of the song if none is printed.
    pub title: &'a str,
    pub bpm: u16,
    pub meter: Option<(u8, u8)>,
    pub strings: Option<u8>,
}
pub struct Converted {
    pub gp5: Vec<u8>,
    pub report: Value,
}

/// Tab systems and metadata of a document.
#[derive(Default)]
pub struct Parsed {
    pub systems: Vec<TabSystem>,
    pub metadata: Metadata,
    pub warnings: Vec<String>,
}
/// Reads text and engraved tablature from the pages. Also returns the indices of pages that
/// hold a picture or drawn lines but no notes as text: they have to be read as images.
pub fn parse(pages: &[Page], info: &DocumentInfo) -> (Parsed, Vec<usize>) {
    let mut parsed = Parsed::default();
    let mut pictures = vec![];
    for (index, page) in pages.iter().enumerate() {
        let (mut found, warning) = text_tab::extract(page);
        parsed.warnings.extend(warning);
        if found.is_empty() {
            found = engraved::extract(page, Source::Engraved);
        }
        let outlines = page.chars.is_empty() && page.has_drawn_lines();
        if found.iter().all(|s| s.events.is_empty()) && (page.images > 0 || outlines) {
            pictures.push(index);
        } else {
            parsed.systems.extend(found);
        }
    }
    if let Some(first) = pages.first() {
        parsed.metadata = metadata::detect(first, info);
    }
    (parsed, pictures)
}

/// Keeps the systems with the chosen (or most frequent) number of strings.
fn main_systems(
    systems: Vec<TabSystem>,
    wanted: Option<u8>,
    warnings: &mut Vec<String>,
) -> Result<(usize, Vec<TabSystem>)> {
    // Empty engraved staves may be standard notation: only staves with notes count.
    let counts: Vec<usize> = systems
        .iter()
        .filter(|s| !s.events.is_empty())
        .map(|s| s.strings)
        .collect();
    ensure!(
        !counts.is_empty(),
        "{}",
        crate::tr!(
            "No tablature with recognised notes found.",
            "Keine Tabulatur mit erkannten Noten gefunden."
        )
    );
    let (strings, ignored) = crate::score::choose_strings(&counts, wanted)?;
    warnings.extend(crate::score::ignored_warning(strings, ignored));
    let strings = usize::from(strings);
    Ok((
        strings,
        systems
            .into_iter()
            .filter(|s| s.strings == strings)
            .collect(),
    ))
}

/// A hairpin, possibly drawn over several lines: (system, x0, x1) per line.
struct Ramp {
    direction: i32,
    parts: Vec<(usize, f64, f64)>,
    from: f64,
    to: f64,
}
fn hairpin_ramps(systems: &[TabSystem]) -> Vec<Ramp> {
    let mut ramps: Vec<Ramp> = vec![];
    for (index, system) in systems.iter().enumerate() {
        for &(x0, x1, direction) in &system.hairpins {
            // One that runs to the end of a line and goes on at the start of the next.
            if let Some(last) = ramps.last_mut()
                && let Some(&(line, _, end)) = last.parts.last()
                && last.direction == direction
                && line + 1 == index
                && end >= systems[line].end_x - 6. * systems[line].char_width
                && x0 <= system.start_x + 6. * systems[line].char_width
            {
                last.parts.push((index, x0, x1));
                continue;
            }
            ramps.push(Ramp {
                direction,
                parts: vec![(index, x0, x1)],
                from: 0.,
                to: 0.,
            });
        }
    }
    ramps
}

/// Each dynamic mark sets the velocity of the notes after it; a hairpin moves gradually to the
/// next mark, or two levels up / down when none follows.
fn apply_dynamics(systems: &mut [TabSystem]) {
    let mut marks: Vec<(usize, f64, u8)> = vec![];
    for (i, system) in systems.iter().enumerate() {
        marks.extend(system.dynamics.iter().map(|(x, v)| (i, *x, *v)));
    }
    let not_after = |a: (usize, f64), b: (usize, f64)| a.0 < b.0 || (a.0 == b.0 && a.1 <= b.1);
    let mut ramps = hairpin_ramps(systems);
    for ramp in &mut ramps {
        let (first, x0, _) = ramp.parts[0];
        let (last, _, x1) = ramp.parts[ramp.parts.len() - 1];
        let slack = 2. * systems[first].char_width;
        let before = marks
            .iter()
            .rfind(|m| not_after((m.0, m.1), (first, x0 + slack)));
        ramp.from = f64::from(before.map_or(DEFAULT_VELOCITY, |m| m.2));
        let after = marks
            .iter()
            .find(|m| not_after((last, x1 - slack), (m.0, m.1)) && m.0 <= last + 1);
        ramp.to = match after {
            Some(mark) => f64::from(mark.2),
            None => (ramp.from + 32. * f64::from(ramp.direction)).clamp(15., 127.),
        };
        if after.is_none() {
            marks.push((last, x1, ramp.to as u8)); // the level reached stays
        }
    }
    marks.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)));
    let ramped = |index: usize, x: f64, width: f64| {
        ramps.iter().find_map(|ramp| {
            let total: f64 = ramp.parts.iter().map(|p| p.2 - p.1).sum();
            let mut done = 0.;
            for &(i, x0, x1) in &ramp.parts {
                if i == index && (x0 - width..=x1).contains(&x) {
                    let t = ((done + x - x0) / total).clamp(0., 1.);
                    let velocity = ramp.from + (ramp.to - ramp.from) * t;
                    // GP5 keeps 8 levels, 16 apart.
                    return Some(15 + 16 * ((velocity - 15.) / 16.).round_ties_even() as u8);
                }
                done += x1 - x0;
            }
            None
        })
    };
    for (index, system) in systems.iter_mut().enumerate() {
        let width = system.char_width;
        for event in &mut system.events {
            let current = marks
                .iter()
                .rfind(|m| not_after((m.0, m.1), (index, event.x + width)));
            event.technique.velocity = ramped(index, event.x, width).or(current.map(|m| m.2));
        }
    }
}

/// Printed lyrics as (bar, position in the bar, syllable, joins the next).
type Syllable = (usize, f64, String, bool);
fn lyric_syllables(systems: &[TabSystem]) -> Vec<Syllable> {
    let mut syllables = vec![];
    let mut last_bar = 0;
    // Bar number of the bar containing x, counting on from `previous` where none is printed.
    let bar_of = |system: &TabSystem, x: f64, previous: usize| {
        let numbered = system.bar_numbers.len() + 1 == system.bars.len();
        let (mut number, mut span) = (previous, 1);
        for (i, bar) in system.bars.windows(2).enumerate() {
            let known = system
                .bar_numbers
                .get(i)
                .copied()
                .flatten()
                .filter(|_| numbered);
            number = known.map_or(number + span, |n| n as usize);
            span = rest_count_at(system, bar[0]) as usize;
            if x < bar[1] {
                return number;
            }
        }
        number.max(previous)
    };
    for system in systems {
        let mut lyrics = system.lyrics.clone();
        lyrics.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (x, syllable, joins) in lyrics {
            last_bar = bar_of(system, x, last_bar);
            syllables.push((
                last_bar,
                rhythm::position_in_bar(&system.bars, x),
                syllable,
                joins,
            ));
        }
        if let Some(end) = system.bars.last() {
            last_bar = bar_of(system, *end, last_bar);
        }
    }
    syllables
}

/// A silent track with a short note on each syllable: Guitar Pro shows lyrics only on played
/// notes, and the tab may rest while someone sings.
fn vocal_track(syllables: &[Syllable], measures: &[ScoreMeasure]) -> Track {
    let mut by_bar: BTreeMap<usize, Vec<f64>> = BTreeMap::new();
    for (bar, position, ..) in syllables {
        by_bar.entry(*bar).or_default().push(*position);
    }
    let bar = |(index, source): (usize, &ScoreMeasure)| {
        let units = signature_units(source.time_signature.unwrap_or((4, 4)));
        let positions = by_bar.get(&(index + 1)).map_or(&[][..], Vec::as_slice);
        let grid = if positions.len() as u32 <= units / 2 {
            2
        } else {
            1
        };
        let mut onsets: Vec<u32> = vec![];
        for position in positions {
            let steps = (position * f64::from(units) / f64::from(grid)).round_ties_even() as u32;
            let mut onset = (steps * grid).min(units - grid);
            if let Some(last) = onsets.last().filter(|last| onset <= **last) {
                onset = last + grid;
            }
            if onset < units {
                onsets.push(onset); // more syllables than slots: the rest share the last note
            }
        }
        let mut beats = rests(onsets.first().copied().unwrap_or(units));
        for (i, onset) in onsets.iter().enumerate() {
            let end = onsets.get(i + 1).copied().unwrap_or(units);
            let mut parts = rests(end - onset);
            parts[0].notes = vec![ScoreNote {
                string: 1,
                ..ScoreNote::default()
            }];
            beats.extend(parts); // no ties: they would take a syllable
        }
        ScoreMeasure {
            beats,
            time_signature: source.time_signature,
            ..ScoreMeasure::default()
        }
    };
    Track {
        name: crate::tr!("Vocals (lyrics)", "Gesang (Text)").into(),
        tuning: tunings::default_for(6).to_vec(),
        measures: measures.iter().enumerate().map(bar).collect(),
        instrument: 53, // Voice Oohs; the track is muted anyway
        muted: true,
    }
}

/// First bar and text in Guitar Pro's lyric syntax: each played beat takes the next chunk, an
/// extra space skips a beat, "+" keeps two words on one beat, "-" ends a syllable in a word.
fn lyrics_text(syllables: &[Syllable], track: &Track) -> Option<(usize, String)> {
    let start = syllables.first()?.0.max(1);
    let mut beats: Vec<(usize, f64)> = vec![];
    for (index, measure) in track.measures.iter().enumerate().skip(start - 1) {
        let total = f64::from(measure.thirds().max(1));
        let mut onset = 0;
        for beat in &measure.beats {
            if !beat.is_rest() {
                beats.push((index + 1, f64::from(onset) / total));
            }
            onset += beat.thirds();
        }
    }
    let mut chunks: Vec<Vec<(String, bool)>> = vec![vec![]; beats.len()];
    let mut previous: Option<(usize, bool)> = None;
    for (bar, position, text, joins) in syllables {
        let text: String = text
            .chars()
            .filter(|c| !c.is_whitespace() && !"[]+-".contains(*c))
            .collect();
        if text.is_empty() {
            continue;
        }
        let distance = |i: &usize| (beats[*i].1 - position).abs();
        let in_bar = (0..beats.len())
            .filter(|i| beats[*i].0 == *bar)
            .min_by(|a, b| distance(a).total_cmp(&distance(b)));
        // After "-" no beat can be skipped, so the rest of a word goes on the next note.
        let target = match previous {
            Some((p, true)) => (p + 1).min(beats.len() - 1),
            Some((p, false)) => match in_bar {
                Some(i) => i.max(p),
                None => continue,
            },
            None => match in_bar {
                Some(i) => i,
                None => continue,
            },
        };
        chunks[target].push((text, *joins));
        previous = Some((target, *joins));
    }
    let first = chunks.iter().position(|c| !c.is_empty())?;
    let last = chunks.iter().rposition(|c| !c.is_empty())?;
    let start_bar = beats[first].0;
    let skipped = beats[..first].iter().filter(|b| b.0 == start_bar).count();
    let mut text = " ".repeat(skipped);
    for (i, chunk) in chunks.iter().enumerate().take(last + 1).skip(first) {
        let mut joined = false;
        for (k, (syllable, joins)) in chunk.iter().enumerate() {
            if k > 0 && !joined {
                text.push('+');
            }
            text.push_str(syllable);
            joined = *joins;
        }
        if joined {
            text.push('-');
        } else if i < last {
            text.push(' ');
        }
    }
    Some((start_bar, text))
}

/// Puts each bar at its printed number and fills gaps with rests; returns the missing numbers.
/// Without usable numbering the measures stay as they are.
fn align_by_numbers(measures: &mut Vec<ScoreMeasure>, signature: (u8, u8)) -> Vec<usize> {
    let numbered = measures.iter().filter(|m| m.number.is_some()).count();
    let highest = measures.iter().filter_map(|m| m.number).max().unwrap_or(0) as usize;
    // A number far beyond the bars read is a misreading.
    if (numbered as f64) < 0.8 * measures.len() as f64 || highest > 2 * measures.len() + 64 {
        return vec![];
    }
    let mut targets = vec![];
    let mut position = 0;
    for measure in measures.iter() {
        let target = measure.number.map_or(position + 1, |n| n as usize);
        if target <= position {
            return vec![];
        }
        targets.push(target);
        position = target;
    }
    let mut missing = vec![];
    let mut aligned: Vec<ScoreMeasure> = vec![];
    for (target, measure) in targets.into_iter().zip(measures.drain(..)) {
        while aligned.len() + 1 < target {
            missing.push(aligned.len() + 1);
            aligned.push(rest_bar(signature_units(signature)));
        }
        aligned.push(measure);
    }
    *measures = aligned;
    missing
}

/// Cuts or pads (with rests) the beats to `units`; true when notes were cut.
fn fit(beats: &mut Vec<ScoreBeat>, units: u32) -> bool {
    let full = 3 * units;
    let total: u32 = beats.iter().map(ScoreBeat::thirds).sum();
    if total == full {
        return false;
    }
    let cut = total > full && beats.iter().any(|b| !b.is_rest());
    let mut filled = 0;
    let mut fitted = vec![];
    for beat in beats.drain(..) {
        let length = beat.thirds();
        if filled + length > full {
            let mut parts = rests((full - filled) / 3);
            if let Some(first) = parts.first_mut() {
                first.notes = beat.notes;
            }
            fitted.extend(parts);
            filled = full;
            break;
        }
        filled += length;
        fitted.push(beat);
    }
    fitted.extend(rests((full - filled) / 3));
    *beats = fitted;
    cut
}

/// Keeps only real tempo changes, and each navigation mark once (a GP5 file has one place for
/// each). Returns the marks left out.
fn tidy_marks(measures: &mut [ScoreMeasure], tempo: u16) -> Vec<String> {
    let mut current = tempo;
    let mut seen = BTreeSet::new();
    let mut dropped = vec![];
    for (index, measure) in measures.iter_mut().enumerate() {
        measure.tempo = measure.tempo.filter(|t| *t != current);
        current = measure.tempo.unwrap_or(current);
        for mark in [&mut measure.sign, &mut measure.jump] {
            if let Some(name) = *mark
                && !seen.insert(name)
            {
                *mark = None;
                let bar = index + 1;
                dropped.push(crate::trf!("{name} (bar {bar})", "{name} (Takt {bar})"));
            }
        }
    }
    dropped
}

/// "3–5, 9"
fn ranges(numbers: &[usize]) -> String {
    let parts: Vec<String> = super::common::runs(numbers.iter().copied(), |run, n| {
        n == run[run.len() - 1] + 1
    })
    .iter()
    .map(|run| match run.as_slice() {
        [only] => only.to_string(),
        [first, .., last] => format!("{first}–{last}"),
        [] => String::new(),
    })
    .collect();
    parts.join(", ")
}

/// Forgets the first printed mark; later changes still apply.
fn drop_first<T>(systems: &mut [TabSystem], marks: impl Fn(&mut TabSystem) -> &mut Vec<T>) {
    if let Some(list) = systems.iter_mut().map(marks).find(|list| !list.is_empty()) {
        list.remove(0);
    }
}

pub fn convert(parsed: Parsed, options: &Options) -> Result<Converted> {
    let Parsed {
        systems,
        metadata,
        mut warnings,
    } = parsed;
    let (strings, mut systems) = main_systems(systems, options.strings, &mut warnings)?;
    let events: usize = systems.iter().map(|s| s.events.len()).sum();
    ensure!(
        events <= MAX_EVENTS,
        "{}",
        crate::trf!(
            "No playable notes or more than 10,000 notes recognised.",
            "Keine spielbaren Noten oder mehr als 10.000 Noten erkannt."
        )
    );
    let labels = systems
        .iter()
        .find(|s| !s.labels.is_empty())
        .map(|s| s.labels.clone());
    let (tuning, tuning_warning) =
        tunings::resolve(strings, &labels.unwrap_or(metadata.tuning_labels.clone()));
    warnings.extend(tuning_warning);

    // The values set in the app replace the first printed ones; later changes still apply.
    let printed_tempo = systems
        .iter()
        .find_map(|s| s.tempos.first().map(|t| t.1))
        .or(metadata.tempo);
    drop_first(&mut systems, |s| &mut s.tempos);
    if options.meter.is_some() {
        drop_first(&mut systems, |s| &mut s.time_signatures);
    }
    let signature = options.meter.or(metadata.time_signature).unwrap_or((4, 4));

    apply_dynamics(&mut systems);
    let (mut measures, stats) = rhythm::build(&systems, signature, &mut warnings);
    let missing = align_by_numbers(&mut measures, signature);
    ensure!(
        measures.len() <= MAX_MEASURES,
        "{}",
        crate::trf!(
            "At most 500 bars per job.",
            "Maximal 500 Takte pro Auftrag."
        )
    );
    if !missing.is_empty() {
        let bars = ranges(&missing);
        warnings.push(crate::trf!(
            "Bars not found in the PDF, filled with rests: {bars}.",
            "Takte nicht im PDF gefunden, mit Pausen gefüllt: {bars}."
        ));
    }
    let mut current = signature;
    for (index, measure) in measures.iter_mut().enumerate() {
        current = *measure.time_signature.get_or_insert(current);
        if fit(&mut measure.beats, signature_units(current)) {
            let bar = index + 1;
            warnings.push(crate::trf!(
                "Bar {bar}: the notes do not fit the time signature; the excess was cut.",
                "Takt {bar}: Die Noten passen nicht in die Taktart; der Überschuss wurde abgeschnitten."
            ));
        }
    }
    let dropped = tidy_marks(&mut measures, options.bpm);
    if !dropped.is_empty() {
        let marks = dropped.join(", ");
        warnings.push(crate::trf!(
            "Repeated navigation marks left out (GP5 stores each one only once): {marks}.",
            "Wiederholte Sprungmarken ausgelassen (GP5 speichert jede nur einmal): {marks}."
        ));
    }
    let estimated: Vec<usize> = (1..=measures.len())
        .filter(|i| measures[i - 1].rhythm_estimated)
        .collect();
    if !estimated.is_empty() {
        let (count, bars) = (estimated.len(), ranges(&estimated));
        warnings.push(crate::trf!(
            "Rhythm in {count} bars estimated from note spacing (bars {bars}). Check note values, rests and triplets before taking it over.",
            "Rhythmus in {count} Takten aus Notenabständen geschätzt (Takte {bars}). Notenwerte, Pausen und Triolen vor dem Übernehmen prüfen."
        ));
    }

    let sections: Vec<Value> = measures
        .iter()
        .enumerate()
        .filter_map(|(i, m)| Some(json!({"bar": i + 1, "name": m.marker.as_ref()?})))
        .collect();
    let notes = measures
        .iter()
        .flat_map(|m| &m.beats)
        .flat_map(|b| &b.notes)
        .filter(|n| !n.tie)
        .count();
    ensure!(
        notes > 0,
        "{}",
        crate::tr!(
            "No tablature with recognised notes found.",
            "Keine Tabulatur mit erkannten Noten gefunden."
        )
    );
    let mut report = json!({
        "notes": notes,
        "bars": measures.len(),
        "measures": measures.len(),
        "title": metadata.title,
        "artist": metadata.artist,
        "printedTempo": printed_tempo,
        "timeSignature": format!("{}/{}", signature.0, signature.1),
        "tuning": tuning,
        "stringCount": strings,
        "repeats": measures.iter().filter(|m| m.repeat_times > 0).count(),
        "sections": sections,
        "rhythmFromNotation": stats.notated,
        "rhythmEstimated": stats.estimated,
        "warnings": warnings,
    });
    let syllables = lyric_syllables(&systems);
    let mut tracks = vec![Track {
        name: options.track_name.into(),
        tuning,
        measures,
        instrument: if strings <= 5 { 33 } else { 25 },
        muted: false,
    }];
    let mut lyrics = None;
    if !syllables.is_empty() {
        let vocals = vocal_track(&syllables, &tracks[0].measures);
        if let Some((bar, text)) = lyrics_text(&syllables, &vocals) {
            tracks.push(vocals);
            lyrics = Some((2, bar, text));
        }
    }
    report["lyrics"] = json!(lyrics.is_some());
    let song = SongInfo {
        title: metadata.title.unwrap_or_else(|| options.title.into()),
        artist: metadata.artist.unwrap_or_default(),
        tempo: options.bpm,
        lyrics,
    };
    Ok(Converted {
        gp5: gp5::write(&tracks, &song),
        report,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn numbered(numbers: &[u32]) -> Vec<ScoreMeasure> {
        numbers
            .iter()
            .map(|n| ScoreMeasure {
                number: Some(*n),
                ..rest_bar(32)
            })
            .collect()
    }
    #[test]
    fn missing_bars_become_rests() {
        let mut measures = numbered(&[1, 2, 5]);
        assert_eq!(align_by_numbers(&mut measures, (4, 4)), [3, 4]);
        assert_eq!(measures.len(), 5);
        let mut backwards = numbered(&[1, 3, 2]);
        assert!(align_by_numbers(&mut backwards, (4, 4)).is_empty() && backwards.len() == 3);
    }
    #[test]
    fn number_ranges() {
        assert_eq!(ranges(&[3, 4, 5, 9]), "3–5, 9");
    }
    #[test]
    fn bars_are_cut_and_padded() {
        let note = |units| ScoreBeat {
            notes: vec![ScoreNote {
                string: 1,
                ..ScoreNote::default()
            }],
            ..ScoreBeat::rest(units)
        };
        let mut long = vec![note(16), note(16)];
        assert!(fit(&mut long, 24));
        assert_eq!(long.iter().map(|b| b.units).collect::<Vec<_>>(), [16, 8]);
        let mut short = vec![note(8)];
        assert!(!fit(&mut short, 24));
        assert_eq!(short.iter().map(|b| b.units).collect::<Vec<_>>(), [8, 16]);
    }
    #[test]
    fn lyrics_follow_the_notes() {
        let words = [("Hap", true), ("py", false), ("day", false)];
        let syllables: Vec<Syllable> = words
            .iter()
            .enumerate()
            .map(|(i, (w, j))| (2, i as f64 / 4., (*w).to_owned(), *j))
            .collect();
        let track = vocal_track(&syllables, &[rest_bar(32), rest_bar(32)]);
        assert_eq!(
            lyrics_text(&syllables, &track),
            Some((2, "Hap-py day".into()))
        );
    }
}
