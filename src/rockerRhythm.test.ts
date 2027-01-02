import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Band } from './earBand';
import type { EarSolo } from './earGameState';
import { tuning } from './music';
import { createActor } from './rockerActor';
import { createNames, spread } from './rockerNames';
import { RockerGame, type RockerOptions } from './rockerState';
import { layWorld, partsOf } from './rockerTrack';
import { scoreGrid, type EarNote } from './soloEar';

/** Bars of a band that does not keep its tempo exactly. */
const grid = scoreGrid(
  [0, 2, 4.1, 6.05, 8].map((time, i) => ({ time, bar: i + 1 })),
  { numerator: 4, denominator: 4 },
  120,
);
/** Start and length in eighths, fret, bend: two quarters, two eighths, a rest of a quarter, a bend … */
const rhythm: [number, number, number, number?][] = [
  [8, 2, 5],
  [10, 1, 7],
  [11, 1, 5],
  [12, 2, 8],
  [16, 2, 5, 2],
  [18, 1, 5],
  [20, 4, 7],
  [24, 2, 5],
  [27, 5, 8],
];
const notes: EarNote[] = rhythm.map(([at, length, fret, bend]) => {
  const time = grid.toTime(at);
  return {
    midi: tuning[1] + fret,
    string: 1,
    fret,
    time,
    duration: (grid.toTime(at + length) - time) * 0.95,
    at,
    length,
    tied: false,
    along: [],
    ...(bend
      ? {
          bend,
          glide: [
            [0, 0],
            [0.5, bend],
          ] as [number, number][],
        }
      : {}),
  };
});
const solo: EarSolo = {
  notes,
  grid,
  chords: [],
  strings: tuning,
  key: null,
  cuts: [0, notes[4].time, notes[7].time],
};
const LATE = 0.12;
function start(change: Partial<RockerOptions> = {}, band: Band | null = null, of = solo) {
  /** When each click is heard (performance.now()). */
  const clicks: number[] = [],
    plucks: number[] = [];
  const heard = (at: number) => (at + LATE) * 1000;
  const game = new RockerGame(
    of,
    {
      help: 'ear',
      length: 'medium',
      level: 'medium',
      answer: 'tap',
      accuracy: 'normal',
      guitar: 'crunch',
      backing: 'chords',
      autoListen: 0,
      reveal: 0,
      delay: { tap: 0, guitar: 0 },
      mode: 'beat',
      back: 'piece',
      tempo: 100,
      listen: 100,
      strings: false,
      land: 'change',
      board: true,
      follow: true,
      ...change,
    },
    {
      resume() {},
      setTone() {},
      hold: () => null,
      thud() {},
      loading: () => null,
      now: () => performance.now() / 1000,
      latency: () => LATE,
      pluck: (_midi, at) => void plucks.push(heard(at)),
      chord() {},
      click: (at) => void clicks.push(heard(at)),
      stop() {},
      close() {},
    },
    () => {},
    (move) => actor.move(move),
    0,
    () => {},
    band,
  );
  const landed: number[] = [];
  const actor = createActor(
    game,
    { land: (_, hard) => void (hard || landed.push(performance.now())), through() {}, burst() {} },
    { still: false },
  );
  return { game, actor, clicks, plucks, landed };
}
/** Runs the picture with 60 images a second. */
function film(seconds: number, each: () => void) {
  for (let i = 0; i < seconds * 60; i++) {
    vi.advanceTimersByTime(1000 / 60);
    each();
  }
}
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => void vi.useRealTimers());

describe('the way as an axis of time', () => {
  const track = layWorld({ notes, solo, gapBefore: (i) => (notes[i].bend ? 'monster' : null) });
  const from = (i: number) => track.bends.find((one) => one.note === i)?.x ?? track.platforms[i + 1].x;
  it('takes the same way for the same time', () => {
    notes.forEach((note, i) => expect(from(i) - from(0)).toBeCloseTo((note.at - 8) * track.step));
    expect(track.beats.filter((beat) => beat.bar).some((beat) => Math.abs(beat.x - from(4)) < 0.01)).toBe(
      true,
    );
  });
  it('keeps rests open: a long one to run over, a short one to jump over', () => {
    expect(track.rests.map(({ note, w }) => [note, w > 0])).toEqual([
      [4, true],
      [6, false],
      [8, false],
    ]);
    const [, , , last] = track.platforms.slice(1);
    expect(last.x + last.w).toBeCloseTo(from(3) + 2 * 0.95 * track.step, 0);
  });
  it('is never broken', () => {
    const end = track.platforms[track.platforms.length - 1];
    let { y } = track.at(track.platforms[0].x);
    for (let x = track.platforms[0].x; x < end.x + end.w; x += 0.5) {
      const spot = track.at(x);
      expect(Math.abs(spot.y - y)).toBeLessThan(22);
      ({ y } = spot);
    }
  });
});

