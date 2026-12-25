//! Drawn rhythm in a picture: stems, beams, flags, dots and rests, given in the shapes a printed
//! PDF has, so that the same reader works out the note values.
use super::Sheet;
use super::ops::{Mask, Rect, px, runs};
use crate::pdf::reader::{Char, Segment};

/// Flags of an 8th, 16th and 32nd note in music fonts.
const FLAGS: [char; 3] = ['\u{e241}', '\u{e243}', '\u{e245}'];

#[derive(Default)]
pub struct Rhythm {
    pub stems: Vec<Segment>,
    /// Beams and augmentation dots.
    pub shapes: Vec<Segment>,
    pub flags: Vec<Char>,
}
/// A stem in the pixels of its zone: column, first row, end row.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stem {
    x: i32,
    top: i32,
    bottom: i32,
}

/// The strip under (or over) a staff where rhythm is drawn.
struct Zone {
    ink: Mask,
    x0: i32,
    y0: i32,
    below: bool,
    spacing: f64,
    /// Edge line of the staff.
    staff: f64,
}

pub fn drawn(sheet: &Sheet) -> Rhythm {
    let spacing = sheet.spacing;
    let mut result = Rhythm::default();
    for staff in &sheet.staves {
        let (top, bottom) = (px(staff.top()), px(staff.bottom()));
        let (x0, x1) = (staff.x0(), staff.x1() + 1);
        // Up to 4.5 spaces away, short of the neighbouring staves.
        let next = sheet.staves.iter().map(|s| px(s.top()));
        let next = next.filter(|t| *t > bottom).fold(sheet.dark.h, i32::min);
        let previous = sheet.staves.iter().map(|s| px(s.bottom()));
        let previous = previous.filter(|b| *b < top).fold(0, i32::max);
        let under = (
            bottom + 2,
            px(f64::from(bottom) + 4.5 * spacing).min(next - px(spacing)),
        );
        let over = (
            px(f64::from(top) - 4.5 * spacing).max(previous + px(spacing)),
            top - 1,
        );
        for ((y0, y1), below) in [(under, true), (over, false)] {
            if f64::from(y1 - y0) < spacing {
                continue;
            }
            let zone = Zone {
                ink: sheet.dark.crop(Rect::span(x0, x1, y0, y1)),
                x0,
                y0,
                below,
                spacing,
                staff: f64::from(if below { bottom } else { top }),
            };
            zone.read(sheet, &mut result);
        }
    }
    result
}
impl Zone {
    fn read(&self, sheet: &Sheet, result: &mut Rhythm) {
        let spacing = self.spacing;
        let stems = self.stems();
        if stems.is_empty() {
            return;
        }
        let mut rest = self.ink.clone();
        for s in &stems {
            rest.fill(Rect::span(s.x - 2, s.x + 3, s.top, s.bottom), false);
        }
        let blobs = rest.blobs();
        for blob in &blobs.list {
            let area = blob.rect;
            let (w, h) = (f64::from(area.w), f64::from(area.h));
            let fill = f64::from(blob.area) / (w * h);
            // A partial beam (the stub of a 16th beside an 8th) is short but touches a stem.
            let touching = stems
                .iter()
                .any(|s| (area.x - 4..=area.right() + 3).contains(&s.x));
            let wide = w >= 0.5 * spacing || (touching && w >= 0.3 * spacing);
            // Not the lower half of a number on the outer line.
            let at_edge = if self.below {
                area.y <= 1
            } else {
                area.bottom() >= self.ink.h - 1
            };
            let small = 0.12 * spacing..=0.4 * spacing;
            if wide && (0.12 * spacing..=1.2 * spacing).contains(&h) && fill >= 0.6 && !at_edge {
                result
                    .shapes
                    .extend(self.beams(sheet, &stems, area, &blobs.mask(blob)));
            } else if small.contains(&w)
                && small.contains(&h)
                && fill >= 0.5
                && (f64::from(self.y0) + area.yc() - self.staff).abs() >= 0.6 * spacing
                && stems.iter().any(|s| {
                    (f64::from(s.x + 3)..=f64::from(s.x) + 1.2 * spacing)
                        .contains(&f64::from(area.x))
                        && (f64::from(s.top)..=f64::from(s.bottom)).contains(&area.yc())
                })
            {
                // A dot stands right of a stem, not under it like a comma of the lyrics.
                let (x, y) = (
                    f64::from(self.x0) + area.xc(),
                    f64::from(self.y0) + area.yc(),
                );
                result.shapes.push(dot(sheet, x, y));
            } else if let Some((count, stem)) = self.flags(&blobs.mask(blob), area, &stems) {
                let x = f64::from(self.x0 + stem.x);
                let end = if self.below { stem.bottom } else { stem.top };
                let end = f64::from(self.y0 + end);
                let (top, bottom) = (end - spacing / 2., end + spacing / 2.);
                result
                    .flags
                    .push(sheet.char(FLAGS[count - 1], x, x + spacing, top, bottom));
            }
        }
        for s in &stems {
            let x = f64::from(self.x0 + s.x);
            let (top, bottom) = (f64::from(self.y0 + s.top), f64::from(self.y0 + s.bottom));
            let stem = sheet.segment(x, x, top, bottom);
            // The zones of staves close together overlap.
            let known = result.stems.iter().any(|o| {
                (o.x0 - stem.x0).abs() <= sheet.unit && o.top < stem.bottom && stem.top < o.bottom
            });
            if !known {
                result.stems.push(stem);
            }
        }
    }

