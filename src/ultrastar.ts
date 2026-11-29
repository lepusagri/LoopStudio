/**
 * Import of UltraStar song files (.txt, as used by UltraStar Deluxe, Vocaluxe, Performous and
 * UltraStar Play). Each note line holds a syllable with start beat, length and pitch; `-` ends a
 * lyric line; `P1`/`P2` split duets. The result is LRC with word markers, line ends, voices and
 * the melody (see lyrics.ts). Format: https://usdx.eu/format
 */
import type { LyricLine, MelodyNote } from './lyrics';

export type UltraStarSong = {
  title: string;
  artist: string;
  lines: LyricLine[];
  melody: MelodyNote[];
  /** 2 when the file is a duet. */
  voices: 1 | 2;
};

const NOTE = /^([:*FRG])\s*(-?\d+)\s+(\d+)\s+(-?\d+)(?: (.*))?$/;
const BREAK = /^-\s*(-?\d+)(?:\s+(-?\d+))?/;
/** Pitch 0 in UltraStar files is middle C (C4). */
const PITCH_BASE = 60;

/** Whether a text is an UltraStar song file rather than lyrics. */
export function looksLikeUltraStar(text: string): boolean {
  return /^#BPM:/im.test(text) && /^[:*FRG]\s*-?\d+\s+\d+\s+-?\d+/m.test(text);
}

/** UltraStar files are often saved in a Windows code page; UTF-8 is tried first. */
export function decodeSongFile(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

type Syllable = { start: number; end: number; text: string };

export function parseUltraStar(text: string): UltraStarSong {
  const header = (name: string) => text.match(new RegExp(`^#${name}:[ \\t]*(.*?)\\s*$`, 'im'))?.[1] ?? '';
  const number = (value: string) => Number(value.replace(',', '.'));
  const bpm = number(header('BPM'));
  if (!(bpm > 0)) throw new Error('BPM');
  const gap = number(header('GAP') || '0') / 1000;
  const relative = /^yes$/i.test(header('RELATIVE'));
  const seconds = (beat: number) => gap + (beat * 60) / (bpm * 4);

  const lines: LyricLine[] = [];
  const melody: MelodyNote[] = [];
  let voice: 1 | 2 = 1,
    duet = false,
    base = 0;
  let syllables: Syllable[] = [];

  const finishLine = () => {
    if (!syllables.length) return;
    const words: { text: string; time: number }[] = [];
    let open = false;
    for (const syllable of syllables) {
      const continued = /^~/.test(syllable.text);
      const raw = syllable.text.replace(/^~/, '');
      // A leading space starts a new word; “~” continues the sound of the previous syllable.
      const startsWord = !words.length || (!continued && (/^\s/.test(raw) || !open));
      const piece = raw.trim();
      if (startsWord && piece) words.push({ text: piece, time: syllable.start });
      else if (piece && words.length) {
        const last = words[words.length - 1];
        last.text = last.text.replace(/-$/, '') + piece;
      }
      // A trailing space (or a syllable that is only a space) ends the word.
      open = piece ? !/\s$/.test(raw) : open && !/\s/.test(raw);
    }
    if (words.length) {
      const line: LyricLine = {
        time: words[0].time,
        words: words.map((w) => ({ text: w.text, time: w.time })),
        end: syllables[syllables.length - 1].end,
      };
      if (voice === 2) line.voice = 2;
      lines.push(line);
    }
    syllables = [];
  };

  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    // Trailing spaces stay on note rows: many files mark the end of a word with them.
    const row = raw.replace(/\s+$/, '');
    if (!row || row.startsWith('#')) continue;
    const player = row.match(/^P\s*([123])\s*$/i);
    if (player) {
      finishLine();
      duet = true;
      voice = player[1] === '2' ? 2 : 1;
      base = 0;
      continue;
    }
    if (/^E\s*$/i.test(row)) {
      finishLine();
      continue;
    }
    const lineBreak = row.match(BREAK);
    if (lineBreak) {
      finishLine();
      if (relative) base += Number(lineBreak[2] ?? lineBreak[1]);
      continue;
    }
    const note = raw.match(NOTE);
    if (!note) continue;
    const start = seconds(base + Number(note[2]));
    const end = seconds(base + Number(note[2]) + Number(note[3]));
    syllables.push({ start, end, text: note[5] ?? '' });
    // Freestyle and rap notes have no pitch to sing.
    if (note[1] === ':' || note[1] === '*') {
      const sung: MelodyNote = { time: start, duration: end - start, pitch: PITCH_BASE + Number(note[4]) };
      if (voice === 2) sung.voice = 2;
      if (sung.pitch >= 0 && sung.pitch <= 127) melody.push(sung);
    }
  }
  finishLine();
  lines.sort((x, y) => x.time! - y.time!);
  melody.sort((x, y) => x.time - y.time);
  return {
    title: header('TITLE'),
    artist: header('ARTIST'),
    lines,
    melody,
    voices: duet && lines.some((l) => l.voice === 2) ? 2 : 1,
  };
}
