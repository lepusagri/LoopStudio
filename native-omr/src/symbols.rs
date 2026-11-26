//! homr's `EncodedSymbol` with the clean-up of a voice (`transformer/vocabulary.py`) and the
//! restoration of unmarked triplets (`triplet_restoration.py`).

use crate::fraction::Fraction;
use std::collections::{BTreeSet, HashMap};

pub const NONOTE: &str = ".";
pub const EMPTY: &str = "_";

/// A symbol as the decoder writes it.
#[derive(Clone, Debug)]
pub struct Symbol {
    pub rhythm: String,
    pub pitch: String,
    pub lift: String,
    pub articulation: String,
    pub slur: String,
    pub position: String,
    /// Where the decoder looked (x, y on the staff image), homr's `coordinates`.
    pub attention: Option<(f32, f32)>,
    /// `attention` mapped back to the input image, homr's `image_coordinates`.
    pub image_position: Option<(f64, f64)>,
}

impl PartialEq for Symbol {
    fn eq(&self, o: &Self) -> bool {
        self.rhythm == o.rhythm
            && self.pitch == o.pitch
            && self.lift == o.lift
            && self.articulation == o.articulation
            && self.slur == o.slur
            && self.position == o.position
    }
}

/// homr's `SymbolDuration`.
#[derive(Clone, Copy, Debug)]
pub struct Duration {
    pub dots: u32,
    pub actual_notes: i128,
    pub normal_notes: i128,
    pub fraction: Fraction,
    pub kern: i128,
}

impl Duration {
    fn new(base: Fraction, dots: u32, actual: i128, normal: i128, kern: i128) -> Self {
        let ratio = Fraction::new(actual, normal);
        let (actual_notes, normal_notes) = (ratio.num, ratio.den);
        let mut fraction = base;
        let mut add = base / Fraction::int(2);
        for _ in 0..dots {
            fraction = fraction + add;
            add = add / Fraction::int(2);
        }
        if actual_notes != normal_notes {
            fraction = fraction * Fraction::new(normal_notes, actual_notes);
        }
        Self {
            dots,
            actual_notes,
            normal_notes,
            fraction,
            kern,
        }
    }
}

/// `kern_to_symbol_duration`.
fn kern_duration(kern: &str) -> Duration {
    if kern.ends_with('m') {
        return Duration::new(Fraction::int(1), 0, 1, 1, 4);
    }
    let digits: String = kern.chars().take_while(|c| c.is_ascii_digit()).collect();
    let rest = &kern[digits.len()..];
    let base: i128 = if digits.is_empty() {
        4
    } else {
        digits.parse().unwrap()
    };
    let dots = rest.matches('.').count() as u32;
    if kern.contains('G') {
        return Duration::new(Fraction::ZERO, dots, 1, 1, base);
    }
    if base == 0 {
        return Duration::new(Fraction::int(1), dots, 1, 1, base);
    }
    if base & (base - 1) == 0 {
        Duration::new(Fraction::new(1, base), dots, 1, 1, base)
    } else {
        let normal = if base < 1 {
            1
        } else {
            1i128 << (127 - base.leading_zeros())
        };
        Duration::new(Fraction::new(1, normal), dots, base, normal, normal)
    }
}

impl Symbol {
    /// `EncodedSymbol(rhythm)`.
    pub fn new(rhythm: &str) -> Self {
        Self {
            rhythm: rhythm.into(),
            pitch: NONOTE.into(),
            lift: NONOTE.into(),
            articulation: NONOTE.into(),
            slur: NONOTE.into(),
            position: NONOTE.into(),
            attention: None,
            image_position: None,
        }
    }

    pub fn with_position(rhythm: &str, position: &str) -> Self {
        Self {
            position: position.into(),
            ..Self::new(rhythm)
        }
    }

    pub fn is_note_or_rest(&self) -> bool {
        self.rhythm.starts_with("note") || self.rhythm.starts_with("rest")
    }

