# Signalsmith Stretch (Web)

Source: npm package `signalsmith-stretch` 1.3.2 (https://github.com/Signalsmith-Audio/signalsmith-stretch),
MIT licence as declared by the package.

LoopStudio vendors `SignalsmithStretch.mjs` with one fix in the worklet's `process()`: when the input
block spans several buffers added with `addBuffers()`, upstream advanced the buffer position by the
copied count instead of the buffer length and never advanced the input position. Blocks across two
buffers then read from wrong, even negative positions: silence or a short noise burst. The audio
engine streams the separated tracks in pieces and depends on this. 1.3.2 is also the latest release
(checked 2026-11-30); drop this copy once upstream fixes it.
