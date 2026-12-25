//! String lines in a picture, grouped into staves.
use super::ops::{Mask, runs};
use crate::pdf::common::median;

/// One string line; `x1` is its last column.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Line {
    pub y: f64,
    pub top: i32,
    pub bottom: i32,
    pub x0: i32,
    pub x1: i32,
}
#[derive(Clone, Debug)]
pub struct Staff {
    pub lines: Vec<Line>,
}
impl Staff {
    pub fn top(&self) -> f64 {
        self.lines[0].y
    }
    pub fn bottom(&self) -> f64 {
        self.lines[self.lines.len() - 1].y
    }
    /// The start of the longest line: the start of an outer one can be hidden.
    pub fn x0(&self) -> i32 {
        self.lines.iter().map(|l| l.x0).min().unwrap_or(0)
    }
    pub fn x1(&self) -> i32 {
        self.lines.iter().map(|l| l.x1).max().unwrap_or(0)
    }
    fn spacing(&self) -> f64 {
        median(self.lines.windows(2).map(|w| w[1].y - w[0].y))
    }
}

/// The staves of a picture and the usual distance between their lines.
pub fn find(dark: &Mask) -> (Vec<Staff>, f64) {
    let staves = group(&complete(lines(dark), dark));
    let spacing = median(staves.iter().map(Staff::spacing));
    (staves, spacing)
}

/// Rows whose long horizontal pieces cover most of their own extent. Numbers interrupt a string
/// line; a row through the numbers alone covers only little.
fn lines(dark: &Mask) -> Vec<Line> {
    let width = dark.w;
    let pieces = dark.long_rows((width / 300).max(5));
    let long = (width / 100).max(8); // longer than a stroke of a letter beside the staff
    let mut found: Vec<Line> = vec![];
    for y in 0..dark.h {
        let parts = runs(pieces.row(y).iter().copied());
        let covered: i32 = parts.iter().map(|(a, b)| b - a).sum();
        if parts.is_empty() || f64::from(covered) < 0.1 * f64::from(width) {
            continue;
        }
        let start = parts
            .iter()
            .find(|(a, b)| b - a >= long)
            .unwrap_or(&parts[0])
            .0;
        let end = parts[parts.len() - 1].1 - 1;
        if f64::from(covered) < 0.55 * f64::from(end - start + 1) {
            continue;
        }
        match found.last_mut() {
            Some(last) if y - last.bottom <= 1 => {
                last.bottom = y;
                (last.x0, last.x1) = (last.x0.min(start), last.x1.max(end));
            }
            _ => found.push(Line {
                y: 0.,
                top: y,
                bottom: y,
                x0: start,
                x1: end,
            }),
        }
    }
    found.retain(|l| l.bottom - l.top <= 3); // thicker: a beam or a multi-bar rest
    for line in &mut found {
        line.y = f64::from(line.top + line.bottom) / 2.;
    }
    found
}

/// Adds lines missing beside equally spaced ones: a chord on every string can cover the outer
/// lines. The expected row is tested with a looser rule, repeatedly, as several can be missing.
fn complete(lines: Vec<Line>, dark: &Mask) -> Vec<Line> {
    if lines.len() < 4 {
        return lines;
    }
    let spacing = median(lines.windows(2).map(|w| w[1].y - w[0].y));
    let near = 0.3 * spacing;
    let mut lines = lines;
    for _ in 0..4 {
        let mut added: Vec<Line> = vec![];
        let mut replaced: Vec<Line> = vec![];
        for line in &lines {
            for mut y in [line.y - spacing, line.y + spacing] {
                if y < 1.
                    || y >= f64::from(dark.h - 2)
                    || added.iter().any(|o| (o.y - y).abs() < near)
                {
                    continue;
                }
                // Found already, unless only in part: then it is widened to its neighbour.
                let there = lines.iter().find(|o| (o.y - y).abs() < near);
                if there.is_some_and(|o| {
                    f64::from(o.x1 - o.x0) >= 0.9 * f64::from(line.x1 - line.x0)
                        || replaced.contains(o)
                }) {
                    continue;
                }
                let other_side = 2. * line.y - y;
                if !lines.iter().any(|o| (o.y - other_side).abs() < 2.) {
                    continue;
                }
                // Nearly solid, or pieces with numbers on them. The numbers add ink around the
                // row; a dashed "let ring" line beside the staff has none.
                let row = y as i32;
                let reach = ((0.35 * spacing).round_ties_even() as i32).max(2);
                let covered = |from: i32, to: i32| {
                    let inked = (line.x0..line.x1).filter(|x| dark.column_count(*x, from, to) > 0);
                    inked.count() as f64 / f64::from((line.x1 - line.x0).max(1))
                };
                let solid = covered(row - 1, row + 2);
                if solid < 0.8
                    && (solid < 0.35 || covered(row - reach, row + reach + 1) < solid + 0.05)
                {
                    continue;
                }
                if let Some(there) = there {
                    replaced.push(*there);
                    y = there.y;
                }
                added.push(Line {
                    y,
                    top: y as i32,
                    bottom: y as i32,
                    ..*line
                });
            }
        }
        if added.is_empty() {
            break;
        }
        lines.retain(|line| !replaced.contains(line));
        lines.extend(added);
        lines.sort_by(|a, b| a.y.total_cmp(&b.y));
    }
    lines
}

