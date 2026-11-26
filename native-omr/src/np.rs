//! numpy's reductions with its exact summation order, so that thresholds compare the same.

/// `np.add.reduce` on a float64 array: pairwise summation with 8 accumulators.
pub fn sum(a: &[f64]) -> f64 {
    let n = a.len();
    if n < 8 {
        let mut r = -0.0;
        for &v in a {
            r += v;
        }
        r
    } else if n <= 128 {
        let mut r = [a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]];
        let mut i = 8;
        while i < n - n % 8 {
            for (j, rj) in r.iter_mut().enumerate() {
                *rj += a[i + j];
            }
            i += 8;
        }
        let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
        while i < n {
            res += a[i];
            i += 1;
        }
        res
    } else {
        let mut n2 = n / 2;
        n2 -= n2 % 8;
        sum(&a[..n2]) + sum(&a[n2..])
    }
}

/// `np.mean` (NaN for an empty array, as numpy).
pub fn mean(a: &[f64]) -> f64 {
    sum(a) / a.len() as f64
}

/// `np.std` (population).
pub fn std(a: &[f64]) -> f64 {
    let m = mean(a);
    let squares: Vec<f64> = a.iter().map(|v| (v - m) * (v - m)).collect();
    (sum(&squares) / a.len() as f64).sqrt()
}

/// `np.median`.
pub fn median(a: &[f64]) -> f64 {
    let mut s = a.to_vec();
    s.sort_by(f64::total_cmp);
    let n = s.len();
    if n % 2 == 1 {
        s[n / 2]
    } else {
        (s[n / 2 - 1] + s[n / 2]) / 2.
    }
}

/// `np.diff`.
pub fn diff(a: &[f64]) -> Vec<f64> {
    a.windows(2).map(|w| w[1] - w[0]).collect()
}

/// Python's `round()` to an integer (ties to even).
pub fn round(v: f64) -> i64 {
    v.round_ties_even() as i64
}
