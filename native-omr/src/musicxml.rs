//! homr's `music_xml_generator.py`: the voices of a page as a MusicXML score-partwise.

use crate::fraction::{self, Fraction};
use crate::symbols::{EMPTY, NONOTE, Symbol, is_lower_position, sort_token_chords};
use crate::xml::{Doc, Id};
use std::collections::BTreeMap;

const DURATION_OF_QUARTER: i128 = 16;
const POSITION_ATTRIBUTE: &str = "homr-position";

/// homr's `XmlGeneratorArguments`.
#[derive(Clone, Copy, Debug, Default)]
pub struct Arguments {
    pub large_page: bool,
    pub metronome: Option<u32>,
    pub tempo: Option<u32>,
}

struct State {
    beats: i128,
    division: i128,
    nominator: Fraction,
    tremolo_start: bool,
    volta_number: i64,
    last_volta_measure: i64,
}

/// homr's `SymbolChord`: symbols which start together, with tuplet marks per position.
#[derive(Clone)]
struct Chord {
    symbols: Vec<Symbol>,
    tuplet_marks: Vec<(String, String)>,
}

impl Chord {
    fn mark_for(&self, s: &Symbol) -> String {
        self.tuplet_marks
            .iter()
            .find(|m| m.0 == s.position)
            .map(|m| m.1.clone())
            .unwrap_or_default()
    }

    fn set_mark(&mut self, position: &str, mark: &str) {
        match self.tuplet_marks.iter_mut().find(|m| m.0 == position) {
            Some(m) => m.1 = mark.into(),
            None => self.tuplet_marks.push((position.into(), mark.into())),
        }
    }

    fn is_barline(&self) -> bool {
        self.symbols
            .first()
            .is_some_and(|s| s.rhythm.contains("barline") || s.rhythm.contains("repeat"))
    }

    fn duration(&self) -> Fraction {
        self.symbols
            .iter()
            .filter(|s| s.is_note_or_rest())
            .map(|s| s.duration().fraction)
            .min()
            .unwrap_or(Fraction::ZERO)
    }

    /// `into_positions`: one chord per staff position, chords of only rests first.
    fn by_position(&self) -> Vec<Chord> {
        let mut buckets: Vec<(String, Vec<Symbol>)> = Vec::new();
        for s in &self.symbols {
            match buckets.iter_mut().find(|b| b.0 == s.position) {
                Some(b) => b.1.push(s.clone()),
                None => buckets.push((s.position.clone(), vec![s.clone()])),
            }
        }
        let mut chords: Vec<Chord> = buckets
            .into_iter()
            .map(|(_, symbols)| Chord {
                symbols,
                tuplet_marks: self.tuplet_marks.clone(),
            })
            .collect();
        // sort(key=all rests, reverse=True) is stable
        chords.sort_by_key(|c| {
            std::cmp::Reverse(c.symbols.iter().all(|s| s.rhythm.starts_with("rest")))
        });
        chords
    }
}

fn timed(chord: &Chord) -> Vec<&Symbol> {
    chord
        .symbols
        .iter()
        .filter(|s| s.is_note_or_rest() && s.duration().fraction > Fraction::ZERO)
        .collect()
}

/// homr's `GroupClock`.
#[derive(Clone)]
struct Clock {
    time: Fraction,
    sounding: Vec<Fraction>,
    voice_free: Vec<(String, Fraction)>,
}

impl Clock {
    fn new() -> Self {
        Self {
            time: Fraction::ZERO,
            sounding: Vec::new(),
            voice_free: Vec::new(),
        }
    }

    fn wait_for_voices(&mut self, chord: &Chord) -> Fraction {
        let free = timed(chord)
            .iter()
            .map(|s| {
                self.voice_free
                    .iter()
                    .find(|v| v.0 == s.position)
                    .map_or(Fraction::ZERO, |v| v.1)
            })
            .max()
            .unwrap_or(Fraction::ZERO);
        let gap = (free - self.time).max(Fraction::ZERO);
        self.time = self.time + gap;
        let t = self.time;
        self.sounding.retain(|&e| e > t);
        gap
    }

    fn advance(&mut self, chord: &Chord) -> Fraction {
        let mut shortest: Vec<(String, Fraction)> = Vec::new();
        for s in timed(chord) {
            let d = s.duration().fraction;
            match shortest.iter_mut().find(|e| e.0 == s.position) {
                Some(e) => e.1 = e.1.min(d),
                None => shortest.push((s.position.clone(), d)),
            }
        }
        for (position, duration) in shortest {
            let free = self.time + duration;
            match self.voice_free.iter_mut().find(|v| v.0 == position) {
                Some(v) => v.1 = free,
                None => self.voice_free.push((position, free)),
            }
        }
        let durations: Vec<Fraction> = chord
            .symbols
            .iter()
            .filter(|s| s.is_note_or_rest())
            .map(|s| s.duration().fraction)
            .filter(|d| *d > Fraction::ZERO)
            .collect();
        let advance = if durations.is_empty() {
            Fraction::ZERO
        } else {
            let clock = self.time;
            self.sounding.extend(durations.iter().map(|d| clock + *d));
            self.sounding
                .iter()
                .copied()
                .filter(|&e| e > clock)
                .min()
                .unwrap()
                - clock
        };
        self.time = self.time + advance;
        let t = self.time;
        self.sounding.retain(|&e| e > t);
        advance
    }
}

fn get_staff(s: &Symbol) -> i128 {
    if is_lower_position(&s.position) { 2 } else { 1 }
}

fn xml_voice(staff: i128, layer: usize) -> i128 {
    (staff - 1) * 4 + layer as i128 + 1
}

fn group_into_chords(voice: &[Symbol]) -> Vec<Chord> {
    sort_token_chords(voice)
        .into_iter()
        .map(|c| Chord {
            symbols: c.into_iter().map(|i| voice[i].clone()).collect(),
            tuplet_marks: Vec::new(),
        })
        .collect()
}

// ---- tuplets (TupletParser) ----

fn is_tuplet(s: &Symbol) -> bool {
    if !s.is_note_or_rest() || s.rhythm.contains('G') {
        return false;
    }
    let d = s.duration();
    d.normal_notes != d.actual_notes
}

fn duration_at(chord: &Chord, position: &str) -> Option<crate::symbols::Duration> {
    let timed: Vec<&Symbol> = chord
        .symbols
        .iter()
        .filter(|s| s.position == position && s.is_note_or_rest() && !s.rhythm.contains('G'))
        .collect();
    timed
        .iter()
        .find(|s| is_tuplet(s))
        .or(timed.first())
        .map(|s| s.duration())
}

