import { language, t } from './i18n';
import { Midi } from '@tonejs/midi';

export type FretPosition = {
  string: number;
  fret: number;
  tuning: number[];
  capo: number;
  voice: number;
  source: 'guitar-pro' | 'model' | 'manual';
};
/** How a written note is played; read from Guitar Pro on request, see guitarPro.ts. */
export type NoteTechnique =
  | { kind: 'mute' | 'palm' | 'hammer' | 'pull' | 'vibrato' }
  /**
   * `at`: part of the note's length (0–1) by which the slide has reached the fret `to`; `on`: where it
   * slides on to from there without a new stroke, each with its fret and part.
   */
  | { kind: 'slide'; to: number; at: number; on?: [fret: number, at: number][] }
  /** Bend curve: part of the note's length (0–1) and semitones above the fretted pitch. */
  | { kind: 'bend'; curve: [number, number][] };
export type Note = {
  midi: number;
  time: number;
  duration: number;
  velocity: number;
  track: number;
  position?: FretPosition;
  /** Only set for the note lane; not part of saved scores. */
  technique?: NoteTechnique;
  /** A harmonic: so many semitones it sounds above the fretted note. Set along with `technique`. */
  harmonic?: number;
};
export type NoteTrack = {
  id: number;
  name: string;
  count: number;
  /** General MIDI program of an imported track (0–127), if known. */
  program?: number;
  /** Drum track (percussion staff) of an imported file. */
  percussion?: boolean;
};
export type LoopRhythm = {
  bpm: number | null;
  beatsPerBar: number;
  beatUnit: number;
  bars: number | null;
  firstBeat?: number;
  confidence?: number;
};
export type Loop = {
  id: string;
  name: string;
  start: number;
  end: number;
  /**
   * Only in older projects: notes the loop once kept on its own. Kept so the file stays referenced;
   * nothing reads it except the one-time takeover in songMaterial.ts.
   */
  materialId?: string;
  rhythm?: LoopRhythm;
  /** Tempo, pitch, speed trainer and count-in last used with this loop. */
  practice?: import('./loopPractice').LoopPractice;
  /** Effect presets for this loop by role; see sound.ts. */
  sound?: import('./sound').LoopSound;
};
export type Session = {
  key: string;
  loops: Loop[];
  speed: number;
  offset: number;
  /** Tempo of the recording at original speed; see tempo.ts. */
  tempo?: import('./tempo').SongTempo;
  /** Lyrics with sync markers as LRC text; see lyrics.ts. */
  lyrics?: string;
  /** Fine tuning of the recording in cents (−50…50), e.g. for a song not tuned to A = 440 Hz. */
  cents?: number;
  /** Capo fret for the chord shapes (0 = none). */
  capo?: number;
  /** Whose tuning the solo games sound in; missing: the song's. */
  earVoice?: 'guitar';
  /** The project's default effect presets, for loops without their own. */
  sound?: import('./sound').LoopSound;
  /** MIDI tracks sent to external devices with the song; see midiSong.ts. */
  midi?: import('./midiSong').MidiSong;
};
export const tuning = [64, 59, 55, 50, 45, 40];
// German note names call B “H” (and B♭ “B”, written here as A♯).
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export function noteName(midi: number, octave = false) {
  const pitch = ((midi % 12) + 12) % 12;
  const name = pitch === 11 && language() === 'de' ? 'H' : names[pitch];
  return name + (octave ? Math.floor(midi / 12) - 1 : '');
}
export function formatTime(seconds: number) {
  const value = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  return `${Math.floor(value / 60)}:${Math.floor(value % 60)
    .toString()
    .padStart(2, '0')}.${Math.floor((value % 1) * 10)}`;
}
export function isActive(note: Note, time: number) {
  return note.time <= time && time < note.time + note.duration;
}
export function validLoop(a: number | null, b: number | null, duration: number): boolean {
  return (
    a !== null &&
    b !== null &&
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    a >= 0 &&
    b - a >= 0.1 - 1e-6 &&
    b <= duration + 0.01
  );
}
export function loopTarget(time: number, a: number, b: number, enabled: boolean) {
  return enabled && (time >= b || time < a - 0.05) ? a : null;
}
export function parseMidi(buffer: ArrayBuffer): {
  notes: Note[];
  tracks: NoteTrack[];
  duration: number;
  bpm: number;
} {
  const midi = new Midi(buffer);
  const notes: Note[] = [];
  const tracks: NoteTrack[] = [];
  midi.tracks.forEach((track, id) => {
    if (!track.notes.length || track.instrument.percussion) return;
    tracks.push({
      id,
      name: track.name || track.instrument.name || t('Track {n}', { n: id + 1 }),
      count: track.notes.length,
    });
    track.notes.forEach((note) =>
      notes.push({
        midi: note.midi,
        time: note.time,
        duration: note.duration,
        velocity: note.velocity,
        track: id,
      }),
    );
  });
  notes.sort((a, b) => a.time - b.time);
  if (!notes.length) throw new Error(t('This MIDI file contains no playable tracks.'));
  if (notes.length > 200000) throw new Error(t('The MIDI file is too large (at most 200,000 notes).'));
  return { notes, tracks, duration: midi.duration, bpm: Math.round(midi.header.tempos[0]?.bpm || 120) };
}

