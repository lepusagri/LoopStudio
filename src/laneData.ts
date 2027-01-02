import { chordName, identifyChord } from './chords';
import { slideStops, type Note, type NoteTechnique } from './music';

const slidTo = (technique?: NoteTechnique) =>
  technique?.kind === 'slide' ? slideStops(technique).map(([fret]) => fret) : [];
import type { ScoreBar } from './scoreSync';

/** The data behind the 3D note lane (NoteLane.tsx, laneScene.ts), free of drawing code. */
export type LaneNote = {
  time: number;
  duration: number;
  /** 0 is the highest string, as in `FretPosition`. */
  string: number;
  fret: number;
  technique?: NoteTechnique;
  /** Struck together with other strings. */
  chord?: boolean;
};
/** `name` is empty while the same chord is struck again within a bar. */
export type LaneChord = { time: number; name: string; strings: number[] };
export type LaneBar = {
  start: number;
  end: number;
  /** The frets the hand covers in this bar. */
  low: number;
  high: number;
  notes: LaneNote[];
  chords: LaneChord[];
};
export type Lane = { strings: number; bars: LaneBar[]; beats: number; frets: number; missing: number };

/** From the lowest string up: E red, A yellow, D blue, G orange, B green, E violet. */
const COLORS = ['#f0444a', '#ffd02b', '#35a2ff', '#ff8d28', '#43c659', '#a866f5'];
/** Strings below the low E (seven strings, five string bass). */
const EXTRA = ['#ff8fc4', '#d8dee0'];

/** One colour per string, highest string first. A bass has the colours of the guitar's low strings. */
export function stringColors(strings: number): string[] {
  const extra = strings === 5 ? 1 : Math.max(0, strings - 6);
  return Array.from({ length: strings }, (_, string) => {
    const fromLow = strings - 1 - string - extra;
    return fromLow >= 0 ? COLORS[fromLow % COLORS.length] : EXTRA[(-fromLow - 1) % EXTRA.length];
  });
}

/** Way of a block per second, from close together to far apart; the lane's length stays the same. */
export const SPACINGS = [8, 12, 16, 22, 30, 40];
export const DEFAULT_SPACING = 3;

/** Notes this close together are one stroke. */
const STROKE = 0.012;
/** At least this many frets stay lit, so that the lane does not jump from note to note. */
const HAND = 4;

function chordOf(notes: Note[]): string {
  const weights = new Array<number>(12).fill(0);
  for (const note of notes) weights[((note.midi % 12) + 12) % 12] += 1;
  const lowest = Math.min(...notes.map((note) => note.midi));
  const chord = identifyChord(weights, ((lowest % 12) + 12) % 12);
  return chord ? chordName(chord) : '';
}

/** Sorts the placed notes of one part into bars, with chords and the position of the hand. */
export function buildLane(notes: Note[], bars: ScoreBar[], duration: number, beats: number): Lane {
  const placed = notes
    .filter((note) => !!note.position)
    .sort((a, b) => a.time - b.time || b.position!.string - a.position!.string);
  const strings = placed.reduce((most, note) => Math.max(most, note.position!.tuning.length), 0) || 6;
  const end = placed.reduce((last, note) => Math.max(last, note.time + note.duration), duration);
  const starts = bars.length ? bars.map((bar) => bar.time) : [0];
  const out: LaneBar[] = starts.map((start, i) => ({
    start,
    end: starts[i + 1] ?? Math.max(end, start + 0.5),
    low: 1,
    high: HAND,
    notes: [],
    chords: [],
  }));

  let at = 0;
  let frets = 12;
  let named = '';
  for (let i = 0; i < placed.length;) {
    let next = i + 1;
    while (next < placed.length && placed[next].time - placed[i].time <= STROKE) next++;
    const stroke = placed.slice(i, next);
    while (at + 1 < out.length && stroke[0].time >= out[at + 1].start - STROKE) at++;
    const chord = new Set(stroke.map((note) => note.position!.string)).size > 1;
    for (const note of stroke) {
      const { string, fret } = note.position!;
      frets = Math.max(frets, fret, ...slidTo(note.technique));
      out[at].notes.push({
        time: stroke[0].time,
        duration: Math.max(0.03, note.duration),
        string,
        fret,
        ...(note.technique ? { technique: note.technique } : {}),
        ...(chord ? { chord } : {}),
      });
    }
    if (chord) {
      const name = chordOf(stroke);
      const again = out[at].chords.length > 0 && name === named;
      named = name;
      out[at].chords.push({
        time: stroke[0].time,
        name: again ? '' : name,
        strings: stroke.map((note) => note.position!.string),
      });
    }
    i = next;
  }

  // The hand moves only as far as a bar needs; empty bars look ahead to where it goes next.
  let hand: [number, number] | null = null;
  const waiting: LaneBar[] = [];
  for (const bar of out) {
    const used = bar.notes
      .filter((note) => note.fret > 0)
      .flatMap((note) => [note.fret, ...slidTo(note.technique)])
      .filter((fret) => fret > 0);
    if (used.length) {
      let low = Math.min(...used);
      let high = Math.max(...used);
      while (high - low < HAND - 1) {
        if (low > 1 && hand && low > hand[0]) low--;
        else high++;
      }
      if (!hand) for (const early of waiting) [early.low, early.high] = [low, high];
      hand = [low, high];
    }
    if (hand) [bar.low, bar.high] = hand;
    else waiting.push(bar);
  }
  for (const bar of out) frets = Math.max(frets, bar.high);
  return { strings, bars: out, beats: Math.max(1, beats), frets, missing: notes.length - placed.length };
}

/** The bar at a score time; the first one before the song, the last one after it. */
export function laneBarAt(bars: LaneBar[], time: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bars[mid].start <= time) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

/** How far a string is pulled at a part `k` (0–1) of a bent note, in semitones. */
export function bendAt(curve: [number, number][], k: number): number {
  if (!curve.length) return 0;
  if (k <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [from, a] = curve[i - 1];
    const [to, b] = curve[i];
    if (k <= to) return to > from ? a + ((b - a) * (k - from)) / (to - from) : b;
  }
  return curve[curve.length - 1][1];
}

/** Largest jump that is evened out; anything further is a seek or a loop. */
const JUMP = 0.12;
/** Without a new position for this long the playback counts as paused. */
const STALE = 200;

/**
 * The playback clock moves in the steps of the audio engine; blocks drawn from it would stutter.
 * This follows it evenly: it runs on at the measured speed and is drawn gently to the clock.
 */
export function createSmoothTime() {
  let shown = 0;
  let sample = NaN;
  let sampleAt = 0;
  let last = 0;
  let rate = 0;
  return (time: number, now: number): number => {
    const step = Math.max(0, now - last) / 1000;
    last = now;
    if (Number.isNaN(sample)) {
      sample = shown = time;
      sampleAt = now;
      return shown;
    }
    if (time !== sample) {
      const elapsed = (now - sampleAt) / 1000;
      const speed = elapsed > 0 ? (time - sample) / elapsed : 0;
      const steady = elapsed < STALE / 1000 && speed > 0 && speed < 4;
      rate = steady ? (rate ? rate + (speed - rate) * 0.1 : speed) : 0;
      sample = time;
      sampleAt = now;
    } else if (now - sampleAt > STALE) rate = 0;
    if (!rate) return (shown = time);
    const target = time + ((now - sampleAt) / 1000) * rate;
    shown += step * rate;
    const off = target - shown;
    shown = Math.abs(off) > JUMP ? target : shown + off * 0.12;
    return shown;
  };
}
