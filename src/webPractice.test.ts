import { describe, expect, it } from 'vitest';
import type { Loop } from './music';
import type { ProjectSnapshot } from './projects';
import { emptyWorkspace } from './projects';
import { isMasterLoop, mergeLocal, stableJson, textHash, type LocalProject } from './webPractice';

const loop = (id: string, extra: Partial<Loop> = {}): Loop => ({ id, name: id, start: 0, end: 4, ...extra });
const master = (loops: Loop[]): ProjectSnapshot => ({
  format: 'loopstudio-project',
  version: 1,
  name: 'Song',
  media: { file: 'song.mp4', name: 'Song', kind: 'video' },
  session: { key: 'k', loops, speed: 1, offset: 0.2 },
  workspace: { ...emptyWorkspace(), materialId: 'm-master' },
  updatedAt: 1,
});
const local = (
  loops: Loop[],
  masterLoopIds: string[],
  extra: Partial<LocalProject['workspace']> = {},
): LocalProject => ({
  masterLoopIds,
  session: { key: 'k', loops, speed: 0.75, offset: 9 },
  workspace: { ...emptyWorkspace(), ...extra },
  savedAt: 2,
});

describe('mergeLocal', () => {
  it('keeps the master project without local state', () => {
    const song = master([loop('a')]);
    expect(mergeLocal(song, null)).toBe(song);
  });

  it('lays practice settings and speed over the master, keeping its loop ranges and offset', () => {
    const practice = { speed: 0.6 } as unknown as Loop['practice'];
    const merged = mergeLocal(
      master([loop('a', { start: 1, end: 5 })]),
      local([loop('a', { start: 2, end: 3, practice })], ['a']),
    );
    expect(merged.session.loops).toEqual([loop('a', { start: 1, end: 5, practice })]);
    expect(merged.session.speed).toBe(0.75);
    expect(merged.session.offset).toBe(0.2);
  });

  it('adds own loops after the master loops and drops loops the master deleted', () => {
    const merged = mergeLocal(master([loop('b'), loop('c')]), local([loop('a'), loop('mine')], ['a', 'b']));
    expect(merged.session.loops.map((l) => l.id)).toEqual(['b', 'c', 'mine']);
  });

  it('restores the selected loop with its material, or falls back to the master workspace', () => {
    const song = master([loop('a', { materialId: 'm-a' })]);
    const chosen = mergeLocal(song, local([], ['a'], { selectedLoopId: 'a', a: 0, b: 4, looping: true }));
    expect(chosen.workspace).toMatchObject({
      selectedLoopId: 'a',
      materialId: 'm-a',
      a: 0,
      b: 4,
      looping: true,
    });
    const gone = mergeLocal(song, local([], ['a'], { selectedLoopId: 'x', volume: 0.3 }));
    expect(gone.workspace).toMatchObject({ selectedLoopId: null, materialId: 'm-master', volume: 0.3 });
  });
});

describe('helpers', () => {
  it('tells master loops from own loops', () => {
    expect(isMasterLoop({ masterLoopIds: ['a'] }, 'a')).toBe(true);
    expect(isMasterLoop({ masterLoopIds: ['a'] }, 'b')).toBe(false);
  });

  it('compares note data regardless of key order', () => {
    expect(stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } })).toBe(
      stableJson({ a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }),
    );
  });

  it('hashes text stably', () => {
    expect(textHash('abc')).toBe(textHash('abc'));
    expect(textHash('abc')).not.toBe(textHash('abd'));
    expect(textHash('abc')).toMatch(/^[0-9a-f]{28}$/);
  });
});
