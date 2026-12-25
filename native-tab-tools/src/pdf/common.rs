//! Helpers shared by the tablature extractors.
use super::reader::Char;

/// Defines a compiled regular expression.
macro_rules! pattern {
    ($name:ident, $text:expr) => {
        static $name: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($text).expect("valid pattern"));
    };
}
pub(crate) use pattern;

/// Highest fret Guitar Pro 5 accepts on a track.
pub const MAX_FRET: u32 = 29;
pub const MAX_REPEAT_COUNT: u32 = 32;

pub fn median(values: impl IntoIterator<Item = f64>) -> f64 {
    let mut values: Vec<_> = values.into_iter().collect();
    values.sort_by(f64::total_cmp);
    match values.len() {
        0 => 0.,
        n if n % 2 == 1 => values[n / 2],
        n => (values[n / 2 - 1] + values[n / 2]) / 2.,
    }
}
pub fn min(values: impl IntoIterator<Item = f64>) -> Option<f64> {
    values.into_iter().min_by(f64::total_cmp)
}
pub fn max(values: impl IntoIterator<Item = f64>) -> Option<f64> {
    values.into_iter().max_by(f64::total_cmp)
}

/// Splits neighbours into runs: `joins(last of the run, next)` keeps `next` in the run.
pub fn runs<T: Copy>(
    items: impl IntoIterator<Item = T>,
    joins: impl Fn(&[T], T) -> bool,
) -> Vec<Vec<T>> {
    let mut result: Vec<Vec<T>> = vec![];
    for item in items {
        match result.last_mut() {
            Some(run) if joins(run, item) => run.push(item),
            _ => result.push(vec![item]),
        }
    }
    result
}
/// Text runs whose characters are at most `gap` character heights apart.
pub fn phrases<'a>(chars: &[&'a Char], gap: f64) -> Vec<Vec<&'a Char>> {
    runs(chars.iter().copied(), |run, c| {
        c.x0 - run[run.len() - 1].x1 <= gap * c.height()
    })
}
pub fn text_of(chars: &[&Char]) -> String {
    chars.iter().map(|c| c.text).collect()
}

/// Bar positions present on at least half of the strings.
pub fn shared_bars(per_string: &[Vec<f64>], tolerance: f64) -> Vec<f64> {
    let mut tagged: Vec<(f64, usize)> = per_string
        .iter()
        .enumerate()
        .flat_map(|(s, xs)| xs.iter().map(move |x| (*x, s)))
        .collect();
    tagged.sort_by(|a, b| a.0.total_cmp(&b.0));
    runs(tagged, |group, (x, _)| {
        x - group[group.len() - 1].0 <= tolerance
    })
    .into_iter()
    .filter(|group| {
        let mut strings: Vec<_> = group.iter().map(|g| g.1).collect();
        strings.sort_unstable();
        strings.dedup();
        strings.len() * 2 >= per_string.len()
    })
    .map(|group| median(group.iter().map(|g| g.0)))
    .collect()
}

/// A run of digits as one fret, or as single frets when it cannot be one ("57" is 5 and 7).
pub fn split_fret_number(text: &str) -> Vec<u8> {
    match text.parse::<u32>() {
        Ok(value) if value <= MAX_FRET => vec![value as u8],
        _ => text.bytes().map(|b| b - b'0').collect(),
    }
}

pattern!(
    REPEAT_COUNT,
    r"(?i)^\(?\s*(?:[x×]\s*(\d{1,2})|(\d{1,2})\s*[x×]|(?:play\s+)?(\d{1,2})\s*(?:times|vezes|mal))\s*\)?$"
);
/// Repeat count such as "x3", "3x", "(x3)", "×3", "3 times" or "3 mal".
pub fn repeat_count(text: &str) -> Option<u32> {
    let found = REPEAT_COUNT.captures(text.trim())?;
    let count = (1..=3).find_map(|i| found.get(i))?.as_str().parse().ok()?;
    (2..=MAX_REPEAT_COUNT).contains(&count).then_some(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frets_and_repeat_counts() {
        assert_eq!(split_fret_number("12"), [12]);
        assert_eq!(split_fret_number("57"), [5, 7]);
        assert_eq!(repeat_count("x3"), Some(3));
        assert_eq!(repeat_count("(4 x)"), Some(4));
        assert_eq!(repeat_count("play 3 times"), Some(3));
        assert_eq!(repeat_count("x1"), None);
        assert_eq!(repeat_count("x3y"), None);
    }
    #[test]
    fn bars_need_half_of_the_strings() {
        let xs = [vec![0., 50.], vec![0.2, 50.1], vec![0.1], vec![0.]];
        assert_eq!(shared_bars(&xs, 1.).len(), 2);
        assert_eq!(shared_bars(&[vec![0.], vec![], vec![]], 1.).len(), 0);
    }
}