fn start_times(chords: &[Chord]) -> Vec<Fraction> {
    let mut clock = Clock::new();
    chords
        .iter()
        .map(|c| {
            if c.symbols.iter().any(Symbol::is_note_or_rest) {
                clock.wait_for_voices(c);
                let t = clock.time;
                clock.advance(c);
                t
            } else {
                clock.time
            }
        })
        .collect()
}

fn is_power_of_two(v: i128) -> bool {
    v > 0 && v & (v - 1) == 0
}

#[allow(clippy::type_complexity)]
fn split_run(
    run: &[(usize, Fraction, Fraction)],
    by_grid: bool,
) -> (Vec<(usize, usize)>, Vec<usize>) {
    let (mut tuplets, mut pending) = (Vec::new(), Vec::new());
    let mut total = Fraction::ZERO;
    for &(index, start, duration) in run {
        pending.push(index);
        total = total + duration;
        let measure = if by_grid { start + duration } else { total };
        if is_power_of_two(measure.den) {
            tuplets.push((pending[0], index));
            pending.clear();
            total = Fraction::ZERO;
        }
    }
    (tuplets, pending)
}

fn mark_run(chords: &mut [Chord], position: &str, run: &[(usize, Fraction, Fraction)]) {
    let by_length = split_run(run, false);
    let by_grid = split_run(run, true);
    let (mut tuplets, left_over) = if by_length.1.len() <= by_grid.1.len() {
        by_length
    } else {
        by_grid
    };
    if !left_over.is_empty() {
        tuplets.push((left_over[0], left_over[left_over.len() - 1]));
    }
    for (first, last) in tuplets {
        if first == last {
            chords[first].set_mark(position, "start_stop");
        } else {
            chords[first].set_mark(position, "start");
            chords[last].set_mark(position, "stop");
        }
    }
}

fn add_tuplets(chords: &mut [Chord], position: &str) {
    let times = start_times(chords);
    let mut run: Vec<(usize, Fraction, Fraction)> = Vec::new();
    let mut format = (1i128, 1i128);
    for index in 0..chords.len() {
        let Some(d) = duration_at(&chords[index], position) else {
            continue;
        };
        let current = (d.actual_notes, d.normal_notes);
        if current != format && !run.is_empty() {
            mark_run(chords, position, &run);
            run.clear();
        }
        format = current;
        if current.0 != current.1 {
            run.push((index, times[index], d.fraction));
        }
    }
    if !run.is_empty() {
        mark_run(chords, position, &run);
    }
}

fn add_tuplet_start_stop(mut chords: Vec<Chord>) -> Vec<Chord> {
    let mut start = 0;
    let n = chords.len();
    for i in 0..n {
        if chords[i].is_barline() || i == n - 1 {
            let end = i + 1;
            let measure = &mut chords[start..end];
            let positions: std::collections::BTreeSet<String> = measure
                .iter()
                .flat_map(|c| {
                    c.symbols
                        .iter()
                        .filter(|s| is_tuplet(s))
                        .map(|s| s.position.clone())
                })
                .collect();
            for position in positions {
                add_tuplets(measure, &position);
            }
            start = end;
        }
    }
    chords
}

// ---- mixed chords ----

const BEFORE_NOTES_ORDER: [&str; 3] = ["clef", "keySignature", "timeSignature"];

fn split_mixed_chord(symbols: &[Symbol]) -> Vec<Vec<Symbol>> {
    let notes: Vec<Symbol> = symbols
        .iter()
        .filter(|s| s.is_note_or_rest())
        .cloned()
        .collect();
    if notes.is_empty() || notes.len() == symbols.len() {
        return vec![symbols.to_vec()];
    }
    let others: Vec<&Symbol> = symbols.iter().filter(|s| !s.is_note_or_rest()).collect();
    let after: Vec<Symbol> = others
        .iter()
        .filter(|s| s.rhythm.contains("barline") || s.rhythm.contains("repeat"))
        .map(|s| (*s).clone())
        .collect();
    let mut before: Vec<(String, Vec<Symbol>)> = Vec::new();
    for s in &others {
        if after.contains(s) {
            continue;
        }
        let kind = s
            .rhythm
            .split('_')
            .next()
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .to_string();
        match before.iter_mut().find(|b| b.0 == kind) {
            Some(b) => b.1.push((*s).clone()),
            None => before.push((kind, vec![(*s).clone()])),
        }
    }
    let rank = |kind: &str| {
        BEFORE_NOTES_ORDER
            .iter()
            .position(|k| *k == kind)
            .unwrap_or(BEFORE_NOTES_ORDER.len())
    };
    before.sort_by_key(|b| rank(&b.0));
    let mut result: Vec<Vec<Symbol>> = before.into_iter().map(|b| b.1).collect();
    result.push(notes);
    result.extend(after.into_iter().map(|s| vec![s]));
    result
}

fn split_mixed_chords(chords: Vec<Chord>) -> Vec<Chord> {
    let mut result: Vec<Chord> = Vec::new();
    let mut split_barline = false;
    for chord in chords {
        let parts = split_mixed_chord(&chord.symbols);
        if split_barline && chord.is_barline() && parts.len() == 1 {
            if chord.symbols[0].rhythm == "barline"
                && result.last().unwrap().symbols[0].rhythm != "barline"
            {
                split_barline = false;
                continue;
            }
            result.pop();
        }
        let count = parts.len();
        for part in parts {
            let is_notes = part[0].is_note_or_rest();
            result.push(Chord {
                symbols: part,
                tuplet_marks: if is_notes {
                    chord.tuplet_marks.clone()
                } else {
                    Vec::new()
                },
            });
        }
        split_barline = count > 1 && result.last().unwrap().is_barline();
    }
    result
}

// ---- divisions and time signatures ----

fn lcm(a: i128, b: i128) -> i128 {
    let (mut x, mut y) = (a.abs(), b.abs());
    while y != 0 {
        (x, y) = (y, x % y);
    }
    (a * b).abs() / x
}

