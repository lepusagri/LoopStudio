import type { SongTempo } from './tempo';
import type { AnalysisResult } from './analysis';
import { createMaterialSaver, saveMaterial, serializeScore } from './loopMaterials';
import type { TabDraft } from './loopTabs';
import type { Loop } from './music';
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
  earVoice?: 'guitar';
  /** Default effect presets of the project. */
  sound?: import('./sound').LoopSound;
  /** MIDI tracks for external devices; see midiSong.ts. */
  midi?: import('./midiSong').MidiSong;
  /**
   * The loops as they are: plain passages. A `materialId` of an older loop is kept untouched so
   * its file stays referenced, but nothing reads it any more.
   */
  loops: Loop[];
  /** Separated tracks of the whole song, saved as their own material. */
  songStems?: AnalysisResult | null;
  workspace: Omit<ProjectWorkspace, 'materialId' | 'songMaterialId'>;
};

type Dependencies = {
  saveMaterial: typeof saveMaterial;
  saveProject: typeof saveProject;
  onSaving: () => void;
  /** Called after the newest save finished. */
  onSaved: () => void;
  onFailed: (error: unknown) => void;
};

/**
 * Writes project saves strictly in order. The song's material (score, sync, analysis, tab
 * draft) is prepared immediately and reused while unchanged; the manifest writes are queued so
 * an older save can never land after a newer one. Only the newest save reports "saved".
 */
export class ProjectSaver {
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
    const {
      path,
      isCurrent,
      analysis,
      scoreDocument,
      scoreState,
      tabDraft,
      track,
      offset,
      loops,
      workspace,
    } = request;
    const revision = ++this.revision;
    // Only material inputs form the key; view-only changes (volume, A/B, view) reuse the last save.
    const material = this.materials(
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
    ).id;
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
    const prepared = Promise.all([material, song]);
    void prepared.catch(() => {});
    this.deps.onSaving();
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        const [materialId, songMaterialId] = await prepared;
        await this.deps.saveProject(
          path,
          {
            key: 'project',
            loops,
            speed: request.speed,
            offset,
            tempo: request.tempo,
            lyrics: request.lyrics,
            cents: request.cents,
            capo: request.capo,
            earVoice: request.earVoice,
            sound: request.sound,
            midi: request.midi,
          },
          {
            ...workspace,
            materialId,
            songMaterialId,
            selectedLoopId: loops.some((l) => l.id === workspace.selectedLoopId)
              ? workspace.selectedLoopId
              : null,
          },
        );
        if (isCurrent() && revision === this.revision) this.deps.onSaved();
      });
    this.queue = task;
    void task.catch((error) => {
      if (isCurrent()) this.deps.onFailed(error);
    });
    return task;
  }
}

export function createProjectSaver(deps: Pick<Dependencies, 'onSaving' | 'onSaved' | 'onFailed'>) {
  return new ProjectSaver({ saveMaterial, saveProject, ...deps });
}
