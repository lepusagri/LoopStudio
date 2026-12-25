//! Lays positioned tab events out in bars with note durations: from printed stems and rests
//! where a bar has them, else from the horizontal spacing. Every bar sums exactly to its time
//! signature.
use super::model::*;
use std::collections::{BTreeMap, BTreeSet};

/// Lengths Guitar Pro can express on one beat (plain or dotted), in 32nds.
pub const REPRESENTABLE_UNITS: [u32; 11] = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
const WHOLE_NOTE: u32 = 32;

/// Bars with notes whose durations came from printed rhythm or from the spacing.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub notated: usize,
    pub estimated: usize,
}
struct Column<'a> {
    x: f64,
    events: Vec<&'a TabEvent>,
}
impl Column<'_> {
    fn notes(&self) -> Content {
        let mut notes: Vec<ScoreNote> = self
            .events
            .iter()
            .map(|e| ScoreNote {
                string: e.string,
                fret: e.fret.unwrap_or(0),
                dead: e.fret.is_none(),
                parenthesized: e.parenthesized,
                tie_arc: e.tie_arc,
                link: e.link,
                technique: e.technique,
                ..ScoreNote::default()
            })
            .collect();
        notes.sort_by_key(|n| n.string);
        Content::Notes(notes)
    }
}
/// What sounds during one item of a bar.
#[derive(Clone)]
enum Content {
    Notes(Vec<ScoreNote>),
    /// Continues the notes sounding before it.
    TiePrevious {
        vibrato: bool,
    },
}
struct Item {
    content: Content,
    units: u32,
    triplet: bool,
}
impl Item {
    fn new(content: Content, units: u32) -> Self {
        Self {
            content,
            units,
            triplet: false,
        }
    }
    fn thirds(&self) -> u32 {
        self.units * if self.triplet { 2 } else { 3 }
    }
}

/// Decomposes a length into representable durations, longest first.
pub fn split_units(mut units: u32) -> Vec<u32> {
    let mut parts = vec![];
    for value in REPRESENTABLE_UNITS {
        while units >= value {
            parts.push(value);
            units -= value;
        }
    }
    parts
}
pub fn signature_units((n, d): (u8, u8)) -> u32 {
    u32::from(n) * 32 / u32::from(d)
}
pub fn rests(units: u32) -> Vec<ScoreBeat> {
    split_units(units)
        .into_iter()
        .map(ScoreBeat::rest)
        .collect()
}
pub fn rest_bar(units: u32) -> ScoreMeasure {
    ScoreMeasure::new(rests(units))
}

/// Groups events that are vertically aligned (a chord or a single note).
fn columns<'a>(system: &'a TabSystem, dropped: &mut usize) -> Vec<Column<'a>> {
    let mut events: Vec<_> = system.events.iter().collect();
    events.sort_by(|a, b| a.x.total_cmp(&b.x));
    let mut columns: Vec<Column> = vec![];
    for event in events {
        match columns.last_mut() {
            Some(last) if event.x - last.x <= 0.6 * system.char_width => {
                if last.events.iter().any(|e| e.string == event.string) {
                    *dropped += 1;
                } else {
                    last.events.push(event);
                }
            }
            _ => columns.push(Column {
                x: event.x,
                events: vec![event],
            }),
        }
    }
    columns
}

fn ties(notes: &[ScoreNote]) -> Vec<ScoreNote> {
    notes
        .iter()
        .filter(|n| !n.dead)
        .map(|n| ScoreNote {
            string: n.string,
            fret: n.fret,
            tie: true,
            technique: Technique {
                let_ring: n.technique.let_ring,
                palm_mute: n.technique.palm_mute,
                velocity: n.technique.velocity,
                ..Technique::default()
            },
            ..ScoreNote::default()
        })
        .collect()
}

