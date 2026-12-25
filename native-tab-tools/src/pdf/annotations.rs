//! Text around an engraved tab staff: section names, lyrics, dynamics and hairpins.
use super::common::{pattern, phrases, runs, text_of};
use super::reader::{Char, Page, Segment, group_lines};
use super::rhythm_marks::{Frame, drawn_y};
use std::collections::BTreeSet;

pattern!(LETTERS, r"[A-Za-zÀ-ÿ]{2,}");
pattern!(
    NOT_LYRICS,
    r"(?i)^\s*(?:let\s*ring|p\.?\s*m\.?|palm\s*mute)\b"
);
const HYPHENS: &str = "-–—‐";

fn dynamic_glyph(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{e529}' | '\u{e52a}' => "ppp",
        '\u{e52b}' => "pp",
        '\u{e520}' => "p",
        '\u{e521}' => "m",
        '\u{e52c}' => "mp",
        '\u{e52d}' => "mf",
        '\u{e522}' | '\u{e534}' => "f",
        '\u{e52f}' => "ff",
        '\u{e530}' | '\u{e531}' => "fff",
        _ => return None,
    })
}
/// Guitar Pro velocity of a dynamic mark.
fn velocity(name: &str) -> Option<u8> {
    ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff"]
        .iter()
        .position(|n| *n == name)
        .map(|i| 15 + 16 * i as u8)
}

/// Bold text above the staff ("Intro", "Chorus", "Verse 2").
pub fn section_labels(page: &Page, f: &Frame) -> Vec<(f64, String)> {
    let candidates = page.chars.iter().filter(|c| {
        c.bold
            && !c.is_music()
            && (f.x0 - f.spacing..=f.x1).contains(&c.x0)
            && (f.top - 6. * f.spacing..=f.top - 0.3 * f.spacing).contains(&c.yc())
    });
    group_lines(candidates)
        .iter()
        .flat_map(|line| phrases(&line.chars, 1.))
        .map(|phrase| {
            let words: Vec<_> = phrases(&phrase, 0.2).iter().map(|w| text_of(w)).collect();
            (phrase[0].x0, words.join(" "))
        })
        .filter(|(_, text)| LETTERS.is_match(text))
        .collect()
}

/// Syllables under the staff as (x, syllable, joins the next one with a hyphen).
pub fn lyrics(page: &Page, f: &Frame) -> Vec<(f64, String, bool)> {
    let chars = page.chars.iter().filter(|c| {
        !c.bold
            && !c.italic
            && !c.is_music()
            && (f.x0 - f.spacing..=f.x1).contains(&c.x0)
            && (f.bottom + 0.5 * f.spacing..=f.bottom + 8. * f.spacing).contains(&c.yc())
    });
    let dashes: Vec<_> = page
        .segments
        .iter()
        .filter(|s| s.is_horizontal() && s.width() <= 1.5 * f.spacing)
        .collect();
    let is_hyphen = |c: char| HYPHENS.contains(c);
    let mut syllables = vec![];
    for line in group_lines(chars) {
        let text = line.text();
        if NOT_LYRICS.is_match(&text) || !LETTERS.is_match(&text) {
            continue;
        }
        let words = phrases(&line.chars, 0.2);
        let words = without_techniques(
            words
                .into_iter()
                .filter(|w| w.len() > 1 || !is_hyphen(w[0].text))
                .collect(),
        );
        for (i, word) in words.iter().enumerate() {
            let joins = words.get(i + 1).is_some_and(|next| {
                let (low, high) = (word[word.len() - 1].x1 - 1., next[0].x0 + 1.);
                line.chars
                    .iter()
                    .any(|c| is_hyphen(c.text) && low <= c.x0 && c.x1 <= high)
                    || dashes.iter().any(|d| {
                        low <= d.x0 && d.x1 <= high && line.top() <= d.top && d.top <= line.bottom()
                    })
            });
            let syllable = text_of(word).trim_matches(is_hyphen).to_owned();
            if !syllable.is_empty() {
                syllables.push((word[0].x0, syllable, joins));
            }
        }
    }
    syllables
}
/// Drops "let ring" / "P.M." marks and lone "H" / "P" printed on the line of the lyrics, and a
/// line of nothing but bend amounts: it belongs to the staff below.
fn without_techniques<'a>(words: Vec<Vec<&'a Char>>) -> Vec<Vec<&'a Char>> {
    let keys: Vec<String> = words
        .iter()
        .map(|w| text_of(w).replace(['.', '-'], "").to_lowercase())
        .collect();
    let amounts = [
        "full", "¼", "1/4", "½", "1/2", "¾", "3/4", "1", "1½", "11/2", "2",
    ];
    if keys.iter().all(|key| amounts.contains(&key.as_str())) {
        return vec![];
    }
    let mut dropped = BTreeSet::new();
    for (i, key) in keys.iter().enumerate() {
        let next = keys.get(i + 1).map_or("", String::as_str);
        if ["letring", "lr", "pm", "palmmute"].contains(&key.as_str())
            || ["H", "P"].contains(&text_of(&words[i]).as_str())
        {
            dropped.insert(i);
        } else if [("let", "ring"), ("palm", "mute"), ("p", "m")].contains(&(key, next)) {
            dropped.extend([i, i + 1]);
        }
    }
    words
        .into_iter()
        .enumerate()
        .filter(|(i, _)| !dropped.contains(i))
        .map(|(_, w)| w)
        .collect()
}

