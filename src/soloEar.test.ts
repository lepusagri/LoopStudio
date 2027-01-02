import { describe, expect, it } from 'vitest';
import { tuning, type FretPosition, type Note } from './music';
import {
  cutsAt,
  earNotes,
  isClean,
  noteForStroke,
  placeOf,
  scoreGrid,
  splitSolo,
  type EarNote,
} from './soloEar';

const fourFour = { bar: 8, beat: 2 };
/** Notes from their lengths in eighths; a negative length is a rest. */
function rhythm(lengths: number[], spots: [number, number][] = []): EarNote[] {
  let at = 0;
  const notes: EarNote[] = [];
  for (const length of lengths) {
    if (length > 0) {
      const [string, fret] = spots[notes.length] ?? [1, 5];
      notes.push({
        midi: tuning[string] + fret,
        string,
        fret,
        time: at * 0.25,
        duration: length * 0.25,
        at,
        length,
        tied: false,
        along: [],
      });
    }
    at += Math.abs(length);
  }
  return notes;
}
const t = 2 / 3;
const mixed = rhythm([
  ...[1, 1, 1, 1, 3, -1],
  ...[1, 1, 1.5, 0.5, 4],
  ...[0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 3],
  ...[-2, 1, 1, 2, 2],
  ...[t, t, t, t, t, t, 4],
  ...[2, 1, 1, 3, -1],
  ...[1, 1, 1, 1, 1, 1, 2],
  ...[1, 1, 1, 1, 4],
]);

