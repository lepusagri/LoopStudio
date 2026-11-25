import { describe, expect, it, vi } from 'vitest';
import { createMaterialSaver, type LoopMaterial } from './loopMaterials';

const material = (offset: number): LoopMaterial => ({
  version: 1,
  analysis: null,
  score: null,
  scoreState: null,
  analysisTrack: 0,
  offset,
});

describe('createMaterialSaver', () => {
  it('reuses the saved material while the inputs keep their identity', async () => {
    const save = vi.fn(async (value: LoopMaterial) => `id-${value.offset}`);
    const saver = createMaterialSaver(save);
    const score = { notes: [] };
    const first = saver([score, 1], () => material(1), '/p');
    const again = saver([score, 1], () => material(1), '/p');
    expect(again).toBe(first);
    expect(save).toHaveBeenCalledTimes(1);
    await expect(again.id).resolves.toBe('id-1');
  });

  it('saves again when an input changes, the project differs or a new object is passed', () => {
    const save = vi.fn(async () => 'id');
    const saver = createMaterialSaver(save);
    saver([{ a: 1 }, 1], () => material(1), '/p');
    saver([{ a: 1 }, 1], () => material(1), '/p');
    saver([null, 2], () => material(2), '/p');
    saver([null, 2], () => material(2), '/other');
    expect(save).toHaveBeenCalledTimes(4);
  });

  it('does not keep failed saves, so the next autosave retries', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue('ok');
    const saver = createMaterialSaver(save);
    const key = [null, 1];
    await expect(saver(key, () => material(1), '/p').id).rejects.toThrow('disk full');
    await expect(saver(key, () => material(1), '/p').id).resolves.toBe('ok');
    expect(save).toHaveBeenCalledTimes(2);
  });
});
