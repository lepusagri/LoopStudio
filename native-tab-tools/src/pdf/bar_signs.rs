//! Signs around the bar lines of an engraved staff: time signatures, repeats, volta brackets,
//! multi-bar rests, tempo and navigation marks.
use super::common::{max, min, pattern, phrases, repeat_count, runs, text_of};
use super::metadata::{COMMON_TIME, CUT_TIME, line_text, number_of, tempo_from_text, time_digit};
use super::reader::{Char, Page, group_lines, is_music};
use super::rhythm_marks::{Frame, drawn_y, glyph_ys};

const REPEAT_DOT: char = '\u{e044}';
pattern!(VOLTA, r"^\d(?:[.,]*\d)*\.$"); // "1.", "2.", "1.,2."

/// Time signatures on the staff as (x, numerator, denominator). Only two stacked rows of
/// digits count: a single row is the number of bars of a long rest.
pub fn time_signatures(page: &Page, f: &Frame) -> Vec<(f64, u8, u8)> {
    let on_staff = |c: &&Char| {
        (f.x0 - f.spacing..=f.x1).contains(&c.xc())
            && glyph_ys(c)
                .iter()
                .any(|y| (f.top - f.spacing..=f.bottom + f.spacing).contains(y))
    };
    // LilyPond's music font holds the digits as plain text; frets are only one space tall.
    let plain = |c: &Char| {
        let font = page.fonts.get(c.font);
        c.is_digit()
            && c.height() > 1.6 * f.spacing
            && font.is_some_and(|name| name.starts_with("Emmentaler"))
    };
    let mut signs = vec![];
    let mut digits = vec![];
    for c in page.chars.iter().filter(on_staff) {
        match c.text {
            COMMON_TIME => signs.push((c.x0, 4, 4)),
            CUT_TIME => signs.push((c.x0, 2, 2)),
            t if time_digit(t).is_some() || plain(c) => digits.push(c),
            _ => {}
        }
    }
    digits.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    let groups = runs(digits, |group, c| {
        c.x0 <= max(group.iter().map(|g| g.x1)).unwrap_or(0.) + 0.2 * c.width()
    });
    for mut group in groups {
        let size = group[0].height();
        group.sort_by(|a, b| drawn_y(a).total_cmp(&drawn_y(b)));
        let x = min(group.iter().map(|c| c.x0)).unwrap_or(0.);
        let rows = runs(group, |row, c| {
            (drawn_y(c) - drawn_y(row[0])).abs() <= 0.2 * size
        });
        if let [upper, lower] = rows.as_slice()
            && let (Some(n), Some(d)) = (number_of(upper), number_of(lower))
            && crate::score::validate_meter(n, d).is_ok()
        {
            signs.push((x, n, d));
        } else if let [row] = rows.as_slice()
            && let [digit] = row.as_slice()
            && let Some(n @ (2 | 4)) = time_digit(digit.text)
            && digit.baseline.is_some_and(|y| {
                let middle = (f.top + f.bottom) / 2.;
                (f.top + 0.3 * f.spacing..=f.bottom - 0.3 * f.spacing).contains(&y)
                    && (y - middle).abs() >= 0.5 * f.spacing
            })
        {
            // PDFium leaves out the second of two equal digits so close to each other. The
            // number of bars of a long rest stands above the staff or at its middle.
            signs.push((x, n as u8, n as u8));
        }
    }
    signs.sort_by(|a, b| a.0.total_cmp(&b.0));
    signs
}

fn nearest(bars: &[f64], x: f64, limit: f64) -> Option<f64> {
    bars.iter()
        .copied()
        .min_by(|a, b| (a - x).abs().total_cmp(&(b - x).abs()))
        .filter(|b| (b - x).abs() <= limit)
}

