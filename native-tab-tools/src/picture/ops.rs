//! Black-and-white image operations for reading tablature from pictures.
use image::{GrayImage, Luma};

/// Nearest whole number, halves to the even one.
pub fn px(value: f64) -> i32 {
    value.round_ties_even() as i32
}

/// Runs of `true` as half-open (start, end).
pub fn runs(values: impl IntoIterator<Item = bool>) -> Vec<(i32, i32)> {
    let mut result = vec![];
    let mut start = None;
    let mut index = 0;
    for value in values {
        match (value, start) {
            (true, None) => start = Some(index),
            (false, Some(from)) => {
                result.push((from, index));
                start = None;
            }
            _ => {}
        }
        index += 1;
    }
    if let Some(from) = start {
        result.push((from, index));
    }
    result
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}
impl Rect {
    /// From half-open ranges.
    pub fn span(x0: i32, x1: i32, y0: i32, y1: i32) -> Self {
        Self {
            x: x0,
            y: y0,
            w: x1 - x0,
            h: y1 - y0,
        }
    }
    pub fn right(&self) -> i32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> i32 {
        self.y + self.h
    }
    pub fn xc(&self) -> f64 {
        f64::from(self.x) + f64::from(self.w) / 2.
    }
    pub fn yc(&self) -> f64 {
        f64::from(self.y) + f64::from(self.h) / 2.
    }
    pub fn moved(self, dx: i32, dy: i32) -> Self {
        Self {
            x: self.x + dx,
            y: self.y + dy,
            ..self
        }
    }
    /// Smallest box around both.
    pub fn union(self, other: Self) -> Self {
        Self::span(
            self.x.min(other.x),
            self.right().max(other.right()),
            self.y.min(other.y),
            self.bottom().max(other.bottom()),
        )
    }
    pub fn around(boxes: impl IntoIterator<Item = Self>) -> Option<Self> {
        boxes.into_iter().reduce(Self::union)
    }
}

/// A connected piece of ink (8 neighbours).
#[derive(Clone, Copy, Debug)]
pub struct Blob {
    pub rect: Rect,
    pub area: i32,
    pub label: u32,
}
pub struct Blobs {
    width: i32,
    labels: Vec<u32>,
    pub list: Vec<Blob>,
}
impl Blobs {
    pub fn label(&self, x: i32, y: i32) -> u32 {
        self.labels[(y * self.width + x) as usize]
    }
    /// The blob alone, cut to its box.
    pub fn mask(&self, blob: &Blob) -> Mask {
        let r = blob.rect;
        Mask::from_fn(r.w, r.h, |x, y| self.label(r.x + x, r.y + y) == blob.label)
    }
}

