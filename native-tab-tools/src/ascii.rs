use crate::score::{Bar, Beat, Note, Score};
use anyhow::{Result, ensure};

fn row(line: &str) -> Option<Vec<char>> {
    let line = line.trim();
    let border = line.find('|')?;
    let label = line[..border].trim();
    if label.len() > 2 || !label.chars().all(|c| "eEBbGgDdAa#".contains(c)) {
        return None;
    }
    let body = &line[border..];
    if !body.contains('-') || !body.chars().all(|c| c.is_ascii() && !c.is_control()) {
        return None;
    }
    Some(body.chars().collect())
}
/// Blocks of consecutive tab rows (one per system, 4 to 7 strings each).
pub type Block = Vec<Vec<char>>;
pub fn blocks(text: &str) -> Vec<Block> {
    let mut result = vec![];
    let mut current: Block = vec![];
    for line in text.lines() {
        match row(line) {
            Some(r) if current.len() < 8 => current.push(r),
            Some(r) => {
                result.push(std::mem::take(&mut current));
                current.push(r);
            }
            None => result.push(std::mem::take(&mut current)),
        }
    }
    result.push(current);
    result.retain(|b| b.len() >= 4);
    result
}
pub fn parse(
    text: &str,
    title: &str,
    bpm: u16,
    meter: Option<(u8, u8)>,
    strings: Option<u8>,
) -> Result<Option<Score>> {
    build(&blocks(text), title, bpm, meter, strings)
}
pub fn build(
    blocks: &[Block],
    title: &str,
    bpm: u16,
    meter: Option<(u8, u8)>,
    strings: Option<u8>,
) -> Result<Option<Score>> {
    let mut score = Score::new(title, bpm)?;
    let (n, d) = meter.unwrap_or((4, 4));
    crate::score::validate_meter(n, d)?;
    if blocks.is_empty() {
        return Ok(None);
    }
    let counts: Vec<_> = blocks.iter().map(Vec::len).collect();
    let (chosen, ignored) = crate::score::choose_strings(&counts, strings)?;
    score.strings = chosen;
    score
        .warnings
        .extend(crate::score::ignored_warning(chosen, ignored));
    for rows in blocks.iter().filter(|b| b.len() == chosen as usize) {
        let borders: Vec<_> = rows[0]
            .iter()
            .enumerate()
            .filter(|(_, c)| **c == '|')
            .map(|(x, _)| x)
            .collect();
        if borders.len() < 2 {
            continue;
        }
        ensure!(
            rows.iter()
                .all(|r| borders.iter().all(|&x| r.get(x) == Some(&'|'))),
            "{}",
            crate::trf!(
                "The text tab lines of a system have different bar lines.",
                "Die Text-Tab-Zeilen eines Systems haben unterschiedliche Taktgrenzen."
            )
        );
        for range in borders.windows(2) {
            if range[1] - range[0] < 2 {
                continue;
            }
            let mut events: std::collections::BTreeMap<usize, Vec<Note>> =
                std::collections::BTreeMap::new();
            for (string, r) in rows.iter().enumerate() {
                let mut x = range[0] + 1;
                while x < range[1] {
                    let c = r[x];
                    if c.is_ascii_digit() {
                        let start = x;
                        let mut fret = String::new();
                        while x < range[1] && r[x].is_ascii_digit() {
                            fret.push(r[x]);
                            x += 1;
                        }
                        let fret: u8 = fret.parse()?;
                        ensure!(
                            fret <= 36,
                            "{}",
                            crate::trf!(
                                "Invalid fret number in the text PDF.",
                                "Ungültige Bundzahl im Text-PDF."
                            )
                        );
                        events.entry(start).or_default().push(Note {
                            string: string as u8 + 1,
                            fret,
                            dead: false,
                            tied: false,
                        });
                    } else {
                        if c == 'x' || c == 'X' {
                            events.entry(x).or_default().push(Note {
                                string: string as u8 + 1,
                                fret: 0,
                                dead: true,
                                tied: false,
                            });
                        }
                        x += 1;
                    }
                }
            }
            if events.is_empty() {
                continue;
            }
            let (value, tuplet) = crate::raster::inferred_duration(events.len(), n, d);
            score.bars.push(Bar {
                numerator: n,
                denominator: d,
                beats: events
                    .into_values()
                    .map(|notes| Beat {
                        value,
                        dotted: false,
                        tuplet,
                        notes,
                    })
                    .collect(),
            });
            ensure!(
                score.bars.len() <= 500 && score.note_count() <= 10000,
                "{}",
                crate::trf!("Too many bars or notes.", "Zu viele Takte oder Noten.")
            );
        }
    }
    if score.bars.is_empty() {
        return Ok(None);
    }
    score.warnings.push(crate::tr!("Text tablature: rhythm estimated evenly per bar; please add playing techniques, repeats and unwritten rests from the original.", "Text-Tabulatur: Rhythmus gleichmäßig pro Takt geschätzt; Spieltechniken, Wiederholungen und nicht ausgeschriebene Pausen bitte anhand der Vorlage ergänzen.").into());
    score.validate()?;
    Ok(Some(score))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_chords_two_digit_frets_and_dead_notes() {
        let text = "Title\ne|--0--12--|\nB|--2------|\nG|---------|\nD|---------|\nA|-----10--|\nE|--x------|";
        let score = parse(text, "Test", 100, None, None).unwrap().unwrap();
        assert_eq!(score.strings, 6);
        assert_eq!(score.note_count(), 5);
        assert_eq!(score.bars[0].beats.len(), 2);
        assert_eq!(score.bars[0].beats[1].notes[0].fret, 12);
        assert_eq!(score.bars[0].beats[1].notes[1].fret, 10);
        assert!(score.bars[0].beats[0].notes[2].dead);
    }
    #[test]
    fn rejects_misaligned_bars() {
        let text = "e|--0--|\nB|-----|\nG|-----|\nD|----|\nA|-----|\nE|-----|";
        assert!(parse(text, "Test", 100, None, None).is_err());
    }
    #[test]
    fn reads_bass_and_seven_string_text_tabs() {
        let bass = "G|-----|\nD|--2--|\nA|-----|\nE|--0--|";
        let score = parse(bass, "Bass", 100, None, None).unwrap().unwrap();
        assert_eq!(score.strings, 4);
        assert_eq!(score.bars[0].beats[0].notes[1].string, 4);
        assert!(parse(bass, "Bass", 100, None, Some(6)).is_err());
        let seven = "e|-0-|\nB|---|\nG|---|\nD|---|\nA|---|\nE|---|\nB|-3-|";
        let score = parse(seven, "Seven", 100, None, Some(7)).unwrap().unwrap();
        assert_eq!(score.strings, 7);
        assert_eq!(score.bars[0].beats[0].notes[1].string, 7);
    }
}