/// Lays items out across measures, tying over bar lines.
fn sequence(items: Vec<Item>, units: u32) -> Vec<ScoreMeasure> {
    let full = 3 * units;
    let mut measures = vec![];
    let mut current: Vec<ScoreBeat> = vec![];
    let mut filled = 0;
    for item in items {
        let beat = |units: u32, first: bool| match &item.content {
            Content::Notes(notes) => ScoreBeat {
                notes: if first { notes.clone() } else { ties(notes) },
                ..ScoreBeat::rest(units)
            },
            Content::TiePrevious { vibrato } => ScoreBeat {
                tie_previous: true,
                tie_vibrato: *vibrato,
                ..ScoreBeat::rest(units)
            },
        };
        if item.triplet {
            // Never split: a notated bar holds whole triplets.
            current.push(ScoreBeat {
                triplet: true,
                ..beat(item.units, true)
            });
            filled += item.thirds();
        } else {
            let mut length = item.units;
            let mut first = true;
            while length > 0 {
                let take = ((full - filled) / 3).min(length);
                for part in split_units(take) {
                    current.push(beat(part, first));
                    first = false;
                }
                filled += 3 * take;
                length -= take;
                if length > 0 {
                    measures.push(ScoreMeasure::new(std::mem::take(&mut current)));
                    filled = 0;
                }
            }
        }
        if filled >= full {
            measures.push(ScoreMeasure::new(std::mem::take(&mut current)));
            filled = 0;
        }
    }
    if !current.is_empty() {
        current.extend(rests((full - filled) / 3));
        measures.push(ScoreMeasure::new(current));
    }
    measures
}

/// Proportional mapping of the bar width onto a 16th (or 32nd) grid.
fn proportional_onsets(xs: &[f64], origin: f64, end: f64, units: u32) -> Vec<u32> {
    let (count, units) = (xs.len() as i64, i64::from(units));
    let grid = if count * 2 <= units { 2 } else { 1 };
    let span = if end > origin { end - origin } else { 1. };
    let mut onsets: Vec<i64> = vec![];
    for x in xs {
        let q = ((x - origin) / span * units as f64 / grid as f64).round_ties_even() as i64 * grid;
        let q = q.clamp(0, units - grid);
        onsets.push(onsets.last().map_or(q, |last| q.max(last + grid)));
    }
    for (k, onset) in onsets.iter_mut().enumerate() {
        *onset = (*onset).min(units - (count - k as i64) * grid);
    }
    onsets.into_iter().map(|o| o.max(0) as u32).collect()
}

/// Maps positions to increasing onsets inside one bar. A gap between notes is assumed to be a
/// whole number of grid steps; the scale that lands every note near the grid and whose implied
/// bar length matches best wins, coarser grids first.
fn quantize(xs: &[f64], origin: f64, end: f64, units: u32) -> Vec<u32> {
    let offsets: Vec<f64> = xs.iter().map(|x| x - origin).collect();
    let mut gaps: Vec<f64> = offsets
        .windows(2)
        .map(|w| ((w[1] - w[0]) * 10.).round_ties_even() / 10.)
        .filter(|g| *g > 0.)
        .collect();
    gaps.sort_by(f64::total_cmp);
    gaps.dedup();
    let (width, length) = (end - origin, f64::from(units));
    let mut best: Option<(f64, Vec<u32>)> = None;
    for (grid, penalty) in [(4., 0.), (2., 0.05), (1., 0.12)] {
        if xs.len() as f64 * grid > length {
            continue;
        }
        let whole = (width > 0.).then_some(length / width);
        let scales = whole.into_iter().chain(
            gaps.iter()
                .flat_map(|gap| (1..9).map(move |k| grid * f64::from(k) / gap)),
        );
        for scale in scales {
            let positions = offsets.iter().map(|o| o * scale / grid);
            let onsets: Vec<f64> = positions
                .clone()
                .map(|p| p.round_ties_even() * grid)
                .collect();
            if onsets.windows(2).any(|w| w[1] <= w[0])
                || onsets[0] < 0.
                || onsets[onsets.len() - 1] > length - grid
            {
                continue;
            }
            let error = positions
                .map(|p| (p - p.round_ties_even()).abs())
                .fold(0., f64::max);
            if error > 0.25 {
                continue;
            }
            let cost = (width * scale - length).abs() / length + 0.5 * error + penalty;
            if best.as_ref().is_none_or(|b| cost < b.0) {
                best = Some((cost, onsets.iter().map(|o| *o as u32).collect()));
            }
        }
    }
    best.map_or_else(|| proportional_onsets(xs, origin, end, units), |b| b.1)
}