fn division_and_nominators(chords: &[Chord]) -> (i128, Vec<Fraction>) {
    let mut durations = vec![Fraction::new(1, 4)];
    let mut in_measure = Fraction::ZERO;
    let mut segments: Vec<Vec<Fraction>> = vec![Vec::new()];
    let mut has_time = false;
    for chord in chords {
        if chord
            .symbols
            .first()
            .is_some_and(|s| s.rhythm.starts_with("timeSignature"))
        {
            if in_measure > Fraction::ZERO {
                segments.last_mut().unwrap().push(in_measure);
                in_measure = Fraction::ZERO;
            }
            if has_time {
                segments.push(Vec::new());
            }
            has_time = true;
        } else if chord.is_barline() && in_measure > Fraction::ZERO {
            segments.last_mut().unwrap().push(in_measure);
            in_measure = Fraction::ZERO;
        } else {
            for s in &chord.symbols {
                if s.is_note_or_rest() {
                    let f = s.duration().fraction;
                    if f > Fraction::ZERO {
                        durations.push(f);
                    }
                }
            }
            let d = chord.duration();
            if d > Fraction::ZERO {
                in_measure = in_measure + d;
            }
        }
    }
    if in_measure > Fraction::ZERO {
        segments.last_mut().unwrap().push(in_measure);
    }
    let denominators: Vec<i128> = durations
        .iter()
        .filter(|d| **d > Fraction::ZERO)
        .map(|d| d.den)
        .collect();
    let division = denominators
        .iter()
        .skip(1)
        .fold(denominators.first().copied().unwrap_or(1), |a, &b| {
            lcm(a, b)
        });
    let all: Vec<Fraction> = segments.iter().flatten().copied().collect();
    if all.is_empty() {
        return (division, vec![Fraction::int(1); segments.len()]);
    }
    let mut nominators = Vec::new();
    let mut following = fraction::median(&all);
    for segment in segments.iter().rev() {
        if !segment.is_empty() {
            following = fraction::median(segment);
        }
        nominators.push(following);
    }
    nominators.reverse();
    (division, nominators)
}

// ---- building the XML ----

fn duration_name(kern: i128) -> &'static str {
    match kern {
        0 => "breve",
        1 => "whole",
        2 => "half",
        4 => "quarter",
        8 => "eighth",
        16 => "16th",
        32 => "32nd",
        64 => "64th",
        128 => "128th",
        _ => "quarter",
    }
}

fn lift_to_alter(lift: &str) -> Option<i64> {
    match lift {
        "N" => Some(0),
        "#" => Some(1),
        "##" => Some(2),
        "b" => Some(-1),
        "bb" => Some(-2),
        _ => None,
    }
}

struct Builder<'a> {
    doc: Doc,
    args: &'a Arguments,
}

