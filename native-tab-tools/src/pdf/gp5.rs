//! Guitar Pro 5.10 files with several tracks, playing techniques, repeats and lyrics.
//! Binary layout follows the PyGuitarPro format reference (LGPL-3.0).
use super::model::*;

/// Guitar Pro's default velocity (f); other values are written per note.
pub const DEFAULT_VELOCITY: u8 = 95;
const MAX_REPEAT_TIMES: u32 = 32;
const TRACK_COLORS: [[u8; 3]; 2] = [[29, 78, 216], [194, 65, 12]];

#[derive(Clone, Debug, Default)]
pub struct SongInfo {
    pub title: String,
    pub artist: String,
    pub tempo: u16,
    /// Lyrics: track (from 1), first bar (from 1) and text in Guitar Pro's lyric syntax.
    pub lyrics: Option<(usize, usize, String)>,
}

#[derive(Default)]
struct Writer(Vec<u8>);

/// Text as Windows-1252, without control characters and anything that encoding lacks.
fn encode(value: &str, max: usize) -> Vec<u8> {
    const HIGH: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";
    let bytes: Vec<u8> = value
        .chars()
        .filter(|c| !c.is_control())
        .filter_map(|c| match c as u32 {
            code @ (0..=0x7f | 0xa0..=0xff) => Some(code as u8),
            _ => HIGH.chars().position(|h| h == c).map(|i| 0x80 + i as u8),
        })
        .collect();
    bytes.into_iter().take(max).collect()
}

impl Writer {
    fn byte(&mut self, v: u8) {
        self.0.push(v);
    }
    fn signed(&mut self, v: i8) {
        self.0.extend(v.to_le_bytes());
    }
    fn short(&mut self, v: i16) {
        self.0.extend(v.to_le_bytes());
    }
    fn int(&mut self, v: i32) {
        self.0.extend(v.to_le_bytes());
    }
    fn zeros(&mut self, n: usize) {
        self.0.resize(self.0.len() + n, 0);
    }
    fn string(&mut self, v: &str) {
        let bytes = encode(v.trim(), 100);
        self.int(bytes.len() as i32 + 1);
        self.byte(bytes.len() as u8);
        self.0.extend(bytes);
    }
    fn long_string(&mut self, v: &str, max: usize) {
        let bytes = encode(v, max);
        self.int(bytes.len() as i32);
        self.0.extend(bytes);
    }
    fn fixed(&mut self, v: &str, size: usize) {
        let bytes = encode(v.trim(), size);
        self.byte(bytes.len() as u8);
        self.0.extend(&bytes);
        self.zeros(size - bytes.len());
    }

    fn header(&mut self, measure: &ScoreMeasure, previous: Option<&ScoreMeasure>) {
        let signature = |m: &ScoreMeasure| m.time_signature.unwrap_or((4, 4));
        let (n, d) = signature(measure);
        let (old_n, old_d) = previous.map_or((0, 0), signature);
        let endings = measure
            .endings
            .iter()
            .filter(|e| (1..=8).contains(*e))
            .fold(0u8, |mask, e| mask | 1 << (e - 1));
        let marker = measure.marker.as_deref();
        let flags = u8::from(n != old_n)
            | u8::from(d != old_d) << 1
            | u8::from(measure.repeat_open) << 2
            | u8::from(measure.repeat_times >= 2) << 3
            | u8::from(endings != 0) << 4
            | u8::from(marker.is_some()) << 5
            | u8::from(previous.is_none()) << 6;
        if previous.is_some() {
            self.byte(0);
        }
        self.byte(flags);
        if flags & 1 != 0 {
            self.byte(n);
        }
        if flags & 2 != 0 {
            self.byte(d);
        }
        if flags & 8 != 0 {
            self.byte(measure.repeat_times.min(MAX_REPEAT_TIMES) as u8);
        }
        if let Some(marker) = marker {
            self.string(&marker.chars().take(40).collect::<String>());
            self.0.extend([255, 0, 0, 0]);
        }
        if previous.is_none() {
            self.zeros(2); // key: C major
        }
        if endings != 0 {
            self.byte(endings);
        }
        if flags & 3 != 0 {
            self.0.extend([2, 2, 2, 2]);
        }
        if endings == 0 {
            self.byte(0);
        }
        self.byte(0); // triplet feel
    }

    fn track(&mut self, track: &Track, number: usize) {
        if number == 0 {
            self.byte(0);
        }
        self.byte(0x08 | u8::from(track.muted) << 5); // visible, muted
        self.fixed(&track.name, 40);
        self.int(track.tuning.len() as i32);
        for slot in 0..7 {
            self.int(track.tuning.get(slot).copied().unwrap_or(0));
        }
        let channel = 2 * number as i32 + 1;
        let notes = track
            .measures
            .iter()
            .flat_map(|m| &m.beats)
            .flat_map(|b| &b.notes);
        let frets = notes.map(|n| i32::from(n.fret)).max().unwrap_or(0).max(24);
        for v in [1, channel, channel + 1, frets, 0] {
            self.int(v);
        }
        self.0.extend(TRACK_COLORS[number % TRACK_COLORS.len()]);
        self.byte(0);
        self.short(0x43); // tablature, notation, chord diagrams
        self.zeros(2);
        // RSE: humanize, three unknown values, instrument, equalizer, effect names
        self.byte(0);
        for v in [0, 0, 100, 0, 0, 0, -1, -1, -1, -1] {
            self.int(v);
        }
        self.zeros(4);
        self.string("");
        self.string("");
    }

