//! Title, artist, tempo, time signature and tuning printed on the first page.
use super::common::{max, median, pattern, runs};
use super::reader::{Char, DocumentInfo, Page, TextLine, group_lines, is_music};
use super::tunings;
use regex::Regex;

pub const MIN_BPM: f64 = 20.;
pub const MAX_BPM: f64 = 400.;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Metadata {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub tempo: Option<u16>,
    pub time_signature: Option<(u8, u8)>,
    /// Tuning letters, string 1 first.
    pub tuning_labels: Vec<String>,
}

/// Line text with spaces restored from horizontal gaps (PDFs rarely store them).
pub fn line_text(chars: &[&Char]) -> String {
    let mut out = String::new();
    for (i, char) in chars.iter().enumerate() {
        if i > 0 && char.x0 - chars[i - 1].x1 > 0.2 * char.height() {
            out.push(' ');
        }
        out.push(char.text);
    }
    out.trim().to_owned()
}

/// Length of a metronome note glyph in quarter notes.
fn metronome_note(c: char) -> f64 {
    match c {
        '\u{eca3}' | '\u{eca4}' => 2.,
        '\u{eca7}' | '\u{eca8}' => 0.5,
        _ => 1.,
    }
}
pattern!(
    TEMPO_NOTE,
    r"([\u{eca3}-\u{eca8}\u{e1d5}♩])\s*([\u{ecb7}.]?)\s*=\s*(\d{2,3})\b"
);
pattern!(TEMPO_EQUALS, r"^\W*=\s*(\d{2,3})\b");
pattern!(TEMPO_WORD, r"(?i)\b(?:tempo|bpm)\s*[:=]?\s*(\d{2,3})\b");
pattern!(TEMPO_BPM, r"(?i)\b(\d{2,3})\s*bpm\b");

/// BPM of a tempo mark ("♩ = 90", "= 90", "Tempo 90", "90 bpm").
pub fn tempo_from_text(text: &str) -> Option<u16> {
    let valid = |bpm: f64| {
        (MIN_BPM..=MAX_BPM)
            .contains(&bpm)
            .then(|| bpm.round_ties_even() as u16)
    };
    if let Some(m) = TEMPO_NOTE.captures(text) {
        let note = metronome_note(m[1].chars().next()?);
        let dot = if m[2].is_empty() { 1. } else { 1.5 };
        if let Some(bpm) = valid(m[3].parse::<f64>().ok()? * note * dot) {
            return Some(bpm);
        }
    }
    [&TEMPO_EQUALS, &TEMPO_WORD, &TEMPO_BPM]
        .iter()
        .find_map(|p| valid(p.captures(text)?[1].parse().ok()?))
}

pub const COMMON_TIME: char = '\u{e08a}';
pub const CUT_TIME: char = '\u{e08b}';
/// Value of a SMuFL time signature digit.
pub fn time_digit(c: char) -> Option<u32> {
    ('\u{e080}'..='\u{e089}')
        .contains(&c)
        .then(|| c as u32 - 0xe080)
}
pub fn number_of(row: &[&Char]) -> Option<u8> {
    let mut row = row.to_vec();
    row.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    let value = row.iter().try_fold(0u32, |n, c| {
        let digit = time_digit(c.text).or_else(|| c.text.to_digit(10))?;
        Some(n.checked_mul(10)? + digit)
    })?;
    u8::try_from(value).ok()
}

/// First stacked pair of time signature digits on the page, or common / cut time.
fn detect_time_signature(page: &Page) -> Option<(u8, u8)> {
    let mut glyphs: Vec<_> = page
        .chars
        .iter()
        .filter(|c| time_digit(c.text).is_some())
        .collect();
    glyphs.sort_by(|a, b| a.x0.total_cmp(&b.x0).then(a.top.total_cmp(&b.top)));
    for char in &page.chars {
        if glyphs.first().is_none_or(|g| char.x0 < g.x0) {
            match char.text {
                COMMON_TIME => return Some((4, 4)),
                CUT_TIME => return Some((2, 2)),
                _ => {}
            }
        }
    }
    let first = glyphs.first()?;
    let width = first.width();
    let mut cluster: Vec<_> = glyphs
        .iter()
        .copied()
        .filter(|c| (first.x0 - width..=first.x1 + width).contains(&c.x0))
        .collect();
    cluster.sort_by(|a, b| a.top.total_cmp(&b.top));
    let rows = runs(cluster, |row, c| {
        (c.top - row[0].top).abs() < 0.25 * c.height()
    });
    let [numerator, denominator] = rows.as_slice() else {
        return None;
    };
    let (n, d) = (number_of(numerator)?, number_of(denominator)?);
    ((1..=16).contains(&n) && [2, 4, 8, 16].contains(&d)).then_some((n, d))
}

