import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { SectionHeading } from './Fold';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { fileSrc } from './webClient';
import { listen } from '@tauri-apps/api/event';
import { AudioLines, LoaderCircle, Music, X } from 'lucide-react';
import { models, devices, type GlobalSettings } from './globalSettings';
import { formatTime } from './music';
import {
  hasDetectedNotes,
  passagePosition,
  reusableStems,
  stemVolume,
  instrumentSelections,
  type InstrumentSelection,
  type AnalysisResult,
  SEPARATE_MAX_SECONDS,
  DETECT_MAX_SECONDS,
} from './analysis';
import type { PlaybackEngine } from './audioEngine';
import { correctionFor } from './bandTransport';
import { t } from './i18n';
import type { StemMix } from './useStemMix';
import { stageMedia } from './stageMedia';
import { mobileApp } from './platform';

/** A paused track starts when the video is this close to its position (seconds). */
const START_EARLY = 0.008;
const START_LATE = 0.02;
/** Bounds for how far ahead a track seeks to make up for its own seek time (seconds). */
const MIN_LEAD = 0.05;
const MAX_LEAD = 1.5;

type Props = {
  player: RefObject<HTMLMediaElement | null>;
  /** Mutes the original recording while the separated tracks play; falls back to muting the element. */
  onOriginalMuted?: (muted: boolean) => void;
  nativePath?: string;
  blob?: Blob;
  start: number | null;
  end: number | null;
  valid: boolean;
  /** Length of the recording; with onWholeSong the whole song can be chosen as the passage. */
  duration?: number;
  onWholeSong?: () => void;
  volume: number;
  /** Plays no separated tracks and does not even load them (band tablet without its own sound). */
  silent?: boolean;
  /** The audio engine while it plays the sound: the tracks then play through it as well. */
  engine?: PlaybackEngine | null;
  /** Hidden but still playing the tracks: practice view, or another editor section chosen. */
  hidden?: boolean;
  /** Shown at the end of the section, e.g. which separated track belongs to each score track. */
  children?: ReactNode;
  settings: GlobalSettings;
  settingsReady: boolean;
  onSettings: () => void;
  result: AnalysisResult | null;
  onResult: (result: AnalysisResult) => void | Promise<void>;
  /** Mixer state, shown in the side panel; the tracks play from here. */
  mix: StemMix;
  /** Detected notes that were taken over or discarded can be reviewed again. */
  onReviewNotes?: () => void;
  /** Name of the recording, shown with a job on the PC. */
  title?: string;
  /** Tablets and phones: opens “Connect to PC” in the global settings. */
  onConnectPc?: () => void;
  /** Tablets and phones: chooses the passage of a job that waits on the PC. */
  onRange?: (start: number, end: number) => void;
};
type Step = 'separate' | 'detect';
/** Where a job on the PC is: sending the recording, waiting, computing, fetching the tracks, or waiting for the PC. */
type RemoteStage = 'upload' | 'queue' | 'run' | 'fetch' | 'wait';
type Progress = { message: string; percent: number; stage?: RemoteStage };
type PendingJob = { start: number; end: number; instruments: InstrumentSelection | 'none' };
const REMOTE_STAGES: { id: RemoteStage; label: string }[] = [
  { id: 'upload', label: 'Upload' },
  { id: 'queue', label: 'Queue' },
  { id: 'run', label: 'Compute' },
  { id: 'fetch', label: 'Fetch' },
];
/** Tablets and phones have the tracks separated on the user's PC (PC home service). */
const remote = mobileApp;
export function AnalysisPanel(props: Props) {
  const { player, result } = props;
  const [instruments, setInstruments] = useState<InstrumentSelection>(
    result?.instruments && result.instruments !== 'none' ? result.instruments : 'all',
  );
  const [step, setStep] = useState<Step>('separate');
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [completed, setCompleted] = useState('');
  const [progress, setProgress] = useState<Progress>({ message: '', percent: 0 }),
    [error, setError] = useState('');
  /** The paired PC on tablets and phones (null: not paired). */
  const [pc, setPc] = useState<{ name: string } | null>(null);
  const [pending, setPending] = useState<PendingJob[]>([]);
  const { mixing, levels, setMixing } = props.mix;
  const { transcriber, device, modelPaths, hfToken } = props.settings;
  const modelPath = modelPaths[transcriber] ?? '';
  const job = useRef<string | null>(null),
    disposed = useRef(false);
  const mixerState = useRef({ mixing, levels, volume: props.volume, onOriginalMuted: props.onOriginalMuted });
  mixerState.current = { mixing, levels, volume: props.volume, onOriginalMuted: props.onOriginalMuted };
  useEffect(() => {
    disposed.current = false;
    if (remote) {
      void invoke<{ name: string } | null>('home_link_status')
        .then((link) => {
          if (disposed.current) return;
          setPc(link);
          setReady(!!link);
        })
        .catch(() => {});
    } else if (isTauri())
      void invoke<boolean>('analysis_ready')
        .then((value) => {
          if (!disposed.current) setReady(value);
        })
        .catch((e) => {
          if (!disposed.current)
            setError(t('Could not check whether the analysis is ready: {reason}', { reason: String(e) }));
        });
    return () => {
      disposed.current = true;
      // A job on the PC keeps running there; it is fetched when the recording is open again.
      if (job.current)
        void (
          remote
            ? invoke('home_analysis_cancel', { jobId: job.current, keep: true })
            : invoke('cancel_analysis', { jobId: job.current })
        ).catch(() => {});
    };
  }, []);

  const audioIdentity = JSON.stringify(
    result ? [result.start, result.end, result.stems.map((s) => [s.id, s.path])] : null,
  );
  const silent = !!props.silent;
  // Through the audio engine, the tracks follow tempo, pitch and loop exactly like the original.
  // Tracks with different offsets, or ones the engine could not read, play the older way below.
  const engine = props.engine ?? null;
  const [streamFailed, setStreamFailed] = useState('');
  const stream =
    engine && result?.stems.length && isTauri() && streamFailed !== audioIdentity
      ? streamDescription(result)
      : '';
  useEffect(() => {
    if (!stream || !engine || silent) return;
    const video = player.current;
    const { source, start, end, ids } = JSON.parse(stream) as StreamDescription;
    const failed = () => setStreamFailed(audioIdentity);
    engine.setStemErrorHandler(failed);
    let frame = 0,
      closed = false,
      wanted: boolean | null = null;
    const tick = () => {
      if (!video || closed) return;
      const { mixing: enabled, levels: gains, volume } = mixerState.current;
      if (enabled !== wanted) {
        wanted = enabled;
        engine.setStems(enabled ? source : null).catch((e: unknown) => {
          console.error(e);
          if (!closed) failed();
        });
      }
      const inMix = enabled && passagePosition(video.currentTime, start, end) !== null;
      const mute = mixerState.current.onOriginalMuted;
      if (mute) mute(inMix);
      else video.muted = inMix;
      const anySolo = Object.values(gains).some((g) => g.solo);
      engine.setStemGains(
        ids.map((id) => stemVolume(gains[id] || { muted: false, solo: false, volume: 1 }, anySolo, volume)),
      );
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      engine.setStemErrorHandler(null);
      void engine.setStems(null);
      const mute = mixerState.current.onOriginalMuted;
      if (mute) mute(false);
      else if (video) video.muted = false;
    };
  }, [stream, engine, player, silent, audioIdentity]);

  useEffect(() => {
    if (!result || silent || stream) return;
    const video = player.current;
    const audio = result.stems.map((stem) => {
      const element = new Audio(fileSrc(stem.path));
      element.preload = 'auto';
      element.preservesPitch = true;
      element.onerror = () => {
        setMixing(false);
        setError(t('The audio track {name} could not be loaded. Please analyse again.', { name: stem.name }));
      };
      return { stem, element, pending: false, evening: false, seekFrom: null as number | null, lead: 0.15 };
    });
    let frame = 0,
      closed = false;
    const tick = () => {
      if (!video || closed) return;
      const { mixing: enabled, levels: gains, volume } = mixerState.current;
      const position = passagePosition(video.currentTime, result.start, result.end);
      const inMix = enabled && position !== null;
      const mute = mixerState.current.onOriginalMuted;
      if (mute) mute(inMix);
      else video.muted = inMix;
      const anySolo = Object.values(gains).some((g) => g.solo);
      audio.forEach((item) => {
        const { element, stem } = item;
        const gain = gains[stem.id] || { muted: false, solo: false, volume: 1 };
        element.volume = stemVolume(gain, anySolo, volume);
        if (!inMix || video.paused || video.seeking || video.readyState < 3) {
          element.pause();
          item.evening = false;
          item.seekFrom = null;
          if (element.playbackRate !== video.playbackRate) element.playbackRate = video.playbackRate;
        } else if (!item.pending) {
          // Every track follows the video on its own. Small deviations are evened out by playing up
          // to 3 % faster or slower. For a large one the track stops, seeks ahead of the video by as
          // long as its last seek took and starts again when the video gets there. Seeking straight
          // to the video position would leave each track behind by its own seek time.
          const target = position! + (stem.audioOffset ?? 0);
          if (!element.paused) {
            const correction = correctionFor(target - element.currentTime, item.evening);
            item.evening = !correction.jump && correction.rate !== 1;
            if (correction.jump) element.pause();
            else {
              const rate = video.playbackRate * correction.rate;
              if (Math.abs(element.playbackRate - rate) > 1e-4) element.playbackRate = rate;
            }
          } else if (!element.seeking && element.readyState >= 3) {
            const now = performance.now();
            if (item.seekFrom !== null) {
              const took = (now - item.seekFrom) / 1000;
              item.lead = Math.min(MAX_LEAD, Math.max(MIN_LEAD, took * 1.25 + 0.03));
              item.seekFrom = null;
            }
            const ahead = element.currentTime - target;
            if (ahead <= START_EARLY && ahead >= -START_LATE) {
              element.playbackRate = video.playbackRate;
              item.evening = false;
              item.pending = true;
              void element
                .play()
                .catch((e) => {
                  if (!closed && e.name !== 'AbortError') {
                    setMixing(false);
                    setError(t('Track playback could not start. Please click play again.'));
                  }
                })
                .finally(() => {
                  item.pending = false;
                  if (closed) element.pause();
                });
            } else if (ahead < -START_LATE || ahead > item.lead * video.playbackRate + 0.5) {
              element.currentTime = target + item.lead * video.playbackRate;
              item.seekFrom = now;
            }
          }
        }
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      audio.forEach(({ element }) => {
        element.pause();
        element.removeAttribute('src');
        element.load();
      });
      const mute = mixerState.current.onOriginalMuted;
      if (mute) mute(false);
      else if (video) video.muted = false;
    };
  }, [audioIdentity, player, silent, stream]);

  async function analyze(mode: Step, chosen?: InstrumentSelection | 'none') {
    if (!props.valid || props.start === null || props.end === null || busy || !props.settingsReady) return;
    if (chosen && chosen !== 'none') setInstruments(chosen);
    const id = crypto.randomUUID();
    job.current = id;
    setStep(mode);
    setBusy(true);
    setCompleted('');
    setError('');
    setProgress({ message: t('Preparing the analysis …'), percent: 0 });
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<Progress & { jobId: string }>('analysis-progress', (event) => {
        if (!disposed.current && event.payload.jobId === id) setProgress(event.payload);
      });
      let source = props.nativePath;
      if (!source && props.blob) {
        if (props.blob.size > 512 * 1024 * 1024)
          throw new Error(t('Please choose this large file with “Open file”.'));
        source = await stageMedia(props.blob);
      }
      if (!source) throw new Error(t('Please open a local audio or video file.'));
      if (disposed.current || job.current !== id) return;
      const stems = mode === 'detect' && !remote ? reusableStems(result, props.start, props.end) : null;
      const data = remote
        ? await invoke<AnalysisResult>('home_analyze', {
            source,
            start: props.start,
            end: props.end,
            jobId: id,
            instruments: mode === 'separate' ? 'none' : (chosen ?? instruments),
            title: props.title ?? null,
          })
        : await invoke<AnalysisResult>('analyze_passage', {
            source,
            start: props.start,
            end: props.end,
            jobId: id,
            // Run again only when the same step is repeated for the same passage.
            force: mode === 'separate' ? separatedHere && !notesHere : notesHere,
            options: {
              transcriber,
              device,
              instruments: mode === 'separate' ? 'none' : instruments,
              modelPath: modelPath || null,
              hfToken: hfToken || null,
              reuseStems: stems?.paths ?? null,
              reuseStemsOffset: stems?.offset ?? null,
            },
          });
      if (disposed.current || job.current !== id) return;
      setPending((jobs) => jobs.filter((p) => !samePending(p, data.start, data.end)));
      props.mix.reset(data.stems.map((stem) => stem.id));
      await props.onResult(data);
      if (!disposed.current)
        setCompleted(
          mode === 'separate'
            ? t('Six tracks separated. Listen to them in the track mixer; for notes use “2 · Detect notes”.')
            : hasDetectedNotes(data)
              ? `${t('Notes detected')} · ${data.stems
                  .filter((stem) => stem.notes.length)
                  .map((stem) => `${stem.name}: ${t('{count} notes', { count: stem.notes.length })}`)
                  .join(' · ')}`
              : t('No reliable notes detected. The tracks stay in the mixer.'),
        );
    } catch (e) {
      if (!disposed.current) setError(String(e));
    } finally {
      unlisten?.();
      job.current = null;
      if (!disposed.current) setBusy(false);
    }
  }
  async function cancel() {
    const id = job.current;
    if (!id) return;
    job.current = null;
    setProgress({ message: t('Cancelling the analysis …'), percent: 0 });
    try {
      if (remote) {
        await invoke('home_analysis_cancel', { jobId: id });
        const { start, end } = props;
        if (start !== null && end !== null)
          setPending((jobs) => jobs.filter((p) => !samePending(p, start, end)));
      } else await invoke('cancel_analysis', { jobId: id });
    } catch (e) {
      setError(String(e));
    }
  }
  const length = props.start !== null && props.end !== null ? props.end - props.start : 0;
  const tooLongToSeparate = length > SEPARATE_MAX_SECONDS;
  const tooLongForNotes = length > DETECT_MAX_SECONDS;
  const wholeSong =
    !!props.duration &&
    props.start !== null &&
    props.end !== null &&
    props.start < 0.05 &&
    props.end > props.duration - 0.1;
  const canChooseWholeSong =
    !!props.onWholeSong && !!props.duration && props.duration <= SEPARATE_MAX_SECONDS && !wholeSong && !busy;
  const samePassage =
    !!result &&
    props.start !== null &&
    props.end !== null &&
    Math.abs(result.start - props.start) < 0.01 &&
    Math.abs(result.end - props.end) < 0.06;
  const separatedHere = samePassage;
  const notesHere = samePassage && hasDetectedNotes(result);
  // Jobs sent to the PC before the app was closed: the one for this passage continues by itself.
  const pendingSource = remote && pc ? props.nativePath : undefined;
  useEffect(() => {
    if (!pendingSource) return;
    void invoke<PendingJob[]>('home_analysis_pending', { source: pendingSource })
      .then((jobs) => {
        if (!disposed.current) setPending(jobs);
      })
      .catch(() => {});
  }, [pendingSource]);
  const resumable =
    props.start !== null && props.end !== null
      ? pending.find((p) => samePending(p, props.start!, props.end!))
      : undefined;
  const resumed = useRef<PendingJob | null>(null);
  useEffect(() => {
    if (!resumable || resumed.current === resumable || busy || !props.settingsReady) return;
    resumed.current = resumable;
    void analyze(resumable.instruments === 'none' ? 'separate' : 'detect', resumable.instruments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumable, busy, props.settingsReady]);
  const waiting = pending.filter((p) => p !== resumable);
  const pcName = pc?.name ?? 'PC';
  const disabledReason = !props.settingsReady
    ? t('Global settings not loaded yet. Please open the settings.')
    : !ready
      ? remote
        ? t('Connect this device with LoopStudio on your PC first.')
        : t('The local analysis environment is not ready yet.')
      : !props.valid
        ? t('Please choose a valid passage with A and B.')
        : busy
          ? t('An analysis is already running.')
          : '';
  const separateDisabled =
    disabledReason || (tooLongToSeparate ? t('Please choose a passage of up to 10 minutes.') : '');
  const detectDisabled =
    disabledReason ||
    (tooLongForNotes
      ? t('Notes can be detected in passages of up to 3 minutes. Separating tracks works for the whole song.')
      : '');
  return (
    <>
      <section
        className="fold fixed analysis-card analysis-compact analysis-fold"
        hidden={props.hidden}
        aria-label={t('Pick out instruments')}
      >
        <SectionHeading
          title={t('Pick out instruments')}
          meta={
            busy
              ? `${Math.round(progress.percent)} %`
              : result
                ? `${formatTime(result.start)}–${formatTime(result.end)} · ${
                    hasDetectedNotes(result) ? t('tracks and notes') : t('tracks separated')
                  }`
                : ''
          }
        />
        <div className="fold-body">
          <div className="analysis-row">
            <span className="analysis-passage">
              {props.valid
                ? `${formatTime(props.start!)} – ${formatTime(props.end!)} · ${t('{length} selected', { length: formatTime(props.end! - props.start!) })}`
                : t('Set A and B in the player to analyse a passage.')}
            </span>
            {canChooseWholeSong && (
              <button className="link-button" onClick={props.onWholeSong}>
                {t('Choose the whole song')}
              </button>
            )}
          </div>
          <div className="analysis-steps">
            <div className="analysis-step">
              <div>
                <strong>{t('1 · Separate tracks')}</strong>
                <small>{t('Six audio tracks for the mixer. Does not change the score.')}</small>
              </div>
              <button
                className={separatedHere ? 'button subtle' : 'button light'}
                title={
                  separateDisabled || t('Separate drums, bass, guitar, piano, vocals and other instruments.')
                }
                disabled={!!separateDisabled}
                onClick={() => void analyze('separate')}
              >
                {busy && step === 'separate' ? (
                  <LoaderCircle size={16} className="spinner" />
                ) : (
                  <AudioLines size={16} />
                )}{' '}
                {separatedHere
                  ? t('Separate again')
                  : remote
                    ? t('Separate on the PC')
                    : t('Separate tracks')}
              </button>
            </div>
            <div className="analysis-step">
              <div>
                <strong>{t('2 · Detect notes (optional)')}</strong>
                <small>
                  {t('Creates a suggestion that you check before it reaches the score.')}{' '}
                  {remote ? (
                    t('Model as set on the PC.')
                  ) : (
                    <button
                      className="link-button"
                      title={t('Change the model and device in the global settings')}
                      onClick={props.onSettings}
                    >
                      {props.settingsReady
                        ? `${t(models[transcriber])} · ${t(devices[device])}`
                        : t('Loading global settings …')}
                    </button>
                  )}
                </small>
              </div>
              <label className="analysis-instruments">
                <span>{t('Instruments')}</span>
                <select
                  disabled={busy}
                  value={instruments}
                  onChange={(e) => setInstruments(e.target.value as InstrumentSelection)}
                >
                  {Object.entries(instrumentSelections).map(([value, label]) => (
                    <option key={value} value={value}>
                      {t(label)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={separatedHere && !notesHere ? 'button light' : 'button subtle'}
                title={
                  detectDisabled ||
                  (separatedHere
                    ? t('Detects notes in the separated tracks.')
                    : t('Separates the tracks first, then detects notes.'))
                }
                disabled={!!detectDisabled}
                onClick={() => void analyze('detect')}
              >
                {busy && step === 'detect' ? (
                  <LoaderCircle size={16} className="spinner" />
                ) : (
                  <Music size={16} />
                )}{' '}
                {notesHere
                  ? t('Detect notes again')
                  : remote
                    ? t('Detect notes on the PC')
                    : t('Detect notes')}
              </button>
              {notesHere && result?.notesReview !== 'pending' && props.onReviewNotes && (
                <button className="link-button" onClick={props.onReviewNotes}>
                  {t('Review the detected notes')}
                </button>
              )}
            </div>
          </div>
          {busy ? (
            <div className="analysis-progress" role="status">
              <div>
                <LoaderCircle size={16} className="spinner" />
                <span>{progress.message}</span>
                <button className="button subtle small" onClick={() => void cancel()}>
                  <X size={13} /> {t('Cancel')}
                </button>
              </div>
              {progress.stage && progress.stage !== 'wait' ? (
                <RemoteStages progress={progress} />
              ) : progress.stage !== 'wait' ? (
                <progress max="100" value={Math.max(0, progress.percent)} />
              ) : null}
              <small>
                {remote
                  ? t(
                      'Computed on {name}. You can keep practising; the tracks appear in the mixer when they are ready.',
                      { name: pcName },
                    )
                  : t('Processed on this PC. Longer passages can take a few minutes.')}
              </small>
            </div>
          ) : error ? (
            <p className="analysis-error" role="alert">
              {error}
            </p>
          ) : completed ? (
            <p className="analysis-hint" role="status">
              {completed}
            </p>
          ) : remote && !pc ? (
            <p className="analysis-hint" role="status">
              {t(
                'Tracks and notes are computed on your PC. Connect this device with LoopStudio on your PC first.',
              )}{' '}
              {props.onConnectPc && (
                <button className="link-button" onClick={props.onConnectPc}>
                  {t('Connect to PC')}
                </button>
              )}
            </p>
          ) : remote && waiting.length ? (
            <p className="analysis-hint" role="status">
              {t('Sent to {name}: {passage}.', {
                name: pcName,
                passage: `${formatTime(waiting[0].start)} – ${formatTime(waiting[0].end)}`,
              })}{' '}
              {props.onRange && (
                <button
                  className="link-button"
                  onClick={() => props.onRange!(waiting[0].start, waiting[0].end)}
                >
                  {t('Choose this passage and fetch the result')}
                </button>
              )}
            </p>
          ) : remote ? (
            <p className="analysis-hint">
              {t('Computed on {name}. The recording is sent there once; you can keep practising meanwhile.', {
                name: pcName,
              })}
            </p>
          ) : !ready ? (
            <p className="analysis-hint" role="status">
              {isTauri()
                ? t(
                    'Native analysis not ready yet. Run build-local.ps1 and setup-analysis.ps1 in the project folder.',
                  )
                : t('Automatic analysis is available in the desktop app.')}{' '}
              {isTauri() && (
                <button
                  className="link-button"
                  onClick={async () => {
                    try {
                      setReady(await invoke<boolean>('analysis_ready'));
                    } catch (e) {
                      setError(String(e));
                    }
                  }}
                >
                  {t('Check analysis readiness again')}
                </button>
              )}
            </p>
          ) : tooLongToSeparate ? (
            <p className="analysis-hint">{t('Please choose a passage of up to 10 minutes.')}</p>
          ) : tooLongForNotes ? (
            <p className="analysis-hint">
              {t(
                'Tracks can be separated for the whole song. Notes can be detected in passages of up to 3 minutes; 10–30 seconds is a good start.',
              )}
            </p>
          ) : null}
          {props.children}
        </div>
      </section>
    </>
  );
}

/** The same passage as a job sent to the PC. */
function samePending(job: PendingJob, start: number, end: number) {
  return Math.abs(job.start - start) < 0.01 && Math.abs(job.end - end) < 0.06;
}

/** A job on the PC in four steps: sending, waiting, computing, fetching. */
function RemoteStages({ progress }: { progress: Progress }) {
  const current = REMOTE_STAGES.findIndex((stage) => stage.id === progress.stage);
  const percent = Math.max(0, Math.min(100, progress.percent));
  return (
    <ol className="remote-stages">
      {REMOTE_STAGES.map((stage, index) => {
        const fill = index < current ? 100 : index === current ? percent : 0;
        return (
          <li key={stage.id} className={index === current ? 'current' : ''}>
            <span className="remote-bar">
              <span style={{ width: `${fill}%` }} />
            </span>
            <small>
              {t(stage.label)}
              {index === current && stage.id !== 'queue' ? ` · ${Math.round(percent)} %` : ''}
            </small>
          </li>
        );
      })}
    </ol>
  );
}

export type StreamDescription = {
  source: { paths: string[]; origin: number };
  start: number;
  end: number;
  ids: number[];
};
/** What the engine needs to stream a result's tracks, or '' when their offsets differ. */
export function streamDescription(result: AnalysisResult): string {
  const offset = result.stems[0]?.audioOffset ?? 0;
  if (result.stems.some((stem) => (stem.audioOffset ?? 0) !== offset)) return '';
  const description: StreamDescription = {
    source: { paths: result.stems.map((stem) => stem.path), origin: result.start - offset },
    start: result.start,
    end: result.end,
    ids: result.stems.map((stem) => stem.id),
  };
  return JSON.stringify(description);
}