/// Durations from printed stems and rests, or `None` if they do not fill the bar exactly. A
/// note without a stem is a whole note.
fn notated_items(
    cols: &[&Column],
    marks: &[&RhythmMark],
    units: u32,
    end: f64,
    tolerance: f64,
) -> Option<Vec<Item>> {
    let stems: Vec<_> = marks.iter().filter(|m| !m.is_rest).collect();
    let mut entries: Vec<(f64, Item)> = vec![];
    let mut used = BTreeSet::new();
    for col in cols {
        let distance = |i: &usize| (stems[*i].x - col.x).abs();
        let nearest = (0..stems.len()).min_by(|a, b| distance(a).total_cmp(&distance(b)));
        let item = match nearest.filter(|i| distance(i) <= tolerance) {
            None => Item::new(col.notes(), WHOLE_NOTE),
            Some(i) if used.insert(i) => Item {
                content: col.notes(),
                units: stems[i].units?,
                triplet: stems[i].tuplet,
            },
            Some(_) => return None,
        };
        entries.push((col.x, item));
    }
    // A stem without a fret continues the notes before it (editors may hide tied frets).
    for (_, stem) in stems.iter().enumerate().filter(|(i, _)| !used.contains(i)) {
        let content = Content::TiePrevious {
            vibrato: stem.vibrato,
        };
        entries.push((
            stem.x,
            Item {
                content,
                units: stem.units?,
                triplet: stem.tuplet,
            },
        ));
    }
    for rest in marks.iter().filter(|m| m.is_rest) {
        let content = Content::Notes(vec![]);
        entries.push((
            rest.x,
            Item {
                content,
                units: rest.units?,
                triplet: rest.tuplet,
            },
        ));
    }
    entries.sort_by(|a, b| a.0.total_cmp(&b.0));
    let filled: u32 = entries.iter().map(|e| e.1.thirds()).sum();
    if filled < 3 * units {
        lengthen_halves(&mut entries, 3 * units - filled, end)?;
    } else if filled > 3 * units {
        return None;
    }
    Some(entries.into_iter().map(|e| e.1).collect())
}
/// Some editors draw half notes like quarter notes. Where a bar lacks exactly that length, the
/// quarter notes with clearly the most room after them are half notes.
fn lengthen_halves(entries: &mut [(f64, Item)], missing: u32, end: f64) -> Option<()> {
    const QUARTER: u32 = 8;
    let count = (missing / (3 * QUARTER)) as usize;
    let room = |i: usize| entries.get(i + 1).map_or(end, |e| e.0) - entries[i].0;
    let mut quarters: Vec<(usize, f64)> = (0..entries.len())
        .filter(|i| {
            let item = &entries[*i].1;
            let sounds = !matches!(&item.content, Content::Notes(notes) if notes.is_empty());
            item.units == QUARTER && !item.triplet && sounds
        })
        .map(|i| (i, room(i)))
        .collect();
    if !missing.is_multiple_of(3 * QUARTER) || count > quarters.len() {
        return None;
    }
    quarters.sort_by(|a, b| b.1.total_cmp(&a.1));
    if quarters
        .get(count)
        .is_some_and(|next| quarters[count - 1].1 < 1.2 * next.1)
    {
        return None;
    }
    for (i, _) in &quarters[..count] {
        entries[*i].1.units = 2 * QUARTER;
    }
    Some(())
}

/// Bars an empty bar stands for when "xN" is printed over it, else 1.
pub fn rest_count_at(system: &TabSystem, start: f64) -> u32 {
    system
        .rest_counts
        .iter()
        .find(|c| (c.0 - start).abs() <= system.char_width)
        .map_or(1, |c| c.1)
}

