/**
 * The way of the jump game as an axis of time: the same time is the same way, so a quarter is twice as
 * long as an eighth. A platform begins where its note is due and lasts as long as the note; rests stay
 * open, and the beats are lines across the way.
 */
import { chordOf } from './rockerChords';
import type { RockerGame } from './rockerState';
import { slidesOf, voicesOf } from './soloEar';

/** In steps of a pixel of the flat picture, y counts downwards. */
export type Point = { x: number; y: number };
/** `chord`: a stomp box instead of an amplifier. */
export type Platform = Point & { w: number; note: number; chord?: boolean; slides?: Slide[] };
/** Where a platform changes its height because the note slides: between two places, from `start` to `y`. */
export type Slide = { from: number; to: number; start: number; y: number };
export type Thing = Point & { note: number };
/** A rest before a note: `long` in eighth notes; `w` 0: too short to stand on. */
export type Rest = Platform & { long: number };
/**
 * A bend as an arrow, as in tablature: it leaves at the height of the fretted note, `long` steps
 * before the next platform, and ends `high` steps further up at the height of the bent one.
 */
export type Bend = Point & { note: number; long: number; high: number };
/** Its size in whole steps, as written in tablature. */
export const bendMark = (semitones: number) => {
  const whole = Math.floor(semitones / 2);
  return `${whole || ''}${semitones % 2 ? '½' : ''}`;
};
/** A point of the arrow; `part` counts in pitch, so that the height is true. */
export const onBend = ({ x, y, long, high }: Bend, part: number): Point => ({
  x: x + long * Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, part)) ** 2)),
  y: y - high * part,
});

/** Steps per semitone; fewer where a solo reaches so far that it would not fit. */
const RISE = 24;
const LEAST_RISE = 10;
/** So high at most is a solo, from its lowest note to the highest. */
const TALLEST = 360;
export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export const mix = (a: number, b: number, part: number) => a + (b - a) * part;
/** Always the same number between 0 and 1 for the same seed. */
export const chance = (seed: number) => {
  const value = Math.sin(seed * 127.1) * 43758.5;
  return value - Math.floor(value);
};

/** Height on the way from one point to another over a highest one (y counts downwards). */
export function arc(from: number, to: number, top: number, part: number): number {
  const up = Math.sqrt(Math.max(1, from - top)),
    down = Math.sqrt(Math.max(1, to - top)),
    peak = up / (up + down);
  return part < peak
    ? top + (from - top) * ((peak - part) / peak) ** 2
    : top + (to - top) * ((part - peak) / (1 - peak)) ** 2;
}

/** The leap over the gap before a note takes this much of the way to it, and at most so many steps. */
const LEAP = 0.36;
const WIDEST = 44;
/** So wide at least the shortest notes of a solo should be, from one start to the next. */
const ROOM = 92;
/** A chord needs more of it, or its grip cannot be read. */
const CHORD_ROOM = 0.75;
/** Nothing less is shown as a rest: notes end a little early anyway. */
const LEAST_REST = 0.85;

/** A stretch of the way: along the ground, up a bend, down or up a slide, or through the air. */
type Part = { kind: 'ground' | 'bend' | 'slide' | 'air'; from: Point; to: Point; high: number };
export type Spot = Point & { kind: Part['kind'] };
export type Track = ReturnType<typeof layWorld>;

