//! LoopStudio patch: the convolutions as matrix products in a BLAS library.
//!
//! On iOS that library is Apple's Accelerate, which runs `sgemm` on the chip's matrix unit
//! (AMX/SME) instead of the NEON lanes. A convolution of one block is, per tap, the product of
//! that tap's weights (`out × in`) with the input rows shifted by the tap's delay (`in × n`),
//! summed into the output (`out × n`); the history rows already lie in memory as such a matrix,
//! so the products read them in place.
//!
//! The sums are added in another order than in the crate's own kernel, so the results differ in
//! the last bits (well inside the parity bound of 1e-5), and no longer match the per-sample path
//! bit for bit. [`set_enabled`] switches back to the crate's kernel at run time, to compare.
//! `--cfg nam_force_blas` builds this path on other targets against the system's CBLAS
//! (`-l blas`), to test it there.

use std::sync::atomic::{AtomicBool, Ordering};

static ENABLED: AtomicBool = AtomicBool::new(true);

/// Whether convolutions use the BLAS library (the default) or the crate's own kernel.
pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
}

/// See [`set_enabled`].
pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

const ROW_MAJOR: i32 = 101;
const NO_TRANS: i32 = 111;

#[cfg_attr(target_vendor = "apple", link(name = "Accelerate", kind = "framework"))]
extern "C" {
    fn cblas_sgemm(
        order: i32,
        trans_a: i32,
        trans_b: i32,
        m: i32,
        n: i32,
        k: i32,
        alpha: f32,
        a: *const f32,
        lda: i32,
        b: *const f32,
        ldb: i32,
        beta: f32,
        c: *mut f32,
        ldc: i32,
    );
}

/// `c += a · b` for row-major `a` (`m × k`, rows `lda` apart), `b` (`k × n`, rows `ldb` apart)
/// and `c` (`m × n`, rows `ldc` apart). Panics, before touching memory, if a slice is too short.
#[allow(clippy::too_many_arguments)]
#[inline]
pub(crate) fn gemm_add(
    m: usize,
    n: usize,
    k: usize,
    a: &[f32],
    lda: usize,
    b: &[f32],
    ldb: usize,
    c: &mut [f32],
    ldc: usize,
) {
    if m == 0 || n == 0 || k == 0 {
        return;
    }
    assert!(lda >= k && ldb >= n && ldc >= n, "gemm strides");
    assert!(a.len() >= (m - 1) * lda + k, "gemm a too short");
    assert!(b.len() >= (k - 1) * ldb + n, "gemm b too short");
    assert!(c.len() >= (m - 1) * ldc + n, "gemm c too short");
    // SAFETY: the asserts above keep every element the product reads or writes inside the
    // slices; `c` is borrowed mutably, so it overlaps neither `a` nor `b`.
    unsafe {
        cblas_sgemm(
            ROW_MAJOR,
            NO_TRANS,
            NO_TRANS,
            m as i32,
            n as i32,
            k as i32,
            1.0,
            a.as_ptr(),
            lda as i32,
            b.as_ptr(),
            ldb as i32,
            1.0,
            c.as_mut_ptr(),
            ldc as i32,
        );
    }
}