impl Builder<'_> {
    fn attributes(&mut self, measure: Id, last: Option<Id>, force_new: bool) -> Id {
        match last {
            Some(a) if !force_new => a,
            _ => self.doc.sub(measure, "attributes", &[]),
        }
    }

    fn barline(&mut self, measure: Id, location: &str) -> Id {
        let found = self.doc.children(measure).iter().copied().find(|&c| {
            self.doc.tag(c) == "barline" && self.doc.get(c, "location") == Some(location)
        });
        found.unwrap_or_else(|| self.doc.sub(measure, "barline", &[("location", location)]))
    }

    fn dynamic(&mut self, s: &Symbol, measure: Id) {
        let mut marks = Vec::new();
        if s.rhythm.starts_with("dynamic") {
            let name = s.rhythm.split_once('_').map(|x| x.1).unwrap_or("");
            if name != "empty" {
                marks.push(self.doc.element(name, &[]));
            }
        }
        if s.articulation.starts_with("dynamic") {
            let text = self.doc.element("other-dynamics", &[]);
            let value = s
                .articulation
                .split_once('_')
                .map(|x| x.1)
                .unwrap_or("")
                .replace("piu", "più");
            self.doc.set_text(text, &value);
            marks.push(text);
        }
        if marks.is_empty() {
            return;
        }
        let direction = self
            .doc
            .sub(measure, "direction", &[("placement", "below")]);
        let direction_type = self.doc.sub(direction, "direction-type", &[]);
        let dynamics = self.doc.sub(direction_type, "dynamics", &[]);
        for m in marks {
            self.doc.append(dynamics, m);
        }
        self.doc
            .sub_text(direction, "staff", &get_staff(s).to_string());
    }

    fn articulations(
        &mut self,
        note: Id,
        articulations: &str,
        tuplet_mark: &str,
        state: &mut State,
    ) {
        let notation = self.doc.sub(note, "notations", &[]);
        let mut arts = Vec::new();
        let mut ornaments = Vec::new();
        if !articulations.starts_with("dynamic") {
            for a in articulations.split('_') {
                match a {
                    "" | "." => {}
                    "fermata" | "arpeggiate" => {
                        self.doc.sub(notation, a, &[]);
                    }
                    "accent" | "mordent" | "staccato" | "staccatissimo" | "tenuto" | "caesura"
                    | "doit" => arts.push(self.doc.element(a, &[])),
                    "accentStrong" => arts.push(self.doc.element("strong-accent", &[])),
                    "breathMark" => arts.push(self.doc.element("breath-mark", &[])),
                    "tremolo" => {
                        state.tremolo_start = !state.tremolo_start;
                        let kind = if state.tremolo_start { "start" } else { "stop" };
                        let el = self.doc.element("tremolo", &[("type", kind)]);
                        self.doc.set_text(el, "3");
                        ornaments.push(el);
                    }
                    "trill" => ornaments.push(self.doc.element("trill-mark", &[])),
                    "turn" => ornaments.push(self.doc.element("inverted-turn", &[])),
                    "slurStart" => {
                        self.doc.sub(notation, "slur", &[("type", "start")]);
                    }
                    "slurStop" => {
                        self.doc.sub(notation, "slur", &[("type", "stop")]);
                    }
                    "tieStart" => {
                        self.doc.sub(notation, "tied", &[("type", "start")]);
                    }
                    "tieStop" => {
                        self.doc.sub(notation, "tied", &[("type", "stop")]);
                    }
                    _ => {} // homr raises "Unsupported articulation"
                }
            }
        }
        for mark in tuplet_mark.split('_') {
            if !mark.is_empty() {
                self.doc.sub(notation, "tuplet", &[("type", mark)]);
            }
        }
        if !arts.is_empty() {
            let parent = self.doc.sub(notation, "articulations", &[]);
            for a in arts {
                self.doc.append(parent, a);
            }
        }
        if !ornaments.is_empty() {
            let parent = self.doc.sub(notation, "ornaments", &[]);
            for a in ornaments {
                self.doc.append(parent, a);
            }
        }
    }

    fn slurs(&mut self, note: Id, slurs: &str, number: i128) {
        let notation = match self.doc.find(note, "notations") {
            Some(n) => n,
            None => self.doc.sub(note, "notations", &[]),
        };
        let number = number.to_string();
        match slurs {
            "slurStart" => {
                self.doc
                    .sub(notation, "slur", &[("type", "start"), ("number", &number)]);
            }
            "slurStop" => {
                self.doc
                    .sub(notation, "slur", &[("type", "stop"), ("number", &number)]);
            }
            "slurStart_slurStop" => {
                self.doc
                    .sub(notation, "slur", &[("type", "stop"), ("number", &number)]);
                self.doc
                    .sub(notation, "slur", &[("type", "start"), ("number", &number)]);
            }
            _ => {}
        }
    }

    fn note_or_rest(
        &mut self,
        s: &Symbol,
        layer: usize,
        is_chord: bool,
        state: &mut State,
        tuplet_mark: &str,
    ) -> Id {
        let note = self.doc.element("note", &[]);
        if is_chord {
            self.doc.sub(note, "chord", &[]);
        }
        let d = s.duration();
        let grace = s.rhythm.contains('G');
        if grace {
            self.doc.sub(note, "grace", &[]);
        }
        if s.pitch == EMPTY {
            if d.fraction.num == 0 {
                self.doc.sub(note, "rest", &[("measure", "yes")]);
            } else {
                self.doc.sub(note, "rest", &[]);
            }
        } else if s.pitch == NONOTE {
            self.doc.sub(note, "rest", &[]);
        } else {
            let pitch = self.doc.sub(note, "pitch", &[]);
            let mut chars = s.pitch.chars();
            let step = chars.next().map(String::from).unwrap_or_default();
            let octave = chars.next().map(String::from).unwrap_or_default();
            self.doc.sub_text(pitch, "step", &step);
            self.doc.sub_text(pitch, "octave", &octave);
            if s.lift != NONOTE
                && s.lift != EMPTY
                && let Some(alter) = lift_to_alter(&s.lift)
            {
                self.doc.sub_text(pitch, "alter", &alter.to_string());
            }
        }
        if grace {
            self.doc.sub_text(note, "type", duration_name(d.kern));
        } else if d.fraction.num > 0 {
            let base = if d.kern == 0 { 1 } else { d.kern };
            let duration = (d.fraction * Fraction::int(state.division)).trunc().max(1);
            self.doc.sub_text(note, "duration", &duration.to_string());
            self.doc.sub_text(note, "type", duration_name(base));
        } else {
            self.doc
                .sub_text(note, "duration", &state.beats.to_string());
            self.doc.sub_text(note, "type", duration_name(0));
        }
        for _ in 0..d.dots {
            self.doc.sub(note, "dot", &[]);
        }
        let tuplet = d.actual_notes != d.normal_notes;
        if tuplet {
            let tm = self.doc.sub(note, "time-modification", &[]);
            self.doc
                .sub_text(tm, "actual-notes", &d.actual_notes.to_string());
            self.doc
                .sub_text(tm, "normal-notes", &d.normal_notes.to_string());
        }
        let staff = get_staff(s);
        self.doc
            .sub_text(note, "voice", &xml_voice(staff, layer).to_string());
        self.doc.sub_text(note, "staff", &staff.to_string());
        self.doc.set(note, POSITION_ATTRIBUTE, &s.position);
        self.articulations(
            note,
            &s.articulation,
            if tuplet { tuplet_mark } else { "" },
            state,
        );
        self.slurs(note, &s.slur, staff);
        if let Some((x, y)) = s.image_position {
            let c = self.doc.comment(&format!(
                " imgpos: {}, {} ",
                x.round_ties_even() as i64,
                y.round_ties_even() as i64
            ));
            self.doc.append(note, c);
        }
        note
    }

    fn measure_rest(&mut self, s: &Symbol, state: &State) -> Id {
        let note = self.doc.element("note", &[]);
        self.doc.sub(note, "rest", &[("measure", "yes")]);
        let duration = (state.nominator * Fraction::int(state.division))
            .trunc()
            .max(1);
        self.doc.sub_text(note, "duration", &duration.to_string());
        self.doc.sub_text(note, "voice", "1");
        self.doc.sub_text(note, "staff", &get_staff(s).to_string());
        note
    }

    fn forward_or_backup(&mut self, tag: &str, duration: Fraction, state: &State) -> Id {
        let el = self.doc.element(tag, &[]);
        let d = (duration * Fraction::int(state.division)).trunc().max(1);
        self.doc.sub_text(el, "duration", &d.to_string());
        el
    }

    fn note_chord(
        &mut self,
        chord: &Chord,
        state: &mut State,
        chord_duration: Fraction,
    ) -> Vec<Id> {
        // _group_notes: by duration, sorted
        let max_duration = chord
            .symbols
            .iter()
            .map(|s| s.duration().fraction)
            .max()
            .unwrap();
        let mut groups: BTreeMap<Fraction, Vec<Symbol>> = BTreeMap::new();
        for s in &chord.symbols {
            let d = s.duration();
            let key = if s.rhythm.contains('G') {
                Fraction::ZERO
            } else if d.fraction.num == 0 {
                max_duration
            } else {
                d.fraction
            };
            groups.entry(key).or_default().push(s.clone());
        }
        let count = groups.len();
        let longest = *groups.keys().last().unwrap();
        let mut result = Vec::new();
        for (i, (duration, members)) in groups.into_iter().enumerate() {
            let notes: Vec<&Symbol> = members
                .iter()
                .filter(|s| s.pitch != EMPTY && s.pitch != NONOTE)
                .collect();
            let rests: Vec<&Symbol> = members
                .iter()
                .filter(|s| s.pitch == EMPTY || s.pitch == NONOTE)
                .collect();
            for (k, n) in notes.iter().enumerate() {
                let mark = chord.mark_for(n);
                result.push(self.note_or_rest(n, i, k > 0, state, &mark));
            }
            if !rests.is_empty() && duration > Fraction::ZERO {
                if !notes.is_empty() {
                    result.push(self.forward_or_backup("backup", duration, state));
                }
                let mark = chord.mark_for(rests[0]);
                result.push(self.note_or_rest(rests[0], i, false, state, &mark));
            }
            if i != count - 1 && duration > Fraction::ZERO {
                result.push(self.forward_or_backup("backup", duration, state));
            }
        }
        if chord_duration < longest {
            result.push(self.forward_or_backup("backup", longest - chord_duration, state));
        }
        result
    }

    fn rebalance_voices(&mut self, measure: Id) {
        struct Event {
            staff: i64,
            start: i64,
            end: i64,
            notes: Vec<Id>,
        }
        let mut events: Vec<Event> = Vec::new();
        let (mut current, mut last_start) = (0i64, 0i64);
        for &child in self.doc.children(measure) {
            let dur = |doc: &Doc| {
                doc.find(child, "duration")
                    .map(|d| doc.text(d).unwrap_or("0").parse::<i64>().unwrap_or(0))
            };
            match self.doc.tag(child) {
                "backup" => {
                    if let Some(d) = dur(&self.doc) {
                        current -= d;
                    }
                    continue;
                }
                "forward" => {
                    if let Some(d) = dur(&self.doc) {
                        current += d;
                    }
                    continue;
                }
                "note" => {}
                _ => continue,
            }
            let duration = dur(&self.doc).unwrap_or(0);
            let staff = self
                .doc
                .find(child, "staff")
                .map_or(1, |s| self.doc.text(s).unwrap_or("1").parse().unwrap_or(1));
            let is_chord = self.doc.find(child, "chord").is_some();
            let start = if is_chord { last_start } else { current };
            let end = start + duration;
            if is_chord
                && events
                    .last()
                    .is_some_and(|e| e.staff == staff && e.start == start && e.end == end)
            {
                events.last_mut().unwrap().notes.push(child);
            } else if is_chord {
                events.push(Event {
                    staff,
                    start,
                    end,
                    notes: vec![child],
                });
            } else {
                last_start = start;
                current += duration;
                events.push(Event {
                    staff,
                    start,
                    end,
                    notes: vec![child],
                });
            }
        }
        let mut staffs: Vec<i64> = Vec::new();
        for e in &events {
            if !staffs.contains(&e.staff) {
                staffs.push(e.staff);
            }
        }
        for staff in staffs {
            let mut on_staff: Vec<&Event> = events.iter().filter(|e| e.staff == staff).collect();
            on_staff.sort_by_key(|e| (e.start, e.end));
            let mut active: Vec<(i64, i64)> = Vec::new();
            for e in on_staff {
                active.retain(|a| a.0 > e.start);
                let used: Vec<i64> = active.iter().map(|a| a.1).collect();
                let mut voice = if self.is_second_voice(e.notes[0]) {
                    2
                } else {
                    1
                };
                if used.contains(&voice) {
                    voice = 1;
                    while used.contains(&voice) {
                        voice += 1;
                    }
                }
                active.push((e.end, voice));
                let text = xml_voice(staff as i128, (voice - 1) as usize).to_string();
                for &n in &e.notes {
                    if let Some(v) = self.doc.find(n, "voice") {
                        self.doc.set_text(v, &text);
                    }
                }
            }
        }
    }

    fn is_second_voice(&self, note: Id) -> bool {
        self.doc
            .get(note, POSITION_ATTRIBUTE)
            .unwrap_or("")
            .ends_with('2')
    }

    fn measures(&mut self, voice: &[Symbol], is_first_part: bool, two_staves: bool) -> Vec<Id> {
        let chords = split_mixed_chords(add_tuplet_start_stop(group_into_chords(voice)));
        let (division, nominators) = division_and_nominators(&chords);
        let mut state = State {
            beats: 4 * DURATION_OF_QUARTER,
            division,
            nominator: nominators[0],
            tremolo_start: false,
            volta_number: 1,
            last_volta_measure: -10,
        };
        let mut clock = Clock::new();
        let mut measure_number: i64 = 1;
        let mut rest_measures: i64 = 0;
        let mut time_signature_no = 0;
        let mut measures: Vec<Id> = Vec::new();
        let mut current = self
            .doc
            .element("measure", &[("number", &measure_number.to_string())]);
        let first_attributes = self.attributes(current, None, false);
        self.doc
            .sub_text(first_attributes, "divisions", &(division / 4).to_string());
        if two_staves {
            self.doc.sub_text(first_attributes, "staves", "2");
            self.doc.sub_text(first_attributes, "part-symbol", "brace");
        }
        if is_first_part && let Some(metronome) = self.args.metronome.filter(|m| *m > 0) {
            let direction = self.doc.sub(current, "direction", &[]);
            let direction_type = self.doc.sub(direction, "direction-type", &[]);
            let m = self.doc.sub(direction_type, "metronome", &[]);
            self.doc.sub_text(m, "beat-unit", "quarter");
            self.doc.sub_text(m, "per-minute", &metronome.to_string());
            let tempo = self.args.tempo.filter(|t| *t > 0).unwrap_or(metronome);
            self.doc
                .sub(direction, "sound", &[("tempo", &tempo.to_string())]);
        }
        let positions: Vec<&str> = if two_staves {
            vec!["upper", "lower"]
        } else {
            vec!["upper"]
        };
        let measure_rests = |b: &mut Self, measure: Id, state: &State| {
            for (k, position) in positions.iter().enumerate() {
                if k > 0 {
                    let backup = b.forward_or_backup("backup", state.nominator, state);
                    b.doc.append(measure, backup);
                }
                let rest = b.measure_rest(&Symbol::with_position("measureRest", position), state);
                b.doc.append(measure, rest);
            }
        };
        let close = |b: &mut Self,
                     current: Id,
                     measures: &mut Vec<Id>,
                     clock: &mut Clock,
                     measure_number: &mut i64,
                     rest_measures: &mut i64,
                     state: &State| {
            b.rebalance_voices(current);
            measures.push(current);
            *clock = Clock::new();
            for _ in 0..*rest_measures {
                *measure_number += 1;
                let m = b
                    .doc
                    .element("measure", &[("number", &measure_number.to_string())]);
                measure_rests(b, m, state);
                measures.push(m);
            }
            *rest_measures = 0;
        };
        let mut attributes: Option<Id> = Some(first_attributes);
        let n = chords.len();
        for (group_no, chord) in chords.iter().enumerate() {
            let symbol = &chord.symbols[0];
            let rhythm = symbol.rhythm.as_str();
            let last = attributes.take();
            if symbol.is_note_or_rest() {
                if chord.symbols.len() == 1 && rhythm.ends_with('m') {
                    let a = self.attributes(current, last, false);
                    attributes = Some(a);
                    // build_multi_measure_rest
                    if self.doc.find(a, "measure-style").is_none() {
                        let duration: i64 = rhythm
                            .split('_')
                            .nth(1)
                            .unwrap_or("1")
                            .replace('m', "")
                            .parse()
                            .unwrap_or(1);
                        let style = self.doc.sub(a, "measure-style", &[]);
                        self.doc
                            .sub_text(style, "multiple-rest", &duration.to_string());
                        if duration > 0 {
                            measure_rests(self, current, &state);
                            rest_measures = duration - 1;
                        }
                    }
                } else {
                    let parts = chord.by_position();
                    let gap = clock.wait_for_voices(chord);
                    if gap > Fraction::ZERO {
                        let f = self.forward_or_backup("forward", gap, &state);
                        self.doc.append(current, f);
                    }
                    let advance = clock.advance(chord);
                    for (k, part) in parts.iter().enumerate() {
                        let duration = if k == parts.len() - 1 {
                            advance
                        } else {
                            Fraction::ZERO
                        };
                        for x in self.note_chord(part, &mut state, duration) {
                            self.doc.append(current, x);
                        }
                    }
                }
                continue;
            }
            let new_measure = |b: &mut Self, number: i64| {
                b.doc.element("measure", &[("number", &number.to_string())])
            };
            if rhythm == "measureRest" {
                let mut rests: Vec<&Symbol> = chord.symbols.iter().collect();
                rests.sort_by_key(|s| get_staff(s));
                for (k, rest) in rests.iter().enumerate() {
                    if k > 0 {
                        let backup = self.forward_or_backup("backup", state.nominator, &state);
                        self.doc.append(current, backup);
                    }
                    let r = self.measure_rest(rest, &state);
                    self.doc.append(current, r);
                }
            } else if rhythm == "newline" {
                if group_no != n - 1 {
                    self.doc.sub(current, "print", &[("new-system", "yes")]);
                }
            } else if rhythm.starts_with("clef") {
                let a = self.attributes(current, last, true);
                attributes = Some(a);
                for s in &chord.symbols {
                    if let Some(sign_line) = s.rhythm.strip_prefix("clef_") {
                        let clef =
                            self.doc
                                .sub(a, "clef", &[("number", &get_staff(s).to_string())]);
                        let mut c = sign_line.chars();
                        self.doc.sub_text(
                            clef,
                            "sign",
                            &c.next().map(String::from).unwrap_or_default(),
                        );
                        self.doc.sub_text(
                            clef,
                            "line",
                            &c.next().map(String::from).unwrap_or_default(),
                        );
                    }
                }
            } else if rhythm.starts_with("keySignature") {
                let a = self.attributes(current, last, false);
                attributes = Some(a);
                let key = self.doc.sub(a, "key", &[]);
                self.doc
                    .sub_text(key, "fifths", rhythm.split('_').nth(1).unwrap_or("0"));
            } else if rhythm.starts_with("timeSignature") {
                let a = self.attributes(current, last, false);
                attributes = Some(a);
                state.nominator = nominators[time_signature_no.min(nominators.len() - 1)];
                time_signature_no += 1;
                let time = self.doc.sub(a, "time", &[]);
                let denominator = rhythm.split('/').nth(1).unwrap_or("4");
                let d: i128 = denominator.parse().unwrap_or(4);
                let beats = (state.nominator * Fraction::int(d)).trunc().max(1);
                self.doc.sub_text(time, "beats", &beats.to_string());
                self.doc.sub_text(time, "beat-type", denominator);
                state.beats = beats;
            } else if rhythm.contains("barline") {
                if rhythm != "barline" {
                    let barline = self.barline(current, "right");
                    let style = if rhythm == "bolddoublebarline" {
                        "heavy-heavy"
                    } else {
                        "light-light"
                    };
                    self.doc.sub_text(barline, "bar-style", style);
                }
                close(
                    self,
                    current,
                    &mut measures,
                    &mut clock,
                    &mut measure_number,
                    &mut rest_measures,
                    &state,
                );
                measure_number += 1;
                current = new_measure(self, measure_number);
            } else if rhythm == "repeatStart" {
                close(
                    self,
                    current,
                    &mut measures,
                    &mut clock,
                    &mut measure_number,
                    &mut rest_measures,
                    &state,
                );
                measure_number += 1;
                current = new_measure(self, measure_number);
                let barline = self.barline(current, "right");
                self.repeat(barline, "repeatStart");
            } else if rhythm == "repeatEnd" {
                let barline = self.barline(current, "right");
                self.repeat(barline, "repeatEnd");
                close(
                    self,
                    current,
                    &mut measures,
                    &mut clock,
                    &mut measure_number,
                    &mut rest_measures,
                    &state,
                );
                measure_number += 1;
                current = new_measure(self, measure_number);
            } else if rhythm == "repeatEndStart" {
                let barline = self.barline(current, "right");
                self.repeat(barline, "repeatEnd");
                close(
                    self,
                    current,
                    &mut measures,
                    &mut clock,
                    &mut measure_number,
                    &mut rest_measures,
                    &state,
                );
                measure_number += 1;
                current = new_measure(self, measure_number);
                let barline = self.barline(current, "right");
                self.repeat(barline, "repeatStart");
            } else if rhythm.starts_with("voltaStart") {
                if measure_number == state.last_volta_measure + 1 {
                    state.volta_number += 1;
                } else {
                    state.volta_number = 1;
                }
                let barline = self.barline(current, "left");
                self.doc.sub(
                    barline,
                    "ending",
                    &[
                        ("type", "start"),
                        ("number", &state.volta_number.to_string()),
                    ],
                );
            } else if rhythm.starts_with("voltaStop") || rhythm.starts_with("voltaDiscontinue") {
                state.last_volta_measure = measure_number;
                let barline = self.barline(current, "right");
                let kind = if rhythm.starts_with("voltaStop") {
                    "stop"
                } else {
                    "discontinue"
                };
                self.doc.sub(
                    barline,
                    "ending",
                    &[("type", kind), ("number", &state.volta_number.to_string())],
                );
            } else if rhythm.starts_with("dynamic") || symbol.articulation.starts_with("dynamic") {
                for s in &chord.symbols {
                    self.dynamic(s, current);
                }
            }
        }
        if !self.doc.children(current).is_empty() {
            close(
                self,
                current,
                &mut measures,
                &mut clock,
                &mut measure_number,
                &mut rest_measures,
                &state,
            );
        }
        if self.doc.find(measures[0], "attributes/time").is_none() {
            let time = self.doc.sub(first_attributes, "time", &[]);
            let beats = (state.nominator * Fraction::int(4)).trunc().max(1);
            self.doc.sub_text(time, "beats", &beats.to_string());
            self.doc.sub_text(time, "beat-type", "4");
        }
        measures
    }

    fn repeat(&mut self, barline: Id, kind: &str) {
        if self.doc.find(barline, "repeat").is_some() {
            return;
        }
        let direction = if kind == "repeatStart" {
            "forward"
        } else {
            "backward"
        };
        self.doc.sub(barline, "repeat", &[("direction", direction)]);
    }

    fn pitch_key(&self, note: Id) -> Option<String> {
        let pitch = self.doc.find(note, "pitch")?;
        Some(
            ["step", "alter", "octave"]
                .iter()
                .map(|p| self.doc.find_text(pitch, p, "").to_string())
                .collect::<Vec<_>>()
                .join("|"),
        )
    }

    fn slur_of(&self, note: Id, kind: &str) -> Option<(Id, Id)> {
        for notation in self.doc.find_all(note, "notations") {
            for slur in self.doc.find_all(notation, "slur") {
                if self.doc.get(slur, "type") == Some(kind) {
                    return Some((slur, notation));
                }
            }
        }
        None
    }

    fn add_tie(&mut self, note: Id, kind: &str, notation: Id) {
        let tie = self.doc.element("tie", &[("type", kind)]);
        let position = self
            .doc
            .find(note, "duration")
            .and_then(|d| self.doc.children(note).iter().position(|&c| c == d))
            .map_or(0, |p| p + 1);
        self.doc.insert(note, position, tie);
        let tied = self.doc.element("tied", &[("type", kind)]);
        self.doc.insert(notation, 0, tied);
    }

    /// `convert_ties`: slurs between the same pitch in successive events of a voice are ties.
    fn convert_ties(&mut self, part: Id) {
        let mut previous: Vec<((String, String), Vec<Id>)> = Vec::new();
        for measure in self.doc.find_all(part, "measure") {
            let mut events: Vec<Vec<Id>> = Vec::new();
            for note in self.doc.find_all(measure, "note") {
                if self.doc.find(note, "chord").is_some() && !events.is_empty() {
                    events.last_mut().unwrap().push(note);
                } else {
                    events.push(vec![note]);
                }
            }
            for event in events {
                let first = event[0];
                let key = (
                    self.doc.find_text(first, "staff", "1").to_string(),
                    self.doc.find_text(first, "voice", "1").to_string(),
                );
                let before = match previous.iter_mut().find(|p| p.0 == key) {
                    Some(p) => Some(std::mem::replace(&mut p.1, event.clone())),
                    None => {
                        previous.push((key, event.clone()));
                        None
                    }
                };
                if let Some(before) = before {
                    self.tie_event(&before, &event);
                }
            }
        }
    }

    fn tie_event(&mut self, before: &[Id], after: &[Id]) {
        for &start in before {
            let Some((begin_slur, begin_notation)) = self.slur_of(start, "start") else {
                continue;
            };
            let Some(pitch) = self.pitch_key(start) else {
                continue;
            };
            for &stop in after {
                if self.pitch_key(stop).as_deref() != Some(pitch.as_str()) {
                    continue;
                }
                let Some((end_slur, end_notation)) = self.slur_of(stop, "stop") else {
                    continue;
                };
                self.doc.remove(begin_notation, begin_slur);
                self.doc.remove(end_notation, end_slur);
                self.add_tie(start, "start", begin_notation);
                self.add_tie(stop, "stop", end_notation);
                break;
            }
        }
    }

    /// `add_stems`: two voices on a staff get stems up and down.
    fn add_stems(&mut self, part: Id) {
        for measure in self.doc.find_all(part, "measure") {
            let notes: Vec<Id> = self
                .doc
                .find_all(measure, "note")
                .into_iter()
                .filter(|&n| self.doc.find(n, "rest").is_none())
                .collect();
            let mut staffs: Vec<String> = Vec::new();
            for &n in &notes {
                let s = self.doc.find_text(n, "staff", "1").to_string();
                if !staffs.contains(&s) {
                    staffs.push(s);
                }
            }
            for staff in staffs {
                let on_staff: Vec<Id> = notes
                    .iter()
                    .copied()
                    .filter(|&n| self.doc.find_text(n, "staff", "1") == staff)
                    .collect();
                let kinds: std::collections::BTreeSet<bool> = on_staff
                    .iter()
                    .filter(|&&n| {
                        self.doc
                            .get(n, POSITION_ATTRIBUTE)
                            .is_some_and(|p| !p.is_empty())
                    })
                    .map(|&n| self.is_second_voice(n))
                    .collect();
                if kinds.len() < 2 {
                    continue;
                }
                for &note in &on_staff {
                    let stem = self.doc.element("stem", &[]);
                    let direction = if self.is_second_voice(note) {
                        "down"
                    } else {
                        "up"
                    };
                    self.doc.set_text(stem, direction);
                    let position = match self.doc.find(note, "staff") {
                        Some(s) => self
                            .doc
                            .children(note)
                            .iter()
                            .position(|&c| c == s)
                            .unwrap(),
                        None => self.doc.children(note).len(),
                    };
                    self.doc.insert(note, position, stem);
                }
            }
        }
    }

    fn part(&mut self, voice: &[Symbol], index: usize, two_staves: bool) -> Id {
        let id = format!("P{}", index + 1);
        let part = self.doc.element("part", &[("id", &id)]);
        for m in self.measures(voice, index == 0, two_staves) {
            self.doc.append(part, m);
        }
        self.convert_ties(part);
        self.add_stems(part);
        for note in self.doc.iter(part, "note") {
            self.doc.pop_attr(note, POSITION_ATTRIBUTE);
        }
        part
    }
}