/// A black-and-white image; `true` is ink. Everything outside is blank.
#[derive(Clone, Debug, PartialEq)]
pub struct Mask {
    pub w: i32,
    pub h: i32,
    data: Vec<bool>,
}
impl Mask {
    pub fn new(w: i32, h: i32) -> Self {
        let (w, h) = (w.max(0), h.max(0));
        Self {
            w,
            h,
            data: vec![false; w as usize * h as usize],
        }
    }
    pub fn from_fn(w: i32, h: i32, f: impl Fn(i32, i32) -> bool) -> Self {
        let mut mask = Self::new(w, h);
        for y in 0..mask.h {
            for x in 0..mask.w {
                mask.data[(y * mask.w + x) as usize] = f(x, y);
            }
        }
        mask
    }
    /// Pixels darker than `level`.
    pub fn darker(gray: &GrayImage, level: u8) -> Self {
        Self {
            w: gray.width() as i32,
            h: gray.height() as i32,
            data: gray.as_raw().iter().map(|p| *p < level).collect(),
        }
    }
    pub fn at(&self, x: i32, y: i32) -> bool {
        x >= 0 && y >= 0 && x < self.w && y < self.h && self.data[(y * self.w + x) as usize]
    }
    pub fn set(&mut self, x: i32, y: i32, value: bool) {
        if x >= 0 && y >= 0 && x < self.w && y < self.h {
            self.data[(y * self.w + x) as usize] = value;
        }
    }
    pub fn row(&self, y: i32) -> &[bool] {
        &self.data[(y * self.w) as usize..((y + 1) * self.w) as usize]
    }
    pub fn fill(&mut self, area: Rect, value: bool) {
        let (x0, x1) = (area.x.clamp(0, self.w), area.right().clamp(0, self.w));
        for y in area.y.max(0)..area.bottom().min(self.h) {
            if x0 < x1 {
                self.data[(y * self.w + x0) as usize..(y * self.w + x1) as usize].fill(value);
            }
        }
    }
    /// The part inside `area`; what lies outside the image is blank.
    pub fn crop(&self, area: Rect) -> Self {
        Self::from_fn(area.w, area.h, |x, y| self.at(area.x + x, area.y + y))
    }
    pub fn zip(&self, other: &Self, f: impl Fn(bool, bool) -> bool) -> Self {
        Self {
            w: self.w,
            h: self.h,
            data: self
                .data
                .iter()
                .zip(&other.data)
                .map(|(a, b)| f(*a, *b))
                .collect(),
        }
    }
    pub fn transposed(&self) -> Self {
        Self::from_fn(self.h, self.w, |x, y| self.at(y, x))
    }
    pub fn any(&self) -> bool {
        self.data.contains(&true)
    }
    pub fn count(&self) -> i32 {
        self.data.iter().filter(|p| **p).count() as i32
    }
    /// Share of ink.
    pub fn mean(&self) -> f64 {
        f64::from(self.count()) / self.data.len().max(1) as f64
    }
    /// Ink pixels in a column between two rows (half-open).
    pub fn column_count(&self, x: i32, y0: i32, y1: i32) -> i32 {
        (y0..y1).filter(|y| self.at(x, *y)).count() as i32
    }
    pub fn column_any(&self, x: i32) -> bool {
        (0..self.h).any(|y| self.at(x, y))
    }
    pub fn row_any(&self, y: i32) -> bool {
        self.row(y).contains(&true)
    }
    /// Rows with ink in a column.
    pub fn column_rows(&self, x: i32) -> Vec<i32> {
        (0..self.h).filter(|y| self.at(x, *y)).collect()
    }
    /// Separate strokes crossed going down a column.
    pub fn crossings(&self, x: i32) -> usize {
        runs((0..self.h).map(|y| self.at(x, y))).len()
    }
    /// Box around the ink.
    pub fn ink(&self) -> Option<Rect> {
        let ys: Vec<i32> = (0..self.h).filter(|y| self.row_any(*y)).collect();
        let xs: Vec<i32> = (0..self.w).filter(|x| self.column_any(*x)).collect();
        Some(Rect::span(
            *xs.first()?,
            xs.last()? + 1,
            *ys.first()?,
            ys.last()? + 1,
        ))
    }
    /// Horizontal runs of at least `length` pixels.
    pub fn long_rows(&self, length: i32) -> Self {
        let mut result = Self::new(self.w, self.h);
        for y in 0..self.h {
            for (a, b) in runs(self.row(y).iter().copied()) {
                if b - a >= length {
                    result.fill(Rect::span(a, b, y, y + 1), true);
                }
            }
        }
        result
    }
    /// Vertical runs of at least `length` pixels.
    pub fn long_columns(&self, length: i32) -> Self {
        self.transposed().long_rows(length).transposed()
    }
    /// Blank vertical gaps shorter than `length` between two inked pixels are filled.
    pub fn close_columns(&self, length: i32) -> Self {
        let mut result = self.clone();
        for x in 0..self.w {
            for (a, b) in runs((0..self.h).map(|y| !self.at(x, y))) {
                if a > 0 && b < self.h && b - a < length {
                    result.fill(Rect::span(x, x + 1, a, b), true);
                }
            }
        }
        result
    }
    /// Only what a square of `size` pixels fits into.
    pub fn solid(&self, size: i32) -> Self {
        let mut fits = Self::new(self.w, self.h);
        let rows = self.long_rows(size);
        // Upper left corners: `size` full pixels to the right in `size` rows.
        let corner = |x: i32, y: i32| (0..size).all(|dy| self.run_right(&rows, x, y + dy, size));
        for y in 0..=self.h - size {
            for x in 0..=self.w - size {
                if rows.at(x, y) && corner(x, y) {
                    fits.fill(Rect::span(x, x + size, y, y + size), true);
                }
            }
        }
        fits
    }
    fn run_right(&self, rows: &Self, x: i32, y: i32, size: i32) -> bool {
        (0..size).all(|dx| rows.at(x + dx, y))
    }
    /// Ink grown by one pixel in every direction.
    pub fn grown(&self) -> Self {
        Self::from_fn(self.w, self.h, |x, y| {
            (-1..=1).any(|dy| (-1..=1).any(|dx| self.at(x + dx, y + dy)))
        })
    }
    /// Ink whose surroundings (a disc of `radius` pixels) are inked too; the edge does not count.
    pub fn eroded(&self, radius: i32) -> Self {
        let reach: Vec<i32> = (-radius..=radius)
            .map(|dy| px(f64::from(radius * radius - dy * dy).sqrt()))
            .collect();
        let blank = |x: i32, y: i32| x >= 0 && y >= 0 && x < self.w && y < self.h && !self.at(x, y);
        Self::from_fn(self.w, self.h, |x, y| {
            self.at(x, y)
                && !(-radius..=radius).any(|dy| {
                    let r = reach[(dy + radius) as usize];
                    (-r..=r).any(|dx| blank(x + dx, y + dy))
                })
        })
    }
    pub fn blobs(&self) -> Blobs {
        self.connected(true)
    }
    /// Connected areas of equal pixels; `diagonal` joins corner neighbours too.
    fn connected(&self, diagonal: bool) -> Blobs {
        let mut labels = vec![0u32; self.data.len()];
        let mut list = vec![];
        let mut stack = vec![];
        for y in 0..self.h {
            for x in 0..self.w {
                if !self.at(x, y) || labels[(y * self.w + x) as usize] != 0 {
                    continue;
                }
                let label = list.len() as u32 + 1;
                labels[(y * self.w + x) as usize] = label;
                stack.push((x, y));
                let (mut x0, mut x1, mut y1, mut area) = (x, x, y, 0);
                while let Some((cx, cy)) = stack.pop() {
                    area += 1;
                    (x0, x1, y1) = (x0.min(cx), x1.max(cx), y1.max(cy));
                    for dy in -1..=1 {
                        for dx in -1..=1 {
                            let (nx, ny) = (cx + dx, cy + dy);
                            if (diagonal || dx == 0 || dy == 0) && self.at(nx, ny) {
                                let slot = &mut labels[(ny * self.w + nx) as usize];
                                if *slot == 0 {
                                    *slot = label;
                                    stack.push((nx, ny));
                                }
                            }
                        }
                    }
                }
                list.push(Blob {
                    rect: Rect::span(x0, x1 + 1, y, y1 + 1),
                    area,
                    label,
                });
            }
        }
        Blobs {
            width: self.w,
            labels,
            list,
        }
    }
    /// Blank areas enclosed by ink.
    pub fn holes(&self) -> Vec<Rect> {
        let blank = Self::from_fn(self.w, self.h, |x, y| !self.at(x, y));
        blank
            .connected(false)
            .list
            .iter()
            .map(|b| b.rect)
            .filter(|r| r.x > 0 && r.y > 0 && r.right() < self.w && r.bottom() < self.h)
            .collect()
    }
    /// The ink with everything it encloses.
    pub fn filled(&self) -> Self {
        // One blank pixel around, so that the outside is a single area.
        let blank = Self::from_fn(self.w + 2, self.h + 2, |x, y| !self.at(x - 1, y - 1));
        let areas = blank.connected(false);
        Self::from_fn(self.w, self.h, |x, y| areas.label(x + 1, y + 1) != 1)
    }
}

