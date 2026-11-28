/**
 * Song lyrics with sync markers, stored as LRC text (one line per lyric line).
 *
 * `[mm:ss.xx]` before a line marks when it starts; `<mm:ss.xx>` before a word marks when that
 * word starts (the “enhanced LRC” extension). Lines without a time are not synced yet. Times
 * refer to the recording, so lyrics follow loops and slowed-down playback by themselves.
 */
export type LyricWord = { text: string; time: number | null };
export type LyricLine = { time: number | null; words: LyricWord[] };

/** At most this many characters of LRC text are kept with a recording. */
export const MAX_LYRICS_LENGTH = 100_000;

const LINE_TAG = /^\[(\d{1,3}):(\d{1,2}(?:[.,]\d{1,3})?)\]/;
const META_TAG = /^\[([a-z#]+):([^\]]*)\]\s*$/i;
const WORD_TAG = /<(\d{1,3}):(\d{1,2}(?:[.,]\d{1,3})?)>/g;

function seconds(minutes: string, rest: string) {
  return Number(minutes) * 60 + Number(rest.replace(',', '.'));
}

export function formatLrcTime(time: number): string {
  const centis = Math.max(0, Math.round(time * 100));
  const minutes = Math.floor(centis / 6000);
  const rest = (centis % 6000) / 100;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

function parseWords(text: string, lineTime: number | null, offset: number): LyricWord[] {
  const words: LyricWord[] = [];
  let pending: number | null = lineTime;
  let last = 0;
  const push = (chunk: string) => {
    for (const piece of chunk.split(/\s+/).filter(Boolean)) {
      words.push({ text: piece, time: pending });
      pending = null;
    }
  };
  for (const match of text.matchAll(WORD_TAG)) {
    push(text.slice(last, match.index));
    pending = seconds(match[1], match[2]) + offset;
    last = match.index! + match[0].length;
  }
  push(text.slice(last));
  // Only the line time was known: keep it on the line, not as a word time.
  if (lineTime !== null && words.length && !text.includes('<')) words[0].time = null;
  return words;
}

/** Reads LRC or plain text. Plain lines become unsynced lines; empty plain lines are skipped. */
export function parseLyrics(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  let offset = 0;
  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    let rest = raw.trim();
    const meta = rest.match(META_TAG);
    if (meta && !LINE_TAG.test(rest)) {
      if (meta[1].toLowerCase() === 'offset' && Number.isFinite(Number(meta[2])))
        offset = -Number(meta[2]) / 1000;
      continue;
    }
    const times: number[] = [];
    for (let tag = rest.match(LINE_TAG); tag; tag = rest.match(LINE_TAG)) {
      times.push(Math.max(0, seconds(tag[1], tag[2]) + offset));
      rest = rest.slice(tag[0].length).trimStart();
    }
    if (!times.length) {
      if (rest) lines.push({ time: null, words: parseWords(rest, null, offset) });
      continue;
    }
    for (const time of times) lines.push({ time, words: parseWords(rest, time, offset) });
  }
  // A line repeated with several time tags is listed once per time, in order.
  const timed = lines.every((line) => line.time !== null);
  return timed ? lines.sort((x, y) => x.time! - y.time!) : lines;
}

export function lineText(line: LyricLine): string {
  return line.words.map((w) => w.text).join(' ');
}

export function serializeLyrics(lines: LyricLine[]): string {
  return lines
    .map((line) => {
      const marked = line.words.some((w) => w.time !== null);
      const words = line.words
        .map((w) => (marked && w.time !== null ? `<${formatLrcTime(w.time)}>${w.text}` : w.text))
        .join(' ');
      return line.time === null ? words : `[${formatLrcTime(line.time)}]${words}`;
    })
    .join('\n');
}

export type LyricsSummary = { lines: number; synced: number; words: number; wordsSynced: number };
export function summarizeLyrics(lines: LyricLine[]): LyricsSummary {
  const sung = lines.filter((l) => l.words.length);
  return {
    lines: sung.length,
    synced: sung.filter((l) => l.time !== null).length,
    words: sung.reduce((n, l) => n + l.words.length, 0),
    wordsSynced: sung.reduce((n, l) => n + l.words.filter((w) => w.time !== null).length, 0),
  };
}

/** Seconds per character used to estimate word times inside a line synced only at its start. */
const SECONDS_PER_CHAR = 0.15;
/** A line without word markers stays visible this long after it has been sung. */
const LINGER = 3;
/** The next line is shown in advance when it starts within this time. */
const PREVIEW = 5;

export type TimedWord = { text: string; start: number; end: number };
export type TimedLine = { start: number; end: number; words: TimedWord[]; text: string };

/**
 * Lines with a start time, each word with an estimated or marked start and end.
 * Without word markers, words share the line by their length, at a natural singing pace.
 */
export function timeLyrics(lines: LyricLine[], duration = Infinity): TimedLine[] {
  const synced = lines.filter((l) => l.time !== null && l.words.length);
  return synced.map((line, index) => {
    const start = line.time!;
    const next = index + 1 < synced.length ? synced[index + 1].time! : Math.min(duration, start + 30);
    const marks = line.words.map((w, i) => (i === 0 ? (w.time ?? start) : w.time));
    const chars = line.words.map((w) => w.text.length + 1);
    // Fill gaps between marked words in proportion to word length.
    const starts: number[] = [];
    let i = 0;
    while (i < marks.length) {
      let k = i + 1;
      while (k < marks.length && marks[k] === null) k++;
      const from = marks[i]!;
      const span = chars.slice(i, k).reduce((s, c) => s + c, 0);
      const natural = span * SECONDS_PER_CHAR;
      const to = k < marks.length ? marks[k]! : Math.min(next, from + Math.max(1.5, natural));
      let at = from;
      for (let j = i; j < k; j++) {
        starts[j] = at;
        at += ((to - from) * chars[j]) / span;
      }
      i = k;
    }
    const lastEnd =
      marks.length > 1 && marks[marks.length - 1] !== null
        ? Math.min(
            next,
            starts[starts.length - 1] + Math.max(0.4, chars[chars.length - 1] * SECONDS_PER_CHAR),
          )
        : Math.min(next, starts[0] + Math.max(1.5, chars.reduce((s, c) => s + c, 0) * SECONDS_PER_CHAR));
    const words = line.words.map((w, j) => ({
      text: w.text,
      start: starts[j],
      end: j + 1 < starts.length ? starts[j + 1] : Math.max(starts[j], lastEnd),
    }));
    return { start, end: words[words.length - 1].end, words, text: lineText(line) };
  });
}

export type LyricsView = {
  /** The line to show, or null between songs parts. */
  line: TimedLine | null;
  /** True while the line has not started yet (shown in advance). */
  upcoming: boolean;
  /** The line after it, for a small preview. */
  following: TimedLine | null;
};

export function lyricsAt(timed: TimedLine[], time: number): LyricsView {
  let index = -1;
  for (let i = 0; i < timed.length && timed[i].start <= time; i++) index = i;
  const current = index >= 0 ? timed[index] : null;
  const after = timed[index + 1] ?? null;
  if (current && time < current.end + LINGER) return { line: current, upcoming: false, following: after };
  if (after && after.start - time <= PREVIEW)
    return { line: after, upcoming: true, following: timed[index + 2] ?? null };
  return {
    line: null,
    upcoming: false,
    following: after && after.start - time <= PREVIEW * 2 ? after : null,
  };
}

/** How far each word is sung, from 0 to 1. */
export function wordProgress(line: TimedLine, time: number): number[] {
  return line.words.map((w) =>
    time >= w.end ? 1 : time <= w.start ? 0 : (time - w.start) / Math.max(0.01, w.end - w.start),
  );
}

/** Where the sync position is: a line, and a word within it in word mode. */
export type SyncCursor = { line: number; word: number };

/** First position still without a marker, or the line playing at `time` when all are synced. */
export function syncStart(lines: LyricLine[], mode: 'line' | 'word', time: number): SyncCursor | null {
  const sung = (i: number) => lines[i].words.length > 0;
  for (let i = 0; i < lines.length; i++) {
    if (!sung(i)) continue;
    const words = lines[i].words;
    if (lines[i].time === null || (mode === 'word' && words[0].time === null)) return { line: i, word: 0 };
    if (mode === 'word') {
      const word = words.findIndex((w) => w.time === null);
      if (word > 0) return { line: i, word };
    }
  }
  let playing = -1;
  for (let i = 0; i < lines.length; i++) if (sung(i) && lines[i].time! <= time) playing = i;
  const first = lines.findIndex((l) => l.words.length > 0);
  if (first < 0) return null;
  return { line: playing >= 0 ? playing : first, word: 0 };
}

/**
 * Sets a marker at `time` for the cursor position and returns the new lines and the next position
 * (null after the last one). Later markers that would come before this one are removed.
 */
export function markSync(
  lines: LyricLine[],
  cursor: SyncCursor,
  mode: 'line' | 'word',
  time: number,
): { lines: LyricLine[]; next: SyncCursor | null } {
  const result = lines.map((l) => ({ time: l.time, words: l.words.map((w) => ({ ...w })) }));
  const line = result[cursor.line];
  if (cursor.word === 0) {
    line.time = time;
    line.words[0].time = mode === 'word' ? time : null;
    if (mode === 'line') line.words.forEach((w) => (w.time = null));
  } else line.words[cursor.word].time = time;
  // Drop later markers that are now out of order.
  for (let k = cursor.word + 1; k < line.words.length; k++)
    if (line.words[k].time !== null && line.words[k].time! <= time) line.words[k].time = null;
  for (let i = cursor.line + 1; i < result.length; i++) {
    const later = result[i];
    if (later.time !== null && later.time <= time) {
      later.time = null;
      later.words.forEach((w) => (w.time = null));
    }
    later.words.forEach((w, k) => {
      if (k > 0 && w.time !== null && w.time <= time) w.time = null;
    });
  }
  let next: SyncCursor | null = null;
  if (mode === 'word' && cursor.word + 1 < line.words.length)
    next = { line: cursor.line, word: cursor.word + 1 };
  else {
    const following = result.findIndex((l, i) => i > cursor.line && l.words.length > 0);
    if (following >= 0) next = { line: following, word: 0 };
  }
  return { lines: result, next };
}

/** The position before `cursor`, to correct the last marker. */
export function previousCursor(
  lines: LyricLine[],
  cursor: SyncCursor | null,
  mode: 'line' | 'word',
): SyncCursor | null {
  const lastSung = (before: number) => {
    for (let i = before - 1; i >= 0; i--) if (lines[i].words.length) return i;
    return -1;
  };
  if (!cursor) {
    const last = lastSung(lines.length);
    if (last < 0) return null;
    return { line: last, word: mode === 'word' ? lines[last].words.length - 1 : 0 };
  }
  if (mode === 'word' && cursor.word > 0) return { line: cursor.line, word: cursor.word - 1 };
  const line = lastSung(cursor.line);
  if (line < 0) return null;
  return { line, word: mode === 'word' ? lines[line].words.length - 1 : 0 };
}

/** Removes all markers and keeps the text. */
export function clearSync(lines: LyricLine[]): LyricLine[] {
  return lines.map((l) => ({ time: null, words: l.words.map((w) => ({ text: w.text, time: null })) }));
}