describe('amplifier and footbridge', () => {
  const { platforms, rests, step } = layWorld({
    notes,
    solo,
    gapBefore: (i) => (notes[i].bend ? 'monster' : null),
  });
  it('an amplifier of one size where the note begins, and a bridge to its end', () => {
    for (const platform of platforms.slice(1)) {
      const { amp, rail } = partsOf(platform);
      expect(amp!.x).toBe(platform.x);
      expect(amp!.w).toBeLessThan(111);
      const last = rail ?? amp!;
      expect(last.x + last.w).toBeCloseTo(platform.x + platform.w);
      if (rail) expect(rail.x).toBeCloseTo(amp!.x + amp!.w);
    }
    // The half note is a bridge above all, a short one has none.
    expect(partsOf(platforms[7]).rail!.w).toBeGreaterThan(step * 2);
    expect(partsOf({ x: 0, y: 0, w: 50, note: 3 })).toEqual({ amp: { x: 0, w: 50 }, rail: null });
  });
  it('the run-up ends on an amplifier, and a rest is only a bridge', () => {
    const { amp } = partsOf(platforms[0]);
    expect(amp!.x + amp!.w).toBeCloseTo(platforms[0].x + platforms[0].w);
    expect(partsOf(rests[0]).amp).toBeNull();
  });
});

describe('picture and sound', () => {
  it.each([
    [100, null],
    [50, null],
    [70, { from: 1, to: 3 }],
  ])('run together at %i percent, pieces %o', (tempo, span) => {
    const { game, actor, clicks, landed } = start({ tempo });
    if (span) game.choose(span.from, span.to);
    const first = game.at;
    game.play();
    const begin = performance.now();
    const due = (i: number) => begin + 250 + LATE * 1000 + ((notes[i].time - game.runUp) / game.speed) * 1000;
    const dues = notes.map((_, i) => due(i)),
      passed: number[] = [];
    let next = actor.beats.findIndex((beat) => beat.x >= actor.track.xAt(game.runUp) - 0.5),
      before = -Infinity,
      end = -1;
    const stop = span ? 9 : 4;
    film(20, () => {
      const now = performance.now();
      if (end >= 0) return;
      if (game.phase === 'turn' && game.at < stop && now >= dues[game.at]) {
        game.press(null, 0, true);
      }
      actor.update(now / 1000);
      // When he crosses the line of a beat, between two pictures.
      while (actor.beats[next] && actor.hero.x >= actor.beats[next].x - 0.01) {
        const part = (actor.beats[next].x - before) / (actor.hero.x - before);
        passed.push(now - (1 - Math.max(0, Math.min(1, part))) * (1000 / 60));
        next++;
      }
      before = actor.hero.x;
      if (game.phase === 'clear' && end < 0) end = passed.length;
    });
    expect(end).toBeGreaterThan(5);
    // The first one is where he starts from.
    const off = passed.slice(1, end).map((at, i) => Math.abs(at - clicks[i + 1]));
    expect(Math.max(...off)).toBeLessThan(3);
    // He comes down within one picture of the note, but for a bend: there he rises with the string.
    for (let i = first; i < stop; i++) {
      if (notes[i].bend) continue;
      const apart = Math.min(...landed.map((at) => Math.abs(at - dues[i])));
      expect(apart).toBeLessThan(18);
    }
  });
  it('the light comes to a platform when its note is heard', () => {
    const { game, actor, plucks } = start({ tempo: 60 });
    game.listen();
    const seen: number[] = [];
    film(6, () => {
      actor.update(performance.now() / 1000);
      const light = actor.firefly;
      if (light && seen.length < 4 && light.x >= actor.platforms[seen.length + 1].x)
        seen.push(performance.now());
    });
    expect(seen).toHaveLength(4);
    seen.forEach((at, i) => expect(Math.abs(at - plucks[i])).toBeLessThan(18));
  });
  it('gives the recording the same clock', () => {
    let heard: ((now: number) => number | null) | null = null;
    const { game } = start(
      { backing: 'song', tempo: 70 },
      { start: (clock) => ((heard = clock), true), stop() {} },
    );
    game.play();
    vi.advanceTimersByTime(900);
    const now = performance.now();
    expect(heard!(now)).toBeCloseTo(game.playhead(now)!, 6);
  });
  it('a missed note makes him fall back to the start', () => {
    const { game, actor } = start();
    game.play();
    let fell = false;
    film(5, () => {
      actor.update(performance.now() / 1000);
      fell ||= game.phase === 'fall';
    });
    expect(fell).toBe(true);
    expect(game.at).toBe(0);
  });
  it('at his own pace he runs as long as the note lasts', () => {
    const { game, actor } = start({ mode: 'calm' });
    game.press(notes[0], 0);
    game.release();
    let waits = 0;
    film(3, () => {
      actor.update(performance.now() / 1000);
      if (!actor.hero.runs && !actor.hero.flies && !waits && actor.hero.x > 20) waits = performance.now();
    });
    expect(actor.hero.x).toBeLessThan(actor.platforms[2].x);
    expect(actor.hero.x).toBeGreaterThan(actor.platforms[2].x - 70);
    expect(waits).toBeGreaterThan(0);
  });
});