    fn stems(&self) -> Vec<Stem> {
        let spacing = self.spacing;
        let tall = self.ink.long_columns(px(spacing / 2.));
        let mut found = vec![];
        for blob in tall.blobs().list {
            let area = blob.rect;
            // Under the staff a stem starts about 2/3 of a space away, that of a half note 5/3;
            // letters of the lyrics further away have strokes as tall.
            let near = if self.below {
                area.y
            } else {
                self.ink.h - area.bottom()
            };
            let heights: Vec<i32> = (area.x..area.right())
                .map(|x| tall.column_count(x, area.y, area.bottom()))
                .collect();
            let highest = heights.iter().copied().max().unwrap_or(0);
            // Columns about as tall as the stem; a flag adds shorter ones.
            let thick = heights
                .iter()
                .filter(|h| f64::from(**h) >= 0.6 * f64::from(highest))
                .count();
            if thick as f64 > (0.35 * spacing).max(3.)
                || !(0.8 * spacing..=4. * spacing).contains(&f64::from(area.h))
                || f64::from(near) > 2. * spacing
            {
                continue;
            }
            let first = heights.iter().position(|h| *h == highest).unwrap_or(0);
            let stem = Stem {
                x: area.x + first as i32,
                top: area.y,
                bottom: area.bottom(),
            };
            if self.stands_alone(stem) || (self.below && self.is_hooked(stem)) {
                found.push(stem);
            }
        }
        // A flag's upright part is a short stroke right of a stem, along its far half.
        let is_flag = |s: &Stem| {
            found.iter().any(|o: &Stem| {
                s.x > o.x
                    && f64::from(s.x - o.x) <= spacing
                    && f64::from(s.top) >= f64::from(o.top) + 0.5 * spacing
                    && s.bottom <= o.bottom + 2
                    && f64::from(s.bottom - s.top) <= 1.5 * spacing
            })
        };
        found.iter().copied().filter(|s| !is_flag(s)).collect()
    }
    /// Nothing beside the half nearer to the staff, unlike the stroke of a "d" or "b" with its
    /// bowl. Rows where a beam leaves the stem do not count.
    fn stands_alone(&self, stem: Stem) -> bool {
        let ink = &self.ink;
        let (margin, reach) = (px(self.spacing / 4.), px(self.spacing / 2.));
        let half = (stem.top + stem.bottom) / 2;
        let (mut left, mut right) = (stem.x, stem.x);
        while ink.at(left - 1, half) && stem.x - left < 3 {
            left -= 1;
        }
        while ink.at(right + 1, half) && right - stem.x < 3 {
            right += 1;
        }
        let sides = [left - 3, left - 2, right + 2, right + 3];
        let sides: Vec<i32> = sides
            .into_iter()
            .filter(|x| (0..ink.w).contains(x))
            .collect();
        let (start, stop) = if self.below {
            (stem.top + margin, half)
        } else {
            (half, stem.bottom - margin)
        };
        let beam = |y: i32| {
            let full = |a: i32, b: i32| (a.max(0)..b.min(ink.w)).all(|x| ink.at(x, y));
            full(left - reach, left) || full(right + 1, right + 1 + reach)
        };
        let rows: Vec<i32> = (start..stop.max(start + 1)).filter(|y| !beam(*y)).collect();
        let inked = rows
            .iter()
            .flat_map(|y| sides.iter().map(move |x| (*x, *y)))
            .filter(|(x, y)| ink.at(*x, *y))
            .count();
        (inked as f64) < 0.2 * (rows.len() * sides.len()).max(1) as f64
    }
    /// A short stem whose flag rises from its far end back towards the staff, as tab books print
    /// an 8th: right of it one stroke per column, climbing steadily.
    fn is_hooked(&self, stem: Stem) -> bool {
        let ink = &self.ink;
        let height = stem.bottom - stem.top;
        let mut right = stem.x;
        for y in stem.top..stem.top + 3 {
            let mut edge = stem.x;
            while ink.at(edge + 1, y) && edge - stem.x < 3 {
                edge += 1;
            }
            right = right.max(edge);
        }
        let beside: Vec<i32> = [stem.x - 3, stem.x - 2]
            .into_iter()
            .filter(|x| *x >= 0)
            .collect();
        let inked: i32 = beside
            .iter()
            .map(|x| ink.column_count(*x, stem.top, stem.bottom))
            .sum();
        if f64::from(inked) >= 0.15 * f64::from(height * beside.len().max(1) as i32) {
            return false;
        }
        let mut middles: Vec<f64> = vec![];
        for x in right + 1..(right + 1 + px(0.6 * self.spacing)).min(ink.w) {
            match runs((stem.top..stem.bottom).map(|y| ink.at(x, y)))[..] {
                [] => break,
                [(a, b)] => middles.push(f64::from(a + b - 1) / 2.),
                _ => return false,
            }
        }
        let (Some(first), Some(last)) = (middles.first(), middles.last()) else {
            return false;
        };
        middles.len() as f64 >= 0.4 * self.spacing
            && *first >= 0.3 * f64::from(height)
            && middles.windows(2).all(|w| w[1] <= w[0] + 1.)
            && *last < first - 0.2 * self.spacing
    }
    /// One shape per beam: two or three can run together.
    fn beams(&self, sheet: &Sheet, stems: &[Stem], area: Rect, ink: &Mask) -> Vec<Segment> {
        let spacing = self.spacing;
        let full = (0..ink.h).map(|y| 2 * runs_length(ink.row(y)) >= ink.w);
        // Back to the stems the beam was cut from.
        let left = stems.iter().map(|s| s.x);
        let left = left.filter(|x| (area.x - 4..=area.x).contains(x));
        let left = f64::from(self.x0 + left.fold(area.x, i32::min));
        let right = stems.iter().map(|s| s.x);
        let right = right.filter(|x| (area.right()..=area.right() + 3).contains(x));
        let right = f64::from(self.x0 + right.map(|x| x + 1).fold(area.right(), i32::max));
        runs(full)
            .into_iter()
            .filter(|(a, b)| f64::from(b - a) >= 0.12 * spacing)
            .map(|(a, b)| {
                // As thick as the reader expects: a small print draws it two pixels thick.
                let half = f64::from(b - a).clamp(0.25 * spacing, 0.4 * spacing) / 2.;
                let middle = f64::from(self.y0 + area.y) + f64::from(a + b) / 2.;
                sheet.segment(left, right, middle - half, middle + half)
            })
            .collect()
    }
    /// How many flags a shape has, and their stem: joined to it near its far end, reaching to
    /// the right.
    fn flags(&self, ink: &Mask, area: Rect, stems: &[Stem]) -> Option<(usize, Stem)> {
        let spacing = self.spacing;
        let (w, h) = (f64::from(area.w), f64::from(area.h));
        if w < 0.3 * spacing || !(0.4 * spacing..=2.5 * spacing).contains(&h) {
            return None;
        }
        stems.iter().find_map(|stem| {
            // The stem's own columns were taken out: the next one.
            let next = stem.x + 3 - area.x;
            if !(stem.x - 1..=stem.x + 3).contains(&area.x) || next >= area.w {
                return None;
            }
            let end = if self.below { stem.bottom } else { stem.top };
            let joined = ink.column_rows(next).into_iter().any(|y| {
                let y = area.y + y;
                (stem.top..=stem.bottom).contains(&y) && f64::from((y - end).abs()) <= spacing
            });
            let near = f64::from(area.y) - spacing <= f64::from(end)
                && f64::from(end) <= f64::from(area.bottom()) + spacing;
            let probe = (stem.x + px(spacing / 3.) - area.x).clamp(0, area.w - 1);
            let count = ink.crossings(probe);
            (joined && near && (1..=3).contains(&count)).then_some((count, *stem))
        })
    }
}
fn runs_length(row: &[bool]) -> i32 {
    row.iter().filter(|p| **p).count() as i32
}