pattern!(
    TUNING,
    r"(?i)^\s*(?:tuning|afina[cç][aã]o|stimmung|gestimmt auf)\s*[:\-]?\s*(.+)$"
);
pattern!(JOINED_NOTES, r"^(?:[A-H][#b]?){2,7}$");
pattern!(NOTE, r"[A-H][#b]?");
pattern!(NOTE_TOKEN, r"^[A-Ha-h][#b]?\d?$");
pattern!(STRING_TUNING, r"([①-⑦])\s*=\s*([A-Ha-h][#b♯♭]?)");

/// Labels (string 1 first) from "Tuning: E A D G B E" (low to high), "Tuning: Drop D" or
/// numbered strings ("① = E ② = B …"); strings not listed keep the standard note.
fn detect_tuning(texts: &[String]) -> Vec<String> {
    for text in texts {
        let Some(found) = TUNING.captures(text) else {
            continue;
        };
        let value = found[1].trim();
        let name = value.to_lowercase();
        if let Some(labels) = tunings::labels_of_name(name.trim_end_matches('.').trim()) {
            return labels;
        }
        let plain = value.replace('♯', "#").replace('♭', "b");
        let tokens: Vec<String> = plain
            .split(|c: char| c.is_whitespace() || [',', '-', '–'].contains(&c))
            .filter(|t| !t.is_empty())
            .flat_map(|t| {
                if JOINED_NOTES.is_match(t) {
                    NOTE.find_iter(t).map(|m| m.as_str().to_owned()).collect()
                } else {
                    vec![t.to_owned()]
                }
            })
            .collect();
        if (4..=7).contains(&tokens.len()) && tokens.iter().all(|t| NOTE_TOKEN.is_match(t)) {
            return tokens.iter().rev().map(|t| label(t)).collect();
        }
    }
    let mut strings: Vec<Option<String>> = vec![None; 7];
    for text in texts {
        for found in STRING_TUNING.captures_iter(text) {
            let number = found[1]
                .chars()
                .next()
                .map_or(0, |c| c as usize - '①' as usize);
            strings[number].get_or_insert_with(|| label(&found[2]));
        }
    }
    let count = strings
        .iter()
        .rposition(Option::is_some)
        .map_or(0, |i| i + 1);
    if count == 0 || strings.iter().flatten().count() < 2 {
        return vec![];
    }
    let standard = tunings::labels_of_name("standard").unwrap_or_default();
    // Editors that number the strings list all of them, or only the ones tuned differently.
    let count = if count == 5 && strings[..4].iter().any(Option::is_none) {
        6
    } else {
        count
    };
    (0..count.max(4))
        .map(|i| strings[i].clone().or_else(|| standard.get(i).cloned()))
        .collect::<Option<_>>()
        .unwrap_or_default()
}
fn label(token: &str) -> String {
    let token = token.replace('♯', "#").replace('♭', "b");
    let token = token.trim_end_matches(|c: char| c.is_ascii_digit());
    let mut chars = token.chars();
    chars
        .next()
        .map(|c| c.to_ascii_uppercase().to_string() + chars.as_str())
        .unwrap_or_default()
}

pattern!(
    LABELLED_TITLE,
    r"(?i)^\s*(?:title|titel|song|lied|t[ií]tulo|m[uú]sica)\s*[:\-]\s*(.+)$"
);
pattern!(
    LABELLED_ARTIST,
    r"(?i)^\s*(?:artist|artista|interpret|k[uü]nstler|band|banda|performed by)\s*[:\-]\s*(.+)$"
);
pattern!(
    CREDIT,
    r"(?i)^\s*(?:words\s*(?:and|&)\s*music\s+by|music\s+by|by|von|por)\s+(.+)$"
);
pattern!(
    NOT_ARTIST,
    r"(?i)tuning|stimmung|afina|tempo|capo|words\s+by|arranged|transcri|page|seite|p[aá]gina|=|:"
);
// The header of a printed web page, or the address bar in a screenshot.
pattern!(
    WEB_ADDRESS,
    r"(?i)https?://|www\.|\b[\w-]+\.(?:com|net|org|io|de)\b"
);
pattern!(WORD, r"[A-Za-zÀ-ÿ]{2,}");