    fn beat(&mut self, beat: &ScoreBeat, tempo: Option<u16>, tuning: &[i32]) {
        let (value, dotted) = duration(beat.units);
        let stroke = beat.notes.iter().find_map(|n| n.technique.stroke);
        let tapped = beat.notes.iter().any(|n| n.technique.tapped);
        let effects = stroke.is_some() || tapped;
        self.byte(
            u8::from(dotted)
                | u8::from(effects) << 3
                | u8::from(tempo.is_some()) << 4
                | u8::from(beat.triplet) << 5
                | u8::from(beat.is_rest()) << 6,
        );
        if beat.is_rest() {
            self.byte(2);
        }
        self.signed(value);
        if beat.triplet {
            self.int(3);
        }
        if effects {
            self.byte(u8::from(tapped) << 5 | u8::from(stroke.is_some()) << 6);
            self.byte(0);
            if tapped {
                self.byte(1);
            }
            match stroke {
                Some(Direction::Down) => self.0.extend([0, 3]), // speed: a 32nd
                Some(Direction::Up) => self.0.extend([3, 0]),
                None => {}
            }
        }
        if let Some(tempo) = tempo {
            self.signed(-1);
            for _ in 0..4 {
                self.int(-1);
            }
            for _ in 0..6 {
                self.signed(-1);
            }
            self.string("");
            self.int(i32::from(tempo));
            self.zeros(3); // duration of the change, visible, flags
            self.signed(-2); // no wah
            self.string("");
            self.string("");
        }
        self.byte(
            beat.notes
                .iter()
                .fold(0, |mask, n| mask | 1 << (7 - n.string)),
        );
        let mut notes: Vec<_> = beat.notes.iter().collect();
        notes.sort_by_key(|n| n.string);
        for note in notes {
            let open = tuning.get(note.string as usize - 1).copied().unwrap_or(0);
            self.note(note, open);
        }
        self.short(0);
    }

    fn note(&mut self, note: &ScoreNote, open: i32) {
        let t = &note.technique;
        let bend = !note.dead && t.bend_semitones > 0;
        let grace = t.grace_fret.filter(|_| !note.dead);
        let slides = (u8::from(note.slide) * 2)
            | u8::from(note.slide_shift && !note.slide)
            | match t.slide_out {
                Some(Direction::Down) => 4,
                Some(Direction::Up) => 8,
                None => 0,
            }
            | match t.slide_in {
                Some(Side::Below) => 16,
                Some(Side::Above) => 32,
                None => 0,
            };
        let first = u8::from(bend)
            | u8::from(note.hammer) << 1
            | u8::from(t.let_ring) << 3
            | u8::from(grace.is_some()) << 4;
        let second = u8::from(t.staccato)
            | u8::from(t.palm_mute) << 1
            | u8::from(slides != 0) << 3
            | u8::from(t.harmonic.is_some()) << 4
            | u8::from(t.vibrato) << 6;
        let velocity = t.velocity.unwrap_or(DEFAULT_VELOCITY);
        let dynamic = (velocity + 1) / 16;
        let effects = first != 0 || second != 0;
        self.byte(
            0x20 | u8::from(note.ghost) << 2
                | u8::from(effects) << 3
                | u8::from(velocity != DEFAULT_VELOCITY) << 4,
        );
        self.byte(if note.dead {
            3
        } else if note.tie {
            2
        } else {
            1
        });
        if velocity != DEFAULT_VELOCITY {
            self.byte(dynamic);
        }
        self.byte(if note.tie && !note.dead { 0 } else { note.fret });
        self.byte(0);
        if !effects {
            return;
        }
        self.byte(first);
        self.byte(second);
        if bend {
            self.bend(t);
        }
        if let Some(fret) = grace {
            self.byte(fret);
            self.byte(dynamic);
            self.byte(if t.grace_hammer { 3 } else { 0 });
            self.byte(2); // a 32nd
            self.byte(0);
        }
        if slides != 0 {
            self.byte(slides);
        }
        match t.harmonic {
            Some(Harmonic::Natural) => self.byte(1),
            Some(Harmonic::Pinch) => self.byte(4),
            Some(Harmonic::Artificial) => {
                // One octave above the fretted note: note letter, accidental, octave.
                let pitch = (open + i32::from(note.fret)).rem_euclid(12) as u8;
                let sharp = [1, 3, 6, 8, 10].contains(&pitch);
                self.0
                    .extend([2, pitch - u8::from(sharp), u8::from(sharp), 1]);
            }
            None => {}
        }
    }

