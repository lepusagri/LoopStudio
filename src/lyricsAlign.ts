/**
 * Automatic lyrics sync: prepares the lyrics and the audio for the alignment model in the native
 * part (`lyrics_align`) and turns the word times it finds into LRC sync markers.
 */
import { invoke } from '@tauri-apps/api/core';
import { invokeBinary } from './stageMedia';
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

/** A gap in the singing at least this long gets a pause line in line mode. */
export const PAUSE_GAP = 3;

/**
 * Writes the found times into the lyrics. `mode` 'line' sets only line markers, 'word' also a
 * marker per word. Words the model could not place keep no time; a line takes the time of its
 * first placed word. Where the singing stops is written too: in word mode as a marker after the
 * last word, in line mode as a pause line when the next line follows only after `PAUSE_GAP`.
 * Earlier pause lines are replaced. Lines with a low mean confidence are listed as uncertain
 * (indices into the returned lines).
 */
export function applyWordTimes(
  lines: LyricLine[],
  times: (WordTime | null)[],
  mode: 'line' | 'word',
  offset = 0,
): AlignOutcome {
  let index = 0,
    placed = 0;
  const round = (time: number) => Math.max(0, Math.round((time + offset) * 100) / 100);
  const marked = lines
    .filter((line) => line.words.length || line.time === null)
    .map((line) => {
      const found = line.words.map(() => times[index++] ?? null);
      const sure = found.filter((time): time is WordTime => time !== null);
      if (!sure.length)
        return {
          line: { ...line, words: line.words.map((w) => ({ ...w })) } as LyricLine,
          end: null,
          unsure: false,
        };
      placed++;
      const score = sure.reduce((a, b) => a + b.score, 0) / sure.length;
      const end = round(sure[sure.length - 1].end);
      const next: LyricLine = {
        time: round(sure[0].start),
        words: line.words.map((word, i) => ({
          text: word.text,
          time: mode === 'word' && found[i] ? round(found[i]!.start) : null,
        })),
      };
      if (mode === 'word') next.end = end;
      if (line.voice === 2) next.voice = 2;
      return { line: next, end, unsure: score < UNCERTAIN_SCORE };
    });
  const result: LyricLine[] = [];
  const uncertain: number[] = [];
  marked.forEach((entry, i) => {
    if (entry.unsure) uncertain.push(result.length);
    result.push(entry.line);
    if (mode !== 'line' || entry.end === null) return;
    const following = marked.slice(i + 1).find((other) => other.end !== null);
    if (!following || following.line.time! - entry.end >= PAUSE_GAP)
      result.push({ time: entry.end, words: [] });
  });
  return { lines: result, placed, uncertain };
}

/** Decodes audio to 16 kHz mono; the web view resamples while decoding. */
export function decodeMono16k(url: string): Promise<Float32Array> {
  return decodeMono(url, RATE);
}

/** Decodes audio to mono at `rate`; the web view resamples while decoding. */
export async function decodeMono(url: string, rate: number): Promise<Float32Array> {
  const data = await (await fetch(url)).arrayBuffer();
  const context = new OfflineAudioContext(1, 1, rate);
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
  return invokeBinary('lyrics_align', alignBody(words, samples));
}
