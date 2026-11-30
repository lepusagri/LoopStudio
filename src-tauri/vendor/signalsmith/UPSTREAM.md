# Signalsmith Stretch (C++) for the native audio engine

- `signalsmith-stretch.h` 1.3.1, MIT, Geraint Luff / Signalsmith Audio Ltd (`LICENSE-stretch.txt`).
- `signalsmith-linear/` (FFT and STFT it needs), MIT, Signalsmith Audio (`signalsmith-linear/LICENSE.txt`);
  the optional Accelerate/IPP/CBLAS back ends are left out.
- `wrapper.cpp`, `wrapper.h`: C interface from the `signalsmith-stretch` crate 0.1.3, MIT, Colin Marc
  (`LICENSE-wrapper.md`).

Taken from the crate `signalsmith-stretch` 0.1.3 (https://github.com/colinmarc/signalsmith-stretch-rs)
instead of depending on it: the crate generates its bindings with bindgen, which needs LLVM on every
build machine and is awkward for Android. `build.rs` compiles the wrapper with `cc` (always optimised),
and `src/native_audio/stretch.rs` declares its functions by hand.
