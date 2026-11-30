import type { SongTempo } from './tempo';
import type { AnalysisResult } from './analysis';
import { createMaterialSaver, samePassage, saveMaterial, serializeScore } from './loopMaterials';
import type { TabDraft } from './loopTabs';
import type { Loop } from './music';
import { ProjectHeads } from './projectHeads';
import { saveProject, type ProjectWorkspace } from './projects';
import type { ScoreDocument, ScorePlaybackState } from './ScoreStudio';

/** Everything the studio needs to persist for one save of an open project. */
export type ProjectSaveRequest = {
  path: string;
  /** False once the project was closed or replaced; results of older saves are then ignored. */
  isCurrent: () => boolean;
  analysis: AnalysisResult | null;
  scoreDocument: ScoreDocument | null;
  scoreState: ScorePlaybackState | null;
  /** Only passed while a saved loop is selected. */
  tabDraft: TabDraft | undefined;
  track: number;
  offset: number;
  speed: number;
  tempo?: SongTempo;
  /** LRC text of the lyrics; see lyrics.ts. */
  lyrics?: string;
  /** Fine tuning of the recording in cents. */
  cents?: number;
  /** Capo fret for the chord shapes. */
  capo?: number;
  /** Default effect presets of the project. */
  sound?: import('./sound').LoopSound;
  loops: Loop[];
  /** Separated tracks of the whole song, saved as their own material. */
  songStems?: AnalysisResult | null;
  workspace: Omit<ProjectWorkspace, 'materialId' | 'songMaterialId'>;
};

type Dependencies = {
  saveMaterial: typeof saveMaterial;
  saveProject: typeof saveProject;
  onSaving: () => void;
  /** Called after the newest save finished, with the loops as written (material IDs resolved). */
  onSaved: (loops: Loop[]) => void;
  onFailed: (error: unknown) => void;
};

/**
 * Writes project saves strictly in order. Material snapshots are prepared immediately (and
 * reused while unchanged); the manifest writes are queued so an older save can never land
 * after a newer one. Only the newest save reports "saved".
 */
export class ProjectSaver {
  readonly heads = new ProjectHeads();
  /** Newest material save per loop ID; loading a loop waits for it (also used outside projects). */
  readonly pendingMaterials = new Map<string, Promise<string>>();
  private queue: Promise<void> = Promise.resolve();
  private revision = 0;
  private readonly materials: ReturnType<typeof createMaterialSaver>;
  private readonly songMaterials: ReturnType<typeof createMaterialSaver>;

  constructor(private readonly deps: Dependencies) {
    this.materials = createMaterialSaver(deps.saveMaterial);
    this.songMaterials = createMaterialSaver(deps.saveMaterial, 1);
  }

  /** The newest queued save; rejects if that save failed. */
  latest(): Promise<void> {
    return this.queue;
  }

  save(request: ProjectSaveRequest): Promise<void> {
    const { path, isCurrent, scoreDocument, scoreState, tabDraft, track, offset, loops, workspace } = request;
    const revision = ++this.revision;
    // Only material inputs form the key; view-only changes (volume, A/B, view) reuse the last save.
    const material = (analysis: AnalysisResult | null) =>
      this.materials(
        [analysis, scoreDocument, scoreState, tabDraft, track, offset],
        () => ({
          version: 1,
          analysis,
          score: scoreDocument ? serializeScore(scoreDocument) : null,
          scoreState,
          tabDraft,
          analysisTrack: track,
          offset,
        }),
        path,
      );
    const { a, b, selectedLoopId } = workspace;
    const saved = loops.find((l) => l.id === selectedLoopId && samePassage(a, b, l.start, l.end));
    const draft = material(request.analysis).id;
    const matchingAnalysis =
      request.analysis && samePassage(a, b, request.analysis.start, request.analysis.end)
        ? request.analysis
        : null;
    const attached = saved ? material(matchingAnalysis) : null;
    const attachment = attached?.id ?? null;
    const pending = this.pendingMaterials;
    if (saved && attached && attachment) {
      pending.set(saved.id, attachment);
      this.heads.stage(saved.id, attached.value, attachment);
    }
    const songStems = request.songStems ?? null;
    const song = songStems
      ? this.songMaterials(
          [songStems],
          () => ({
            version: 1,
            analysis: songStems,
            score: null,
            scoreState: null,
            analysisTrack: -1,
            offset: songStems.start,
          }),
          path,
        ).id
      : null;
    // Attach rejection handlers immediately, even while an earlier disk write is queued.
    const prepared = Promise.all([
      draft,
      this.heads.resolve(loops, (data) => this.deps.saveMaterial(data, path)),
      song,
    ]);
    void prepared.catch(() => {});
    this.deps.onSaving();
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        const [materialId, snapshotLoops, songMaterialId] = await prepared;
        await this.deps.saveProject(
          path,
          {
            key: 'project',
            loops: snapshotLoops,
            speed: request.speed,
            offset,
            tempo: request.tempo,
            lyrics: request.lyrics,
            cents: request.cents,
            capo: request.capo,
            sound: request.sound,
          },
          {
            ...workspace,
            materialId,
            songMaterialId,
            selectedLoopId: snapshotLoops.some((l) => l.id === selectedLoopId) ? selectedLoopId : null,
          },
        );
        if (isCurrent() && revision === this.revision) this.deps.onSaved(snapshotLoops);
      });
    this.queue = task;
    void task
      .catch((error) => {
        if (isCurrent()) this.deps.onFailed(error);
      })
      .finally(() => {
        if (saved && pending.get(saved.id) === attachment) pending.delete(saved.id);
      });
    return task;
  }
}

export function createProjectSaver(deps: Pick<Dependencies, 'onSaving' | 'onSaved' | 'onFailed'>) {
  return new ProjectSaver({ saveMaterial, saveProject, ...deps });
}