/// What is known around a line of tab while its bars are built.
struct Line<'a> {
    system: &'a TabSystem,
    columns: &'a [Column<'a>],
    /// First printed bar number of the next line.
    next_number: Option<u32>,
    track_has_rhythm: bool,
}
impl Line<'_> {
    /// Measures between two bar lines (more than one for multi-bar rests).
    fn segment(
        &self,
        start: f64,
        end: f64,
        units: u32,
        numbers: (Option<u32>, Option<u32>),
        stats: &mut Stats,
    ) -> Vec<ScoreMeasure> {
        let (system, unit) = (self.system, self.system.char_width);
        let cols: Vec<_> = self
            .columns
            .iter()
            .filter(|c| (start..end).contains(&c.x))
            .collect();
        let marks: Vec<_> = system
            .rhythm
            .iter()
            .filter(|m| (start..end).contains(&m.x))
            .collect();
        if cols.is_empty() {
            // Only tied notes, printed in the notation but not in the tab.
            if marks.iter().any(|m| !m.is_rest)
                && let Some(items) = notated_items(&[], &marks, units, end, unit)
            {
                stats.notated += 1;
                return sequence(items, units);
            }
            if system.tied_bars.iter().any(|x| (start - x).abs() <= unit) {
                return sequence(
                    vec![Item::new(Content::TiePrevious { vibrato: false }, units)],
                    units,
                );
            }
            if end - start < 3. * unit {
                return vec![];
            }
            let span = match numbers {
                (Some(a), Some(b)) if b > a + 1 && b - a <= 64 => b - a,
                _ => rest_count_at(system, start),
            };
            return (0..span).map(|_| rest_bar(units)).collect();
        }
        let notated = if !system.rhythm.is_empty() {
            notated_items(&cols, &marks, units, end, 0.6 * unit)
        } else if self.track_has_rhythm && cols.len() == 1 {
            // The part prints rhythm, but this line has no stems: a lone note is a whole note.
            Some(vec![Item::new(cols[0].notes(), units)])
        } else {
            None
        };
        if let Some(items) = notated {
            stats.notated += 1;
            return sequence(items, units);
        }
        stats.estimated += 1;
        let mut measures = sequence(self.spaced(&cols, start, end, units), units);
        for measure in &mut measures {
            measure.rhythm_estimated = true;
        }
        measures
    }
    /// Durations estimated from where the notes sit between the bar lines.
    fn spaced(&self, cols: &[&Column], start: f64, end: f64, units: u32) -> Vec<Item> {
        let unit = self.system.char_width;
        if cols.len() > units as usize {
            return cols.iter().map(|c| Item::new(c.notes(), 1)).collect();
        }
        let content_start = start + unit; // behind the bar line
        let origin =
            if self.system.source != Source::Text || cols[0].x - content_start <= 1.5 * unit {
                cols[0].x
            } else {
                content_start + unit // leading rest: one spacer before the grid
            };
        let xs: Vec<f64> = cols.iter().map(|c| c.x).collect();
        let onsets = quantize(&xs, origin, end, units);
        let mut items = vec![];
        if onsets[0] > 0 {
            items.push(Item::new(Content::Notes(vec![]), onsets[0]));
        }
        for (k, col) in cols.iter().enumerate() {
            let next = onsets.get(k + 1).copied().unwrap_or(units);
            items.push(Item::new(col.notes(), next - onsets[k]));
        }
        items
    }
    /// All measures of the line. A time signature printed in a bar applies from that bar on.
    fn measures(&self, signature: &mut (u8, u8), stats: &mut Stats) -> Vec<ScoreMeasure> {
        let system = self.system;
        let tolerance = system.char_width;
        let mut bounds = system.bars.clone();
        if bounds.is_empty() || self.columns.first().is_some_and(|c| c.x < bounds[0]) {
            bounds.insert(0, system.start_x);
        }
        if self
            .columns
            .last()
            .is_some_and(|c| c.x > bounds[bounds.len() - 1])
        {
            bounds.push(system.end_x);
        }
        let numbered = system.bar_numbers.len() + 1 == bounds.len();
        let number = |i: usize| {
            system
                .bar_numbers
                .get(i)
                .copied()
                .flatten()
                .filter(|_| numbered)
        };
        // Marks printed before `low` belong to an earlier bar; nothing is lost in skipped gaps.
        let mut low = f64::NEG_INFINITY;
        let mut low_ends = f64::NEG_INFINITY;
        let mut measures: Vec<ScoreMeasure> = vec![];
        let mut signature_low = f64::NEG_INFINITY;
        for (i, bar) in bounds.windows(2).enumerate() {
            let (start, end) = (bar[0], bar[1]);
            let printed = system
                .time_signatures
                .iter()
                .rfind(|s| s.0 >= signature_low && s.0 < end);
            if let Some(&(_, n, d)) = printed {
                *signature = (n, d);
            }
            signature_low = end;
            let following = if i + 2 < bounds.len() {
                number(i + 1)
            } else {
                self.next_number
            };
            let mut produced = self.segment(
                start,
                end,
                signature_units(*signature),
                (number(i), following),
                stats,
            );
            if produced.is_empty() {
                continue;
            }
            let last = produced.len() - 1;
            for measure in &mut produced {
                measure.time_signature = Some(*signature);
            }
            self.mark_repeats(start, end, &mut produced);
            let here = |x: f64| x >= low && x < end;
            produced[0].tempo = system.tempos.iter().rfind(|t| here(t.0)).map(|t| t.1);
            // Segno and Coda start their bar; jumps and "Fine" stand at the end of theirs.
            produced[0].sign = system
                .signs
                .iter()
                .rfind(|s| s.1 != "Fine" && here(s.0))
                .map(|s| s.1);
            let ends_here = |x: f64| x >= low_ends && x - tolerance < end;
            if system.signs.iter().any(|s| s.1 == "Fine" && ends_here(s.0)) {
                produced[last].sign = Some("Fine");
            }
            produced[last].jump = system.jumps.iter().rfind(|j| ends_here(j.0)).map(|j| j.1);
            let names: Vec<_> = system
                .sections
                .iter()
                .filter(|s| here(s.0))
                .map(|s| s.1.as_str())
                .collect();
            produced[0].marker = (!names.is_empty()).then(|| names.join(" / "));
            if let Some(first) = number(i) {
                let silent = produced
                    .iter()
                    .flat_map(|m| &m.beats)
                    .all(ScoreBeat::is_rest);
                for (offset, measure) in produced.iter_mut().enumerate() {
                    if offset == 0 || silent {
                        measure.number = Some(first + offset as u32);
                    }
                }
            }
            (low, low_ends) = (end, end + tolerance);
            measures.extend(produced);
        }
        // Printed past the last bar line: the line's last bar.
        if let Some(last) = measures.last_mut() {
            if system
                .signs
                .iter()
                .any(|s| s.1 == "Fine" && s.0 >= low_ends)
            {
                last.sign = Some("Fine");
            }
            if let Some(jump) = system.jumps.iter().rfind(|j| j.0 >= low_ends) {
                last.jump = Some(jump.1);
            }
        }
        measures
    }
    fn mark_repeats(&self, start: f64, end: f64, produced: &mut [ScoreMeasure]) {
        let (system, tolerance) = (self.system, self.system.char_width);
        let near = |x: f64, bar: f64| (x - bar).abs() <= tolerance;
        produced[0].repeat_open = system.repeat_starts.iter().any(|x| near(*x, start));
        let last = produced.len() - 1;
        produced[last].repeat_times = system
            .repeat_ends
            .iter()
            .filter(|r| near(r.0, end))
            .map(|r| r.1)
            .max()
            .unwrap_or(0);
        for (x0, x1, passes) in &system.endings {
            if x0 - tolerance <= start && start < x1 - tolerance {
                for measure in produced.iter_mut() {
                    measure.endings = passes.clone();
                }
            }
        }
    }
}