describe('splitting a solo', () => {
  it('cuts after rests and long notes, and keeps runs together', () => {
    expect(splitSolo(mixed, 'medium', fourFour)).toEqual([0, 5, 10, 14, 20, 24, 31, 35, 39, 42]);
    const long = splitSolo(mixed, 'long', fourFour);
    expect(long).toContain(10);
    expect(long).not.toContain(14);
    expect(splitSolo(mixed, 'short', fourFour).length).toBeGreaterThan(long.length);
  });

  it('cuts an even run on the beats', () => {
    const run = rhythm(new Array(32).fill(0.5));
    expect(splitSolo(run, 'medium', fourFour)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(splitSolo(run, 'long', fourFour)).toEqual([0, 8, 16, 24]);
  });

  it('gives nearly the same pieces when the times lie a little off', () => {
    const shaken = mixed.map((note, i) => ({ ...note, at: note.at + ((i * 7) % 5) * 0.02 - 0.04 }));
    expect(splitSolo(shaken, 'medium', fourFour)).toEqual(splitSolo(mixed, 'medium', fourFour));
  });

  it('never cuts inside a slide or hammer-on', () => {
    const tied = mixed.map((note, i) => ({ ...note, tied: i === 13 }));
    expect(splitSolo(tied, 'medium', fourFour)).not.toContain(14);
  });

  it('copes with nothing and with a single note', () => {
    expect(splitSolo([], 'medium', fourFour)).toEqual([]);
    expect(splitSolo(rhythm([4]), 'medium', fourFour)).toEqual([0]);
  });

  it('takes cuts set by hand and drops those without a note', () => {
    expect(cutsAt(mixed, [mixed[7].time, 0, mixed[3].time + 0.01, 999])).toEqual([0, 3, 7]);
    expect(cutsAt([], [1])).toEqual([]);
  });
});

describe('the score in eighth notes', () => {
  it('follows the bar lines, also when the tempo changes', () => {
    const bars = [0, 2, 5].map((time, i) => ({ time, bar: i + 1 }));
    const grid = scoreGrid(bars, { numerator: 4, denominator: 4 }, 120);
    expect(grid).toMatchObject({ bar: 8, beat: 2 });
    expect([0, 1, 2, 3.5, 5, 6.5].map(grid.toUnits)).toEqual([0, 4, 8, 12, 16, 20]);
    expect([0, 4, 8, 12, 16, 20].map(grid.toTime)).toEqual([0, 1, 2, 3.5, 5, 6.5]);
    // The count-in may start before the first bar.
    expect(grid.toTime(-8)).toBe(-2);
    expect(scoreGrid([], { numerator: 6, denominator: 8 }, 60)).toMatchObject({ bar: 6, beat: 3 });
  });

  it('asks one note per stroke, the highest, and ends notes at the next one', () => {
    const grid = scoreGrid([{ time: 0, bar: 1 }], undefined, 120);
    const note = (string: number, fret: number, time: number, duration: number) => ({
      midi: tuning[string] + fret,
      time,
      duration,
      velocity: 0.8,
      track: 0,
      position: { string, fret, tuning, capo: 0, voice: 1, source: 'gp' } as unknown as FretPosition,
    });
    const notes = earNotes(
      [note(2, 7, 0, 3), note(1, 8, 0.005, 3), note(0, 5, 0.5, 0.5), note(0, 5, 9, 1)] as (Note & {
        position: FretPosition;
      })[],
      grid,
      0,
      2,
    );
    expect(notes.map(({ string, fret, along }) => [string, fret, along.map((voice) => voice.midi)])).toEqual([
      [1, 8, [62]],
      [0, 5, []],
    ]);
    expect(notes[0].time + notes[0].duration).toBeCloseTo(0.5);
  });
});

it('takes over how a note is played', () => {
  const position = { string: 1, fret: 5, tuning, capo: 0, voice: 1, source: 'guitar-pro' } as const;
  const kinds: (Note['technique'] | undefined)[] = [
    {
      kind: 'bend',
      curve: [
        [0, 0],
        [1, 2],
      ],
    },
    undefined,
    { kind: 'hammer' },
    { kind: 'slide', to: 9, at: 0.5 },
    {
      kind: 'bend',
      curve: [
        [0, 0],
        [1, 0.5],
      ],
    },
    { kind: 'vibrato' },
    { kind: 'palm' },
  ];
  const notes = earNotes(
    kinds.map((technique, i) => ({
      ...{
        midi: 64,
        time: i,
        duration: 0.9,
        velocity: 1,
        track: 0,
        position: { ...position, tuning: [...tuning] },
      },
      technique,
    })),
    scoreGrid([], undefined, 120),
    0,
    99,
  );
  // A hammer-on belongs to the note before it.
  expect(notes.map((note) => note.tied)).toEqual([false, true, false, false, false, false, false]);
  expect(notes.map((note) => note.bend)).toEqual([
    2,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(notes[3].glide?.at(-1)).toEqual([0.5, 4]);
  expect(notes[4].glide?.at(-1)).toEqual([1, 0.5]);
  expect(notes[5].vibrato).toBe(true);
  expect(notes.map((note) => !!note.palm)).toEqual([false, false, false, false, false, false, true]);
});

describe('the place on the neck', () => {
  const am = { root: 9, minor: true };
  const at = (spots: [number, number][]) =>
    rhythm(
      spots.map(() => 1),
      spots,
    );
  it('offers the pentatonic box that holds the notes', () => {
    const place = placeOf(
      at([
        [2, 7],
        [1, 5],
        [1, 8],
      ]),
      tuning,
      am,
      9,
      'medium',
    );
    expect(place).toMatchObject({ box: 1, from: 5, to: 8 });
    expect(place.choices).toHaveLength(12);
  });
  it('offers fewer places when easy and every fret when hard', () => {
    const notes = at([
      [2, 7],
      [1, 5],
      [1, 8],
    ]);
    const easy = placeOf(notes, tuning, am, 9, 'easy').choices;
    expect(easy.length).toBeLessThan(8);
    expect(easy.length).toBeGreaterThan(3);
    expect(placeOf(notes, tuning, am, 9, 'hard').choices).toHaveLength(24);
  });
  it('always offers the notes themselves, also outside the pentatonic and across boxes', () => {
    for (const spots of [
      [
        [2, 7],
        [1, 6],
        [0, 12],
      ],
      [
        [4, 0],
        [0, 17],
      ],
      [
        [1, 5],
        [1, 9],
      ],
    ] as [number, number][][])
      for (const level of ['easy', 'medium', 'hard'] as const) {
        const { choices } = placeOf(at(spots), tuning, am, 9, level);
        for (const [string, fret] of spots) expect(choices).toContainEqual({ string, fret });
      }
    // An odd note must not stand out: the whole key is offered.
    const odd = placeOf(
      at([
        [2, 7],
        [1, 6],
      ]),
      tuning,
      am,
      9,
      'medium',
    );
    expect(odd.choices).toContainEqual({ string: 2, fret: 4 + 5 });
    expect(odd.choices.length).toBeGreaterThanOrEqual(12);
  });
  it('works without a key and on a bass', () => {
    const bass = [43, 38, 33, 28];
    expect(
      placeOf(
        at([
          [1, 5],
          [2, 7],
        ]),
        bass,
        null,
        0,
        'medium',
      ).choices.length,
    ).toBeGreaterThan(2);
  });
});

describe('a clean pass', () => {
  it('allows one slip per ten notes', () => {
    expect([isClean(4, 0, 3, 'loose'), isClean(4, 1, 0, 'loose'), isClean(7, 2, 0, 'loose')]).toEqual([
      true,
      true,
      false,
    ]);
    expect([isClean(9, 1, 0), isClean(10, 1, 0), isClean(10, 1, 1)]).toEqual([false, true, false]);
  });
});

describe('a stroke in time', () => {
  it('goes to the nearest open note, in fast runs only close to it', () => {
    const slow = rhythm([2, 2, 2]);
    const open = () => true;
    expect(noteForStroke(slow, open, 0.45, 1)).toBe(1);
    expect(noteForStroke(slow, open, 0.3, 1)).toBe(-1);
    // At half the tempo the same score time is twice as long to the ear.
    expect(noteForStroke(slow, open, 0.4, 0.5)).toBe(-1);
    expect(noteForStroke(slow, (i) => i !== 1, 0.5, 1)).toBe(-1);
    const run = rhythm([0.5, 0.5, 0.5]);
    expect(noteForStroke(run, open, 0.125 + 0.05, 1)).toBe(1);
    // With the pitch known, nearly up to the neighbour.
    expect(noteForStroke(slow, (i) => i === 1, 0.8, 1, 0.35, 0.9)).toBe(1);
    expect(noteForStroke(run, (i) => i === 1, 0.125 + 0.1, 1, 0.35, 0.9)).toBe(1);
    expect(noteForStroke([], open, 0, 1)).toBe(-1);
  });
});
