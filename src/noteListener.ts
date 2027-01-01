import { hearChord, otherFrets, type Chord } from './doubleStop';
import { midiOf, type TunerReading } from './tuner';

/** A note heard from the guitar; `time` is when it was struck (performance.now()). */
export type HeardNote = {
  midi: number;
  time: number;
  /** Reached without a new stroke: hammer-on, pull-off, slide or bend. */
  legato: boolean;
  /** Two strings were heard; `midi` is the one that leads (see EarNote). */
  chord?: boolean;
  /** A damped string: no pitch, `midi` says nothing. */
  dead?: boolean;
};

/** After a stroke the detector still hears the note before for this long (ms). */
const SETTLE = 55;
/** Further off a semitone (in cents) the pitch is on its way to somewhere else. */
const CENTS = 40;
/** How far a change of pitch lies behind the moment it is seen (ms). */
const BEHIND = 25;
/** Two strings fill the longer frame only now (ms); after this one alone is believed. */
const BOTH = 88;
const ALONE = 135;
/** Where a damped string may come, so long after the stroke (ms) it is told from one that sounds. */
const DAMPED = 125;
/** By then it has faded by this much from its loudest (dB). */
const FADED = 15;
/** A stroke without a clear pitch by then was noise (ms). */
const PATIENCE = 220;

/**
 * Turns the tuner's readings into notes: a stroke counts once a steady pitch follows it, a pitch
 * that changes without a stroke counts as played legato.
 */
export class NoteListener {
  private stroke: number | null = null;
  /** The last pitch since the stroke, steady or not. */
  private moving: number | null = null;
  private candidate = { midi: -1, count: 0, since: 0 };
  private current = -1;
  private silent = 0;
  /** The last stroke was a damped one: what still sounds of it is no note. */
  private dull = false;
  /** The strings struck together that are still followed. */
  private chord: Chord | null = null;
  private both = { chord: null as Chord | null, count: 0 };
  private lost = 0;
  /** The loudest since the stroke, and how loud it is now (dB). */
  private loud = { most: -Infinity, now: -Infinity };
  /** The pitch right now: of the string that leads, when there are two. */
  pitch: number | null = null;

  constructor(private readonly reference = 440) {}

  reset() {
    this.stroke = null;
    this.moving = null;
    this.candidate = { midi: -1, count: 0, since: 0 };
    this.current = -1;
    this.silent = 0;
    this.dull = false;
    this.chord = null;
    this.both = { chord: null, count: 0 };
    this.pitch = null;
  }