/// An augmentation dot a fifth of a space wide: in a picture its soft edges make it look larger
/// than the reader expects.
fn dot(sheet: &Sheet, x: f64, y: f64) -> Segment {
    let r = sheet.spacing / 10.;
    sheet.segment(x - r, x + r, y - r, y + r)
}

const QUARTER_REST: char = '\u{e4e5}';
const EIGHTH_REST: char = '\u{e4e6}';
const SIXTEENTH_REST: char = '\u{e4e7}';
const HALF_REST: char = '\u{e4e4}';
const WHOLE_REST: char = '\u{e4e3}';
/// A rest by its width and height in spaces.
fn rest_of_size(w: f64, h: f64) -> Option<char> {
    let within = |range: (f64, f64), value: f64| (range.0..=range.1).contains(&value);
    [
        (QUARTER_REST, (0.5, 0.82), (1.7, 2.3)),
        (SIXTEENTH_REST, (0.85, 1.1), (1.65, 2.1)),
        (EIGHTH_REST, (0.65, 0.95), (1., 1.45)),
    ]
    .into_iter()
    .find(|(_, widths, heights)| within(*widths, w) && within(*heights, h))
    .map(|(rest, ..)| rest)
}

#[derive(Default)]
pub struct Rests {
    pub glyphs: Vec<Char>,
    pub dots: Vec<Segment>,
    /// Indices of the fret numbers that are a rest or a piece of one.
    pub misread: Vec<usize>,
}
/// Area two boxes (x0, x1, y0, y1) share, as a share of the smaller one.
fn overlap(a: [f64; 4], b: [f64; 4]) -> f64 {
    let w = a[1].min(b[1]) - a[0].max(b[0]);
    let h = a[3].min(b[3]) - a[2].max(b[2]);
    let size = |r: [f64; 4]| (r[1] - r[0]) * (r[3] - r[2]);
    if w <= 0. || h <= 0. {
        0.
    } else {
        w * h / size(a).min(size(b)).max(1e-9)
    }
}
/// Rests on the staves. The string lines cut them; they are joined again across the lines. A
/// shape of no known size is left out: its bar keeps the rhythm estimated from the spacing.
pub fn rests(sheet: &Sheet, glyphs: &Mask, frets: &[Char]) -> Rests {
    let (spacing, unit) = (sheet.spacing, sheet.unit);
    let joined = glyphs.close_columns(5);
    let boxes: Vec<[f64; 4]> = frets
        .iter()
        .map(|c| [c.x0, c.x1, c.top, c.bottom].map(|v| v / unit))
        .collect();
    let mut result = Rests::default();
    let (mut small, mut shapes) = (vec![], vec![]);
    for blob in joined.blobs().list {
        let (w, h) = (f64::from(blob.rect.w), f64::from(blob.rect.h));
        let dot_size = 0.12 * spacing..=0.4 * spacing;
        if dot_size.contains(&w) && dot_size.contains(&h) && f64::from(blob.area) >= 0.5 * w * h {
            small.push(blob.rect);
        }
        if (0.5 * spacing..=1.15 * spacing).contains(&w)
            && (0.2 * spacing..=2.3 * spacing).contains(&h)
        {
            shapes.push(blob.rect);
        }
    }
    for staff in &sheet.staves {
        let (top, bottom) = (staff.top(), staff.bottom());
        for area in &shapes {
            let (y0, y1) = (f64::from(area.y), f64::from(area.bottom()));
            if area.x <= staff.x0()
                || area.right() >= staff.x1()
                || y0 <= top - spacing
                || y1 >= bottom + spacing
                || (area.yc() - (top + bottom) / 2.).abs() > 1.2 * spacing
            {
                continue;
            }
            let edges = [f64::from(area.x), f64::from(area.right()), y0, y1];
            let inside: Vec<usize> = (0..boxes.len())
                .filter(|i| overlap(edges, boxes[*i]) > 0.3)
                .collect();
            // A number, or those of a chord joined across the lines. But a "1" much shorter than
            // the shape is a rest's tail, and an 8th rest looks like a "7".
            let (mut tail, mut seven) = (false, false);
            if let [only] = inside[..] {
                let height = boxes[only][3] - boxes[only][2];
                tail = frets[only].text == '1' && height <= 0.7 * f64::from(area.h);
                seven = frets[only].text == '7';
            }
            if !inside.is_empty() && !tail && !seven {
                continue;
            }
            let (w, h) = (f64::from(area.w) / spacing, f64::from(area.h) / spacing);
            let mut rest = rest_of_size(w, h);
            if seven && rest != Some(EIGHTH_REST) {
                continue;
            }
            // A filled block: a half rest sits on a line, a whole rest hangs from one.
            if rest.is_none()
                && (0.7..=1.15).contains(&w)
                && (0.2..=0.65).contains(&h)
                && sheet.dark.crop(*area).mean() >= 0.8
            {
                let on = staff.lines.iter().any(|l| (y1 - l.y).abs() <= 2.);
                let under = staff.lines.iter().any(|l| (y0 - l.y).abs() <= 2.);
                rest = match (on, under) {
                    (true, false) => Some(HALF_REST),
                    (false, true) => Some(WHOLE_REST),
                    _ => None,
                };
            }
            let Some(rest) = rest else { continue };
            result
                .glyphs
                .push(sheet.char(rest, edges[0], edges[1], y0, y1));
            result.misread.extend(inside);
            let dots = small.iter().filter(|d| {
                d.x > area.right()
                    && f64::from(d.x) <= edges[1] + spacing
                    && (y0 - 0.6 * spacing..=y1 + 0.6 * spacing).contains(&d.yc())
            });
            result.dots.extend(dots.map(|d| dot(sheet, d.xc(), d.yc())));
        }
    }
    // An 8th rest joined to something else: a "7" taller than a digit, alone in its column.
    for (i, [x0, x1, top, bottom]) in boxes.iter().copied().enumerate() {
        let middle = (x0 + x1) / 2.;
        let alone = || {
            boxes
                .iter()
                .enumerate()
                .all(|(j, b)| j == i || ((b[0] + b[1]) / 2. - middle).abs() >= 0.6 * spacing)
        };
        let inside = || {
            sheet.staves.iter().any(|s| {
                let (first, last) = (s.lines[1].y, s.lines[s.lines.len() - 2].y);
                (first..=last).contains(&((top + bottom) / 2.))
            })
        };
        if frets[i].text == '7'
            && !result.misread.contains(&i)
            && (1.05 * spacing..=1.5 * spacing).contains(&(bottom - top))
            && (0.6 * spacing..=spacing).contains(&(x1 - x0))
            && alone()
            && inside()
        {
            result.glyphs.push(Char {
                text: EIGHTH_REST,
                ..frets[i].clone()
            });
            result.misread.push(i);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn zone(ink: Mask) -> Zone {
        Zone {
            ink,
            x0: 0,
            y0: 0,
            below: true,
            spacing: 16.,
            staff: -2.,
        }
    }
    #[test]
    fn stems_but_no_letters() {
        let mut ink = Mask::new(120, 60);
        ink.fill(Rect::span(20, 22, 8, 48), true); // a stem
        ink.fill(Rect::span(60, 62, 8, 30), true); // a "b"
        ink.fill(Rect::span(62, 66, 14, 16), true);
        ink.fill(Rect::span(64, 66, 14, 30), true);
        ink.fill(Rect::span(62, 66, 28, 30), true);
        let stems = zone(ink).stems();
        assert_eq!(stems.len(), 1);
        assert_eq!((stems[0].x, stems[0].top, stems[0].bottom), (20, 8, 48));
    }
    #[test]
    fn flags_are_counted() {
        let stem = Stem {
            x: 20,
            top: 8,
            bottom: 48,
        };
        let mut shape = Mask::new(12, 20);
        for x in 0..12 {
            shape.fill(Rect::span(x, x + 1, 16 - x / 2, 19 - x / 2), true);
            shape.fill(Rect::span(x, x + 1, 8 - x / 2, 11 - x / 2), true);
        }
        let area = Rect::span(23, 35, 28, 48);
        let found = zone(Mask::new(1, 1)).flags(&shape, area, &[stem]);
        assert_eq!(found, Some((2, stem)));
    }
    #[test]
    fn rests_are_told_apart_by_size() {
        assert_eq!(rest_of_size(0.65, 2.), Some(QUARTER_REST));
        assert_eq!(rest_of_size(0.8, 1.2), Some(EIGHTH_REST));
        assert_eq!(rest_of_size(1., 1.8), Some(SIXTEENTH_REST));
        assert_eq!(rest_of_size(0.6, 0.7), None);
    }
}