    /// `get_duration()`.
    pub fn duration(&self) -> Duration {
        if !self.is_note_or_rest() {
            return Duration::new(Fraction::ZERO, 0, 1, 1, 1);
        }
        kern_duration(self.rhythm.split('_').nth(1).unwrap_or(""))
    }

    /// `remove_tuplet()`.
    pub fn remove_tuplet(&self) -> Symbol {
        let Some((kind, rest)) = self.rhythm.split_once('_') else {
            return self.clone();
        };
        if kind != "note" && kind != "rest" {
            return self.clone();
        }
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return self.clone();
        }
        let tail = &rest[digits.len()..];
        let d: i64 = digits.parse().unwrap();
        let d = if d % 3 == 0 {
            d / 3 * 2
        } else if d % 5 == 0 {
            d / 5 * 4
        } else if d % 7 == 0 {
            d / 7 * 4
        } else {
            return self.clone();
        };
        Symbol {
            rhythm: format!("{kind}_{d}{tail}"),
            ..self.clone()
        }
    }

    /// `to_upper_position()`.
    pub fn to_upper_position(&self) -> Symbol {
        if !is_lower_position(&self.position) {
            return self.clone();
        }
        Symbol {
            position: self.position.replace("lower", "upper"),
            ..self.clone()
        }
    }

    /// `str(symbol)`.
    pub fn text(&self) -> String {
        format!(
            "{} {} {} {} {} {}",
            self.rhythm, self.pitch, self.lift, self.articulation, self.slur, self.position
        )
    }
}

pub fn is_lower_position(position: &str) -> bool {
    position.starts_with("lower")
}

/// `sort_token_chords(symbols)`: chords (indices into `symbols`) with their members sorted as
/// homr sorts them (descending by their text).
pub fn sort_token_chords(symbols: &[Symbol]) -> Vec<Vec<usize>> {
    let mut chords: Vec<Vec<usize>> = Vec::new();
    let mut in_chord = false;
    for (i, s) in symbols.iter().enumerate() {
        if s.rhythm == "chord" {
            in_chord = true;
        } else if in_chord && !chords.is_empty() {
            chords.last_mut().unwrap().push(i);
            in_chord = false;
        } else {
            chords.push(vec![i]);
        }
    }
    for chord in chords.iter_mut() {
        chord.sort_by(|&a, &b| symbols[b].text().cmp(&symbols[a].text()));
    }
    chords
}

fn group_into_chords(symbols: Vec<Symbol>) -> Vec<Vec<Symbol>> {
    let mut chords: Vec<Vec<Symbol>> = Vec::new();
    let mut in_chord = false;
    for s in symbols {
        if s.rhythm == "chord" {
            in_chord = true;
        } else if in_chord && !chords.is_empty() {
            chords.last_mut().unwrap().push(s);
            in_chord = false;
        } else {
            chords.push(vec![s]);
        }
    }
    chords
}

fn flatten_chords(chords: Vec<Vec<Symbol>>) -> Vec<Symbol> {
    let mut result = Vec::new();
    for chord in chords {
        for (i, s) in chord.into_iter().enumerate() {
            if i > 0 {
                result.push(Symbol::new("chord"));
            }
            result.push(s);
        }
    }
    result
}

fn is_measure_end(chord: &[Symbol]) -> bool {
    chord
        .first()
        .is_some_and(|s| s.rhythm.contains("barline") || s.rhythm.contains("repeat"))
}

fn measure_duration(measure: &[Vec<Symbol>]) -> Fraction {
    let mut total = Fraction::ZERO;
    for chord in measure {
        let mut duration = Fraction::ZERO;
        for s in chord {
            if s.is_note_or_rest() {
                let f = s.duration().fraction;
                if f > Fraction::ZERO && (f < duration || duration == Fraction::ZERO) {
                    duration = f;
                }
            }
        }
        total = total + duration;
    }
    total
}