  /**
   * `wanted`: strings struck together that may come now, the likeliest first. `dead`: a damped string
   * may come.
   */
  feed(reading: TunerReading, now: number, wanted: Chord[] = [], dead = false): HeardNote | null {
    this.pitch = reading.hz === null ? null : midiOf(reading.hz, this.reference);
    const levels = reading.levels?.length ? reading.levels : [reading.levelDb];
    if (typeof reading.strokeMs === 'number') {
      const before = this.stroke;
      this.stroke = now - reading.strokeMs;
      this.moving = null;
      this.dull = false;
      this.candidate = { midi: -1, count: 0, since: 0 };
      this.chord = null;
      this.both = { chord: null, count: 0 };
      this.loud = { most: -Infinity, now: -Infinity };
      // The stroke before never got a pitch, and now it is over.
      if (dead && before !== null && this.stroke - before > SETTLE) {
        this.loud.most = Math.max(...levels);
        return { midi: -1, time: before, legato: false, dead: true };
      }
    }
    this.loud = { most: Math.max(this.loud.most, ...levels), now: Math.max(...levels) };
    if (this.chord) return this.follow(reading, now);
    if (this.stroke !== null && wanted.length && reading.peaks) {
      const since = now - this.stroke;
      // Before, the pitch of two strings is only a guess.
      if (since < BOTH) return null;
      if (since < PATIENCE) {
        const struck = this.together(reading.peaks, wanted);
        if (struck) return struck;
        if (since < ALONE) return null;
      }
    }
    if (dead && this.stroke !== null) {
      // First it has to show whether the string goes on sounding.
      if (now - this.stroke < DAMPED) return null;
      if (this.loud.most - this.loud.now > FADED) {
        const time = this.stroke;
        this.stroke = null;
        this.current = -1;
        this.dull = true;
        return { midi: -1, time, legato: false, dead: true };
      }
    }
    if (this.stroke !== null && now - this.stroke > PATIENCE) {
      const time = this.stroke;
      this.stroke = null;
      // A slow bend never rests on a pitch, but it was struck all the same.
      if (this.moving !== null) return { midi: (this.current = this.moving), time, legato: false };
      if (dead) return { midi: -1, time, legato: false, dead: true };
    }
    if (reading.hz === null) {
      // The pick stops a string for a moment: what follows is a new note, even the same one.
      if (++this.silent >= 3) {
        this.current = -1;
        this.dull = false;
        this.candidate = { midi: -1, count: 0, since: 0 };
      }
      return null;
    }
    this.silent = 0;
    if (this.stroke !== null && now - this.stroke < SETTLE) return null;
    const pitch = midiOf(reading.hz, this.reference),
      midi = Math.round(pitch);
    if (this.stroke !== null) this.moving = midi;
    if (Math.abs(pitch - midi) * 100 > CENTS) return null;
    if (this.candidate.midi === midi) this.candidate.count++;
    else this.candidate = { midi, count: 1, since: now };
    if (this.stroke !== null) {
      if (this.candidate.count < 2) return null;
      const time = this.stroke;
      this.stroke = null;
      this.current = midi;
      return { midi, time, legato: false };
    }
    if (this.dull || midi === this.current || this.candidate.count < 3) return null;
    this.current = midi;
    return { midi, time: this.candidate.since - BEHIND, legato: true };
  }
  /** Two strings of one stroke, once they are heard twice in a row. */
  private together(peaks: [number, number][], wanted: Chord[]): HeardNote | null {
    let best: { chord: Chord; bent: number; clear: number } | null = null;
    for (const chord of wanted) {
      const { heard, bent, clear } = hearChord(peaks, chord, this.reference);
      const both = heard.filter(Boolean).length >= 2;
      if (both && clear > (best?.clear ?? 0) * 1.3 && !otherFrets(peaks, chord, bent, this.reference))
        best = { chord, bent, clear };
    }
    if (!best) {
      this.both = { chord: null, count: 0 };
      return null;
    }
    const again = this.both.chord?.[0].midi === best.chord[0].midi;
    this.both = { chord: best.chord, count: again ? this.both.count + 1 : 1 };
    if (this.both.count < 2) return null;
    const time = this.stroke!;
    this.stroke = null;
    this.chord = best.chord;
    this.lost = 0;
    const [{ midi, bend = 0 }] = best.chord;
    this.pitch = midi + bend * best.bent;
    this.current = Math.round(this.pitch);
    return { midi: this.current, time, legato: false, chord: true };
  }
  /** Goes on with two strings: how far they are bent. */
  private follow(reading: TunerReading, now: number): HeardNote | null {
    const chord = this.chord!,
      [{ midi, bend = 0 }] = chord;
    const { heard, bent } = hearChord(reading.peaks ?? [], chord, this.reference);
    if (!heard[0]) {
      this.pitch = null;
      if (++this.lost >= 4) {
        this.chord = null;
        this.current = -1;
        this.candidate = { midi: -1, count: 0, since: 0 };
      }
      return null;
    }
    this.lost = 0;
    this.pitch = midi + bend * bent;
    const near = Math.round(this.pitch);
    if (Math.abs(this.pitch - near) * 100 > CENTS) return null;
    if (this.candidate.midi === near) this.candidate.count++;
    else this.candidate = { midi: near, count: 1, since: now };
    if (near === this.current || this.candidate.count < 3) return null;
    this.current = near;
    return { midi: near, time: this.candidate.since - BEHIND, legato: true, chord: true };
  }
}
