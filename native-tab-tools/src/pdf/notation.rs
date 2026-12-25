//! Rhythm of the standard notation printed above a tab staff.
//!
//! Most editors print the note values only there when both staves are shown: note heads, stems,
//! beams, flags, dots and rests (SMuFL glyphs) give the length of the tab numbers below them.
use super::common::{max, median, min};
use super::model::RhythmMark;
use super::reader::{Char, Page, Segment};
use super::rhythm_marks::{
    AUGMENTATION_DOT, Frame, HALF_RING, flag_units, glyph_ys, rest_units, tuplet_number,
    tuplet_span, with_dot,
};

const WHOLE_HEAD: char = '\u{e0a2}';
const HALF_HEAD: char = HALF_RING;
const HEADS: std::ops::RangeInclusive<char> = '\u{e0a2}'..='\u{e0ff}';

/// Beams a stem carries: the most on one of its sides.
fn beam_count(beams: &[Segment], stem: &Segment, spacing: f64) -> usize {
    let (x, reach) = (stem.xc(), 0.3 * spacing);
    let touching = beams
        .iter()
        .filter(|b| b.bottom >= stem.top - reach && b.top <= stem.bottom + reach);
    let left = touching
        .clone()
        .filter(|b| b.x0 < x - reach && b.x1 >= x - reach)
        .count();
    let right = touching
        .filter(|b| b.x1 > x + reach && b.x0 <= x + reach)
        .count();
    left.max(right)
}

/// The rhythm of the staff `f`; its notes lie between `ceiling` and `floor`.
pub fn read(page: &Page, f: &Frame, ceiling: f64, floor: f64) -> Vec<RhythmMark> {
    let s = f.spacing;
    let (top, bottom) = (ceiling.max(f.top - 8. * s), floor.min(f.bottom + 10. * s));
    let glyphs: Vec<&Char> = page
        .chars
        .iter()
        // A music glyph stands near the top of its box or above it.
        .filter(|c| (f.x0..=f.x1).contains(&c.xc()) && (top..=bottom).contains(&c.top))
        .collect();
    let mut heads: Vec<&Char> = glyphs
        .iter()
        .copied()
        .filter(|c| HEADS.contains(&c.text))
        .collect();
    // Grace notes are printed small and take no time.
    let full_size = 0.8 * median(heads.iter().map(|c| c.height()));
    heads.retain(|c| c.height() >= full_size);
    heads.sort_by(|a, b| a.x0.total_cmp(&b.x0));

    let inside = |l: &&Segment| l.bottom >= top && l.top <= bottom && !l.curved;
    let stems: Vec<&Segment> = page
        .segments
        .iter()
        .chain(&page.curves)
        .filter(inside)
        .filter(|l| l.is_vertical() && (1.8 * s..=12. * s).contains(&l.height()))
        .collect();
    let mut beams: Vec<Segment> = page
        .segments
        .iter()
        .chain(&page.curves)
        .filter(inside)
        .filter(|l| l.width() >= 0.5 * s && (0.3 * s..=4. * s).contains(&l.height()))
        .copied()
        .collect();
    // Some programs draw a shape twice, as area and outline.
    beams.dedup_by(|a, b| {
        [a.x0 - b.x0, a.x1 - b.x1, a.top - b.top, a.bottom - b.bottom]
            .iter()
            .all(|d| d.abs() <= 0.15 * s)
    });
    let dots: Vec<&&Char> = glyphs
        .iter()
        .filter(|c| c.text == AUGMENTATION_DOT)
        .collect();
    // Dots and the head or rest before them come from one font, so their boxes compare.
    let dotted = |c: &Char| {
        dots.iter().any(|d| {
            (c.x1 - 0.2 * s..=c.x1 + 2. * s).contains(&d.x0) && (d.top - c.top).abs() <= 1.1 * s
        })
    };

    let mut spans = vec![];
    for c in glyphs.iter().filter(|c| tuplet_number(c.text).is_some()) {
        spans.extend(tuplet_span(page, c, s).or_else(|| {
            // Without a bracket the number stands at the middle of a beam over that many stems.
            let number = tuplet_number(c.text).filter(|n| matches!(n, 3 | 6))? as usize;
            beams
                .iter()
                .filter(|b| (b.xc() - c.xc()).abs() <= s)
                .map(|b| (b.x0, b.x1))
                .find(|(x0, x1)| {
                    let mut xs: Vec<f64> = stems
                        .iter()
                        .map(|l| l.xc())
                        .filter(|x| (x0 - 0.3 * s..=x1 + 0.3 * s).contains(x))
                        .collect();
                    xs.sort_by(f64::total_cmp);
                    xs.dedup_by(|a, b| (*a - *b).abs() <= 0.3 * s);
                    xs.len() == number
                })
        }));
    }
    let in_tuplet = |x: f64| {
        spans
            .iter()
            .any(|(a, b)| (a - 1.2 * s..=b + 1.2 * s).contains(&x))
    };

    let mut marks: Vec<RhythmMark> = vec![];
    for head in heads {
        let stem = stems
            .iter()
            .filter(|l| {
                (l.xc() - head.x0).abs() <= 0.35 * s || (l.xc() - head.x1).abs() <= 0.35 * s
            })
            .filter(|l| {
                glyph_ys(head)
                    .iter()
                    .chain(&[head.top, head.bottom])
                    .any(|y| (l.top - 2. * s..=l.bottom + 2. * s).contains(y))
            })
            .max_by(|a, b| a.height().total_cmp(&b.height()));
        let units = match (head.text, stem) {
            (WHOLE_HEAD, _) => Some(32),
            (HALF_HEAD, _) => Some(16),
            (_, None) => None,
            (_, Some(stem)) => match beam_count(&beams, stem, s) {
                0 => Some(
                    glyphs
                        .iter()
                        .filter(|c| (-0.4 * s..=0.6 * s).contains(&(c.x0 - stem.xc())))
                        .filter_map(|c| flag_units(c.text))
                        .min()
                        .unwrap_or(8),
                ),
                1 => Some(4),
                2 => Some(2),
                3 => Some(1),
                _ => None,
            },
        };
        let x = head.xc();
        let units = with_dot(units, dotted(head));
        match marks.last_mut() {
            // Another head of the chord, or a second voice: the shorter value leads.
            Some(last) if x - last.x <= 1.3 * s => {
                last.units = match (last.units, units) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                };
            }
            _ => marks.push(RhythmMark {
                x,
                units,
                tuplet: in_tuplet(x),
                is_rest: false,
                vibrato: false,
            }),
        }
    }
    for c in &glyphs {
        if let Some(units) = rest_units(c.text) {
            marks.push(RhythmMark {
                x: c.xc(),
                units: with_dot(Some(units), dotted(c)),
                tuplet: in_tuplet(c.xc()),
                is_rest: true,
                vibrato: false,
            });
        }
    }
    marks.sort_by(|a, b| a.x.total_cmp(&b.x));
    marks
}

/// Moves each note onto the tab column below it, so both name the same place.
pub fn align(marks: &mut [RhythmMark], columns: &[f64], reach: f64) {
    for mark in marks.iter_mut().filter(|m| !m.is_rest) {
        let before = max(columns.iter().copied().filter(|x| *x <= mark.x));
        let after = min(columns.iter().copied().filter(|x| *x > mark.x));
        let nearest = before
            .into_iter()
            .chain(after)
            .min_by(|a, b| (a - mark.x).abs().total_cmp(&(b - mark.x).abs()));
        if let Some(x) = nearest.filter(|x| (x - mark.x).abs() <= reach) {
            mark.x = x;
        }
    }
}