/// `generate_xml(args, voices, title)` serialised like `ElementTree.write`.
pub fn generate(args: &Arguments, voices: &[Vec<Symbol>], title: &str) -> String {
    let (doc, root) = generate_doc(args, voices, title);
    doc.to_string(root)
}

/// `generate_xml(args, voices, title)` as element tree.
pub fn generate_doc(args: &Arguments, voices: &[Vec<Symbol>], title: &str) -> (Doc, Id) {
    let mut b = Builder {
        doc: Doc::new(),
        args,
    };
    let root = b.doc.element("score-partwise", &[("version", "4.0")]);
    let work = b.doc.sub(root, "work", &[]);
    b.doc.sub_text(work, "work-title", title);
    let identification = b.doc.sub(root, "identification", &[]);
    let encoding = b.doc.sub(identification, "encoding", &[]);
    b.doc.sub_text(encoding, "software", "homr");
    let defaults = b.doc.sub(root, "defaults", &[]);
    if args.large_page {
        let layout = b.doc.sub(defaults, "page-layout", &[]);
        b.doc.sub_text(layout, "page-height", "300");
        b.doc.sub_text(layout, "page-width", "110");
    }
    let two_staves: Vec<bool> = voices
        .iter()
        .map(|v| v.iter().any(|s| is_lower_position(&s.position)))
        .collect();
    let part_list = b.doc.sub(root, "part-list", &[]);
    for (i, &two) in two_staves.iter().enumerate() {
        let id = format!("P{}", i + 1);
        let (name, instrument, sound, program) = if two {
            ("Piano", "Piano", "keyboard.piano", 1)
        } else {
            ("Voice", "Voice", "voice", 54)
        };
        let score_part = b.doc.sub(part_list, "score-part", &[("id", &id)]);
        b.doc.sub_text(score_part, "part-name", name);
        let instrument_id = format!("{id}-I1");
        let si = b
            .doc
            .sub(score_part, "score-instrument", &[("id", &instrument_id)]);
        b.doc.sub_text(si, "instrument-name", instrument);
        b.doc.sub_text(si, "instrument-sound", sound);
        let mi = b
            .doc
            .sub(score_part, "midi-instrument", &[("id", &instrument_id)]);
        b.doc.sub_text(mi, "midi-channel", &(i + 1).to_string());
        b.doc.sub_text(mi, "midi-program", &program.to_string());
        b.doc.sub_text(mi, "volume", "100");
        b.doc.sub_text(mi, "pan", "0");
    }
    for (i, voice) in voices.iter().enumerate() {
        let part = b.part(voice, i, two_staves[i]);
        b.doc.append(root, part);
    }
    (b.doc, root)
}

