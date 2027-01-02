/**
 * Learning a solo by ear: how the solo is split into pieces, the order in which the pieces grow
 * together, which places on the neck are offered, and when the tempo changes. Pure calculation;
 * EarGame.tsx plays it.
 */
import { noteName, slideStops, type FretPosition, type Note, type NoteTechnique } from './music';
import {
  pentatonicBox,
  pentatonicBoxes,
  type Box,
  type SongKey,
  type Spot,
  type Strings,
} from './soloPosition';
import type { ScoreBar } from './scoreSync';

/** One string of a stroke. */
export type Voice = Pick<EarNote, 'midi' | 'string' | 'fret' | 'glide' | 'vibrato' | 'bend' | 'harmonic'>;
/** All strings of a stroke, the one that is asked first. */
export const voicesOf = (note: EarNote): Voice[] => [note, ...note.along];
/** A dead note has no pitch: its strings are told instead, the high E in small, as x(A). */
export const deadName = (voices: Voice[]) =>
  `x(${[...voices]
    .sort((a, b) => b.string - a.string)
    .map(({ string, midi, fret }) => {
      const open = noteName(midi - fret);
      return string || !open.startsWith('E') ? open : open.replace('E', 'e');
    })
    .join(' ')})`;
/**
 * Where a slide leads, one place after the other: so many semitones from the struck note, and the
 * part of its length by then. Empty for a note that does not slide.
 */
export function slidesOf({ glide = [], bend }: Pick<Voice, 'glide' | 'bend'>): { by: number; at: number }[] {
  if (bend || !glide.some((point) => Math.abs(point[1]) >= 0.75)) return [];
  return glide.flatMap(([at, by], i) => (i && by !== glide[i - 1][1] ? [{ by, at }] : []));
}
/** A name, with those a slide leads to if they are wanted too. */
const nameWith = (midi: number, voice: Voice, slides: boolean) =>
  [midi, ...(slides ? slidesOf(voice).map(({ by }) => voice.midi + by) : [])]
    .map((one) => noteName(one))
    .join('→');
/**
 * The names of its strings where they are struck, with an arrow when they are bent from there;
 * `slides`: also where they slide to, as D→E.
 */
export const struckNames = (note: EarNote, slides = false) =>
  note.dead
    ? deadName(voicesOf(note))
    : voicesOf(note)
        .sort((a, b) => a.midi - b.midi)
        .map((voice) => nameWith(voice.midi, voice, slides))
        .join(' ') + (voicesOf(note).some((voice) => voice.bend) ? '↑' : '');
/** The names of its strings where a bend has taken them, the low one first. */
export const namesOf = (note: EarNote, slides = false) =>
  note.dead
    ? deadName(voicesOf(note))
    : voicesOf(note)
        .map((voice) => ({ voice, midi: voice.midi + (voice.bend ?? 0) }))
        .sort((a, b) => a.midi - b.midi)
        .map(({ voice, midi }) => nameWith(midi, voice, slides))
        .join(' ');

export type EarNote = {
  midi: number;
  string: number;
  fret: number;
  /** Score seconds. */
  time: number;
  duration: number;
  /** Start and length in eighth notes from the first bar, for the rhythm. */
  at: number;
  length: number;
  /** Leads into the next note without a new stroke. */
  tied: boolean;
  /** The other strings of the same stroke (double stops), the highest first. */
  along: Voice[];
  /** How the pitch moves (bends, slides): part of the length (0–1) and semitones from `midi`. */
  glide?: [number, number][];
  vibrato?: boolean;
  /** Semitones a bend reaches at most; not set for less than a half step. */
  bend?: number;
  /** Struck with the string damped: only the stroke counts. `midi` is that of its place. */
  dead?: boolean;
  /** Struck with the palm on the strings: short and dull, but with its pitch. */
  palm?: boolean;
  /** A harmonic sounds so many semitones above `midi`, the fretted note. */
  harmonic?: number;
};

const mod12 = (value: number) => ((value % 12) + 12) % 12;

/** Bar lines and beats of a score, in seconds and in eighth notes. */
export type Grid = {
  /** Eighth notes to a bar and to a beat. */
  bar: number;
  beat: number;
  toUnits: (time: number) => number;
  toTime: (units: number) => number;
};

