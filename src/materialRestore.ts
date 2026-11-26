import { hasDetectedNotes, type AnalysisResult } from './analysis';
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
  /** Track to select; null leaves the choice to the score view (first track). */
  track: number | null;
};

/**
 * Prepares everything a saved loop or project workspace needs before any UI state changes,
 * so callers check once whether the result is still wanted and then apply it in one go.
 * Detected notes never become the score here; without a saved score they wait for review.
 */
export async function restoreMaterial(material: LoopMaterial): Promise<RestoredMaterial> {
  const { analysis } = material;
  const reviewed =
    analysis && hasDetectedNotes(analysis) && !analysis.notesReview
      ? { ...material, analysis: { ...analysis, notesReview: material.score ? 'taken' : 'pending' } as const }
      : material;
  if (material.score) {
    const savedScore = await ensureGp7(restoreScore(material.score));
    return { material: reviewed, savedScore, track: analysis ? material.analysisTrack : null };
  }
  return { material: reviewed, savedScore: null, track: null };
}
