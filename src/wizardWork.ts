import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AnalysisResult } from './analysis';
import type { GlobalSettings } from './globalSettings';
import type { ScoreDocument } from './ScoreStudio';
import type { ScoreSync } from './scoreSync';
import { autoSyncSource, runAutoSync, syncFromResult } from './scoreAutoSync';
import { fileSrc } from './webClient';
import { t } from './i18n';

/** Where a job on the PC is: sending the recording, waiting, computing, fetching the tracks, or waiting for the PC. */
export type WorkStage = 'upload' | 'queue' | 'run' | 'fetch' | 'wait';
export type WorkProgress = { message: string; percent: number; stage?: WorkStage };

/** The last step of the new-project wizard: tracks for the mixer, then the notes synced to them. */
export type WizardWork = {
  phase: 'idle' | 'separating' | 'syncing' | 'done' | 'failed';
  /** Tracks were asked for (false: only the notes are synced, with the whole recording). */
  separate: boolean;
  /** The tracks arrived and are in the project. */
  separated: boolean;
  progress: WorkProgress;
  /** Why separating the tracks failed. */
  error: string;
  /** Why the sync of the notes failed (the wizard can still be finished). */
  syncError: string;
  sync: ScoreSync | null;
};

/** What the work needs from the studio, read fresh at every step. */
export type WizardWorkEnv = {
  /** Identifies the open project: results for another one are dropped. */
  key: string;
  /** Native path of the recording (copied into app storage if needed). */
  source: () => Promise<string>;
  recordingUrl: string;
  duration: number;
  title: string | null;
  /** Tablets and phones: the tracks are separated on the paired PC. */
  remote: boolean;
  settings: GlobalSettings;
  doc: ScoreDocument | null;
  canSync: boolean;
  /** Chooses the whole song as the passage, so the tracks belong to it. */
  wholeSong: () => void;
  onStems: (result: AnalysisResult) => void | Promise<void>;
  onSync: (sync: ScoreSync) => Promise<void>;
  /** Called when the work ends, also after the wizard was closed. */
  onEnd: (work: WizardWork) => void;
};

const IDLE: WizardWork = {
  phase: 'idle',
  separate: false,
  separated: false,
  progress: { message: '', percent: 0 },
  error: '',
  syncError: '',
  sync: null,
};

/** Separates the whole song: on this computer, or on the paired PC (PC home service). */
async function separateSong(
  env: WizardWorkEnv,
  jobId: string,
  onProgress: (progress: WorkProgress) => void,
): Promise<AnalysisResult> {
  const unlisten = await listen<WorkProgress & { jobId: string }>('analysis-progress', (event) => {
    if (event.payload.jobId === jobId) onProgress(event.payload);
  });
  try {
    const source = await env.source();
    const range = { start: 0, end: env.duration, jobId };
    if (env.remote)
      return await invoke<AnalysisResult>('home_analyze', {
        source,
        ...range,
        instruments: 'none',
        title: env.title,
      });
    const { transcriber, device, modelPaths, hfToken } = env.settings;
    return await invoke<AnalysisResult>('analyze_passage', {
      source,
      ...range,
      force: false,
      options: {
        transcriber,
        device,
        instruments: 'none',
        modelPath: modelPaths[transcriber] || null,
        hfToken: hfToken || null,
        reuseStems: null,
        reuseStemsOffset: null,
      },
    });
  } finally {
    unlisten();
  }
}

/**
 * Runs the last wizard step outside the wizard itself, so it goes on when the wizard is closed
 * (on tablets and phones the PC may take a while).
 */
export function useWizardWork(current: () => WizardWorkEnv | null) {
  // The work outlives the render that started it: always read the newest studio state.
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });
  const env = () => latest.current();
  const [work, setWorkState] = useState<WizardWork>(IDLE);
  const run = useRef(0);
  const shown = useRef(IDLE);
  function setWork(next: WizardWork | ((w: WizardWork) => WizardWork)) {
    const value = typeof next === 'function' ? next(shown.current) : next;
    const ended = value.phase !== shown.current.phase && (value.phase === 'done' || value.phase === 'failed');
    shown.current = value;
    setWorkState(value);
    if (ended) env()?.onEnd(value);
  }
  const job = useRef<{ id: string; remote: boolean } | null>(null);

  async function syncNotes(id: number, key: string, stems: AnalysisResult | null) {
    const live = () => run.current === id && env()?.key === key;
    const e = env();
    if (!e || !live()) return;
    if (!e.doc || !e.canSync) {
      setWork((w) => ({ ...w, phase: 'done', separated: !!stems }));
      return;
    }
    setWork((w) => ({
      ...w,
      phase: 'syncing',
      separated: !!stems,
      progress: { message: t('Reading the recording …'), percent: 0 },
    }));
    try {
      const source = autoSyncSource(e.doc, e.recordingUrl, stems, e.duration, fileSrc);
      const result = await runAutoSync(e.doc, source, [], (stage) => {
        if (live() && stage === 'comparing')
          setWork((w) => ({
            ...w,
            progress: { message: t('Comparing notes and recording …'), percent: 50 },
          }));
      });
      if (!live()) return;
      const sync = syncFromResult(result, source);
      await env()?.onSync(sync);
      if (live()) setWork((w) => ({ ...w, phase: 'done', sync }));
    } catch (error) {
      if (live())
        setWork((w) => ({
          ...w,
          phase: 'done',
          syncError: t('The automatic sync failed: {reason}', { reason: String(error) }),
        }));
    }
  }

  /** Separates the tracks (if asked) and then syncs the notes, if there are any. */
  async function start(withTracks: boolean) {
    const e = env();
    if (!e) return;
    const id = ++run.current;
    const key = e.key;
    const live = () => run.current === id && env()?.key === key;
    setWork({ ...IDLE, separate: withTracks });
    if (!withTracks) return syncNotes(id, key, null);
    const jobId = crypto.randomUUID();
    job.current = { id: jobId, remote: e.remote };
    setWork({
      ...IDLE,
      phase: 'separating',
      separate: true,
      progress: { message: t('Preparing the analysis …'), percent: 0 },
    });
    e.wholeSong();
    let stems: AnalysisResult;
    try {
      stems = await separateSong(e, jobId, (progress) => {
        if (live()) setWork((w) => (w.phase === 'separating' ? { ...w, progress } : w));
      });
    } catch (error) {
      if (live()) setWork((w) => ({ ...w, phase: 'failed', error: String(error) }));
      return;
    } finally {
      if (job.current?.id === jobId) job.current = null;
    }
    if (!live()) return;
    await env()?.onStems(stems);
    await syncNotes(id, key, stems);
  }

  /** Stops separating (or gives up after a failure) and syncs the notes with the whole recording. */
  function withoutTracks() {
    const running = job.current;
    job.current = null;
    if (running)
      void invoke(running.remote ? 'home_analysis_cancel' : 'cancel_analysis', { jobId: running.id }).catch(
        () => {},
      );
    void start(false);
  }

  /** Forgets the work, e.g. when the wizard starts again for another project. */
  function reset() {
    run.current++;
    job.current = null;
    setWork(IDLE);
  }

  return { work, start, withoutTracks, reset };
}