/// Bar lines opening and closing a repeat: at least two dots right / left of them, or a glyph
/// of the whole repeat bar line.
pub fn repeat_signs(page: &Page, f: &Frame, bars: &[f64]) -> (Vec<f64>, Vec<f64>) {
    let (mut starts, mut ends) = (vec![], vec![]);
    let spacing = f.spacing;
    let at_staff = |c: &Char, margin: f64| {
        glyph_ys(c)
            .iter()
            .any(|y| (f.top - margin..=f.bottom + margin).contains(y))
    };
    let mut dots: Vec<_> = page
        .chars
        .iter()
        .filter(|c| c.text == REPEAT_DOT && at_staff(c, 0.5 * spacing))
        .map(Char::xc)
        .collect();
    // Some editors draw the dots as small filled circles in the second and third-last space.
    let middle = (f.top + f.bottom) / 2.;
    dots.extend(
        page.curves
            .iter()
            .filter(|s| {
                (0.2 * spacing..=0.6 * spacing).contains(&s.width())
                    && (s.width() - s.height()).abs() <= 0.15 * s.width()
                    && s.yc() > f.top
                    && s.yc() < f.bottom
                    && page.curves.iter().any(|o| {
                        (o.xc() - s.xc()).abs() <= 0.1 * spacing
                            && (o.yc() + s.yc() - 2. * middle).abs() <= 0.3 * spacing
                            && (o.yc() - s.yc()).abs() >= 0.8 * spacing
                            && (o.width() - s.width()).abs() <= 0.1 * s.width()
                    })
                    // More than two are the dots of a dotted chord.
                    && !page.curves.iter().any(|o| {
                        (o.xc() - s.xc()).abs() <= 0.1 * spacing
                            && (o.width() - s.width()).abs() <= 0.1 * s.width()
                            && (f.top - spacing..=f.bottom + spacing).contains(&o.yc())
                            && ((o.yc() - middle).abs() - (s.yc() - middle).abs()).abs()
                                > 0.3 * spacing
                    })
            })
            .map(|s| s.xc()),
    );
    dots.sort_by(f64::total_cmp);
    for column in runs(dots, |column, x| x - column[0] <= 0.5 * spacing) {
        if column.len() >= 2
            && let Some(bar) = nearest(bars, column[0], 2. * spacing)
        {
            if column[0] > bar {
                &mut starts
            } else {
                &mut ends
            }
            .push(bar);
        }
    }
    for c in &page.chars {
        let (start, end) = match c.text {
            '\u{e040}' => (true, false),
            '\u{e041}' => (false, true),
            '\u{e042}' => (true, true),
            _ => continue,
        };
        if at_staff(c, spacing)
            && let Some(bar) = nearest(bars, c.xc(), 2. * spacing)
        {
            starts.extend(start.then_some(bar));
            ends.extend(end.then_some(bar));
        }
    }
    for list in [&mut starts, &mut ends] {
        list.sort_by(f64::total_cmp);
        list.dedup();
    }
    (starts, ends)
}

/// Words up to `height` staff spaces above the staff, as (first character, text).
fn words_above<'a>(page: &'a Page, f: &Frame, height: f64) -> Vec<(&'a Char, String)> {
    let chars = page.chars.iter().filter(|c| {
        !c.is_music()
            && (f.x0 - f.spacing..=f.x1).contains(&c.x0)
            && (f.top - height * f.spacing..f.top).contains(&c.yc())
    });
    group_lines(chars)
        .iter()
        .flat_map(|line| phrases(&line.chars, 0.6))
        .map(|word| (word[0], text_of(&word)))
        .collect()
}
fn counts_above(page: &Page, f: &Frame) -> Vec<(f64, u32)> {
    words_above(page, f, 6.)
        .iter()
        .filter_map(|(first, text)| Some((first.x0, repeat_count(text)?)))
        .collect()
}

/// Empty bars with "xN" over them, as (first bar line, N): a rest of N bars. A count over a
/// bar that ends in a repeat sign belongs to the repeat.
pub fn rest_counts(
    page: &Page,
    f: &Frame,
    bars: &[f64],
    notes: &[f64],
    ends: &[f64],
) -> Vec<(f64, u32)> {
    let counts = counts_above(page, f);
    bars.windows(2)
        .filter(|bar| {
            !notes.iter().any(|x| (bar[0]..bar[1]).contains(x))
                && !ends.iter().any(|e| (bar[1] - e).abs() <= f.spacing)
        })
        .filter_map(|bar| {
            let mut inside = counts.iter().filter(|c| (bar[0]..bar[1]).contains(&c.0));
            match (inside.next(), inside.next()) {
                (Some(count), None) => Some((bar[0], count.1)),
                _ => None,
            }
        })
        .collect()
}

/// Each repeat end with how often it is played: "x3" printed near it, else twice.
pub fn repeat_counts(page: &Page, f: &Frame, ends: &[f64]) -> Vec<(f64, u32)> {
    let counts = counts_above(page, f);
    ends.iter()
        .map(|&end| {
            let near = counts
                .iter()
                .rfind(|c| (end - 8. * f.spacing..=end + 2. * f.spacing).contains(&c.0));
            (end, near.map_or(2, |c| c.1))
        })
        .collect()
}