describe('the camera', () => {
  /** Up and down by two octaves. */
  const wild: EarSolo = {
    ...solo,
    notes: Array.from({ length: 16 }, (_, i) => ({
      ...notes[0],
      midi: [64, 66, 88, 64, 86, 62, 62, 64][i % 8],
      at: 8 + i,
      length: 1,
      time: grid.toTime(8 + i),
      duration: 0.23,
    })),
    cuts: undefined,
  };
  it('a far reach brings the heights together, each half step alike', () => {
    const { actor } = start({}, null, wild);
    const [, a, b, c] = actor.platforms;
    expect(a.y - c.y).toBeCloseTo(12 * (a.y - b.y));
    expect(a.y - c.y).toBeLessThan(360);
    expect(start().actor.track.rise).toBe(24);
  });
  it.each([100, 60])('has him and the next platforms in the picture all the time, at %i percent', (tempo) => {
    const { game, actor } = start({ tempo, back: 'none' }, null, wild);
    const HIGH = 295,
      FRONT = 330;
    let zooms = 0,
      before = 0,
      way = 0;
    game.play();
    film(9, () => {
      if (game.phase === 'turn' && game.due(performance.now())! <= -LATE) game.press(null, 0, true);
      const passed = actor.update(performance.now() / 1000);
      const { y, zoom } = actor.look(passed, HIGH, FRONT);
      if (!game.running) return;
      const half = (HIGH * zoom) / 2,
        { x } = actor.hero;
      const coming = actor.platforms.filter((one) => one.x > x).slice(0, 2);
      for (const one of [actor.hero, ...coming]) {
        // With room for him on top of it and some of the amplifier below.
        expect(one.y - 60).toBeGreaterThan(y - half);
        expect(one.y + 15).toBeLessThan(y + half);
      }
      // In the count-in the first note may still lie a bar ahead.
      if (coming[0] && x > 0) expect(coming[0].x - x).toBeLessThan(FRONT * zoom);
      const to = Math.sign(zoom - before);
      if (before && Math.abs(zoom - before) > 0.002 && to !== way) {
        zooms++;
        way = to;
      }
      before = zoom;
    });
    // Not in and out all the time.
    expect(zooms).toBeLessThan(6);
  });
});

describe('the names', () => {
  it('make room for each other, and the first one stays', () => {
    const box = { y: 0, w: 30, h: 20 };
    expect(
      spread([
        { ...box, x: 0 },
        { ...box, x: 10 },
        { ...box, x: 50 },
        { ...box, x: 20 },
        { ...box, x: 5 },
      ]),
    ).toEqual([0, 20, 0, 40, null]);
  });
  it('are as large from far away, the next one larger, and say a quick repeat once', () => {
    const same: EarSolo = {
      ...solo,
      notes: notes.slice(0, 4).map((note, i) => (i === 2 ? { ...note, midi: notes[1].midi } : note)),
      cuts: undefined,
    };
    const { game, actor } = start({ mode: 'calm', help: 'names' }, null, same);
    const names = createNames(game, actor);
    const seen = (scale: number) => {
      let all: ReturnType<typeof names> = [];
      for (let i = 0; i < 90; i++)
        all = names(({ x, y }) => ({ x: x * scale, y: y * scale }), 900, 500, 1 / 60);
      return all;
    };
    const near = seen(1);
    expect(near.map((one) => one.note).sort()).toEqual([0, 1, 3]);
    const [next, other] = near;
    expect(next.note).toBe(0);
    expect(next.size).toBeCloseTo(other.size * 1.5, 1);
    expect(seen(0.5)[1].size).toBeCloseTo(other.size, 1);
  });
});

