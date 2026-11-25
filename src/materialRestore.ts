import type { AnalysisResult } from './analysis';
import { scoreTrackForStem } from './analysisTrack';
import { ensureGp7 } from './gp7Document';
import { restoreScore, type LoopMaterial } from './loopMaterials';
import { formatTime, type LoopRhythm } from './music';
import type { ScoreDocument } from './ScoreStudio';

/** Editable GP7 score for an analysis result, on the loop's rhythm grid (120 BPM, 4/4 if unknown). */
export function analysisScoreDocument(result: AnalysisResult, rhythm?: LoopRhythm): Promise<ScoreDocument> {
  return ensureGp7({
    id: crypto.randomUUID(),
    name: `Loop ${formatTime(result.start)}–${formatTime(result.end)}`,
    notes: result.stems.flatMap((s) => s.notes),
    tracks: result.stems.map((s) => ({ id: s.id, name: s.name, count: s.notes.length })),
    duration: result.end - result.start,
    bpm: rhythm?.bpm ?? 120,
    meter: rhythm ? { numerator: rhythm.beatsPerBar, denominator: rhythm.beatUnit } : undefined,
    origin: { kind: 'analysis', start: result.start, end: result.end },
  });
}

export type RestoredMaterial = {
  material: LoopMaterial;
  /** The saved score, converted to GP7 if necessary. */
  savedScore: ScoreDocument | null;
  /** Built from the analysis when the material has notes but no saved score. */
  analysisScore: ScoreDocument | null;
  /** Track to select; null leaves the choice to the score view (first track). */
  track: number | null;
};

/**
 * Prepares everything a saved loop or project workspace needs before any UI state changes,
 * so callers check once whether the result is still wanted and then apply it in one go.
 */
export async function restoreMaterial(
  material: LoopMaterial,
  rhythm?: LoopRhythm,
): Promise<RestoredMaterial> {
  const { analysis } = material;
  if (material.score) {
    const savedScore = await ensureGp7(restoreScore(material.score));
    return { material, savedScore, analysisScore: null, track: analysis ? material.analysisTrack : null };
  }
  if (analysis?.stems.some((s) => s.notes.length)) {
    const analysisScore = await analysisScoreDocument(analysis, rhythm);
    const track =
      scoreTrackForStem(analysisScore, analysis, material.analysisTrack) ?? analysisScore.tracks[0]?.id ?? -1;
    return { material, savedScore: null, analysisScore, track };
  }
  return { material, savedScore: null, analysisScore: null, track: null };
}
