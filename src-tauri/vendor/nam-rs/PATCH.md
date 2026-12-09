# LoopStudio patch to nam-rs 0.4.1

Upstream: https://crates.io/crates/nam-rs/0.4.1 (checksum
90114d7c91b1395084ca8619745e3db3ca3d069dfca706a2984f89a094d46ba7), MIT.

Changed:

- `src/fma.rs` (new): `madd(a, b, c)` = `a * b + c`, fused (`mul_add`) on aarch64, where NEON
  always has `fmla`; unchanged elsewhere. `--cfg nam_force_fma` enables it on other targets for
  testing (on x86-64 together with `-C target-feature=+fma`).
- `src/wavenet/conv.rs`: the convolution's multiply-adds (block tile and per-sample path, and the
  test oracle) go through `madd`, so block and per-sample results stay bit for bit equal.
- `src/wavenet/activation.rs`: the Horner steps of `exp_parts` (tanh, sigmoid) go through `madd`.
- `src/blas.rs` (new, iOS only): the block convolutions as matrix products in Apple's Accelerate
  (`cblas_sgemm`), which runs them on the chip's matrix unit. `Conv1d` keeps its weights a second
  time in tap order for it (`tap_weights`); `nam_rs::blas::set_enabled(false)` switches back to the
  crate's kernel at run time. The sums come in another order, so the results differ from the
  kernel in the last bits (within 1e-5) and no longer equal the per-sample path bit for bit.
  `--cfg nam_force_blas -l blas` builds it on other targets against the system's CBLAS.
- `Cargo.toml`: examples, benches and dev-dependencies removed; `nam_force_blas` added to the
  known cfgs.

Checked on x86-64 with `--cfg nam_force_fma -C target-feature=+fma`: all 135 unit tests, the
upstream parity tests against NAM Core and Python NAM (within 1e-5) and the real-time safety
tests pass.

Checked with `--cfg nam_force_blas` against the reference CBLAS on x86-64: the new
`blas_tests` (BLAS against the kernel within 1e-5 for dense, grouped, dilated and 1x1
convolutions over changing block sizes), all 137 unit tests with the upstream fixtures, and the
upstream parity tests that 0.4.1 passes without it (11 of 13; the other two fail the same way
without BLAS: their fixtures need a newer nam-rs).
