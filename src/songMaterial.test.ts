import { describe, expect, it, vi } from 'vitest';
import type { LoopMaterial } from './loopMaterials';
import type { Loop } from './music';
import { songMaterialFrom } from './songMaterial';

const score = (name: string) => ({ id: name, name, notes: [], tracks: [], duration: 10, bpm: 100 });
function material(change: Partial<LoopMaterial> = {}): LoopMaterial {
  return {
    version: 1,
    analysis: null,
    score: null,
    scoreState: null,
    analysisTrack: 0,
    offset: 0,
    ...change,
  };
}
const loops: Loop[] = [
  { id: 'intro', name: 'Intro', start: 0, end: 4, materialId: 'm-intro' },
  { id: 'solo', name: 'Solo', start: 8, end: 12, materialId: 'm-solo' },
  { id: 'new', name: 'New', start: 20, end: 24 },
];

describe('songMaterialFrom', () => {
  it('uses the workspace material when it has a score, without reading loop files', async () => {
    const workspace = material({ score: score('song') });
    const load = vi.fn(async (id: string) => (id === 'ws' ? workspace : material({ score: score(id) })));
    expect(await songMaterialFrom('ws', loops, 'solo', load)).toBe(workspace);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('takes the score of the selected loop first in an older project', async () => {
    const files: Record<string, LoopMaterial> = {
      ws: material({ tabDraft: { clips: [] } }),
      'm-intro': material({ score: score('intro'), offset: 1 }),
      'm-solo': material({ score: score('solo'), offset: 8 }),
    };
    const result = await songMaterialFrom('ws', loops, 'solo', async (id) => files[id]);
    expect(result?.score?.name).toBe('solo');
    expect(result?.offset).toBe(8);
    expect(result?.tabDraft).toEqual({ clips: [] });
  });

  it('skips missing loop files and loops without a score', async () => {
    const files: Record<string, LoopMaterial> = { 'm-solo': material({ score: score('solo') }) };
    const load = async (id: string) => {
      if (!files[id]) throw new Error('missing');
      return files[id];
    };
    const result = await songMaterialFrom(null, loops, 'intro', load);
    expect(result?.score?.name).toBe('solo');
  });

  it('answers the workspace (or nothing) when no loop has a score', async () => {
    const workspace = material({ offset: 3 });
    const load = async (id: string) => (id === 'ws' ? workspace : material());
    expect(await songMaterialFrom('ws', loops, null, load)).toBe(workspace);
    expect(await songMaterialFrom(null, [], null, load)).toBeNull();
  });

  it('fails when the workspace material itself cannot be read', async () => {
    const load = async () => {
      throw new Error('damaged');
    };
    await expect(songMaterialFrom('ws', loops, null, load)).rejects.toThrow('damaged');
  });
});