/// `_fix_over_eager_tuplets`: measures shorter than usual lose their tuplets.
fn fix_over_eager_tuplets(chords: Vec<Vec<Symbol>>) -> Vec<Vec<Symbol>> {
    let mut measures: Vec<Vec<Vec<Symbol>>> = Vec::new();
    let mut current: Vec<Vec<Symbol>> = Vec::new();
    for chord in chords {
        let end = is_measure_end(&chord);
        current.push(chord);
        if end {
            measures.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        measures.push(current);
    }
    let mut durations: Vec<Fraction> = measures.iter().map(|m| measure_duration(m)).collect();
    durations.sort();
    let typical = if durations.is_empty() {
        Fraction::ZERO
    } else {
        durations[durations.len() / 2]
    };
    measures
        .into_iter()
        .flat_map(|m| {
            if measure_duration(&m) < typical {
                m.into_iter()
                    .map(|c| c.iter().map(Symbol::remove_tuplet).collect())
                    .collect()
            } else {
                m
            }
        })
        .collect()
}

/// `_only_keep_lower_staff_if_there_is_a_clef`, decided per staff line.
fn only_keep_lower_staff_with_clef(chords: Vec<Vec<Symbol>>) -> Vec<Vec<Symbol>> {
    let mut has_lower_clef = false;
    let mut line_start = 0;
    let mut result = Vec::new();
    for (i, chord) in chords.into_iter().enumerate() {
        if chord.iter().any(|s| s.rhythm == "newline") {
            has_lower_clef = false;
            line_start = i + 1;
        }
        let mut kept = Vec::new();
        for s in chord {
            if has_lower_clef {
                kept.push(s);
            } else if i < line_start + 5
                && s.rhythm.starts_with("clef")
                && is_lower_position(&s.position)
            {
                has_lower_clef = true;
                kept.push(s);
            } else {
                kept.push(s.to_upper_position());
            }
        }
        result.push(kept);
    }
    result
}

/// `_remove_duplicated_piches`: the first note of each pitch and staff position.
fn remove_duplicated_pitches(chord: Vec<Symbol>) -> Vec<Symbol> {
    if chord.len() <= 1 || !chord[0].is_note_or_rest() {
        return chord;
    }
    let mut seen: Vec<String> = Vec::new();
    let mut result = Vec::new();
    for s in chord {
        let key = format!("{} {}", s.pitch, s.position);
        if !seen.contains(&key) {
            seen.push(key);
            result.push(s);
        }
    }
    result
}

fn remove_redundant_clefs_keys_and_time_signatures(chords: Vec<Vec<Symbol>>) -> Vec<Vec<Symbol>> {
    let (mut clef_upper, mut clef_lower, mut key, mut time) =
        (String::new(), String::new(), String::new(), String::new());
    chords
        .into_iter()
        .map(|chord| {
            let mut result = Vec::new();
            for s in chord {
                if s.rhythm.starts_with("clef") {
                    if !is_lower_position(&s.position) {
                        if s.rhythm != clef_upper {
                            clef_upper = s.rhythm.clone();
                            result.push(s);
                        }
                    } else if s.rhythm != clef_lower {
                        clef_lower = s.rhythm.clone();
                        result.push(s);
                    }
                } else if s.rhythm.starts_with("keySignature") {
                    if s.rhythm != key {
                        key = s.rhythm.clone();
                        result.push(s);
                    }
                } else if s.rhythm.starts_with("timeSignature") {
                    if s.rhythm != time {
                        time = s.rhythm.clone();
                        result.push(s);
                    }
                } else {
                    result.push(s);
                }
            }
            result
        })
        .collect()
}

/// `remove_duplicated_symbols(symbols)` (with the tuplet clean-up).
pub fn remove_duplicated_symbols(symbols: Vec<Symbol>) -> Vec<Symbol> {
    let chords = group_into_chords(symbols);
    let chords = fix_over_eager_tuplets(chords);
    let chords = only_keep_lower_staff_with_clef(chords);
    let chords: Vec<Vec<Symbol>> = chords.into_iter().map(remove_duplicated_pitches).collect();
    flatten_chords(remove_redundant_clefs_keys_and_time_signatures(chords))
}

// ---- triplet_restoration.py ----

/// A note of a measure: voice (position), duration and index in the symbols.
type Note = (String, Fraction, usize);
type Measure = Vec<Vec<Note>>;

const MAX_THREES_IN_A_ROW: usize = 4;
const MIN_TRIPLETS_ON_A_PAGE: usize = 3;

/// `_PLAIN`: `(note|rest)_(4|8|16|32|64)$`, returns the kind and the value.
fn plain(rhythm: &str) -> Option<(&str, &str)> {
    let (kind, value) = rhythm.split_once('_')?;
    ((kind == "note" || kind == "rest") && ["4", "8", "16", "32", "64"].contains(&value))
        .then_some((kind, value))
}

fn as_triplet(s: &Symbol) -> Symbol {
    match plain(&s.rhythm) {
        None => s.clone(),
        Some((kind, value)) => {
            let v: i64 = value.parse().unwrap();
            Symbol {
                rhythm: format!("{kind}_{}", v * 3 / 2),
                ..s.clone()
            }
        }
    }
}

fn split_into_measures(symbols: &[Symbol]) -> Vec<Measure> {
    let mut measures: Vec<Measure> = vec![Vec::new()];
    for chord in sort_token_chords(symbols) {
        let rhythm = &symbols[chord[0]].rhythm;
        if rhythm.contains("barline") || rhythm.contains("repeat") {
            measures.push(Vec::new());
        } else if (rhythm.starts_with("note") || rhythm.starts_with("rest"))
            && !rhythm.ends_with('m')
        {
            measures.last_mut().unwrap().push(
                chord
                    .iter()
                    .filter(|&&i| symbols[i].is_note_or_rest())
                    .map(|&i| {
                        (
                            symbols[i].position.clone(),
                            symbols[i].duration().fraction,
                            i,
                        )
                    })
                    .collect(),
            );
        }
    }
    measures
}

/// `_play`: the start of every chord with the voice and end of each of its notes.
fn play(measure: &Measure, triplets: &BTreeSet<usize>) -> Vec<(Fraction, Vec<(String, Fraction)>)> {
    let mut clock = Fraction::ZERO;
    let mut sounding: Vec<Fraction> = Vec::new();
    let mut result = Vec::new();
    for chord in measure {
        let mut notes = Vec::new();
        for (voice, duration, index) in chord {
            let played = if triplets.contains(index) {
                *duration * Fraction::int(2) / Fraction::int(3)
            } else {
                *duration
            };
            if played > Fraction::ZERO {
                notes.push((voice.clone(), clock + played));
            }
        }
        result.push((clock, notes.clone()));
        if !notes.is_empty() {
            sounding.extend(notes.iter().map(|n| n.1));
            clock = sounding
                .iter()
                .copied()
                .filter(|&e| e > clock)
                .min()
                .unwrap();
            sounding.retain(|&e| e > clock);
        }
    }
    result
}

fn count_breaks(measure: &Measure, triplets: &BTreeSet<usize>) -> (usize, Fraction) {
    let mut end_of_voice: Vec<(String, Fraction)> = Vec::new();
    let (mut breaks, mut size) = (0, Fraction::ZERO);
    for (start, notes) in play(measure, triplets) {
        let mut ends: Vec<(String, Fraction)> = Vec::new();
        for (voice, end) in notes {
            match ends.iter_mut().find(|e| e.0 == voice) {
                Some(e) => e.1 = e.1.max(end),
                None => ends.push((voice, end)),
            }
        }
        for (voice, _) in &ends {
            if let Some(e) = end_of_voice.iter().find(|e| &e.0 == voice)
                && e.1 != start
            {
                breaks += 1;
                size = size + (start - e.1).abs();
            }
        }
        for (voice, end) in ends {
            match end_of_voice.iter_mut().find(|e| e.0 == voice) {
                Some(e) => e.1 = end,
                None => end_of_voice.push((voice, end)),
            }
        }
    }
    if let Some(end_of_measure) = end_of_voice.iter().map(|e| e.1).max() {
        for (_, end) in &end_of_voice {
            if *end != end_of_measure {
                breaks += 1;
                size = size + (end_of_measure - *end);
            }
        }
    }
    (breaks, size)
}

fn measure_length(measure: &Measure) -> Fraction {
    play(measure, &BTreeSet::new())
        .iter()
        .flat_map(|(_, n)| n.iter().map(|x| x.1))
        .max()
        .unwrap_or(Fraction::ZERO)
}

/// A three: the indices of its notes and whether it starts off the beat, keyed by the places
/// of its chords and the note value (insertion ordered, like Python's dict).
type Threes = Vec<((Vec<usize>, String), (BTreeSet<usize>, bool))>;

fn find_single_threes(measure: &Measure, symbols: &[Symbol]) -> Threes {
    let mut found: Threes = Vec::new();
    let voices: BTreeSet<String> = measure
        .iter()
        .flat_map(|c| c.iter().map(|n| n.0.clone()))
        .collect();
    for voice in voices {
        let chords: Vec<(usize, Vec<usize>)> = measure
            .iter()
            .enumerate()
            .map(|(place, chord)| {
                (
                    place,
                    chord
                        .iter()
                        .filter(|n| n.0 == voice)
                        .map(|n| n.2)
                        .collect::<Vec<_>>(),
                )
            })
            .filter(|(_, notes)| !notes.is_empty())
            .collect();
        let values: Vec<Option<String>> = chords
            .iter()
            .map(|(_, notes)| {
                let matches: Vec<Option<(&str, &str)>> =
                    notes.iter().map(|&i| plain(&symbols[i].rhythm)).collect();
                let set: BTreeSet<&str> = matches.iter().flatten().map(|m| m.1).collect();
                (matches.iter().all(Option::is_some) && set.len() == 1)
                    .then(|| set.into_iter().next().unwrap().to_string())
            })
            .collect();
        let mut start_of_run = 0;
        for i in 0..values.len() {
            if i > 0 && (values[i].is_none() || values[i] != values[i - 1]) {
                start_of_run = i;
            }
            let Some(value) = &values[i] else { continue };
            if i + 3 > values.len() || values[i..i + 3].iter().any(|v| v.as_ref() != Some(value)) {
                continue;
            }
            let in_voice: Vec<usize> = chords[i..i + 3]
                .iter()
                .flat_map(|(_, n)| n.iter().copied())
                .collect();
            if !in_voice
                .iter()
                .any(|&j| symbols[j].rhythm.starts_with("note"))
            {
                continue;
            }
            let key = (
                chords[i..i + 3].iter().map(|(p, _)| *p).collect::<Vec<_>>(),
                value.clone(),
            );
            let off = (i - start_of_run) % 3 != 0;
            match found.iter_mut().find(|e| e.0 == key) {
                Some(e) => {
                    e.1.0.extend(in_voice);
                    e.1.1 = e.1.1 || off;
                }
                None => found.push((key, (in_voice.into_iter().collect(), off))),
            }
        }
    }
    found
}

fn add_following_three(
    in_a_row: &Threes,
    single: &Threes,
    measure: &Measure,
    symbols: &[Symbol],
) -> Threes {
    let mut longer: Threes = Vec::new();
    for ((places, value), (indices, off_beat)) in in_a_row {
        let voices: BTreeSet<&str> = indices
            .iter()
            .map(|&i| symbols[i].position.as_str())
            .collect();
        let next_place = (places[places.len() - 1] + 1..measure.len())
            .find(|&p| measure[p].iter().any(|n| voices.contains(n.0.as_str())));
        for ((next_places, next_value), (next_indices, _)) in single {
            let next_voices: BTreeSet<&str> = next_indices
                .iter()
                .map(|&i| symbols[i].position.as_str())
                .collect();
            if next_value == value
                && Some(next_places[0]) == next_place
                && indices.is_disjoint(next_indices)
                && next_voices == voices
            {
                let key = (
                    places
                        .iter()
                        .chain(next_places)
                        .copied()
                        .collect::<Vec<_>>(),
                    value.clone(),
                );
                let union: BTreeSet<usize> = indices.union(next_indices).copied().collect();
                match longer.iter_mut().find(|e| e.0 == key) {
                    Some(e) => e.1 = (union, *off_beat),
                    None => longer.push((key, (union, *off_beat))),
                }
            }
        }
    }
    longer
}

fn find_threes(measure: &Measure, symbols: &[Symbol]) -> Vec<(BTreeSet<usize>, bool)> {
    let single = find_single_threes(measure, symbols);
    let mut threes: Vec<(BTreeSet<usize>, bool)> = Vec::new();
    // dict(single.values()): later equal keys overwrite the value but keep the place
    for (_, (indices, off)) in &single {
        match threes.iter_mut().find(|t| &t.0 == indices) {
            Some(t) => t.1 = *off,
            None => threes.push((indices.clone(), *off)),
        }
    }
    let mut in_a_row = single.clone();
    for _ in 0..MAX_THREES_IN_A_ROW - 1 {
        in_a_row = add_following_three(&in_a_row, &single, measure, symbols);
        for (_, (indices, off)) in &in_a_row {
            if !threes.iter().any(|t| &t.0 == indices) {
                threes.push((indices.clone(), *off));
            }
        }
    }
    threes.sort_by(|a, b| {
        a.0.iter()
            .collect::<Vec<_>>()
            .cmp(&b.0.iter().collect::<Vec<_>>())
    });
    threes
}

/// A trial in `_choose_triplets`: breaks, off beat, sorted indices and the indices.
type Trial = ((usize, Fraction), bool, Vec<usize>, BTreeSet<usize>);

fn choose_triplets(measure: &Measure, symbols: &[Symbol]) -> Vec<BTreeSet<usize>> {
    let mut chosen = Vec::new();
    let mut triplets: BTreeSet<usize> = BTreeSet::new();
    let mut breaks = count_breaks(measure, &triplets);
    if breaks.0 == 0 || measure_length(measure) > Fraction::int(2) {
        return chosen;
    }
    let threes = find_threes(measure, symbols);
    loop {
        let mut best: Option<Trial> = None;
        for (indices, off) in &threes {
            if !indices.is_disjoint(&triplets) {
                continue;
            }
            let with: BTreeSet<usize> = triplets.union(indices).copied().collect();
            let trial = (
                count_breaks(measure, &with),
                *off,
                indices.iter().copied().collect::<Vec<_>>(),
                indices.clone(),
            );
            let better = match &best {
                None => true,
                Some(b) => (trial.0, trial.1, &trial.2) < (b.0, b.1, &b.2),
            };
            if better {
                best = Some(trial);
            }
        }
        let Some((best_breaks, _, _, indices)) = best else {
            break;
        };
        if best_breaks.0 >= breaks.0 {
            break;
        }
        triplets = triplets.union(&indices).copied().collect();
        chosen.push(indices);
        breaks = best_breaks;
    }
    chosen
}

/// `restore_unmarked_triplets(symbols)` for one voice of a page.
pub fn restore_unmarked_triplets(symbols: Vec<Symbol>) -> Vec<Symbol> {
    let measures = split_into_measures(&symbols);
    let chosen: Vec<Vec<BTreeSet<usize>>> = measures
        .iter()
        .map(|m| choose_triplets(m, &symbols))
        .collect();
    let value_of = |indices: &BTreeSet<usize>| -> String {
        symbols[*indices.iter().next().unwrap()]
            .rhythm
            .split('_')
            .nth(1)
            .unwrap_or("")
            .to_string()
    };
    let mut shown: HashMap<String, usize> = HashMap::new();
    for indices in chosen.iter().flatten() {
        *shown.entry(value_of(indices)).or_default() += 1;
    }
    let triplets: BTreeSet<usize> = chosen
        .iter()
        .flatten()
        .filter(|indices| shown[&value_of(indices)] >= MIN_TRIPLETS_ON_A_PAGE)
        .flat_map(|indices| indices.iter().copied())
        .collect();
    symbols
        .iter()
        .enumerate()
        .map(|(i, s)| {
            if triplets.contains(&i) {
                as_triplet(s)
            } else {
                s.clone()
            }
        })
        .collect()
}