/// Lines of one staff: one end at the same place, the other within a few spaces (ties going on
/// to the next line of music can hide the start or the end of a line).
fn same_extent(a: &Line, b: &Line, step: f64) -> bool {
    let start = f64::from((a.x0 - b.x0).abs());
    let end = f64::from((a.x1 - b.x1).abs());
    (start <= step && end <= 8. * step) || (end <= step && start <= 8. * step)
}

/// Groups of 4 to 7 equally spaced lines. A line that does not fit is skipped.
fn group(lines: &[Line]) -> Vec<Staff> {
    let mut used = vec![false; lines.len()];
    let mut staves = vec![];
    for (first, top) in lines.iter().enumerate() {
        if used[first] {
            continue;
        }
        let mut best: Vec<usize> = vec![];
        for second in lines[first + 1..].iter() {
            let gap = second.y - top.y;
            if gap < 5. {
                continue;
            }
            if gap > 60. {
                break;
            }
            let (mut members, mut last, mut step) = (vec![first], first, gap);
            for n in 1..7 {
                // From the last line found, with the mean spacing so far: rows are whole pixels.
                let wanted = lines[last].y + step;
                let distance = |m: &usize| (lines[*m].y - wanted).abs();
                let next = (last + 1..lines.len())
                    .filter(|m| {
                        distance(m) <= (0.08 * step).max(1.5) && same_extent(&lines[*m], top, step)
                    })
                    .min_by(|a, b| distance(a).total_cmp(&distance(b)));
                let Some(next) = next else { break };
                last = next;
                members.push(last);
                step = (lines[last].y - top.y) / f64::from(n);
            }
            if members.len() >= 4 && members.len() > best.len() {
                best = members;
            }
        }
        if best.is_empty() {
            continue;
        }
        extend(&mut best, lines, &used);
        best.sort_unstable();
        for member in &best {
            used[*member] = true;
        }
        staves.push(Staff {
            lines: best.iter().map(|m| lines[*m]).collect(),
        });
    }
    staves
}
/// Adds a line just above or below: the group may have started at its second line when the first
/// gap was a pixel off.
fn extend(members: &mut Vec<usize>, lines: &[Line], used: &[bool]) {
    let mut gaps: Vec<f64> = members
        .windows(2)
        .map(|w| lines[w[1]].y - lines[w[0]].y)
        .collect();
    gaps.sort_by(f64::total_cmp);
    let step = gaps[(gaps.len() - 1) / 2];
    for (edge, sign) in [(members[0], -1.), (members[members.len() - 1], 1.)] {
        if members.len() >= 7 {
            return;
        }
        let wanted = lines[edge].y + sign * step;
        let distance = |m: &usize| (lines[*m].y - wanted).abs();
        let near = (0..lines.len())
            .filter(|m| {
                !used[*m]
                    && !members.contains(m)
                    && distance(m) <= (0.08 * step).max(1.5)
                    && same_extent(&lines[*m], &lines[edge], step)
            })
            .min_by(|a, b| distance(a).total_cmp(&distance(b)));
        members.extend(near);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::picture::ops::Rect;
    fn picture(staves: &[(i32, i32, i32)]) -> Mask {
        let mut mask = Mask::new(900, 500);
        for (top, lines, gap) in staves {
            for n in 0..*lines {
                let y = top + n * gap;
                mask.fill(Rect::span(40, 860, y, y + 1), true);
            }
        }
        mask
    }
    #[test]
    fn staves_of_four_to_seven_lines() {
        let (staves, spacing) = find(&picture(&[
            (20, 4, 14),
            (120, 5, 14),
            (230, 7, 14),
            (380, 6, 14),
        ]));
        let counts: Vec<usize> = staves.iter().map(|s| s.lines.len()).collect();
        assert_eq!((counts, spacing), (vec![4, 5, 7, 6], 14.));
    }
    #[test]
    fn a_music_staff_above_the_tab_stays_apart() {
        let (staves, _) = find(&picture(&[(20, 5, 10), (90, 6, 13)]));
        let counts: Vec<usize> = staves.iter().map(|s| s.lines.len()).collect();
        assert_eq!(counts, [5, 6]);
    }
    #[test]
    fn a_line_covered_by_numbers_is_completed() {
        let mut mask = picture(&[(20, 6, 14)]);
        // The top line only shows between wide numbers.
        for x in (60..860).step_by(40) {
            mask.fill(Rect::span(x, x + 24, 20, 21), false);
            mask.fill(Rect::span(x + 4, x + 20, 16, 25), true);
        }
        let (staves, _) = find(&mask);
        assert_eq!(staves[0].lines.len(), 6);
    }
    #[test]
    fn a_page_without_staves() {
        assert!(find(&Mask::new(400, 300)).0.is_empty());
    }
}
