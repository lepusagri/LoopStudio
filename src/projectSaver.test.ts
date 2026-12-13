import { describe, expect, it, vi } from 'vitest';
import type { LoopMaterial } from './loopMaterials';
import type { Loop, Session } from './music';
import { ProjectSaver, type ProjectSaveRequest } from './projectSaver';
import type { ProjectWorkspace } from './projects';

type Written = { session: Session; workspace: ProjectWorkspace };

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup() {
  const written: Written[] = [];
  const saveMaterial = vi.fn(
    async (value: LoopMaterial) => `material-${value.offset}-${value.analysisTrack}`,
  );
  const saveProject = vi.fn(async (_path: string, session: Session, workspace: ProjectWorkspace) => {
    written.push({ session, workspace });
  });
  const onSaving = vi.fn(),
    onSaved = vi.fn(),
    onFailed = vi.fn();
  const saver = new ProjectSaver({ saveMaterial, saveProject, onSaving, onSaved, onFailed });
  return { saver, written, saveMaterial, saveProject, onSaving, onSaved, onFailed };
}

const loop: Loop = { id: 'riff', name: 'Riff', start: 2, end: 6 };
function request(change: Partial<ProjectSaveRequest> = {}): ProjectSaveRequest {
  return {
    path: '/projects/song/project.loopstudio',
    isCurrent: () => true,
    analysis: null,
    scoreDocument: null,
    scoreState: null,
    tabDraft: undefined,
    track: 0,
    offset: 0,
    speed: 1,
    loops: [loop],
    workspace: { selectedLoopId: null, a: null, b: null, looping: false, view: 'notation', volume: 0.7 },
    ...change,
  };
}

describe('ProjectSaver', () => {
  it('writes saves in order and reports only the newest one as saved', async () => {
    const { saver, written, saveMaterial, onSaved } = setup();
    const slow = deferred<string>();
    saveMaterial.mockImplementationOnce(() => slow.promise);
    const first = saver.save(request({ offset: 1 }));
    const second = saver.save(request({ offset: 2 }));
    slow.resolve('material-first');
    await Promise.all([first, second]);
    expect(written.map((w) => w.workspace.materialId)).toEqual(['material-first', 'material-2-0']);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('reuses the material snapshot for view-only changes', async () => {
    const { saver, written, saveMaterial } = setup();
    const base = request();
    await saver.save(base);
    await saver.save({ ...base, workspace: { ...base.workspace, volume: 0.3, view: 'guitar' } });
    expect(saveMaterial).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(2);
    expect(written[1].workspace).toMatchObject({ volume: 0.3, view: 'guitar' });
  });

  it('saves the whole-song separation as its own material once', async () => {
    const { saver, written, saveMaterial } = setup();
    await saver.save(request());
    expect(written[0].workspace.songMaterialId).toBeNull();
    const songStems = { version: 1, instruments: 'none' as const, start: 0, end: 240, stems: [] };
    await saver.save(request({ songStems }));
    await saver.save(request({ songStems, workspace: { ...request().workspace, volume: 0.2 } }));
    expect(written.slice(1).map((w) => w.workspace.songMaterialId)).toEqual([
      'material-0--1',
      'material-0--1',
    ]);
    expect(saveMaterial.mock.calls.filter(([value]) => value.analysis === songStems)).toHaveLength(1);
  });

  it('keeps loops as plain passages and leaves an old loop file reference untouched', async () => {
    const { saver, written, saveMaterial } = setup();
    const old: Loop = { id: 'solo', name: 'Solo', start: 8, end: 12, materialId: 'a'.repeat(64) };
    const workspace = {
      selectedLoopId: 'riff',
      a: 2,
      b: 6,
      looping: true,
      view: 'notation' as const,
      volume: 1,
    };
    await saver.save(request({ offset: 2, loops: [loop, old], workspace }));
    expect(written[0].session.loops).toEqual([loop, old]);
    expect(written[0].workspace.materialId).toBe('material-2-0');
    expect(written[0].workspace.selectedLoopId).toBe('riff');
    // Only the song's material is written, none per loop.
    expect(saveMaterial).toHaveBeenCalledTimes(1);
  });

  it('reports failures, keeps going afterwards and ignores results of a closed project', async () => {
    const { saver, written, saveProject, onSaved, onFailed } = setup();
    saveProject.mockRejectedValueOnce(new Error('disk full'));
    await expect(saver.save(request())).rejects.toThrow('disk full');
    await expect(saver.latest()).rejects.toThrow('disk full');
    expect(onFailed).toHaveBeenCalledTimes(1);

    await saver.save(request({ offset: 3 }));
    expect(written).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledTimes(1);

    saveProject.mockRejectedValueOnce(new Error('gone'));
    await expect(saver.save(request({ offset: 4, isCurrent: () => false }))).rejects.toThrow('gone');
    await saver.save(request({ offset: 5, isCurrent: () => false }));
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
