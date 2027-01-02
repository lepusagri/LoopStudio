import { describe, expect, it } from 'vitest';
import { NoteListener, type HeardNote } from './noteListener';
import { frequencyOf, type TunerReading } from './tuner';

/** Readings 60 times a second: `midi` null is silence; `stroke` how long ago a string was struck. */
function hear(parts: { midi: number | null; ms: number; stroke?: number }[]): HeardNote[] {
  const listener = new NoteListener();
  const heard: HeardNote[] = [];
  let now = 0;
  for (const { midi, ms, stroke } of parts)
    for (let i = 0; i < Math.round(ms / 16); i++) {
      now += 16;
      const note = listener.feed(
        {
          hz: midi === null ? null : frequencyOf(midi),
          clarity: 0.9,
          levelDb: -20,
          strokeMs: i === 0 && stroke !== undefined ? stroke : null,
        },
        now,
      );
      if (note) heard.push(note);
    }
  return heard;
}

describe('hearing notes from the guitar', () => {
  it('gives each stroke one note, at the time it was struck', () => {
    const heard = hear([
      { midi: null, ms: 160 },
      { midi: 64, ms: 320, stroke: 10 },
      { midi: 64, ms: 320, stroke: 10 },
      { midi: 67, ms: 320, stroke: 10 },
    ]);
    expect(heard.map((note) => [note.midi, note.legato])).toEqual([
      [64, false],
      [64, false],
      [67, false],
    ]);
    expect(heard.map((note) => note.time)).toEqual([166, 486, 806]);
  });

  it('does not take the old note for the new one while both are in the frame', () => {
    const heard = hear([
      { midi: 60, ms: 200, stroke: 5 },
      { midi: 60, ms: 48, stroke: 5 },
      { midi: 65, ms: 200 },
    ]);
    expect(heard.map((note) => note.midi)).toEqual([60, 65]);
  });

  it('hears the same note again after a short stop, even without a stroke found', () => {
    const heard = hear([
      { midi: 64, ms: 200, stroke: 5 },
      { midi: null, ms: 64 },
      { midi: 64, ms: 200 },
    ]);
    expect(heard.map((note) => [note.midi, note.legato])).toEqual([
      [64, false],
      [64, true],
    ]);
    expect(heard[1].time).toBeGreaterThan(220);
  });

  it('hears hammer-ons as legato, but no pitch on its way', () => {
    const heard = hear([
      { midi: 60, ms: 200, stroke: 5 },
      { midi: 60.5, ms: 64 },
      { midi: 62, ms: 200 },
    ]);
    expect(heard.map((note) => [note.midi, note.legato])).toEqual([
      [60, false],
      [62, true],
    ]);
  });

  it('ignores strokes without a pitch', () => {
    expect(
      hear([
        { midi: null, ms: 400, stroke: 5 },
        { midi: null, ms: 200 },
      ]),
    ).toEqual([]);
  });

  it('hears the stroke of a slow bend that never rests, then the note it reaches', () => {
    const way = Array.from({ length: 16 }, (_, i) => ({ midi: 62.5 + i * 0.09, ms: 16 }));
    const heard = hear([{ midi: 62.45, ms: 16, stroke: 5 }, ...way, { midi: 64, ms: 200 }]);
    expect(heard[0]).toMatchObject({ time: 11, legato: false });
    expect(heard[heard.length - 1]).toMatchObject({ midi: 64 });
  });

  it('keeps up with fast runs', () => {
    const run = [60, 62, 64, 65, 67].map((midi) => ({ midi, ms: 112, stroke: 8 }));
    expect(hear(run).map((note) => note.midi)).toEqual([60, 62, 64, 65, 67]);
  });
});

describe('dead notes', () => {
  /** One stroke that fades by `decay` dB a second, heard where a dead note may come. */
  const strike = (decay: number, hz: number | null, dead = true) => {
    const listener = new NoteListener();
    const heard: HeardNote[] = [];
    for (let now = 16; now < 500; now += 16) {
      const note = listener.feed(
        { hz, clarity: 0.9, levelDb: -20 - (decay * now) / 1000, strokeMs: now === 16 ? 5 : null },
        now,
        [],
        dead,
      );
      if (note) heard.push(note);
    }
    return heard;
  };
  it('tells a damped string from one that goes on sounding', () => {
    expect(strike(200, frequencyOf(50)).map((note) => !!note.dead)).toEqual([true]);
    expect(strike(200, null).map((note) => !!note.dead)).toEqual([true]);
    expect(strike(25, frequencyOf(50)).map((note) => [note.midi, !!note.dead])).toEqual([[50, false]]);
  });
  it('only looks for one where the solo has it', () => {
    expect(strike(200, null, false)).toEqual([]);
  });
});

describe('strings that go on ringing', () => {
  const reading = (part: Partial<TunerReading> = {}): TunerReading => ({
    hz: null,
    clarity: 0.7,
    levelDb: -25,
    ...part,
  });
  it('tells what each stroke added, though the whole has no pitch', () => {
    const listener = new NoteListener(),
      heard: HeardNote[] = [];
    for (let ms = 0; ms < 900; ms += 15) {
      const note = listener.feed(
        // The mixture seems to have a low pitch of its own.
        reading({
          hz: ms % 60 ? null : 65.4,
          ...(ms === 90 ? { fresh: [75, 52, 0.8] } : ms === 390 ? { fresh: [75, 55, 0.8] } : {}),
        }),
        ms,
      );
      if (note) heard.push(note);
    }
    expect(heard).toEqual([
      { midi: 52, time: 15, legato: false },
      { midi: 55, time: 315, legato: false },
    ]);
  });
  it('leaves a string on its own to its pitch', () => {
    const listener = new NoteListener(),
      clear = { hz: 220, clarity: 0.99 };
    expect(listener.feed(reading({ ...clear, fresh: [75, 76, 0.8] }), 100)).toBeNull();
    expect(listener.pitch).toBeCloseTo(57);
  });
  it('hears a whole chord by its notes', () => {
    const power = [{ midi: 52 }, { midi: 47 }, { midi: 40 }],
      names = (...on: number[]) => Array.from({ length: 12 }, (_, i) => (on.includes(i) ? 1 : 0.1));
    const hear = (mixture: number[]) =>
      new NoteListener().feed(reading({ mixture: [105, mixture] }), 1000, [power]);
    expect(hear(names(4, 11))).toEqual({ midi: 52, time: 895, legato: false, chord: true });
    // A fret beside, the lowest string alone, another finger.
    expect(hear(names(5, 0))).toBeNull();
    expect(hear(names(4))).toBeNull();
    expect(hear(names(4, 11, 5))).toBeNull();
  });
});