/// Gives stem-only beats tied copies of the notes sounding just before them.
fn fill_tied_continuations(measures: &mut [ScoreMeasure]) {
    let mut sounding: Vec<ScoreNote> = vec![];
    for beat in measures.iter_mut().flat_map(|m| &mut m.beats) {
        if std::mem::take(&mut beat.tie_previous) {
            beat.notes = ties(&sounding);
            for note in &mut beat.notes {
                note.technique.vibrato = beat.tie_vibrato;
            }
        }
        sounding.clone_from(&beat.notes); // a rest ends what was ringing
    }
}

/// Resolves marks that depend on the previous note on the same string:
/// * hammer, pull and slide marks move onto the note they start from;
/// * a parenthesised fret is a tie when it repeats a fret sounding just before it, else a
///   ghost note (also where ties are drawn as arcs and none arrives);
/// * a bend is held on a tied note unless it was released.
fn resolve_links(measures: &mut [ScoreMeasure]) {
    // String -> position (measure, beat, note) of its last note.
    let mut last: BTreeMap<u8, (usize, usize, usize)> = BTreeMap::new();
    let mut sounding: BTreeSet<u8> = BTreeSet::new();
    for m in 0..measures.len() {
        for b in 0..measures[m].beats.len() {
            for n in 0..measures[m].beats[b].notes.len() {
                let mut note = measures[m].beats[b].notes[n].clone();
                let at = last.insert(note.string, (m, b, n));
                let mut previous = at.map(|(m, b, n)| measures[m].beats[b].notes[n].clone());
                if note.parenthesized {
                    let held = previous
                        .as_ref()
                        .is_some_and(|p| !p.dead && p.fret == note.fret)
                        && sounding.contains(&note.string)
                        && note.tie_arc != Some(false);
                    note.tie |= held;
                    note.ghost |= !held;
                }
                if let Some(previous) = &mut previous {
                    let before = previous.technique;
                    if note.tie && before.bend_semitones > 0 {
                        if note.technique.bend_semitones > 0 {
                            note.technique.bend_pre = true;
                        } else if !before.bend_release {
                            note.technique.bend_semitones = before.bend_semitones;
                            note.technique.bend_pre = true;
                        }
                    }
                    if !previous.dead {
                        match note.link {
                            Some(Link::Hammer | Link::Pull) => previous.hammer = true,
                            Some(Link::ShiftSlide) => previous.slide_shift = true,
                            Some(Link::Slide) => previous.slide = true,
                            None => {}
                        }
                    }
                }
                if let (Some((m, b, n)), Some(previous)) = (at, previous) {
                    measures[m].beats[b].notes[n] = previous;
                }
                measures[m].beats[b].notes[n] = note;
            }
            sounding = measures[m].beats[b]
                .notes
                .iter()
                .map(|n| n.string)
                .collect();
        }
    }
}