export function demoNotes(): Note[] {
  const notes: Note[] = [];
  const chords = [
    [48, 52, 55, 60],
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [43, 50, 55, 59],
  ];
  for (let bar = 0; bar < 8; bar++) {
    const chord = chords[bar % 4];
    for (let step = 0; step < 8; step++)
      notes.push({
        midi: chord[[0, 1, 2, 3, 2, 1, 2, 3][step]],
        time: bar * 2.4 + step * 0.3,
        duration: 0.48,
        velocity: step % 2 ? 0.55 : 0.8,
        track: 0,
      });
  }
  return notes;
}

// A small original demonstration, generated locally; no samples or network needed.
export function synthWav(notes: Note[], duration: number): { blob: Blob; samples: Float32Array } {
  const rate = 22050;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 300)
    throw new Error(
      t('MIDI-only playback supports up to 5 minutes. For longer pieces open an audio file first.'),
    );
  const renderWork = notes.reduce((sum, note) => sum + Math.min(note.duration, 8) + 0.15, 0);
  if (notes.length > 20000 || renderWork > 4500)
    throw new Error(
      t(
        'This MIDI file is too complex for the simple solo synthesis. Open the matching audio recording first and then load the MIDI file.',
      ),
    );
  const samples = new Float32Array(Math.ceil((duration + 0.5) * rate));
  for (const note of notes) {
    const start = Math.floor(note.time * rate);
    const length = Math.floor((Math.min(note.duration, 8) + 0.15) * rate);
    const frequency = 440 * 2 ** ((note.midi - 69) / 12);
    for (let j = 0; j < length && start + j < samples.length; j++) {
      const t = j / rate;
      const release = Math.max(0, Math.min(1, (note.duration + 0.15 - t) / 0.15));
      const envelope = Math.min(1, t / 0.008) * Math.exp(-t * 3) * release;
      samples[start + j] +=
        (Math.sin(2 * Math.PI * frequency * t) + 0.25 * Math.sin(4 * Math.PI * frequency * t)) *
        envelope *
        note.velocity *
        0.3;
    }
  }
  let peak = 1;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const ascii = (offset: number, value: string) =>
    [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, buffer.byteLength - 8, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) =>
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample / peak)) * 32767, true),
  );
  return { blob: new Blob([buffer], { type: 'audio/wav' }), samples };
}

/** Peaks at about 5 ms resolution (at least 600, at most 120 000) so the waveform stays detailed when zoomed in. */
export function peaksFrom(
  samples: Float32Array,
  count = Math.min(120000, Math.max(600, Math.round(samples.length / 220))),
): number[] {
  const peaks = Array<number>(count).fill(0);
  const stride = samples.length / count;
  for (let i = 0; i < count; i++) {
    let peak = 0;
    for (
      let j = Math.floor(i * stride);
      j < Math.min(samples.length, (i + 1) * stride);
      j += Math.max(1, Math.floor(stride / 80))
    )
      peak = Math.max(peak, Math.abs(samples[j]));
    peaks[i] = peak;
  }
  // No spread: Math.max(...) fails for very long argument lists.
  const max = peaks.reduce((highest, value) => Math.max(highest, value), 0.01);
  return peaks.map((value) => value / max);
}

/** All the frets a slide leads to, in order, with the part of the note's length by which it is there. */
export const slideStops = ({
  to,
  at,
  on = [],
}: Extract<NoteTechnique, { kind: 'slide' }>): [number, number][] => [[to, at], ...on];
