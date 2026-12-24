import { describe, expect, it } from 'vitest';
import { STEM_RATE, StemTape, type StemNode, type StemReader } from './stemStream';

/** A node that records the tape: for every frame, the file frame it came from. */
function fakeNode() {
  const tape: number[] = [];
  let dropped = 0;
  const node = {
    inputTime: 0,
    schedule: async () => {},
    setUpdateInterval: async () => {},
    addBuffers: async (channels: Float32Array[]) => {
      tape.push(...channels[0]);
      return tape.length / STEM_RATE;
    },
    dropBuffers: async (to?: number) => {
      if (to === undefined) {
        tape.length = 0;
        dropped = 0;
        return 0;
      }
      dropped = Math.max(dropped, Math.round(to * STEM_RATE));
      return { start: dropped / STEM_RATE, end: tape.length / STEM_RATE };
    },
  };
  return { node: node as unknown as StemNode & { inputTime: number }, tape, dropped: () => dropped };
}

/** Every sample carries its file frame (left channel) and the track index (right channel). */
const reader: StemReader = async (paths, start, frames) => {
  const out = new Float32Array(paths.length * 2 * frames);
  for (let track = 0; track < paths.length; track++)
    for (let i = 0; i < frames; i++) {
      out[track * 2 * frames + i] = start + i;
      out[(track * 2 + 1) * frames + i] = track;
    }
  return out;
};

const at = (seconds: number) => Math.round(seconds * STEM_RATE);

describe('stem tape', () => {
  it('starts at the song time, measured from the origin of the files', async () => {
    const { node, tape } = fakeNode();
    const tapeOf = new StemTape(node, { paths: ['a', 'b'], origin: 10 }, reader);
    await tapeOf.reset(12, null);
    expect(tape[0]).toBe(2 * STEM_RATE);
    expect(tape.length).toBe(STEM_RATE / 2);
    expect(tape[tape.length - 1]).toBe(2 * STEM_RATE + STEM_RATE / 2 - 1);
  });

  it('writes a loop out pass after pass', async () => {
    const { node, tape } = fakeNode();
    const tapeOf = new StemTape(node, { paths: ['a'], origin: 0 }, reader);
    // A 0.3 s loop: the first piece (0.5 s) is cut at the loop end, the next ones continue at A.
    await tapeOf.reset(1.1, { start: 1, end: 1.3 });
    expect(tape[0]).toBe(at(1.1));
    expect(tape.length).toBe(at(0.2));
    tapeOf.start(() => {});
    await new Promise((resolve) => setTimeout(resolve, 900));
    tapeOf.stop();
    const passStart = tape.indexOf(STEM_RATE);
    expect(passStart).toBe(at(0.2));
    // Every pass is the loop, frame by frame, without a gap; only its last 10 ms fade into A.
    const fade = STEM_RATE / 100;
    for (let i = passStart; i < tape.length; i++)
      if ((i - passStart) % at(0.3) < at(0.3) - fade)
        expect(tape[i]).toBe(STEM_RATE + ((i - passStart) % at(0.3)));
  });

  it('moves a start outside the loop to the loop start, like the original', async () => {
    const { node, tape } = fakeNode();
    const tapeOf = new StemTape(node, { paths: ['a'], origin: 0 }, reader);
    await tapeOf.reset(5, { start: 1, end: 2 });
    expect(tape[0]).toBe(STEM_RATE);
  });

  it('a new start replaces the tape', async () => {
    const { node, tape } = fakeNode();
    const tapeOf = new StemTape(node, { paths: ['a'], origin: 0 }, reader);
    await tapeOf.reset(1, null);
    await tapeOf.reset(3, null);
    expect(tape[0]).toBe(3 * STEM_RATE);
    expect(tape.length).toBe(STEM_RATE / 2);
  });

  it('a start while playing neither writes a piece twice nor drops the new tape', async () => {
    const { node, tape, dropped } = fakeNode();
    // Reading takes longer than the pause between two refills; the node still reports the old place.
    const slow: StemReader = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return reader(...args);
    };
    const tapeOf = new StemTape(node, { paths: ['a'], origin: 0 }, slow);
    node.inputTime = 50;
    tapeOf.start(() => {});
    await tapeOf.reset(3, null);
    node.inputTime = 0.05;
    await new Promise((resolve) => setTimeout(resolve, 600));
    tapeOf.stop();
    expect(dropped()).toBe(0);
    expect(tape.length).toBeGreaterThan(STEM_RATE);
    expect(tape.findIndex((frame, i) => frame !== 3 * STEM_RATE + i)).toBe(-1);
  });

  it('keeps only a little behind the playhead', async () => {
    const { node, dropped } = fakeNode();
    const tapeOf = new StemTape(node, { paths: ['a'], origin: 0 }, reader);
    await tapeOf.reset(0, null);
    node.inputTime = 0.4;
    tapeOf.start(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    node.inputTime = 3;
    await new Promise((resolve) => setTimeout(resolve, 300));
    tapeOf.stop();
    expect(dropped()).toBe(2 * STEM_RATE);
  });
});

describe('loop end', () => {
  it('fades the end of the loop into the frames before A', async () => {
    const { node, tape } = fakeNode();
    const tapeOf = new StemTape(node, { paths: ['a'], origin: 0 }, reader);
    await tapeOf.reset(1.25, { start: 1, end: 1.3 });
    const fade = STEM_RATE / 100;
    // Untouched before the fade, then moving from B towards the frames just before A.
    expect(tape[tape.length - fade - 1]).toBe(at(1.3) - fade - 1);
    const w = ((fade - 0.5) / fade) * (Math.PI / 2);
    expect(tape[tape.length - 1]).toBeCloseTo((at(1.3) - 1) * Math.cos(w) + (at(1) - 1) * Math.sin(w), 0);
  });
});
