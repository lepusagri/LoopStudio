//! Data shared by the extractors, the rhythm engine and the GP5 writer.
//!
//! String 1 is the highest string (the top line of a tab staff). Durations are 32nd notes.

/// Technique connecting a note to the previous note on the same string.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    Hammer,
    Pull,
    /// Slide without picking the second note.
    Slide,
    /// Slide where the second note is picked again.
    ShiftSlide,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Harmonic {
    Natural,
    Pinch,
    Artificial,
}
/// Direction on the page or in pitch: `Up` is towards the high strings / higher pitch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Below,
    Above,
}

/// Playing techniques printed with a note.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Technique {
    pub vibrato: bool,
    pub bend_semitones: u8,
    pub bend_release: bool,
    /// Bent before picking (straight arrow), or a bend held on a tied note.
    pub bend_pre: bool,
    pub let_ring: bool,
    pub palm_mute: bool,
    /// Strum: `Down` is played from the low to the high strings.
    pub stroke: Option<Direction>,
    /// MIDI velocity from the dynamic mark in force.
    pub velocity: Option<u8>,
    pub slide_in: Option<Side>,
    pub slide_out: Option<Direction>,
    pub harmonic: Option<Harmonic>,
    pub tapped: bool,
    pub staccato: bool,
    /// Grace note played just before this note, on the same string.
    pub grace_fret: Option<u8>,
    pub grace_hammer: bool,
}

/// A mark on one tablature string at horizontal position `x`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TabEvent {
    pub x: f64,
    pub string: u8,
    /// `None` for dead notes.
    pub fret: Option<u8>,
    /// Printed in parentheses: a tie when it repeats the fret before it, else a ghost note.
    pub parenthesized: bool,
    /// Whether an arc arrives at a parenthesised note; `None` where ties are not drawn as arcs.
    pub tie_arc: Option<bool>,
    pub link: Option<Link>,
    /// Printed small: a grace note.
    pub grace: bool,
    pub technique: Technique,
}

/// A printed rhythm symbol: a stem (with beams, flags, dots) or a rest.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RhythmMark {
    pub x: f64,
    /// Written length, or `None` when the symbol cannot be expressed (e.g. in a quintuplet).
    pub units: Option<u32>,
    /// Under a "3" or "6" bracket: sounds 2/3 of its written length.
    pub tuplet: bool,
    pub is_rest: bool,
    pub vibrato: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Text,
    Engraved,
    Image,
}

/// Navigation marks by their Guitar Pro names, in the order the GP5 file stores them.
pub const DIRECTIONS: [&str; 19] = [
    "Coda",
    "Double Coda",
    "Segno",
    "Segno Segno",
    "Fine",
    "Da Capo",
    "Da Capo al Coda",
    "Da Capo al Double Coda",
    "Da Capo al Fine",
    "Da Segno",
    "Da Segno al Coda",
    "Da Segno al Double Coda",
    "Da Segno al Fine",
    "Da Segno Segno",
    "Da Segno Segno al Coda",
    "Da Segno Segno al Double Coda",
    "Da Segno Segno al Fine",
    "Da Coda",
    "Da Double Coda",
];

/// One line of tablature found on a page. Pairs start with the x position.
#[derive(Clone, Debug)]
pub struct TabSystem {
    pub page: usize,
    pub strings: usize,
    pub events: Vec<TabEvent>,
    /// x positions of the bar lines, sorted.
    pub bars: Vec<f64>,
    pub start_x: f64,
    pub end_x: f64,
    /// Horizontal clustering unit.
    pub char_width: f64,
    /// Tuning letters, string 1 first.
    pub labels: Vec<String>,
    pub source: Source,
    /// Printed number of the bar starting at `bars[i]`; one entry less than `bars`, or empty.
    pub bar_numbers: Vec<Option<u32>>,
    pub rhythm: Vec<RhythmMark>,
    pub sections: Vec<(f64, String)>,
    /// (x, syllable, joins the next one)
    pub lyrics: Vec<(f64, String, bool)>,
    pub dynamics: Vec<(f64, u8)>,
    /// (x0, x1, +1 crescendo / -1 diminuendo)
    pub hairpins: Vec<(f64, f64, i32)>,
    /// Bar lines starting an empty bar that a tie enters.
    pub tied_bars: Vec<f64>,
    pub time_signatures: Vec<(f64, u8, u8)>,
    pub tempos: Vec<(f64, u16)>,
    /// "Segno" / "Coda" / "Fine"
    pub signs: Vec<(f64, &'static str)>,
    /// "Da Segno al Coda" … at the end of a bar
    pub jumps: Vec<(f64, &'static str)>,
    pub repeat_starts: Vec<f64>,
    /// (bar line, times played)
    pub repeat_ends: Vec<(f64, u32)>,
    /// Empty bars with "xN" printed over them: a rest of N bars.
    pub rest_counts: Vec<(f64, u32)>,
    /// Volta brackets (x0, x1, passes)
    pub endings: Vec<(f64, f64, Vec<u8>)>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ScoreNote {
    pub string: u8,
    pub fret: u8,
    pub dead: bool,
    pub ghost: bool,
    pub tie: bool,
    /// Legato to the next note on this string.
    pub hammer: bool,
    pub slide: bool,
    pub slide_shift: bool,
    pub technique: Technique,
    /// Unresolved marks, see `rhythm::resolve_links`.
    pub parenthesized: bool,
    pub tie_arc: Option<bool>,
    pub link: Option<Link>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ScoreBeat {
    /// Written length, always one of `rhythm::REPRESENTABLE_UNITS`.
    pub units: u32,
    pub notes: Vec<ScoreNote>,
    /// Stem without a fret: continues the notes sounding before it.
    pub tie_previous: bool,
    pub tie_vibrato: bool,
    /// Three in the time of two.
    pub triplet: bool,
}
impl ScoreBeat {
    pub fn rest(units: u32) -> Self {
        Self {
            units,
            ..Self::default()
        }
    }
    pub fn is_rest(&self) -> bool {
        self.notes.is_empty()
    }
    /// Sounding length in thirds of a 32nd note, so triplets stay whole numbers.
    pub fn thirds(&self) -> u32 {
        self.units * if self.triplet { 2 } else { 3 }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ScoreMeasure {
    pub beats: Vec<ScoreBeat>,
    pub number: Option<u32>,
    pub marker: Option<String>,
    pub time_signature: Option<(u8, u8)>,
    pub repeat_open: bool,
    /// A repeat ends with this bar, played this many times in all (0: none).
    pub repeat_times: u32,
    pub endings: Vec<u8>,
    pub tempo: Option<u16>,
    pub sign: Option<&'static str>,
    pub jump: Option<&'static str>,
    pub rhythm_estimated: bool,
}
impl ScoreMeasure {
    pub fn new(beats: Vec<ScoreBeat>) -> Self {
        Self {
            beats,
            ..Self::default()
        }
    }
    pub fn thirds(&self) -> u32 {
        self.beats.iter().map(ScoreBeat::thirds).sum()
    }
}

/// One track.
#[derive(Clone, Debug)]
pub struct Track {
    pub name: String,
    /// MIDI values, string 1 first.
    pub tuning: Vec<i32>,
    pub measures: Vec<ScoreMeasure>,
    /// General MIDI program.
    pub instrument: i32,
    pub muted: bool,
}