describe('a slide', () => {
  const at = (from: number, length: number, fret: number, slide?: [number, number]) => ({
    ...notes[0],
    midi: tuning[1] + fret,
    fret,
    at: from,
    length,
    time: grid.toTime(from),
    duration: grid.toTime(from + length) - grid.toTime(from),
    ...(slide
      ? {
          glide: [
            [0, 0],
            [slide[1] * 0.65, 0],
            [slide[1], slide[0]],
          ] as [number, number][],
          tied: slide[1] === 1,
        }
      : {}),
  });
  const slid = {
    ...solo,
    notes: [
      at(0, 1, 5, [2, 0.5]),
      at(1, 1, 3),
      at(2, 2, 9, [-4, 0.5]),
      at(4, 1, 5, [2, 1]),
      at(5, 1, 7),
      at(8, 1, 5),
    ],
    cuts: [0],
  };
  const { game, actor } = start({ help: 'place' }, null, slid);
  const { track, platforms } = actor;

  it('leads up or down to the height of its end, and is there on time', () => {
    const [, up, , down] = platforms;
    expect(up.slides![0].y).toBeCloseTo(up.y - 2 * track.rise);
    expect(down.slides![0].y).toBeCloseTo(down.y + 4 * track.rise);
    expect(up.slides![0].to).toBeCloseTo(track.xAt(slid.notes[0].time + slid.notes[0].duration / 2));
    expect([0.1, 0.45, 0.8].map((part) => track.at(up.x + up.w * part).kind)).toEqual([
      'ground',
      'slide',
      'ground',
    ]);
    expect(track.at(up.x + up.w - 1).y).toBeCloseTo(up.slides![0].y);
    // Nothing between an amplifier, the ramp and what follows it.
    expect(partsOf(down).shelves).toEqual([
      {
        x: down.slides![0].to,
        w: down.x + down.w - down.slides![0].to,
        y: down.slides![0].y,
      },
    ]);
  });
  it('goes right up to a note struck anew, without a ring', () => {
    const on = platforms[4],
      next = platforms[5];
    expect(on.slides![0].to).toBeCloseTo(next.x);
    expect(on.slides![0].y).toBeCloseTo(next.y);
    expect(game.gapBefore(4)).toBeNull();
  });
  it('names both notes, unless they are to be found', () => {
    expect([0, 1, 2].map((note) => game.labelOf(note))).toEqual(['E→F♯', 'D', 'G♯→E']);
    const { game: hard } = start({ help: 'ear', mode: 'beat' }, null, slid);
    expect(hard.labelOf(2)).toBe('?');
  });
  it('he slides along at his own pace too, and waits at the height of its end', () => {
    const { game, actor } = start({ mode: 'calm' }, null, slid);
    actor.update(performance.now() / 1000);
    game.press(slid.notes[0], 0);
    game.release();
    let slides = 0;
    film(2, () => {
      actor.update(performance.now() / 1000);
      if (actor.hero.floats) slides++;
    });
    expect(slides).toBeGreaterThan(0);
    expect(actor.hero.y).toBeCloseTo(actor.platforms[1].slides![0].y);
  });
  it('leads on where it slides again without a stroke', () => {
    const chain = {
      ...notes[0],
      time: 0,
      at: 0,
      length: 6,
      duration: grid.toTime(6),
      midi: 64,
      glide: [
        [0, 0],
        [0.2, 0],
        [1 / 3, 2],
        [0.55, 2],
        [2 / 3, 0],
      ] as [number, number][],
    };
    const { game, actor } = start({ help: 'place' }, null, { ...solo, notes: [chain], cuts: [0] });
    const [, platform] = actor.platforms,
      { rise, at } = actor.track;
    expect(game.labelOf(0)).toBe('E→F♯→E');
    expect(
      [0.05, 0.4, 0.9].map((part) => (platform.y - at(platform.x + platform.w * part).y) / rise),
    ).toEqual([0, 2, 0]);
    expect(partsOf(platform).shelves).toHaveLength(2);
  });
});
