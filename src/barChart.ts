import { chordIndexAt, chordName, type ChordEvent } from './chords';
import type { TimedLine } from './lyrics';

/** A chord within a bar: its name and where it starts, as a share of the bar (0 = downbeat). */
export type BarChord = { name: string; at: number };

/** One bar of the chord chart, in score seconds. */
export type ChartBar = {
  /** Bar number as written in the score (repeats unfolded, so numbers may come back). */
  bar: number;
  start: number;
  end: number;
  /** Chords in the bar; the first one may carry over from the bar before. Empty: no chord yet. */
  chords: BarChord[];
  /** Same single chord as the bar before (shown as a repeat sign). */
  repeat: boolean;
  /** The words that start in this bar. */
  words: string;
};

/** A chord change this close to the next downbeat counts as falling on it (rounding of beats). */
const SNAP = 0.04;

/**
 * Lays chords and sung words out bar by bar. `bars` and `chords` are in score time, `lines` in
 * recording time; `toScore` turns a recording time into score time.
 */
export function chartBars(
  bars: { time: number; bar: number }[],
  scoreDuration: number,
  chords: ChordEvent[],
  lines: TimedLine[],
  toScore: (time: number) => number,
  semitones = 0,
): ChartBar[] {
  const words = lines
    .flatMap((line) => line.words)
    .map((word) => ({ text: word.text, at: toScore(word.start) }))
    .sort((a, b) => a.at - b.at);
  let next = 0;
  const out: ChartBar[] = [];
  bars.forEach((bar, index) => {
    const start = bar.time;
    const end = bars[index + 1]?.time ?? scoreDuration;
    if (!(end > start)) return;
    const length = end - start;
    const inBar: BarChord[] = [];
    const sounding = chordIndexAt(chords, start + SNAP * length);
    if (sounding >= 0) inBar.push({ name: chordName(chords[sounding], semitones), at: 0 });
    for (let i = sounding + 1; i < chords.length && chords[i].time < end - SNAP * length; i++) {
      const name = chordName(chords[i], semitones);
      if (inBar[inBar.length - 1]?.name !== name) inBar.push({ name, at: (chords[i].time - start) / length });
    }
    const sung: string[] = [];
    // Words a little before the downbeat (pickups) belong to the bar they lead into.
    while (next < words.length && words[next].at < end - SNAP * length) sung.push(words[next++].text);
    const before = out[out.length - 1];
    out.push({
      bar: bar.bar,
      start,
      end,
      chords: inBar,
      repeat:
        !!before &&
        inBar.length === 1 &&
        before.chords.length === 1 &&
        before.chords[0].name === inBar[0].name,
      words: sung.join(' '),
    });
  });
  return out;
}

/** Index of the bar that holds score time `time` (−1 before the first bar). */
export function barIndexAt(bars: ChartBar[], time: number): number {
  let lo = 0,
    hi = bars.length - 1,
    found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].start <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}
