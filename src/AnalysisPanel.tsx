import { Fold } from './Fold';
import { StemMixer } from './StemMixer';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { invoke, convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AudioLines, ChevronRight, LoaderCircle, Music, X } from 'lucide-react';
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
  type StemLevel,
  SEPARATE_MAX_SECONDS,
  DETECT_MAX_SECONDS,
} from './analysis';
import type { AudioEngine } from './audioEngine';
import { correctionFor } from './bandTransport';
import { t } from './i18n';

/** A paused track starts when the video is this close to its position (seconds). */
const START_EARLY = 0.008;
const START_LATE = 0.02;
/** Bounds for how far ahead a track seeks to make up for its own seek time (seconds). */
const MIN_LEAD = 0.05;
const MAX_LEAD = 1.5;

type Props = {
  player: RefObject<HTMLVideoElement | null>;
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
  engine?: AudioEngine | null;
  practiceMode?: boolean;
  settings: GlobalSettings;
  settingsReady: boolean;
  onSettings: () => void;
  selected: number | null;
  result: AnalysisResult | null;
  onResult: (result: AnalysisResult) => void | Promise<void>;
  onSelect: (id: number) => void;
  /** Detected notes that were taken over or discarded can be reviewed again. */
  onReviewNotes?: () => void;
};
type Step = 'separate' | 'detect';
export function AnalysisPanel(props: Props) {
  const { player, result } = props;
  const [instruments, setInstruments] = useState<InstrumentSelection>(
    result?.instruments && result.instruments !== 'none' ? result.instruments : 'all',
  );
  const [step, setStep] = useState<Step>('separate');
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [expanded, setExpanded] = useState(!props.result),
    [completed, setCompleted] = useState('');
  const [progress, setProgress] = useState({ message: '', percent: 0 }),
    [error, setError] = useState('');
  const [mixing, setMixing] = useState(false),
    [levels, setLevels] = useState<Record<number, StemLevel>>({});
  const { transcriber, device, modelPaths, hfToken } = props.settings;
  const modelPath = modelPaths[transcriber] ?? '';
  const job = useRef<string | null>(null),
    disposed = useRef(false);
  const mixerState = useRef({ mixing, levels, volume: props.volume, onOriginalMuted: props.onOriginalMuted });
  mixerState.current = { mixing, levels, volume: props.volume, onOriginalMuted: props.onOriginalMuted };
  useEffect(() => {
    disposed.current = false;
    if (isTauri())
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
      if (job.current) void invoke('cancel_analysis', { jobId: job.current }).catch(() => {});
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
      const element = new Audio(convertFileSrc(stem.path));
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

  async function analyze(mode: Step) {
    if (!props.valid || props.start === null || props.end === null || busy || !props.settingsReady) return;
    const id = crypto.randomUUID();
    job.current = id;
    setStep(mode);
    setBusy(true);
    setExpanded(true);
    setCompleted('');
    setError('');
    setProgress({ message: t('Preparing the analysis …'), percent: 0 });
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; message: string; percent: number }>(
        'analysis-progress',
        (event) => {
          if (!disposed.current && event.payload.jobId === id) setProgress(event.payload);
        },
      );
      let source = props.nativePath;
      if (!source && props.blob) {
        if (props.blob.size > 512 * 1024 * 1024)
          throw new Error(t('Please choose this large file with “Open file”.'));
        source = await invoke<string>('stage_media', await props.blob.arrayBuffer());
      }
      if (!source) throw new Error(t('Please open a local audio or video file.'));
      if (disposed.current || job.current !== id) return;
      const stems = mode === 'detect' ? reusableStems(result, props.start, props.end) : null;
      const data = await invoke<AnalysisResult>('analyze_passage', {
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
      setLevels(
        Object.fromEntries(data.stems.map((stem) => [stem.id, { muted: false, solo: false, volume: 1 }])),
      );
      setMixing(false);
      await props.onResult(data);
      if (!disposed.current && mode === 'separate') setExpanded(false);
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
      await invoke('cancel_analysis', { jobId: id });
    } catch (e) {
      setError(String(e));
    }
  }
  function change(id: number, patch: Partial<StemLevel>) {
    setLevels((previous) => ({
      ...previous,
      [id]: { ...(previous[id] || { muted: false, solo: false, volume: 1 }), ...patch },
    }));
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
  const selectionChanged =
    result && (props.start !== result.start || Math.abs((props.end ?? 0) - result.end) > 0.05);
  const disabledReason = !props.settingsReady
    ? t('Global settings not loaded yet. Please open the settings.')
    : !ready
      ? t('The local analysis environment is not ready yet.')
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
  const mixer = result ? (
    <StemMixer
      result={result}
      selected={props.selected}
      mixing={mixing}
      levels={levels}
      onMix={setMixing}
      onSelect={props.onSelect}
      onChange={change}
      selectionChanged={!!selectionChanged}
      onDetectNotes={
        separatedHere && !notesHere && !disabledReason ? () => void analyze('detect') : undefined
      }
    />
  ) : null;
  return (
    <>
      <details
        className="fold analysis-card analysis-compact analysis-fold"
        hidden={props.practiceMode}
        open={expanded}
        onToggle={(e) => setExpanded(e.currentTarget.open)}
        aria-label={t('Pick out instruments')}
      >
        <summary>
          <ChevronRight size={16} className="fold-chevron" aria-hidden="true" />
          <span className="fold-title">{t('Pick out instruments')}</span>
          <span className="fold-meta">
            {busy
              ? `${Math.round(progress.percent)} %`
              : result
                ? `${formatTime(result.start)}–${formatTime(result.end)} · ${
                    hasDetectedNotes(result) ? t('tracks and notes') : t('tracks separated')
                  }`
                : ''}
          </span>
        </summary>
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
                {separatedHere ? t('Separate again') : t('Separate tracks')}
              </button>
            </div>
            <div className="analysis-step">
              <div>
                <strong>{t('2 · Detect notes (optional)')}</strong>
                <small>
                  {t('Creates a suggestion that you check before it reaches the score.')}{' '}
                  <button
                    className="link-button"
                    title={t('Change the model and device in the global settings')}
                    onClick={props.onSettings}
                  >
                    {props.settingsReady
                      ? `${t(models[transcriber])} · ${t(devices[device])}`
                      : t('Loading global settings …')}
                  </button>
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
                {notesHere ? t('Detect notes again') : t('Detect notes')}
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
              <progress max="100" value={Math.max(0, progress.percent)} />
              <small>{t('Processed on this PC. Longer passages can take a few minutes.')}</small>
            </div>
          ) : error ? (
            <p className="analysis-error" role="alert">
              {error}
            </p>
          ) : completed ? (
            <p className="analysis-hint" role="status">
              {completed}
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
        </div>
      </details>
      {mixer && result && (
        <Fold
          id="mixer"
          className="mixer-fold"
          title={t('Track mixer')}
          meta={`${formatTime(result.start)}–${formatTime(result.end)} · ${mixing ? t('Hear tracks') : t('Original')}`}
        >
          {mixer}
        </Fold>
      )}
    </>
  );
}

type StreamDescription = {
  source: { paths: string[]; origin: number };
  start: number;
  end: number;
  ids: number[];
};
/** What the engine needs to stream a result's tracks, or '' when their offsets differ. */
function streamDescription(result: AnalysisResult): string {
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
