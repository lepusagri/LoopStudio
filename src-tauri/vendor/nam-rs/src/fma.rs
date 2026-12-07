//! LoopStudio patch: a multiply-add that is fused where the CPU always has it.
//!
//! On aarch64 every CPU has fused multiply-add (NEON `fmla`), so `a * b + c` becomes one
//! instruction instead of two, and a vectorized loop of them one `fmla` per four lanes. The
//! result rounds once instead of twice: it differs from the unfused sum in the last bit, well
//! inside the crate's parity bound (1e-5). Elsewhere the plain `a * b + c` stays, as upstream:
//! x86-64 has no FMA in its baseline, and `mul_add` would then call the slow libm `fmaf`.
//! `--cfg nam_force_fma` turns the fused form on anywhere, to test it on another machine
//! (with `-C target-feature=+fma` on x86-64, so that it is fast there too).

/// `a * b + c`, fused on aarch64.
#[inline(always)]
pub(crate) fn madd(a: f32, b: f32, c: f32) -> f32 {
    #[cfg(any(target_arch = "aarch64", nam_force_fma))]
    {
        a.mul_add(b, c)
    }
    #[cfg(not(any(target_arch = "aarch64", nam_force_fma)))]
    {
        a * b + c
    }
}