export function scoreGrid(
  bars: ScoreBar[],
  meter: { numerator: number; denominator: number } | undefined,
  bpm: number,
): Grid {
  const { numerator, denominator } = meter ?? { numerator: 4, denominator: 4 };
  const bar = Math.max(1, (numerator * 8) / denominator);
  const compound = denominator === 8 && numerator % 3 === 0 && numerator > 3;
  const beat = compound ? 3 : 8 / denominator;
  const fallback = (bar / 2) * (60 / (bpm > 0 ? bpm : 120));
  const starts = bars.length ? bars.map((item) => item.time) : [0];
  const lengthOf = (index: number) => {
    const own = (starts[index + 1] ?? NaN) - starts[index];
    if (own > 0) return own;
    const before = starts[index] - (starts[index - 1] ?? NaN);
    return before > 0 ? before : fallback;
  };
  const toUnits = (time: number) => {
    let low = 0,
      high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (starts[middle] <= time + 1e-6) low = middle;
      else high = middle - 1;
    }
    return (low + (time - starts[low]) / lengthOf(low)) * bar;
  };
  const toTime = (units: number) => {
    const index = Math.max(0, Math.min(starts.length - 1, Math.floor(units / bar + 1e-9)));
    return starts[index] + (units / bar - index) * lengthOf(index);
  };
  return { bar, beat, toUnits, toTime };
}

/** What a technique does to the pitch of a note. */
export function pitchMoves(
  technique: NoteTechnique | undefined,
  fret: number,
): Pick<EarNote, 'glide' | 'vibrato' | 'bend'> {
  if (technique?.kind === 'vibrato') return { vibrato: true };
  if (technique?.kind === 'slide') {
    // Stays on each fret for a while and arrives at the next one in time.
    const glide: [number, number][] = [[0, 0]];
    for (const [to, at] of slideStops(technique)) {
      const [from, step] = glide[glide.length - 1];
      glide.push([from + (at - from) * 0.65, step], [at, to - fret]);
    }
    return { glide };
  }
  if (technique?.kind !== 'bend') return {};
  const highest = Math.max(...technique.curve.map((point) => point[1]));
  return { glide: technique.curve, ...(highest >= 0.75 ? { bend: Math.round(highest) } : {}) };
}

/** Notes struck this close together are one stroke. */
const STROKE = 0.02;
/** So many frets the hand reaches to either side. */
const HAND = 3;

/** The solo as single notes to be found, from the notes between two times. */
export function earNotes(
  notes: (Note & { position: FretPosition })[],
  grid: Grid,
  start: number,
  end: number,
): EarNote[] {
  const inside = notes
    .filter((note) => note.time >= start - 1e-3 && note.time < end - 1e-3)
    .sort((a, b) => a.time - b.time || b.midi - a.midi);
  const strokes: (typeof inside)[] = [];
  for (const note of inside) {
    const last = strokes[strokes.length - 1];
    if (last && note.time - last[0].time <= STROKE) last.push(note);
    else strokes.push([note]);
  }
  const isDead = (note: Note) => note.technique?.kind === 'mute';
  /** The fret of the sounding note nearest in time. */
  const fretAt = (time: number) =>
    inside
      .filter((note) => !isDead(note) && note.position.fret > 0)
      .reduce<(typeof inside)[number] | null>(
        (best, note) => (best && Math.abs(best.time - time) <= Math.abs(note.time - time) ? best : note),
        null,
      )?.position.fret;
  return strokes.map((struck, i) => {
    const dead = struck.every(isDead);
    // Files often give a dead note any fret: it is played where the hand is.
    const near = dead ? fretAt(struck[0].time) : undefined;
    const stroke = (dead ? struck : struck.filter((note) => !isDead(note))).map((note) => {
      const { fret } = note.position;
      if (near === undefined || Math.abs(near - fret) <= HAND) return note;
      return { ...note, midi: note.midi + near - fret, position: { ...note.position, fret: near } };
    });
    const moves = new Map(stroke.map((note) => [note, pitchMoves(note.technique, note.position.fret)]));
    // The string that is bent leads, else the highest one.
    const bendOf = (note: (typeof stroke)[number]) => moves.get(note)!.bend ?? 0;
    const top = stroke.reduce((best, note) =>
      bendOf(note) > bendOf(best) || (bendOf(note) === bendOf(best) && note.midi > best.midi) ? note : best,
    );
    const next = strokes[i + 1]?.[0].time ?? Infinity;
    // A note that rings on over the next one ends there: one note is asked at a time.
    const duration = Math.max(0.03, Math.min(top.duration, next - top.time));
    const at = grid.toUnits(top.time);
    const { technique } = top;
    // Hammer-ons and pull-offs are marked on the note they lead to.
    const legato = strokes[i + 1]?.some(
      ({ technique: how }) => how?.kind === 'hammer' || how?.kind === 'pull',
    );
    return {
      midi: top.midi,
      string: top.position.string,
      fret: top.position.fret,
      time: top.time,
      duration,
      at,
      length: grid.toUnits(top.time + duration) - at,
      ...(dead ? { dead } : {}),
      ...(stroke.some((note) => note.technique?.kind === 'palm') ? { palm: true } : {}),
      ...(top.harmonic ? { harmonic: top.harmonic } : {}),
      tied: legato || (technique?.kind === 'slide' && slideStops(technique).at(-1)![1] >= 1),
      along: stroke
        .filter((note, k) => note.midi !== top.midi && stroke.findIndex((o) => o.midi === note.midi) === k)
        .sort((a, b) => b.midi - a.midi)
        .map((note) => ({
          midi: note.midi,
          string: note.position.string,
          fret: note.position.fret,
          ...(note.harmonic ? { harmonic: note.harmonic } : {}),
          ...moves.get(note),
        })),
      ...moves.get(top),
    };
  });
}