/// Dynamic marks near the staff as (x, velocity).
pub fn dynamics(page: &Page, f: &Frame) -> Vec<(f64, u8)> {
    let mut marks = vec![];
    // Only the glyph's drawn position counts, so two staves do not both claim a mark.
    let mut glyphs: Vec<_> = page
        .chars
        .iter()
        .filter(|c| {
            dynamic_glyph(c.text).is_some()
                && (f.x0 - f.spacing..=f.x1).contains(&c.xc())
                && (f.top - 3. * f.spacing..=f.bottom + 5. * f.spacing).contains(&drawn_y(c))
        })
        .collect();
    glyphs.sort_by(|a, b| {
        (drawn_y(a).round().total_cmp(&drawn_y(b).round())).then(a.x0.total_cmp(&b.x0))
    });
    // Letters set one by one ("ppp" as three p glyphs) make one mark.
    let letter = |c: &Char| ('\u{e520}'..='\u{e522}').contains(&c.text);
    for run in runs(glyphs, |run, c| {
        let last = run[run.len() - 1];
        letter(c)
            && letter(last)
            && (drawn_y(c) - drawn_y(last)).abs() < 1.
            && c.x0 - last.x1 < 0.5 * f.spacing
    }) {
        let name: String = run.iter().filter_map(|c| dynamic_glyph(c.text)).collect();
        marks.extend(velocity(&name).map(|v| (run[0].x0, v)));
    }
    let text = page.chars.iter().filter(|c| {
        (c.italic || c.bold)
            && "pmf".contains(c.text)
            && (f.x0 - f.spacing..=f.x1).contains(&c.x0)
            && (f.top - 3. * f.spacing..=f.bottom + 6. * f.spacing).contains(&c.yc())
    });
    for line in group_lines(text) {
        for word in phrases(&line.chars, 0.2) {
            if let Some(v) = velocity(&text_of(&word))
                && standalone(page, &word)
            {
                marks.push((word[0].x0, v));
            }
        }
    }
    marks.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    marks
}
/// No other letter touches the word on its line (the "f" in "of" is no dynamic mark).
fn standalone(page: &Page, word: &[&Char]) -> bool {
    let height = word[0].height();
    let touching = 0.0..0.3 * height;
    !page.chars.iter().any(|c| {
        c.text.is_alphabetic()
            && !word.iter().any(|w| std::ptr::eq(*w, c))
            && (c.yc() - word[0].yc()).abs() < 0.3 * height
            && (touching.contains(&(word[0].x0 - c.x1))
                || touching.contains(&(c.x0 - word[word.len() - 1].x1)))
    })
}

/// Hairpins between the staff and `below` (the next staff), as (x0, x1, +1 crescendo or -1):
/// two straight strokes over the same span, one rising and one falling.
pub fn hairpins(page: &Page, f: &Frame, below: f64) -> Vec<(f64, f64, i32)> {
    let ends = |s: &Segment| match s.rising {
        Some(true) => (s.bottom, s.top),
        _ => (s.top, s.bottom),
    };
    let strokes = |rising: bool| {
        page.segments.iter().filter(move |s| {
            s.rising == Some(rising)
                && s.width() >= 3. * f.spacing
                && s.top > f.bottom
                && s.bottom < below
                && s.x0 >= f.x0 - f.spacing
                && s.x1 <= f.x1 + f.spacing
        })
    };
    let mut found = vec![];
    for up in strokes(true) {
        for down in strokes(false) {
            if (up.x0 - down.x0).abs() > 0.5 * f.spacing
                || (up.x1 - down.x1).abs() > 0.5 * f.spacing
            {
                continue;
            }
            let left = (ends(up).0 - ends(down).0).abs();
            let right = (ends(up).1 - ends(down).1).abs();
            if (right - left).abs() >= 0.3 * f.spacing && left.min(right) <= f.spacing {
                let direction = if right > left { 1 } else { -1 };
                found.push((up.x0.min(down.x0), up.x1.max(down.x1), direction));
            }
        }
    }
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    found.dedup();
    found
}
