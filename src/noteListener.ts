import { midiOf, type TunerReading } from './tuner';

/** A note heard from the guitar; `time` is when it was struck (performance.now()). */
export type HeardNote = {
  midi: number;
  time: number;
  /** Reached without a new stroke: hammer-on, pull-off, slide or bend. */
  legato: boolean;
};

/** After a stroke the detector still hears the note before for this long (ms). */
const SETTLE = 55;
/** Further off a semitone (in cents) the pitch is on its way to somewhere else. */
const CENTS = 40;
/** How far a change of pitch lies behind the moment it is seen (ms). */
const BEHIND = 25;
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

  constructor(private readonly reference = 440) {}

  reset() {
    this.stroke = null;
    this.moving = null;
    this.candidate = { midi: -1, count: 0, since: 0 };
    this.current = -1;
    this.silent = 0;
  }

  feed(reading: TunerReading, now: number): HeardNote | null {
    if (typeof reading.strokeMs === 'number') {
      this.stroke = now - reading.strokeMs;
      this.moving = null;
      this.candidate = { midi: -1, count: 0, since: 0 };
    }
    if (this.stroke !== null && now - this.stroke > PATIENCE) {
      const time = this.stroke;
      this.stroke = null;
      // A slow bend never rests on a pitch, but it was struck all the same.
      if (this.moving !== null) return { midi: (this.current = this.moving), time, legato: false };
    }
    if (reading.hz === null) {
      // The pick stops a string for a moment: what follows is a new note, even the same one.
      if (++this.silent >= 3) {
        this.current = -1;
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
    if (midi === this.current || this.candidate.count < 3) return null;
    this.current = midi;
    return { midi, time: this.candidate.since - BEHIND, legato: true };
  }
}