export type PieceLength = 'short' | 'medium' | 'long';
/** About how many notes a piece should have; fast runs may have more. */
const IDEAL: Record<PieceLength, number> = { short: 3.5, medium: 5, long: 8 };
/** Notes of a detected score lie a little off the beat (eighth notes). */
const LOOSE = 0.12;

export type CutReason = 'rest' | 'long' | 'bar' | 'beat' | 'none';
/** How well the solo can be cut before note `index`, and what speaks for it. */
export function breath(
  notes: EarNote[],
  index: number,
  grid: Pick<Grid, 'bar' | 'beat'>,
): { value: number; reason: CutReason } {
  const before = notes[index - 1],
    next = notes[index];
  const gap = next.at - before.at,
    rest = gap - before.length;
  const gaps = notes
    .slice(Math.max(0, index - 4), index + 4)
    .map((note, i, near) => (i ? note.at - near[i - 1].at : 0))
    .slice(1)
    .sort((a, b) => a - b);
  const usual = gaps[gaps.length >> 1] || gap;
  const on = (step: number) => Math.abs(next.at - Math.round(next.at / step) * step) < LOOSE;
  const half = grid.bar / grid.beat >= 4 && (grid.bar / grid.beat) % 2 === 0;
  let value = on(grid.bar) ? 0.7 : half && on(grid.bar / 2) ? 0.45 : on(grid.beat) ? 0.2 : -0.5;
  let reason: CutReason = on(grid.bar) ? 'bar' : on(grid.beat) ? 'beat' : 'none';
  if (gap >= usual * 1.9 && gap >= 1.5) {
    value += 1.4;
    reason = 'long';
  }
  if (rest >= 0.5) {
    value += 1 + Math.min(1, rest / 2);
    reason = 'rest';
  }
  if (before.tied) value -= 3;
  return { value, reason };
}

/** No piece is longer than this many notes. */
const MOST = 24;

/**
 * Splits a solo where the music itself breathes: after rests and long notes, else on bar lines and
 * beats, so that every piece has about the wanted number of notes. Returns the first note of each.
 */
export function splitSolo(notes: EarNote[], length: PieceLength, grid: Pick<Grid, 'bar' | 'beat'>): number[] {
  if (!notes.length) return [];
  const ideal = IDEAL[length];
  const best: { cost: number; from: number }[] = [{ cost: 0, from: -1 }];
  for (let end = 1; end <= notes.length; end++) {
    let found = { cost: Infinity, from: end - 1 };
    const last = notes[end - 1];
    const gain = end < notes.length ? breath(notes, end, grid).value : 0;
    for (let from = Math.max(0, end - MOST); from < end; from++) {
      const count = end - from,
        span = last.at + last.length - notes[from].at,
        off = (count - ideal) / ideal;
      const cost =
        best[from].cost +
        off * off * (count > ideal && span <= grid.bar ? 0.5 : 2) +
        (Math.max(0, span - 2 * grid.bar) * 2) / grid.bar +
        (count < 2 ? 2 : 0) -
        gain;
      if (cost < found.cost) found = { cost, from };
    }
    best[end] = found;
  }
  const cuts: number[] = [];
  for (let end = notes.length; end > 0; end = best[end].from) cuts.unshift(best[end].from);
  return cuts;
}

