import { describe, expect, it } from 'vitest';
import type { AnalysisResult } from './analysis';
import { serializeScore, type LoopMaterial } from './loopMaterials';
import { restoreMaterial } from './materialRestore';
import { demoNotes } from './music';

const analysis = (withNotes: boolean): AnalysisResult => ({
  version: 2,
  start: 10,
  end: 14,
  stems: [
    { id: 1, source: 'bass', name: 'Bass', path: 'bass.wav', notes: [], rms: 0.1, warning: null },
    {
      id: 4,
      source: 'guitar',
      name: 'Gitarre',
      path: 'guitar.wav',
      notes: withNotes ? [{ midi: 64, time: 0.5, duration: 0.5, velocity: 0.8, track: 4 }] : [],
      rms: 0.2,
      warning: null,
    },
  ],
});
const material = (change: Partial<LoopMaterial>): LoopMaterial => ({
  version: 1,
  analysis: null,
  score: null,
  scoreState: null,
  analysisTrack: 4,
  offset: 10,
  ...change,
});

describe('restoreMaterial', () => {
  it('keeps detected notes out of the score and marks them for review', async () => {
    const restored = await restoreMaterial(material({ analysis: analysis(true) }));
    expect(restored.savedScore).toBeNull();
    expect(restored.track).toBeNull();
    expect(restored.material.analysis?.notesReview).toBe('pending');
  });

  it('restores a saved score and keeps the analysis track selection', async () => {
    const notes = demoNotes().slice(0, 8);
    const score = serializeScore({
      id: 'saved',
      name: 'Riff',
      notes,
      tracks: [{ id: 0, name: 'Gitarre', count: notes.length }],
      duration: 4,
      bpm: 100,
    });
    const restored = await restoreMaterial(material({ score, analysis: analysis(true) }));
    expect(restored.savedScore?.name).toBe('Riff.gp');
    expect(restored.savedScore?.gp).toBeDefined();
    // Older saves had taken the notes over automatically.
    expect(restored.material.analysis?.notesReview).toBe('taken');
    expect(restored.track).toBe(4);
  });

  it('keeps an explicit decision about the notes', async () => {
    const restored = await restoreMaterial(
      material({ analysis: { ...analysis(true), notesReview: 'discarded' } }),
    );
    expect(restored.material.analysis?.notesReview).toBe('discarded');
  });

  it('leaves the score empty when the analysis found no notes', async () => {
    const restored = await restoreMaterial(material({ analysis: analysis(false) }));
    expect(restored).toMatchObject({ savedScore: null, track: null });
    expect(restored.material.analysis?.notesReview).toBeUndefined();
  });
});
