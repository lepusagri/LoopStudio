import { exportGp7 } from './gp7Export';
import { updatedGp7 } from './gp7Document';
import type { LoopRhythm } from './music';
import type { ScoreDocument } from './ScoreStudio';

/** Bars for an empty score: the loop's bar count, else its length on the tempo grid, else four. */
export function emptyScoreBars(seconds: number | null, rhythm?: LoopRhythm | null): number {
  const bpm = rhythm?.bpm && rhythm.bpm > 0 ? rhythm.bpm : 120;
  const numerator = rhythm?.beatsPerBar ?? 4,
    denominator = rhythm?.beatUnit ?? 4;
  const barSeconds = (numerator * (4 / denominator) * 60) / bpm;
  const bars = rhythm?.bars ?? (seconds && seconds > 0 ? Math.round(seconds / barSeconds) : 4);
  return Math.min(256, Math.max(1, bars));
}

/** A guitar score with notation and tablature and only rests, ready for editing. */
export async function emptyScoreDocument(options: {
  name: string;
  trackName: string;
  seconds: number | null;
  rhythm?: LoopRhythm | null;
}): Promise<ScoreDocument> {
  const at = await import('@coderline/alphatab');
  const settings = new at.Settings();
  const { rhythm } = options;
  const bpm = rhythm?.bpm && rhythm.bpm > 0 ? Math.round(rhythm.bpm * 10) / 10 : 120;
  const numerator = rhythm?.beatsPerBar ?? 4,
    denominator = rhythm?.beatUnit ?? 4;
  const bars = emptyScoreBars(options.seconds, rhythm);
  const bar = Array.from({ length: numerator }, () => `r.${denominator}`).join(' ');
  const parser = new at.importer.AlphaTexImporter();
  parser.initFromString(
    `\\tuning e4 b3 g3 d3 a2 e2 \\tempo ${bpm} . \\ts ${numerator} ${denominator} ` +
      Array.from({ length: bars }, () => bar).join(' | '),
    settings,
  );
  const score = parser.readScore();
  score.title = options.name;
  const track = score.tracks[0];
  track.name = options.trackName;
  track.playbackInfo.program = 25;
  for (const staff of track.staves) {
    staff.showStandardNotation = true;
    staff.showTablature = true;
  }
  const bytes = exportGp7(score, settings).slice().buffer;
  return updatedGp7(
    {
      id: crypto.randomUUID(),
      name: options.name,
      notes: [],
      tracks: [],
      duration: 0,
      bpm,
      meter: { numerator, denominator },
    },
    bytes,
  );
}