/// Part of a picture; `area` is cut to the picture.
pub fn gray_crop(gray: &GrayImage, area: Rect) -> GrayImage {
    let (w, h) = (gray.width() as i32, gray.height() as i32);
    let (x0, y0) = (area.x.clamp(0, w), area.y.clamp(0, h));
    let (x1, y1) = (area.right().clamp(x0, w), area.bottom().clamp(y0, h));
    let size = ((x1 - x0) as u32, (y1 - y0) as u32);
    image::imageops::crop_imm(gray, x0 as u32, y0 as u32, size.0, size.1).to_image()
}
/// The picture with a white border.
pub fn bordered(gray: &GrayImage, pad: i32) -> GrayImage {
    let pad = pad.max(0) as u32;
    let mut result =
        GrayImage::from_pixel(gray.width() + 2 * pad, gray.height() + 2 * pad, Luma([255]));
    image::imageops::replace(&mut result, gray, i64::from(pad), i64::from(pad));
    result
}

/// Weights of the source pixels for each target pixel along one axis.
type Weights = Vec<Vec<(usize, f32)>>;
fn weights(source: usize, target: usize, scale: f64, kind: Resize) -> Weights {
    let last = source as i64 - 1;
    let inside = |i: i64| i.clamp(0, last) as usize;
    let step = 1. / scale;
    (0..target)
        .map(|i| {
            let i = i as f64;
            match kind {
                Resize::Area if scale < 1. => {
                    let (from, to) = (i * step, ((i + 1.) * step).min(source as f64));
                    (from as usize..source)
                        .take_while(|s| (*s as f64) < to)
                        .map(|s| {
                            let covered = to.min(s as f64 + 1.) - from.max(s as f64);
                            (s, (covered / (to - from)) as f32)
                        })
                        .collect()
                }
                Resize::Area => {
                    // Enlarging: sharp edges, blended only where a target pixel spans two.
                    let from = (i * step).floor();
                    let share = (i + 1. - (from + 1.) * scale).max(0.);
                    let share = (share - share.floor()) as f32;
                    let from = from as i64;
                    vec![(inside(from), 1. - share), (inside(from + 1), share)]
                }
                Resize::Linear => {
                    let at = (i + 0.5) * step - 0.5;
                    let share = (at - at.floor()) as f32;
                    let from = at.floor() as i64;
                    vec![(inside(from), 1. - share), (inside(from + 1), share)]
                }
                Resize::Cubic => {
                    let at = (i + 0.5) * step - 0.5;
                    let from = at.floor() as i64;
                    let weight = |d: f64| {
                        let (a, d) = (-0.75, d.abs());
                        if d <= 1. {
                            ((a + 2.) * d - (a + 3.)) * d * d + 1.
                        } else {
                            ((a * d - 5. * a) * d + 8. * a) * d - 4. * a
                        }
                    };
                    (from - 1..=from + 2)
                        .map(|s| (inside(s), weight(at - s as f64) as f32))
                        .collect()
                }
            }
        })
        .collect()
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Resize {
    /// Mean over the covered area; best for making a picture smaller.
    Area,
    Linear,
    Cubic,
}
/// Resized to `width` x `height`; `scale` is the exact factor the size was rounded from.
fn resize(gray: &GrayImage, size: (u32, u32), scale: (f64, f64), kind: Resize) -> GrayImage {
    let (w, h) = (gray.width() as usize, gray.height() as usize);
    let across = weights(w, size.0 as usize, scale.0, kind);
    let down = weights(h, size.1 as usize, scale.1, kind);
    let source = gray.as_raw();
    let mut rows = vec![0f32; across.len() * h];
    for y in 0..h {
        let line = &source[y * w..(y + 1) * w];
        for (x, parts) in across.iter().enumerate() {
            rows[y * across.len() + x] = parts.iter().map(|(s, p)| f32::from(line[*s]) * p).sum();
        }
    }
    let mut result = Vec::with_capacity(across.len() * down.len());
    let mut sums = vec![0f32; across.len()];
    for parts in &down {
        sums.fill(0.);
        for (s, p) in parts {
            let line = &rows[s * across.len()..(s + 1) * across.len()];
            for (sum, value) in sums.iter_mut().zip(line) {
                *sum += value * p;
            }
        }
        result.extend(
            sums.iter()
                .map(|v| v.round_ties_even().clamp(0., 255.) as u8),
        );
    }
    GrayImage::from_raw(size.0, size.1, result).expect("matching size")
}
pub fn scaled(gray: &GrayImage, scale: f64, kind: Resize) -> GrayImage {
    let side = |n: u32| (f64::from(n) * scale).round_ties_even().max(1.) as u32;
    let size = (side(gray.width()), side(gray.height()));
    resize(gray, size, (scale, scale), kind)
}
/// Scaled to `height` rows without smoothing, keeping the proportions.
pub fn to_height(gray: &GrayImage, height: u32) -> GrayImage {
    if gray.height() == height || gray.width() == 0 || gray.height() == 0 {
        return gray.clone();
    }
    let scale = f64::from(height) / f64::from(gray.height());
    let width = (f64::from(gray.width()) * scale).ceil().max(1.) as u32;
    let across = f64::from(width) / f64::from(gray.width());
    resize(gray, (width, height), (across, scale), Resize::Linear)
}

/// Makes a mask from text, one line per row, `#` for ink.
#[cfg(test)]
pub fn art(text: &str) -> Mask {
    let rows: Vec<Vec<char>> = text
        .trim_matches('\n')
        .lines()
        .map(|l| l.chars().collect())
        .collect();
    let w = rows.iter().map(Vec::len).max().unwrap_or(0) as i32;
    Mask::from_fn(w, rows.len() as i32, |x, y| {
        rows[y as usize].get(x as usize) == Some(&'#')
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_strokes_and_gaps() {
        let mask = art("###..#####\n.#...#....\n.#...#....\n.....#....");
        assert_eq!(
            mask.long_rows(4),
            art(".....#####\n..........\n..........\n..........")
        );
        assert_eq!(
            mask.long_columns(3),
            art(".#...#....\n.#...#....\n.#...#....\n.....#....")
        );
        assert_eq!(art("#\n.\n.\n#\n.").close_columns(3), art("#\n#\n#\n#\n."));
        assert_eq!(
            art("####.\n###..\n###.#").solid(3),
            art("###..\n###..\n###..")
        );
    }
    #[test]
    fn blobs_holes_and_filling() {
        let ring = art("#####.\n#...#.\n#.#.#.\n#...#.\n#####.\n.....#");
        let blobs = ring.blobs();
        assert_eq!(
            blobs.list.iter().map(|b| b.area).collect::<Vec<_>>(),
            [17, 1]
        );
        assert_eq!(ring.holes(), [Rect::span(1, 4, 1, 4)]);
        assert_eq!(blobs.mask(&blobs.list[0]).filled().count(), 26);
        assert_eq!(art("#####\n#####\n#####").eroded(1).count(), 15);
    }
    #[test]
    fn resizing_keeps_grey_and_edges() {
        let source = GrayImage::from_raw(4, 4, [0, 100, 255, 30].repeat(4)).unwrap();
        let small = scaled(&source, 0.7, Resize::Area);
        assert_eq!(&small.as_raw()[..3], [30, 193, 58]);
        let large = scaled(&source, 2.5, Resize::Area);
        assert_eq!(
            &large.as_raw()[..10],
            [0, 0, 50, 100, 100, 255, 255, 142, 30, 30]
        );
    }
}
