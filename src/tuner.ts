import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

/**
 * The tuner: the native engine listens to one input before its effect chain and reports the pitch
 * about 30 times a second (`native_tuner`, event `native-tuner`; `src-tauri/src/native_audio/
 * tuner.rs`). Here: tunings, notes and cents for the tuner page.
 */
export type TunerReading = {
  hz: number | null;
  clarity: number;
  levelDb: number;
  /** Set once after a stroke: how long ago it was, in milliseconds. */
  strokeMs?: number | null;
  /** The level strokes are found by, every 3 ms since the last reading (dBFS, newest last). */
  levels?: number[];
  /** The partials heard, the loudest first: frequency and share of the loudest. */
  peaks?: [number, number][];
  /** What a stroke added to the strings still sounding: how long ago (ms), its note, and how much of the sound before went on. */
  fresh?: [number, number, number];
  /** What sounds after a stroke: how long ago it was (ms), and the share of each note from C to B. */
  mixture?: [number, number[]];
};

export type TuningId = 'standard' | 'dropD' | 'eFlat' | 'dStandard' | 'sevenString' | 'bass' | 'bass5';
/** Strings from the lowest, as MIDI notes; `flats` names the notes with ♭. */
export type Tuning = { id: TuningId; label: string; strings: number[]; flats?: boolean };

/** Labels are English source texts for t(). */
export const TUNINGS: Tuning[] = [
  { id: 'standard', label: 'Standard (E A D G B E)', strings: [40, 45, 50, 55, 59, 64] },
  { id: 'dropD', label: 'Drop D (D A D G B E)', strings: [38, 45, 50, 55, 59, 64] },
  { id: 'eFlat', label: 'E♭ standard (half step down)', strings: [39, 44, 49, 54, 58, 63], flats: true },
  { id: 'dStandard', label: 'D standard (whole step down)', strings: [38, 43, 48, 53, 57, 62] },
  { id: 'sevenString', label: '7-string (B E A D G B E)', strings: [35, 40, 45, 50, 55, 59, 64] },
  { id: 'bass', label: 'Bass (E A D G)', strings: [28, 33, 38, 43] },
  { id: 'bass5', label: '5-string bass (B E A D G)', strings: [23, 28, 33, 38, 43] },
];

export function tuningById(id: string | null | undefined): Tuning {
  return TUNINGS.find((tuning) => tuning.id === id) ?? TUNINGS[0];
}

const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

/** The name of MIDI note `midi` without octave. */
export function pitchClass(midi: number, flats = false): string {
  return (flats ? FLATS : SHARPS)[((Math.round(midi) % 12) + 12) % 12];
}
/** Scientific octave number (middle C = C4). */
export function octaveOf(midi: number): number {
  return Math.floor(Math.round(midi) / 12) - 1;
}
/** The frequency of `midi` with A4 at `reference` Hz. */
export function frequencyOf(midi: number, reference = 440): number {
  return reference * 2 ** ((midi - 69) / 12);
}
/** The (fractional) MIDI note of `hz`. */
export function midiOf(hz: number, reference = 440): number {
  return 69 + 12 * Math.log2(hz / reference);
}

/** Cents within which a string counts as in tune. */
export const IN_TUNE_CENTS = 2;
/** Cents within which the needle shows "close". */
export const CLOSE_CENTS = 10;

export type TunerTarget = {
  /** The note aimed at (MIDI). */
  midi: number;
  /** Its string in the tuning (0 = lowest), or null when tuning chromatically. */
  string: number | null;
  /** How far the played pitch is from it. */
  cents: number;
};

/**
 * What a pitch is being tuned to. With a string chosen, that string's note; otherwise the
 * tuning's string closest to the played pitch, as long as it is within one and a half semitones
 * (so that a string a semitone off is still taken for the one it belongs to); else the nearest note.
 */
export function targetFor(
  hz: number,
  tuning: Tuning,
  reference = 440,
  string: number | null = null,
): TunerTarget {
  const played = midiOf(hz, reference);
  if (string !== null && tuning.strings[string] !== undefined) {
    const midi = tuning.strings[string];
    return { midi, string, cents: (played - midi) * 100 };
  }
  let best = -1;
  for (let i = 0; i < tuning.strings.length; i++) {
    if (best < 0 || Math.abs(played - tuning.strings[i]) < Math.abs(played - tuning.strings[best])) best = i;
  }
  if (best >= 0 && Math.abs(played - tuning.strings[best]) <= 1.5) {
    const midi = tuning.strings[best];
    return { midi, string: best, cents: (played - midi) * 100 };
  }
  const midi = Math.round(played);
  return { midi, string: null, cents: (played - midi) * 100 };
}

export type TunerPrefs = { tuning: TuningId; reference: number; mute: boolean; input: number | null };
const PREFS_KEY = 'loopstudio.tuner';
export const REFERENCE_MIN = 430;
export const REFERENCE_MAX = 450;

export function normalizeTunerPrefs(value: unknown): TunerPrefs {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof TunerPrefs, unknown>>;
  const reference =
    typeof v.reference === 'number' && Number.isFinite(v.reference)
      ? Math.min(REFERENCE_MAX, Math.max(REFERENCE_MIN, Math.round(v.reference)))
      : 440;
  const input =
    typeof v.input === 'number' && Number.isInteger(v.input) && v.input >= 0 && v.input < 64 ? v.input : null;
  return {
    tuning: tuningById(typeof v.tuning === 'string' ? v.tuning : null).id,
    reference,
    mute: v.mute !== false,
    input,
  };
}
export function loadTunerPrefs(): TunerPrefs {
  try {
    return normalizeTunerPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null'));
  } catch {
    return normalizeTunerPrefs(null);
  }
}
export function saveTunerPrefs(prefs: TunerPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Without storage the choice lasts for this session.
  }
}

/**
 * Starts the tuner on `input` (0 = input 1) or stops it (null). Needs an open native engine.
 * `notes` listens for played notes instead: twice as quick, a little less exact.
 */
export function setNativeTuner(input: number | null, mute: boolean, notes = false): Promise<void> {
  return invoke('native_tuner', { input, mute, notes });
}
export function onTunerReading(handler: (reading: TunerReading) => void): Promise<UnlistenFn> {
  return listen<TunerReading>('native-tuner', (event) => handler(event.payload));
}
