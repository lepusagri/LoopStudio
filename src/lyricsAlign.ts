/**
 * Automatic lyrics sync: prepares the lyrics and the audio for the alignment model in the native
 * part (`lyrics_align`) and turns the word times it finds into LRC sync markers.
 */
import { invoke } from '@tauri-apps/api/core';
import { type LyricLine } from './lyrics';

export type WordTime = { start: number; end: number; score: number };
export type AlignSource = {
  /** URL the web view can fetch (asset URL of a file or a blob URL). */
  url: string;
  /** True for the separated vocals; the whole recording works, but less reliably. */
  vocals: boolean;
  /** Song time = audio time + offset (separated tracks start at the analysed passage). */
  offset: number;
};
export type AlignOutcome = { lines: LyricLine[]; placed: number; uncertain: number[] };

/** Mean model confidence below which a line is reported as uncertain. */
export const UNCERTAIN_SCORE = 0.35;
const RATE = 16_000;

const SPECIAL: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ð: 'd',
  þ: 'th',
  ł: 'l',
  đ: 'd',
};

/**
 * A word as the model spells it: lower-case a–z and apostrophe. Accents are dropped (ä → a,
 * é → e); characters without a Latin spelling (numbers, punctuation) disappear.
 */
export function normalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/[ßæœøðþłđ]/g, (c) => SPECIAL[c] ?? c)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’‘`´]/g, "'")
    .replace(/[^a-z']/g, '')
    .replace(/^'+|'+$/g, '');
}

/** The words of all lines in order, normalised for the model. */
export function alignWords(lines: LyricLine[]): string[] {
  return lines.flatMap((line) => line.words.map((w) => normalizeWord(w.text)));
}

/** Request body: u32 length of the word list as JSON, the JSON, then 16 kHz mono float samples. */
export function alignBody(words: string[], samples: Float32Array): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(words));
  const body = new ArrayBuffer(4 + json.length + samples.length * 4);
  const view = new DataView(body);
  view.setUint32(0, json.length, true);
  new Uint8Array(body, 4, json.length).set(json);
  for (let i = 0; i < samples.length; i++) view.setFloat32(4 + json.length + i * 4, samples[i], true);
  return body;
}

/**
 * Writes the found times into the lyrics. `mode` 'line' sets only line markers, 'word' also a
 * marker per word. Words the model could not place keep no time; a line takes the time of its
 * first placed word. Lines with a low mean confidence are listed as uncertain (indices).
 */
export function applyWordTimes(
  lines: LyricLine[],
  times: (WordTime | null)[],
  mode: 'line' | 'word',
  offset = 0,
): AlignOutcome {
  let index = 0,
    placed = 0;
  const uncertain: number[] = [];
  const result = lines.map((line, lineIndex) => {
    const found = line.words.map(() => times[index++] ?? null);
    const first = found.find((time) => time !== null);
    if (!line.words.length || !first) return { ...line, words: line.words.map((w) => ({ ...w })) };
    placed++;
    const scores = found.filter((time): time is WordTime => time !== null).map((time) => time.score);
    if (scores.reduce((a, b) => a + b, 0) / scores.length < UNCERTAIN_SCORE) uncertain.push(lineIndex);
    const round = (time: number) => Math.max(0, Math.round((time + offset) * 100) / 100);
    return {
      time: round(first.start),
      words: line.words.map((word, i) => ({
        text: word.text,
        time: mode === 'word' && found[i] ? round(found[i]!.start) : null,
      })),
    };
  });
  return { lines: result, placed, uncertain };
}

/** Decodes audio to 16 kHz mono; the web view resamples while decoding. */
export async function decodeMono16k(url: string): Promise<Float32Array> {
  const data = await (await fetch(url)).arrayBuffer();
  const context = new OfflineAudioContext(1, 1, RATE);
  const buffer = await context.decodeAudioData(data);
  const mono = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) mono[i] += samples[i] / buffer.numberOfChannels;
  }
  return mono;
}

export async function modelStatus(): Promise<{ installed: boolean; size: number }> {
  return invoke('lyrics_model_status');
}
export async function downloadModel(): Promise<void> {
  return invoke('lyrics_model_download');
}
export async function alignAudio(words: string[], samples: Float32Array): Promise<(WordTime | null)[]> {
  return invoke('lyrics_align', alignBody(words, samples));
}