/** Cuts set by hand (score times) as first notes; what no longer meets a note is dropped. */
export function cutsAt(notes: EarNote[], times: number[]): number[] {
  if (!notes.length) return [];
  const found = times.map((time) => notes.findIndex((note) => Math.abs(note.time - time) < 0.03));
  return [...new Set([0, ...found.filter((index) => index > 0)])].sort((a, b) => a - b);
}

/** Pieces `from` up to, but not including, `to`. */
export type Step = { from: number; to: number };

/** The order of learning: two neighbours one by one, then together, and so on up to the whole solo. */
export function learningPlan(pieces: number): Step[] {
  const plan = (from: number, to: number): Step[] => {
    if (to - from <= 1) return to > from ? [{ from, to }] : [];
    let half = 1;
    while (half * 2 < to - from) half *= 2;
    return [...plan(from, from + half), ...plan(from + half, to), { from, to }];
  };
  return plan(0, pieces);
}

export type Level = 'easy' | 'medium' | 'hard';
export type Place = { from: number; to: number; box: Box['box'] | null; choices: Spot[] };

const MINOR = [0, 2, 3, 5, 7, 8, 10],
  MAJOR = [0, 2, 4, 5, 7, 9, 11],
  PENTATONIC = [0, 3, 5, 7, 10];
const same = (a: Spot, b: Spot) => a.string === b.string && a.fret === b.fret;

/**
 * Where a piece lies on the neck and which notes it could be: the pentatonic box that holds it,
 * else the notes of the key in the frets it covers, so that no odd note gives itself away.
 */
export function placeOf(
  notes: EarNote[],
  strings: Strings,
  key: SongKey | null,
  pentatonic: number,
  level: Level,
): Place {
  const spots = notes.flatMap(voicesOf).map(({ string, fret }) => ({ string, fret }));
  const boxes = key ? pentatonicBoxes(pentatonic, strings) : [];
  const inside = boxes.find((box) => spots.every((spot) => box.spots.some((item) => same(item, spot))));
  const near = inside ?? pentatonicBox(spots, boxes);
  const frets = spots.map((spot) => spot.fret);
  const from = Math.min(...frets, near?.from ?? Infinity),
    to = Math.max(...frets, near?.to ?? 0, from + 3);
  let choices: Spot[];
  if (level === 'hard' || !inside) {
    const plain = spots.every((spot) =>
      PENTATONIC.includes(mod12(strings[spot.string] + spot.fret - pentatonic)),
    );
    const allowed = (midi: number) =>
      level === 'hard' ||
      !key ||
      (plain
        ? PENTATONIC.includes(mod12(midi - pentatonic))
        : (key.minor ? MINOR : MAJOR).includes(mod12(midi - key.root)));
    choices = strings.flatMap((open, string) =>
      Array.from({ length: to - from + 1 }, (_, i) => ({ string, fret: from + i })).filter(
        (spot) => allowed(open + spot.fret) || spots.some((item) => same(item, spot)),
      ),
    );
  } else choices = inside.spots;
  if (level === 'easy') {
    const pitch = (spot: Spot) => strings[spot.string] + spot.fret;
    const wanted = spots.map(pitch),
      low = Math.min(...wanted),
      high = Math.max(...wanted);
    const all = choices.map(pitch);
    // One more note below and above: the melody's own range would say too much.
    const below = Math.max(...all.filter((midi) => midi < low), -Infinity),
      above = Math.min(...all.filter((midi) => midi > high), Infinity);
    choices = choices.filter((spot) => pitch(spot) >= below && pitch(spot) <= above);
  }
  return { from, to, box: near?.box ?? null, choices };
}

/** When the tempo changes; all tempos in percent. */
export type TempoRules = {
  start: number;
  step: number;
  /** Clean passes in a row until it gets faster, and failed ones until it gets slower. */
  passes: number;
  /** A piece is learned at this tempo; the whole solo goes up to 100. */
  goal: number;
};
export const DEFAULT_RULES: TempoRules = { start: 60, step: 10, passes: 2, goal: 80 };
export const SLOWEST = 40;