    /// Straight lines across the note, as alphaTab, Guitar Pro and TuxGuitar all play them.
    /// Positions run to 60, 100 is a whole tone.
    fn bend(&mut self, t: &Technique) {
        let peak = i32::from(t.bend_semitones) * 50;
        let (kind, points): (u8, &[(i32, i32)]) = match (t.bend_pre, t.bend_release) {
            (true, true) => (5, &[(0, peak), (60, 0)]),
            (true, false) => (4, &[(0, peak), (60, peak)]),
            (false, true) => (2, &[(0, 0), (15, peak), (30, peak), (45, 0)]),
            (false, false) => (1, &[(0, 0), (60, peak)]),
        };
        self.byte(kind);
        self.int(peak);
        self.int(points.len() as i32);
        for (position, value) in points {
            self.int(*position);
            self.int(*value);
            self.byte(0);
        }
    }
}

/// GP5 duration code (0 = quarter, 1 = eighth …) and dot of a length in 32nds.
fn duration(units: u32) -> (i8, bool) {
    let dotted = units.is_multiple_of(3) && units > 0;
    let plain = if dotted { units / 3 * 2 } else { units.max(1) };
    (3 - plain.ilog2() as i8, dotted)
}

/// Writes tracks with the same number of measures; time signatures, repeats, markers and
/// tempo changes are taken from the first track.
pub fn write(tracks: &[Track], song: &SongInfo) -> Vec<u8> {
    let mut w = Writer::default();
    let first = &tracks[0].measures;
    w.fixed("FICHIER GUITAR PRO v5.10", 30);
    for text in [&song.title, "", &song.artist, "", "", "", "", "", ""] {
        w.string(text);
    }
    w.int(0); // notices
    let (track, bar, text) = song.lyrics.clone().unwrap_or_default();
    w.int(track as i32);
    w.int(bar.max(1) as i32);
    w.long_string(&text, 10_000);
    for _ in 0..4 {
        w.int(1);
        w.int(0);
    }
    w.int(100); // master volume
    w.int(0);
    w.zeros(11); // equalizer
    // Page size, margins, scale and header / footer templates
    for v in [210, 297, 10, 10, 15, 10, 100] {
        w.int(v);
    }
    w.0.extend([0xff, 1]);
    for template in [
        "%title%",
        "%subtitle%",
        "%artist%",
        "%album%",
        "Words by %words%",
        "Music by %music%",
        "Words & Music by %WORDSMUSIC%",
        "Copyright %copyright%",
        "All Rights Reserved - International Copyright Secured",
        "Page %N%/%P%",
        "Moderate",
    ] {
        w.string(template);
    }
    w.int(i32::from(song.tempo));
    w.zeros(1 + 1 + 4); // show the tempo, key, octave
    for channel in 0..64usize {
        let track = tracks.get(channel / 2);
        w.int(match track {
            Some(t) => t.instrument,
            None if channel % 16 == 9 => -1,
            None => 25,
        });
        let volume = if track.is_some_and(|t| t.muted) {
            0
        } else {
            13
        };
        w.0.extend([volume, 8, 0, 0, 0, 0, 0, 0]);
    }
    for name in DIRECTIONS {
        let bar = first
            .iter()
            .rposition(|m| m.sign == Some(name) || m.jump == Some(name));
        w.short(bar.map_or(-1, |i| i as i16 + 1));
    }
    w.int(0); // reverb
    w.int(first.len() as i32);
    w.int(tracks.len() as i32);
    for (i, measure) in first.iter().enumerate() {
        w.header(measure, i.checked_sub(1).map(|p| &first[p]));
    }
    for (number, track) in tracks.iter().enumerate() {
        w.track(track, number);
    }
    w.byte(0);
    for i in 0..first.len() {
        for (number, track) in tracks.iter().enumerate() {
            let measure = &track.measures[i];
            w.int(measure.beats.len() as i32);
            for (k, beat) in measure.beats.iter().enumerate() {
                let tempo = measure.tempo.filter(|_| number == 0 && k == 0);
                w.beat(beat, tempo, &track.tuning);
            }
            // Guitar Pro itself stores one empty beat in the unused second voice.
            w.int(1);
            w.0.extend([0x40, 0, 0, 0, 0, 0]);
            w.byte(0);
        }
    }
    w.0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn durations() {
        let codes = [
            (48, -2, true),
            (32, -2, false),
            (24, -1, true),
            (8, 0, false),
            (6, 1, true),
            (4, 1, false),
            (3, 2, true),
            (1, 3, false),
        ];
        for (units, value, dotted) in codes {
            assert_eq!(duration(units), (value, dotted), "{units}");
        }
    }
    #[test]
    fn windows_1252_text() {
        assert_eq!(encode("Ä€…\u{7}日x", 10), [0xc4, 0x80, 0x85, b'x']);
    }
}