#[derive(Default, PartialEq, Debug, Clone)]
struct PartAttributes {
    divisions: Option<String>,
    key: Option<Vec<(String, String)>>,
    time: Option<Vec<(String, String)>>,
    clef: Option<Vec<(String, String)>>,
}

fn child_texts(doc: &Doc, id: Id, fields: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut result: Vec<(String, String)> = Vec::new();
    for (tag, name) in fields {
        for c in doc.find_all(id, tag) {
            let value = doc.text(c).unwrap_or("").to_string();
            match result.iter_mut().find(|e| e.0 == *name) {
                Some(e) => e.1 = value,
                None => result.push((name.to_string(), value)),
            }
        }
    }
    result
}

fn key_attributes(doc: &Doc, key: Id) -> Vec<(String, String)> {
    child_texts(
        doc,
        key,
        &[
            ("fifths", "Fifths"),
            ("key-alter", "KeyAlter"),
            ("mode", "Mode"),
        ],
    )
}

fn time_attributes(doc: &Doc, time: Id) -> Vec<(String, String)> {
    child_texts(
        doc,
        time,
        &[
            ("beats", "Beats"),
            ("beat-type", "BeatType"),
            ("interchangeable", "Interchangeable"),
            ("senza-misura", "SenzaMisura"),
        ],
    )
}

