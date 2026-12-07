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
- `Cargo.toml`: examples, benches and dev-dependencies removed.

Checked on x86-64 with `--cfg nam_force_fma -C target-feature=+fma`: all 135 unit tests, the
upstream parity tests against NAM Core and Python NAM (within 1e-5) and the real-time safety
tests pass.