export function normalizeRules(value: unknown): TempoRules {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof TempoRules, unknown>>;
  const number = (key: keyof TempoRules, low: number, high: number) => {
    const given = raw[key];
    return typeof given === 'number' && Number.isFinite(given)
      ? Math.round(Math.min(high, Math.max(low, given)))
      : DEFAULT_RULES[key];
  };
  const goal = number('goal', 50, 100);
  return {
    start: Math.min(goal, number('start', SLOWEST, 100)),
    step: number('step', 1, 20),
    passes: number('passes', 1, 5),
    goal,
  };
}

export type TempoState = { tempo: number; clean: number; failed: number; learned: boolean };

/** Where a step starts: pieces put together have been played before, so a little faster. */
export function startTempo(rules: TempoRules, single: boolean): TempoState {
  const tempo = single ? rules.start : Math.min(rules.goal, rules.start + rules.step);
  return { tempo, clean: 0, failed: 0, learned: false };
}

/** The tempos on the way from the start to the goal, with the current one among them. */
export function tempoLadder(rules: TempoRules, goal: number, current: number): number[] {
  const found = new Set([goal, current]);
  for (let tempo = rules.start; tempo < goal; tempo += rules.step) found.add(tempo);
  return [...found].sort((a, b) => a - b);
}

export function afterPass(
  state: TempoState,
  clean: boolean,
  rules: TempoRules,
  goal: number,
): TempoState & { change: 'faster' | 'slower' | 'learned' | null } {
  if (clean) {
    if (state.clean + 1 < rules.passes)
      return { ...state, clean: state.clean + 1, failed: 0, learned: false, change: null };
    if (state.tempo >= goal) return { ...state, clean: 0, failed: 0, learned: true, change: 'learned' };
    const tempo = Math.min(goal, state.tempo + rules.step);
    return { tempo, clean: 0, failed: 0, learned: false, change: 'faster' };
  }
  if (state.failed + 1 < rules.passes)
    return { ...state, clean: 0, failed: state.failed + 1, learned: false, change: null };
  // Never below the chosen start: too slow is no easier to play in time.
  const tempo = Math.max(Math.min(rules.start, state.tempo), state.tempo - rules.step);
  return {
    tempo,
    clean: 0,
    failed: 0,
    learned: false,
    change: tempo < state.tempo ? 'slower' : null,
  };
}

/** How exactly one has to play in time. */
export type Accuracy = 'loose' | 'normal' | 'strict';
/** How far off the beat a stroke still counts, in seconds at the original tempo. */
export const WINDOWS: Record<Accuracy, number> = { loose: 0.28, normal: 0.14, strict: 0.08 };
/** The same as heard: between notes further apart one keeps time less exactly, so slower means more. */
export const windowAt = (accuracy: Accuracy, speed: number) => WINDOWS[accuracy] / Math.min(1, speed);
/** One slip is allowed per ten notes; when loose, one missed note per four and any noise between. */
export const isClean = (count: number, missed: number, extra: number, accuracy: Accuracy = 'normal') =>
  accuracy === 'loose' ? missed <= Math.floor(count / 4) : missed + extra <= Math.floor(count / 10);

/**
 * The note a stroke at score time `at` was meant for: the nearest one still open, within a window
 * that gets smaller in fast runs so that it never reaches the neighbouring note. -1: none.
 */
export function noteForStroke(
  notes: EarNote[],
  open: (index: number) => boolean,
  at: number,
  speed: number,
  most = WINDOWS.normal,
  share = SHARE,
): number {
  let best = -1,
    distance = Infinity;
  notes.forEach((note, i) => {
    const off = Math.abs(note.time - at);
    if (off < distance && open(i)) {
      best = i;
      distance = off;
    }
  });
  if (best < 0) return -1;
  return distance / speed <= windowOf(notes, best, speed, most, share) ? best : -1;
}
/** A stroke may take up this much of the way to the next note. */
const SHARE = 0.45;
/** The same where the pitch tells which note was meant. */
export const WIDE_SHARE = 0.9;
/** How far off a stroke for note `i` may be (s as heard): less where others are close. */
export function windowOf(notes: EarNote[], i: number, speed: number, most: number, share = SHARE): number {
  const near = Math.min(
    i ? notes[i].time - notes[i - 1].time : Infinity,
    i + 1 < notes.length ? notes[i + 1].time - notes[i].time : Infinity,
  );
  return Math.min(most, Math.max(0.07, (share * near) / speed));
}