fn clef_attributes(doc: &Doc, clef: Id) -> Vec<(String, String)> {
    // relieur reads "Line" from <sign> as well
    child_texts(
        doc,
        clef,
        &[
            ("sign", "Sign"),
            ("sign", "Line"),
            ("clef-octave-change", "ClefOctaveChange"),
        ],
    )
}

fn same_fields(a: &Option<Vec<(String, String)>>, b: &[(String, String)]) -> bool {
    a.as_ref()
        .is_some_and(|a| a.len() == b.len() && a.iter().all(|e| b.contains(e)))
}

/// homr's `process_concat` (relieur): the measures of the following pages are appended to the
/// parts of the first page; attributes which repeat the first page's last ones are dropped.
/// Written like homr's merged file (comments are lost when homr reads the pages back).
pub fn concat(pages: &[(Doc, Id)]) -> String {
    let (first, first_root) = &pages[0];
    let mut doc = Doc::new();
    let root = doc.import(first, *first_root);
    let parts = doc.find_all(root, "part");
    let mut last: Vec<PartAttributes> = Vec::new();
    for &part in &parts {
        let mut a = PartAttributes::default();
        for measure in doc.find_all(part, "measure") {
            for attrib in doc.find_all(measure, "attributes") {
                for d in doc.find_all(attrib, "divisions") {
                    a.divisions = Some(doc.text(d).unwrap_or("").to_string());
                }
                for k in doc.find_all(attrib, "key") {
                    a.key = Some(key_attributes(&doc, k));
                }
                for t in doc.find_all(attrib, "time") {
                    a.time = Some(time_attributes(&doc, t));
                }
                for c in doc.find_all(attrib, "clef") {
                    a.clef = Some(clef_attributes(&doc, c));
                }
            }
        }
        last.push(a);
    }
    for (other, other_root) in &pages[1..] {
        let other_parts = other.find_all(*other_root, "part");
        for (ip, &part) in parts.iter().enumerate() {
            let Some(&source) = other_parts.get(ip) else {
                continue;
            };
            let mut current_len = doc.find_all(part, "measure").len();
            for measure in other.find_all(source, "measure") {
                let copy = doc.import(other, measure);
                let number: usize = doc.get(copy, "number").unwrap_or("0").parse().unwrap_or(0);
                if number == 1 {
                    for attrib in doc.find_all(copy, "attributes") {
                        for d in doc.find_all(attrib, "divisions") {
                            if last[ip].divisions.as_deref() == doc.text(d) {
                                doc.remove(attrib, d);
                            }
                        }
                        for k in doc.find_all(attrib, "key") {
                            if same_fields(&last[ip].key, &key_attributes(&doc, k)) {
                                doc.remove(attrib, k);
                            }
                        }
                        for t in doc.find_all(attrib, "time") {
                            if same_fields(&last[ip].time, &time_attributes(&doc, t)) {
                                doc.remove(attrib, t);
                            }
                        }
                        for c in doc.find_all(attrib, "clef") {
                            if same_fields(&last[ip].clef, &clef_attributes(&doc, c)) {
                                doc.remove(attrib, c);
                            }
                        }
                    }
                }
                doc.set(copy, "number", &(number + current_len).to_string());
                doc.append(part, copy);
            }
            current_len = doc.find_all(part, "measure").len();
            let _ = current_len;
        }
    }
    doc.to_string_with(root, "UTF-8")
}