/// Builds the measures of a track. `signature` is the time signature of the first bar.
pub fn build(
    systems: &[TabSystem],
    mut signature: (u8, u8),
    warnings: &mut Vec<String>,
) -> (Vec<ScoreMeasure>, Stats) {
    let mut dropped = 0;
    let columns: Vec<Vec<Column>> = systems.iter().map(|s| columns(s, &mut dropped)).collect();
    let mut stats = Stats::default();
    let mut measures = vec![];
    if systems.iter().all(|s| s.bars.len() >= 2) {
        let track_has_rhythm = systems.iter().any(|s| !s.rhythm.is_empty());
        for (i, system) in systems.iter().enumerate() {
            let next_number = systems
                .get(i + 1)
                .and_then(|s| s.bar_numbers.first().copied().flatten());
            let line = Line {
                system,
                columns: &columns[i],
                next_number,
                track_has_rhythm,
            };
            measures.extend(line.measures(&mut signature, &mut stats));
        }
    } else {
        warnings.push(crate::tr!(
            "Not every tab line has bar lines: bars were filled with even eighth notes.",
            "Nicht jede Tabzeile hat Taktstriche: Takte wurden mit gleichmäßigen Achteln gefüllt."
        ).into());
        let items = columns
            .iter()
            .flatten()
            .map(|c| Item::new(c.notes(), 4))
            .collect();
        measures = sequence(items, signature_units(signature));
        stats.estimated = measures.len();
        for measure in &mut measures {
            measure.time_signature = Some(signature);
            measure.rhythm_estimated = true;
        }
    }
    if dropped > 0 {
        warnings.push(crate::trf!(
            "{dropped} notes printed over another note of the same string left out.",
            "{dropped} Noten ausgelassen, die auf derselben Saite übereinander gedruckt sind."
        ));
    }
    fill_tied_continuations(&mut measures);
    resolve_links(&mut measures);
    (measures, stats)
}

/// Where `x` falls inside its bar, from 0 (bar line) to 1 (next bar line).
pub fn position_in_bar(bars: &[f64], x: f64) -> f64 {
    bars.windows(2).find(|w| x < w[1]).map_or(1., |w| {
        if w[1] > w[0] {
            ((x - w[0]) / (w[1] - w[0])).clamp(0., 1.)
        } else {
            0.
        }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn units(measures: &[ScoreMeasure]) -> Vec<Vec<u32>> {
        measures
            .iter()
            .map(|m| m.beats.iter().map(|b| b.units).collect())
            .collect()
    }
    fn notes() -> Content {
        Content::Notes(vec![ScoreNote {
            string: 1,
            fret: 3,
            ..ScoreNote::default()
        }])
    }
    #[test]
    fn even_spacing_becomes_eighths() {
        let xs: Vec<f64> = (0..8).map(|i| 10. + 12. * f64::from(i)).collect();
        assert_eq!(quantize(&xs, 10., 106., 32), [0, 4, 8, 12, 16, 20, 24, 28]);
    }
    #[test]
    fn long_notes_tie_over_the_bar_line() {
        let measures = sequence(vec![Item::new(notes(), 20), Item::new(notes(), 20)], 32);
        assert_eq!(units(&measures), [vec![16, 4, 12], vec![8, 24]]);
        assert!(measures[0].beats[1].notes[0].tie && measures[1].beats[0].notes[0].tie);
        assert!(!measures[0].beats[2].notes[0].tie && measures[1].beats[1].is_rest());
    }
    #[test]
    fn triplets_fill_a_bar() {
        let triplet = || Item {
            content: notes(),
            units: 4,
            triplet: true,
        };
        let mut items = vec![triplet(), triplet(), triplet()];
        items.push(Item::new(notes(), 24));
        let measures = sequence(items, 32);
        assert_eq!(units(&measures), [vec![4, 4, 4, 24]]);
        assert_eq!(measures[0].thirds(), 96);
    }
}
