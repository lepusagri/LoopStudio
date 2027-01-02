import { describe, expect, it } from 'vitest';
import { tuning } from './music';
import { layWorld, partsOf } from './rockerActor';
import { boxOf, chordNames, chordOf } from './rockerChords';
import type { RockerGame } from './rockerState';
import { scoreGrid, type EarNote } from './soloEar';

/** '577xxx': the low string first, as chord books write it. */
function stroke(grip: string, at = 0, length = 2, more: Partial<EarNote> = {}): EarNote {
  const voices = [...grip]
    .flatMap((c, i) =>
      c === 'x' ? [] : [{ string: 5 - i, fret: Number(c), midi: tuning[5 - i] + Number(c) }],
    )
    .sort((a, b) => b.midi - a.midi);
  const [top, ...along] = voices;
  return {
    ...top,
    along,
    time: at / 4,
    duration: (length / 4) * 0.95,
    at,
    length,
    tied: false,
    ...more,
  };
}
const nameOf = (grip: string) => chordOf(stroke(grip), 6)?.name;

describe('chords of the jump game', () => {
  it('names power chords and open chords', () => {
    expect(nameOf('577xxx')).toBe('A5');
    expect(nameOf('57xxxx')).toBe('A5');
    expect(nameOf('x32010')).toBe('C');
    expect(nameOf('x02210')).toBe('Am');
    expect(nameOf('x02010')).toBe('Am7');
    expect(nameOf('332010')).toBe('C/G');
  });
  it('leaves single notes, double stops, bends and dead strokes alone', () => {
    expect(nameOf('xxx5xx')).toBeUndefined();
    expect(nameOf('xxxx55')).toBeUndefined();
    // A fifth up there belongs to a melody.
    expect(nameOf('xxx58x')).toBeUndefined();
    expect(chordOf(stroke('577xxx', 0, 2, { dead: true }), 6)).toBeNull();
    expect(chordOf(stroke('577xxx', 0, 2, { bend: 2 }), 6)).toBeNull();
  });
  it('keeps the grip, the high string first, and one color for one root', () => {
    const chord = chordOf(stroke('x32010'), 6)!;
    expect(chord.frets).toEqual([0, 1, 0, 2, 3, null]);
    expect(chordOf(stroke('577xxx'), 6)!.color).toBe(chordOf(stroke('x02210'), 6)!.color);
    expect(chord.color).not.toBe(chordOf(stroke('577xxx'), 6)!.color);
  });
  it('shows the frets that are needed', () => {
    expect(boxOf(chordOf(stroke('x32010'), 6)!.frets)).toEqual({ from: 1, rows: 3 });
    expect(boxOf(chordOf(stroke('577xxx'), 6)!.frets)).toEqual({ from: 5, rows: 3 });
    expect(boxOf([null, null, null, 9, 7, 5])).toEqual({ from: 5, rows: 5 });
    expect(boxOf([0, 0, null, null, null, null])).toEqual({ from: 1, rows: 3 });
  });
  it('names the chord it slides to, and the ramp leads there', () => {
    const glide: EarNote['glide'] = [
      [0, 0],
      [0.3, 0],
      [0.5, 2],
    ];
    const chord = stroke('577xxx', 0, 4, { glide });
    chord.along = chord.along.map((voice) => ({ ...voice, glide }));
    expect(chordNames(chord, 6)).toBe('A5→B5');
    const solo = { strings: tuning, grid: scoreGrid([], undefined, 120) } as RockerGame['solo'];
    const { platforms, rise } = layWorld({ notes: [chord], solo, gapBefore: () => null });
    const [, one] = platforms;
    expect(one.chord).toBe(true);
    expect((one.y - one.slides![0].y) / rise).toBeCloseTo(2);
  });
  it('gives chords a stomp box at the height of their lowest note', () => {
    const grid = scoreGrid(
      [0, 2, 4].map((time, i) => ({ time, bar: i + 1 })),
      { numerator: 4, denominator: 4 },
      120,
    );
    const notes = [
      stroke('577xxx', 0, 4),
      stroke('5xxxxx', 4, 1),
      stroke('xxx5xx', 5, 1),
      stroke('355xxx', 6, 1),
    ];
    const { platforms } = layWorld({
      notes,
      solo: { notes, grid, chords: [], strings: tuning, key: null },
      gapBefore: () => null,
    });
    expect(platforms.map((one) => !!one.chord)).toEqual([false, true, false, false, true]);
    expect(platforms[1].y).toBe(platforms[2].y);
    const long = partsOf(platforms[1]),
      short = partsOf(platforms[4]);
    expect(long.rail!.x).toBeCloseTo(long.amp!.x + long.amp!.w);
    expect(long.amp!.w).toBeGreaterThan(short.amp!.w);
    expect(long.rail!.x + long.rail!.w).toBeCloseTo(platforms[1].x + platforms[1].w);
  });
});

describe('a riff with damped strokes', () => {
  const grid = scoreGrid(
    [0, 2, 4].map((time, i) => ({ time, bar: i + 1 })),
    { numerator: 4, denominator: 4 },
    120,
  );
  it('keeps the eighth note of a damped stroke, and shows only real rests', () => {
    const notes = [
      stroke('x79xxx', 0, 1, { dead: true, duration: 0.03 }),
      stroke('x79xxx', 1, 1),
      stroke('x0xxxx', 3, 1, { palm: true, duration: 0.05 }),
      stroke('x57xxx', 5, 1),
    ];
    const { platforms, rests, step } = layWorld({
      notes,
      solo: { notes, grid, chords: [], strings: tuning, key: null },
      gapBefore: () => null,
    });
    expect(platforms.map((one) => !!one.chord)).toEqual([false, false, true, false, true]);
    expect(rests.map((one) => [one.note, Math.round(one.long)])).toEqual([
      [2, 1],
      [3, 1],
    ]);
    expect(platforms[3].w).toBeCloseTo(step, 0);
  });
});