/// Largest text near the top is the title, the next credit-like line the artist.
fn visual_title(page: &Page, lines: &[TextLine]) -> (Option<String>, Option<String>) {
    let lines: Vec<_> = lines
        .iter()
        .map(|l| (l, line_text(&l.chars)))
        .filter(|(_, text)| !WEB_ADDRESS.is_match(text))
        .collect();
    let candidates: Vec<_> = lines
        .iter()
        .filter(|(l, text)| {
            l.top() < 0.3 * page.height
                && WORD.is_match(text)
                && !text.chars().any(|c| is_music(c) || c == '♩')
        })
        .collect();
    let Some(largest) = max(candidates.iter().map(|(l, _)| l.height())) else {
        return (None, None);
    };
    // Lines of music glyphs are tall without being text.
    let words = lines.iter().filter(|(_, text)| !text.chars().any(is_music));
    if largest < 1.3 * median(words.map(|(l, _)| l.height())) {
        return (None, None); // one size of text: nothing marks the title
    }
    let Some((title, title_text)) = candidates.iter().find(|(l, _)| l.height() == largest) else {
        return (None, None);
    };
    let below = candidates.iter().filter(|(l, _)| l.top() > title.top());
    let mut artist = None;
    for (_, text) in below {
        if let Some(credit) = CREDIT.captures(text) {
            artist = Some(credit[1].trim().to_owned());
            break;
        }
        if artist.is_none() && !NOT_ARTIST.is_match(text) {
            artist = Some(text.clone());
        }
    }
    (Some(title_text.clone()), artist)
}

// Titles of song pages printed to PDF from the web ("Song Bass Tab by Artist | Songsterr").
pattern!(
    SONGSTERR,
    r#"(?i)^[\s_"'“”]*(.+?)[\s_"'“”]*\s+(?:\w+\s+)?(?:Tab|Tabs|Chords)\s+by\s+(.+?)\s*[_|]\s*Songsterr"#
);
pattern!(
    TAB_SITE,
    r"(?i)^(?:OFFICIAL\s+)?(.+?)\s+(?:CHORDS\s*&\s*TABS|CHORDS|TABS?|BASS\s+TABS?|PRO)\s+(?:\(ver\s*\d+\)\s+)?by\s+(.+?)\s*@\s*\w[\w -]*\.(?:com|net|org)\b"
);

fn site_title(text: &str) -> Option<(String, String)> {
    [&SONGSTERR, &TAB_SITE].iter().find_map(|p| {
        let found = p.captures(text)?;
        Some((found[1].trim().to_owned(), found[2].trim().to_owned()))
    })
}

/// Metadata from the first page's text and the document properties.
pub fn detect(page: &Page, info: &DocumentInfo) -> Metadata {
    let lines = group_lines(&page.chars);
    let texts: Vec<String> = lines.iter().map(|l| line_text(&l.chars)).collect();
    let labelled = |pattern: &Regex| {
        texts
            .iter()
            .find_map(|t| Some(pattern.captures(t)?[1].trim().to_owned()))
    };
    let (visual, visual_artist) = visual_title(page, &lines);
    // The author of a printed web page is the computer's user, not the artist.
    let (page_title, page_artist) = match info.title.as_deref().and_then(site_title) {
        Some((title, artist)) => (Some(title), Some(artist)),
        None => (info.title.clone(), info.author.clone()),
    };
    let quotes: &[char] = &['"', '\'', '“', '”', '‘', '’', '„', '«', '»', '_', ' '];
    let cut = |text: String| {
        let text: String = text.trim_matches(quotes).chars().take(100).collect();
        (!text.is_empty()).then_some(text)
    };
    Metadata {
        title: labelled(&LABELLED_TITLE)
            .or(visual)
            .or(page_title)
            .and_then(cut),
        artist: labelled(&LABELLED_ARTIST)
            .or(visual_artist)
            .or(page_artist)
            .and_then(cut),
        tempo: texts.iter().find_map(|t| tempo_from_text(t)),
        time_signature: detect_time_signature(page),
        tuning_labels: detect_tuning(&texts),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tuning(text: &str) -> String {
        detect_tuning(&text.split('\n').map(str::to_owned).collect::<Vec<_>>()).join(" ")
    }
    #[test]
    fn tempo_marks() {
        assert_eq!(tempo_from_text("♩ = 90"), Some(90));
        assert_eq!(tempo_from_text("\u{eca3} = 60"), Some(120));
        assert_eq!(tempo_from_text("\u{eca5}\u{ecb7} = 60"), Some(90));
        assert_eq!(tempo_from_text("Tempo: 132"), Some(132));
        assert_eq!(tempo_from_text("96 BPM"), Some(96));
        assert_eq!(tempo_from_text("Fret 12"), None);
        assert_eq!(tempo_from_text("♩ = 900"), None);
    }
    #[test]
    fn tuning_lines() {
        assert_eq!(tuning("Tuning: D A D G B E"), "E B G D A D");
        assert_eq!(tuning("Stimmung: Halbton tiefer"), "D# A# F# C# G# D#");
        assert_eq!(tuning("Tuning: D# G# C# F#A# D#"), "D# A# F# C# G# D#");
        assert_eq!(
            tuning("① = E ④ = D\n② = B ⑤ = A\n③ = G ⑥ = D"),
            "E B G D A D"
        );
        assert_eq!(tuning("Tuning: strange"), "");
    }
    #[test]
    fn web_page_titles() {
        assert_eq!(
            site_title("Song Bass Tab by Artist | Songsterr Tabs"),
            Some(("Song".into(), "Artist".into()))
        );
    }
}
