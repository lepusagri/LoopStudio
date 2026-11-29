/**
 * Karaoke full screen for the singer: which line to show, the countdown before an entry after a
 * pause and the sung sections for the timeline. Works on the timed lines from `timeLyrics`.
 */
import { visibleUntil, type LyricLine, type MelodyNote, type TimedLine } from './lyrics';

/** A gap in the singing at least this long shows a countdown to the next entry. */
export const COUNTDOWN_GAP = 3;
/** The countdown bar runs over at most the last seconds before the entry. */
const COUNTDOWN_BAR = 8;

export type KaraokeFrame = {
  /** The line being sung (large), or null during a pause. */
  line: TimedLine | null;
  /** The line after it (small), or the next entry during a pause. */
  next: TimedLine | null;
  /** Seconds to the next entry and the remaining share of the bar (1 → 0), during a pause. */
  countdown: { seconds: number; fraction: number } | null;
};

export function karaokeAt(timed: TimedLine[], time: number): KaraokeFrame {
  let index = -1;
  for (let i = 0; i < timed.length && timed[i].start <= time; i++) index = i;
  const current = index >= 0 ? timed[index] : null;
  const next = timed[index + 1] ?? null;
  // A short breath between two lines keeps the current line on screen.
  if (current && (time < visibleUntil(current) || (next && next.start - current.end < COUNTDOWN_GAP)))
    return { line: current, next, countdown: null };
  if (!next) return { line: null, next: null, countdown: null };
  const remaining = next.start - time;
  const span = Math.max(0.01, Math.min(COUNTDOWN_BAR, next.start - (current ? current.end : 0)));
  return {
    line: null,
    next,
    countdown: {
      seconds: Math.max(1, Math.ceil(remaining - 0.001)),
      fraction: Math.max(0, Math.min(1, remaining / span)),
    },
  };
}

export type Section = { start: number; end: number };

/** Sung sections for the timeline: lines joined where the gap is shorter than a countdown pause. */
export function vocalSections(timed: TimedLine[]): Section[] {
  const sections: Section[] = [];
  for (const line of timed) {
    const last = sections[sections.length - 1];
    if (last && line.start - last.end < COUNTDOWN_GAP) last.end = Math.max(last.end, line.end);
    else sections.push({ start: line.start, end: line.end });
  }
  return sections;
}

/** The lines one voice sings; pause lines belong to both voices. */
export function voiceLines(lines: LyricLine[], voice: 1 | 2): LyricLine[] {
  return lines.filter((line) => !line.words.length || (line.voice ?? 1) === voice);
}

/** The notes of one voice that sound during a line, for the melody bars. */
export function lineMelody(melody: MelodyNote[], voice: 1 | 2, line: TimedLine): MelodyNote[] {
  return melody.filter(
    (note) => (note.voice ?? 1) === voice && note.time < line.end && note.time + note.duration > line.start,
  );
}