/// Volta brackets ("1.", "2." over a line) as (x0, x1, passes).
pub fn voltas(page: &Page, f: &Frame, bars: &[f64]) -> Vec<(f64, f64, Vec<u8>)> {
    let spacing = f.spacing;
    let mut found = vec![];
    for (first, text) in words_above(page, f, 8.) {
        if !VOLTA.is_match(&text) {
            continue;
        }
        let mut passes: Vec<u8> = text
            .bytes()
            .filter(u8::is_ascii_digit)
            .map(|b| b - b'0')
            .collect();
        passes.sort_unstable();
        passes.dedup();
        let bracket = page.segments.iter().find(|s| {
            s.is_horizontal()
                && (f.top - 9. * spacing..f.top).contains(&s.top)
                && (first.x0 - 1.5 * spacing..=first.x0 + 0.5 * spacing).contains(&s.x0)
                && (s.top - first.top).abs() <= 1.5 * spacing
                && s.width() >= 2. * spacing
        });
        found.push(match bracket {
            Some(line) => (line.x0, line.x1, passes),
            None => {
                let end = bars.iter().copied().find(|b| *b > first.x0 + spacing);
                (first.x0 - spacing, end.unwrap_or(f.x1), passes)
            }
        });
    }
    found
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Navigation {
    /// "D.S. al Coda", "To Coda" …: by its Guitar Pro name, played after its bar.
    Jump(&'static str),
    Sign(&'static str),
}
/// Navigation mark spelled out in `text`, compared without spaces, dots and case.
pub fn navigation(text: &str) -> Option<Navigation> {
    let key: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && !".,:;()[]".contains(*c))
        .flat_map(char::to_lowercase)
        .collect();
    Some(match key.as_str() {
        "dsalcoda" | "dalsegnoalcoda" => Navigation::Jump("Da Segno al Coda"),
        "dsalfine" | "dalsegnoalfine" => Navigation::Jump("Da Segno al Fine"),
        "ds" | "dalsegno" => Navigation::Jump("Da Segno"),
        "dcalcoda" | "dacapoalcoda" => Navigation::Jump("Da Capo al Coda"),
        "dcalfine" | "dacapoalfine" => Navigation::Jump("Da Capo al Fine"),
        "dc" | "dacapo" => Navigation::Jump("Da Capo"),
        "tocoda" => Navigation::Jump("Da Coda"),
        "fine" => Navigation::Sign("Fine"),
        "segno" => Navigation::Sign("Segno"),
        "coda" => Navigation::Sign("Coda"),
        _ => return None,
    })
}

/// Phrases up to 8 staff spaces above the staff, as (x0, x1, text), music glyphs included.
fn phrases_above(page: &Page, f: &Frame) -> Vec<(f64, f64, String)> {
    let chars = page.chars.iter().filter(|c| {
        (f.x0 - f.spacing..=f.x1 + f.spacing).contains(&c.x0)
            && (f.top - 8. * f.spacing..f.top).contains(&c.yc())
    });
    group_lines(chars)
        .iter()
        .flat_map(|line| phrases(&line.chars, 1.))
        .map(|p| (p[0].x0, p[p.len() - 1].x1, line_text(&p)))
        .collect()
}

type Named = Vec<(f64, &'static str)>;
/// Segno / Coda / Fine, and jumps at the end of their text (they come after that bar).
pub fn navigation_marks(page: &Page, f: &Frame) -> (Named, Named) {
    let (mut signs, mut jumps) = (vec![], vec![]);
    for c in &page.chars {
        let name = match c.text {
            '\u{e047}' => "Segno",
            '\u{e048}' | '\u{e049}' => "Coda",
            _ => continue,
        };
        if (f.x0 - f.spacing..=f.x1).contains(&c.xc())
            && (f.top - 8. * f.spacing..f.top).contains(&drawn_y(c))
        {
            signs.push((c.x0, name));
        }
    }
    for (_, end, text) in phrases_above(page, f) {
        let text: String = text.chars().filter(|c| !is_music(*c)).collect();
        match navigation(&text) {
            Some(Navigation::Jump(name)) => jumps.push((end, name)),
            Some(Navigation::Sign(name)) => signs.push((end, name)),
            None => {}
        }
    }
    signs.sort_by(|a, b| a.0.total_cmp(&b.0));
    jumps.sort_by(|a, b| a.0.total_cmp(&b.0));
    (signs, jumps)
}

/// Tempo marks ("♩ = 90") above the staff.
pub fn tempo_marks(page: &Page, f: &Frame) -> Vec<(f64, u16)> {
    let mut marks: Vec<_> = phrases_above(page, f)
        .iter()
        .filter_map(|(x, _, text)| Some((*x, tempo_from_text(text)?)))
        .collect();
    marks.sort_by(|a, b| a.0.total_cmp(&b.0));
    marks
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn navigation_texts() {
        assert_eq!(
            navigation("D.S. al Coda"),
            Some(Navigation::Jump("Da Segno al Coda"))
        );
        assert_eq!(navigation("(To Coda)"), Some(Navigation::Jump("Da Coda")));
        assert_eq!(navigation("Fine"), Some(Navigation::Sign("Fine")));
        assert_eq!(navigation("Finest"), None);
        assert!(VOLTA.is_match("1.,2.") && VOLTA.is_match("1.") && !VOLTA.is_match("12"));
    }
}