/** Where everything stands: later notes further right, higher ones further up. */
export function layWorld(game: Pick<RockerGame, 'notes' | 'solo' | 'gapBefore'>) {
  const { notes } = game,
    { grid } = game.solo;
  const chords = notes.map((note) => !!chordOf(note, game.solo.strings.length));
  // A chord stands where its lowest note is: that is the line of a riff. So do its damped strokes.
  const pitches = notes.map((note, i) =>
    chords[i] || note.dead ? Math.min(...voicesOf(note).map((voice) => voice.midi)) : note.midi,
  );
  const sorted = [...pitches].sort((a, b) => a - b),
    middle = sorted[sorted.length >> 1] ?? 60;
  const starts = notes.map((note) => grid.toUnits(note.time));
  const ends = notes.map((note, i) =>
    Math.max(
      starts[i],
      Math.min(
        starts[i + 1] ?? Infinity,
        // Damped strokes end at once; what is left of their eighth note is no rest.
        Math.max(grid.toUnits(note.time + note.duration), note.palm || note.dead ? starts[i] + 1 : 0),
      ),
    ),
  );
  // As wide as the shortest notes need it; the odd grace note does not count.
  const short = notes
    .map(
      (note, i) =>
        ((starts[i + 1] ?? ends[i]) - starts[i]) *
        (note.bend ? 0.6 : chords[i] ? CHORD_ROOM : slidesOf(note).length ? 0.65 : 1),
    )
    .sort((a, b) => a - b);
  const step = clamp(ROOM / Math.max(0.05, short[Math.floor(short.length / 10)] ?? 1), 76, 200);
  const reached = notes.flatMap((note, i) => [
    pitches[i],
    ...[note.bend ?? 0, ...slidesOf(note).map(({ by }) => by)].map((by) => pitches[i] + by),
  ]);
  const rise = clamp(TALLEST / Math.max(1, Math.max(...reached) - Math.min(...reached)), LEAST_RISE, RISE);
  const heightOf = (midi: number) => -(midi - middle) * rise;
  const origin = starts[0] ?? 0;
  const xOf = (units: number) => (units - origin) * step;

  const platforms: Platform[] = [],
    rests: Rest[] = [],
    monsters: Thing[] = [],
    rings: Thing[] = [],
    bends: Bend[] = [],
    way: Part[] = [];
  const stand = (x: number, w: number, y: number) =>
    way.push({ kind: 'ground', from: { x, y }, to: { x: x + w, y }, high: 0 });
  /** From the last ground to the next one. */
  const leap = (to: Point, high: number) => {
    const from = way[way.length - 1].to;
    way.push({ kind: 'air', from, to, high: Math.min(high, 12 + (to.x - from.x) * 0.9) });
  };
  // Long enough to run through the count-in of a bar.
  const before = (grid.bar + 4) * step;
  platforms.push({ x: -before, w: before - WIDEST, y: 0, note: -1 });
  stand(-before, before - WIDEST, 0);

  notes.forEach((note, i) => {
    const gap = game.gapBefore(i),
      x = xOf(starts[i]),
      y = heightOf(pitches[i] + (note.bend ?? 0)),
      high = (note.bend ?? 0) * rise;
    leap({ x, y: y + high }, gap === 'ring' ? 62 : 46);
    if (gap === 'ring') {
      const { from, to } = way[way.length - 1];
      const at = (from.x + to.x) / 2;
      rings.push({ x: at, y: heightIn(way[way.length - 1], at) - 30, note: i });
    }
    const next = starts[i + 1],
      rest = next === undefined ? 0 : next - ends[i],
      open = rest >= LEAST_REST;
    const all = ((next === undefined || open ? ends[i] : next) - starts[i]) * step,
      slid = slidesOf(note),
      goal = slid.at(-1),
      // A slide that leads to a note struck anew ends right where that one begins.
      on = !!goal && !open && goal.at > 0.99 && pitches[i + 1] === pitches[i] + goal.by,
      wide = next === undefined || open ? Math.max(all, 30) : on ? all : all - Math.min(WIDEST, all * LEAP);
    let begin = 0,
      after = y;
    if (gap === 'monster') {
      // The arrow takes as long as the bend sounds, with the monster right below it.
      const top = note.glide?.find(([, semitones]) => semitones >= note.bend! * 0.95)?.[0] ?? 0.4;
      begin = wide * clamp(top, 0.35, 0.62);
      bends.push({ x, y: y + high, long: begin, high, note: i });
      monsters.push({ x: x + begin * 0.6, y: y + high + 50, note: i });
      way.push({ kind: 'bend', from: { x, y: y + high }, to: { x: x + begin, y }, high });
    }
    if (goal) {
      const slides: Slide[] = [];
      let place = x;
      for (const { at, by } of slid) {
        // Up or down on time, and no steeper than there is room for.
        const due = x + (grid.toUnits(note.time + note.duration * at) - starts[i]) * step,
          to = x + wide - due < 12 ? x + wide : due,
          long = to - place,
          y = after;
        // Cut off by the next note.
        if (long < 1) break;
        after = heightOf(pitches[i] + by);
        const from = to - clamp(Math.abs(after - y) * 1.2, long * 0.35, long * 0.5);
        slides.push({ from, to, start: y, y: after });
        stand(place, from - place, y);
        way.push({ kind: 'slide', from: { x: from, y }, to: { x: to, y: after }, high: 0 });
        place = to;
      }
      platforms.push({ x, w: wide, y, note: i, slides, ...(chords[i] ? { chord: true } : {}) });
      if (x + wide > place) stand(place, x + wide - place, after);
    } else {
      platforms.push({ x: x + begin, w: wide - begin, y, note: i, ...(chords[i] ? { chord: true } : {}) });
      stand(x + begin, wide - begin, y);
    }
    if (!open) return;
    const long = rest * step,
      side = Math.min(WIDEST, long * LEAP);
    if (rest < 1.6)
      return void rests.push({ x: x + wide + long / 2, y: after + 30, w: 0, note: i + 1, long: rest });
    const dark = { x: x + wide + side, y: after, w: long - 2 * side };
    rests.push({ ...dark, note: i + 1, long: rest });
    leap(dark, 46);
    stand(dark.x, dark.w, after);
  });

  const end = platforms[platforms.length - 1],
    last = end.x + end.w;
  /** Every beat on the way. */
  const beats: { x: number; bar: boolean }[] = [];
  for (let n = Math.ceil((origin - grid.bar - 4) / grid.beat); xOf(n * grid.beat) <= last + 1; n++) {
    const inBar = (((n * grid.beat) % grid.bar) + grid.bar) % grid.bar;
    beats.push({ x: xOf(n * grid.beat), bar: inBar < 0.01 || grid.bar - inBar < 0.01 });
  }
  /** The stretch at a place: the last one that has begun there. */
  const partAt = (x: number) => {
    let low = 0,
      high = way.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (way[mid].from.x <= x) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  return {
    platforms,
    rests,
    monsters,
    rings,
    bends,
    beats,
    /** Steps of a semitone. */
    rise,
    /** Steps of an eighth note. */
    step,
    /** Where a moment of the solo (score seconds) lies. */
    xAt: (time: number) => xOf(grid.toUnits(time)),
    /** The way at a place. */
    at(x: number): Spot {
      const part = way[partAt(x)];
      return { x, y: heightIn(part, x), kind: part.kind };
    },
    /** The nearest place to stand at, not after `x`. */
    ground(x: number): Point {
      let i = partAt(x);
      while (i > 0 && way[i].kind !== 'ground') i--;
      const { from, to } = way[i];
      return {
        x: clamp(x, from.x + Math.min(10, (to.x - from.x) / 2), to.x - Math.min(14, (to.x - from.x) / 2)),
        y: from.y,
      };
    },
  };
}

function heightIn({ kind, from, to, high }: Part, x: number) {
  const part = clamp((x - from.x) / Math.max(1, to.x - from.x), 0, 1);
  if (kind === 'ground') return from.y;
  if (kind === 'slide') return mix(from.y, to.y, part);
  if (kind === 'bend') return from.y - high * (1 - Math.sqrt(1 - part * part));
  return arc(from.y, to.y, Math.min(from.y, to.y) - high, part);
}
/** An amplifier of the usual size (steps), and the shortest footbridge worth it. */
const AMP = 84;
/** A stomp box at its largest: its grip has to be read from afar. */
const PEDAL = 150;
const LEAST_BRIDGE = 26;
type Span = { x: number; w: number };
type Shelf = Span & { y: number };
type Parts = { amp: Span | null; rail: Span | null; shelves?: Shelf[] };
/**
 * What a platform consists of: an amplifier where the note begins, then a footbridge as long as it
 * lasts. Where it slides, a ramp leads on to another bridge, one of the `shelves`, at the height of its end.
 */
export function partsOf(platform: Platform | Rest): Parts {
  const { x, w, note, slides } = platform;
  if ('long' in platform) return { amp: null, rail: { x, w } };
  const size = platform.chord ? PEDAL : AMP;
  if (slides?.length) {
    const [first] = slides,
      parts = partsOf({ x, y: platform.y, w: first.from - x, note, chord: platform.chord });
    // Under a ramp that leads up there is room for more of the amplifier.
    if (first.y < platform.y && !parts.rail && !platform.chord)
      parts.amp = { x, w: Math.min(size, first.to - x) };
    const shelves = slides
      .map(({ to, y }, i) => ({ x: to, w: (slides[i + 1]?.from ?? x + w) - to, y }))
      .filter((shelf) => shelf.w > 1);
    return { ...parts, shelves };
  }
  if (w < size + LEAST_BRIDGE) return { amp: { x, w }, rail: null };
  // At the start he waits on the amplifier, at the end of the run-up.
  if (note < 0) return { amp: { x: x + w - AMP, w: AMP }, rail: { x, w: w - AMP } };
  return { amp: { x, w: size }, rail: { x: x + size, w: w - size } };
}
/** Where he comes down on a platform. */
export const standing = ({ x, y, w, slides }: Platform): Point => ({
  x: x + Math.min((slides ? slides[0].from - x : w) * 0.42, 30),
  y,
});
/** The heights of a platform: more than one where it slides. */
export const heightsOf = ({ y, slides = [] }: Platform): number[] => [y, ...slides.map((one) => one.y)];
