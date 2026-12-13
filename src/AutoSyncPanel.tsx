import { useEffect, useRef, useState, type RefObject } from 'react';
import { CircleCheck, Info, LoaderCircle, MapPin, Play, Sparkles } from 'lucide-react';
import type { StemKind } from './analysisTrack';
import { formatTime } from './music';
import type { ScoreDocument } from './ScoreStudio';
import {
  checkPlaces,
  runAutoSync,
  syncFromResult,
  type AutoSyncSource,
  type AutoSyncStage,
} from './scoreAutoSync';
import { mediaTimeAt, type CheckReason, type ScoreBar, type ScoreSync, type SyncAnchor } from './scoreSync';
import { t } from './i18n';
import { takeStart, type WizardNext } from './wizardStart';

const STEM_NAMES: Record<StemKind, string> = {
  guitar: 'Guitar',
  bass: 'Bass',
  vocals: 'Vocals',
  piano: 'Piano',
  other: 'Other instruments',
  drums: 'Drums',
};
const REASONS: Record<CheckReason, string> = {
  noBeat: 'No drums here: placed by the attacks of the notes',
  tempoJump: 'The tempo jumps here',
  weakMatch: 'Notes and recording sound little alike here',
};
const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.03;
const stemList = (kinds: string[]) => {
  const names = kinds.filter((k) => k !== 'drums').map((k) => t(STEM_NAMES[k as StemKind] ?? k));
  return names.join(', ') + (kinds.includes('drums') ? ` + ${t('Drums')}` : '');
};
function tuningText(transpose: number, cents: number) {
  const total = Math.round(transpose * 100 + cents);
  if (Math.abs(total) < 10) return t('Recording tuned to 440 Hz');
  return t('Recording tuned {sign}{cents} cents', { sign: total > 0 ? '+' : '−', cents: Math.abs(total) });
}

type BarState = 'sure' | 'check' | 'hand';

/** Puts the recording at `at` (and plays it from there). */
function seekMedia(element: HTMLMediaElement | null, at: number, play: boolean) {
  if (!element) return;
  element.currentTime = Math.max(0, at);
  if (play) void element.play().catch(() => {});
}

/**
 * Automatic sync of the whole song: start it, see per bar how sure it is, and correct single
 * bars with anchors set by hand (the calculation then runs again through them).
 */
export function AutoSyncPanel({
  doc,
  sync,
  bars,
  media,
  time,
  following,
  songDuration,
  source,
  onSeparateSong,
  onApply,
  onReset,
  wizardNext,
}: {
  /** Shown once a sync the new-project wizard asked for is done. */
  wizardNext?: WizardNext;
  doc: ScoreDocument;
  sync: ScoreSync | undefined;
  bars: ScoreBar[];
  media: RefObject<HTMLMediaElement | null>;
  /** Current position in the score. */
  time: number;
  following: boolean;
  songDuration: number;
  source: AutoSyncSource;
  /** Leads to separating the whole song into tracks (only offered without separated tracks). */
  onSeparateSong?: () => void;
  /** Saves the new sync; the notes then follow the recording. */
  onApply: (sync: ScoreSync) => void;
  onReset: () => void;
}) {
  const [stage, setStage] = useState<AutoSyncStage | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [fromWizard, setFromWizard] = useState(false);
  const auto = sync?.auto;
  const fixed = auto?.fixed ?? [];
  const busy = stage !== null;

  const run = async (hand: SyncAnchor[]) => {
    if (busy) return;
    setError('');
    setStage('reading');
    try {
      const result = await runAutoSync(doc, source, hand, setStage);
      onApply(syncFromResult(result, source, hand));
    } catch (e) {
      setError(t('The automatic sync failed: {reason}', { reason: String(e) }));
    } finally {
      setStage(null);
    }
  };
  // The new-project wizard can ask for the sync right after a score was imported.
  const latestRun = useRef(run);
  useEffect(() => {
    latestRun.current = run;
  });
  const fresh = !auto;
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => {
      if (takeStart('score')) {
        setFromWizard(true);
        void latestRun.current([]);
      }
    });
    return () => clearTimeout(timer);
  }, [fresh]);
  const seek = (at: number, play = false) => seekMedia(media.current, at, play);

  const progress = busy && (
    <div className="autosync-progress" role="status">
      <LoaderCircle size={16} className="spinner" aria-hidden="true" />
      <span>{stage === 'reading' ? t('Reading the recording …') : t('Comparing notes and recording …')}</span>
    </div>
  );
  const failure = error && <p className="autosync-error">{error}</p>;

  if (!auto || !sync) {
    return (
      <div className="autosync">
        <div className="autosync-start">
          <div className="autosync-icon" aria-hidden="true">
            <Sparkles size={22} />
          </div>
          <div className="autosync-start-body">
            <strong>{t('Sync automatically')}</strong>
            <p>
              {t(
                'Compares the notes with the recording and puts every bar in its place in the song, even when the band speeds up or slows down or the recording is tuned differently. The score file stays unchanged.',
              )}
            </p>
            <div className="autosync-source">
              <span>{t('Listens to:')}</span>
              {source.stems.length ? (
                source.stems.map((kind) => (
                  <span className="autosync-chip" key={kind}>
                    {kind === 'drums' ? t('Drums (for the beats)') : t(STEM_NAMES[kind])}
                  </span>
                ))
              ) : (
                <span className="autosync-chip">{t('The whole recording')}</span>
              )}
            </div>
            <div className="autosync-actions">
              <button className="button light" disabled={busy} onClick={() => void run([])}>
                <Sparkles size={15} aria-hidden="true" /> {t('Sync automatically')}
              </button>
              {!busy && (
                <span className="muted">
                  {t('Takes a few seconds; then the notes follow the recording.')}
                </span>
              )}
            </div>
            {progress}
            {failure}
          </div>
        </div>
        {!source.stems.length && (
          <div className="autosync-hint">
            <Info size={16} aria-hidden="true" />
            <span>
              {t(
                'Without separated tracks the whole recording is compared. That works, but less precisely, above all with singing and without drums.',
              )}
            </span>
            {onSeparateSong && (
              <button className="button subtle small" onClick={onSeparateSong}>
                {t('Separate the whole song')}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const checks = new Set(auto.check.map((c) => Math.round(c.score * 1000)));
  const stateOf = (bar: ScoreBar): BarState =>
    fixed.some((f) => sameTime(f.score, bar.time))
      ? 'hand'
      : checks.has(Math.round(bar.time * 1000))
        ? 'check'
        : 'sure';
  const mediaOf = (index: number) => mediaTimeAt(sync, bars[index].time);
  const notesEnd = mediaTimeAt(sync, doc.duration);
  const firstMedia = bars.length ? mediaOf(0) : 0;
  const barLength = bars.length > 1 ? (notesEnd - firstMedia) / bars.length : 2;
  const tail = songDuration - notesEnd > 1 ? songDuration - notesEnd : 0;
  const places = checkPlaces(sync, bars);
  const labelOf = (index: number) => t('Bar {bar}', { bar: bars[index].bar });
  const ticks = bars.length
    ? [0, Math.round((bars.length - 1) / 2), bars.length - 1].filter((v, i, all) => all.indexOf(v) === i)
    : [];

  const choose = (index: number) => {
    setSelected(index);
    seek(mediaOf(index));
  };
  const withHand = (index: number, at: number | null) => [
    ...fixed.filter((f) => !sameTime(f.score, bars[index].time)),
    ...(at === null ? [] : [{ score: bars[index].time, media: Math.max(0, at) }]),
  ];
  const beatLength = (index: number) => {
    const next = index + 1 < bars.length ? mediaOf(index + 1) : mediaOf(index) + barLength;
    return (next - mediaOf(index)) / Math.max(1, doc.meter?.numerator ?? 4);
  };

  const pick = selected !== null && selected < bars.length ? selected : null;
  const pickState = pick !== null ? stateOf(bars[pick]) : null;

  return (
    <div className="autosync">
      <div className="autosync-result">
        <CircleCheck size={22} className="autosync-ok" aria-hidden="true" />
        <div className="autosync-result-body">
          <strong>{t('{count} bars placed', { count: sync.anchors.length })}</strong>
          <div className="autosync-facts">
            <span>{tuningText(auto.transpose, auto.tuningCents)}</span>
            {auto.onBeats && (
              <span>
                {auto.stems.includes('drums') ? t('Bars on the beats of the drums') : t('Bars on the beats')}
              </span>
            )}
            <span>
              {auto.stems.length
                ? t('Compared with: {tracks}', { tracks: stemList(auto.stems) })
                : t('Compared with the whole recording')}
            </span>
            {fixed.length > 0 && <span>{t('{count} anchors set by hand', { count: fixed.length })}</span>}
          </div>
          {progress}
          {failure}
        </div>
        <div className="autosync-result-actions">
          <button className="button subtle small" disabled={busy} onClick={() => void run(fixed)}>
            {t('Calculate again')}
          </button>
          <button className="button subtle small" disabled={busy} onClick={onReset}>
            {t('Reset')}
          </button>
          {fromWizard && wizardNext && !busy && !error && (
            <button className="button light small" onClick={wizardNext.run}>
              {wizardNext.label}
            </button>
          )}
        </div>
      </div>

      <div className="autosync-strip-head">
        <strong>{t('Bars in the song')}</strong>
        <div className="autosync-legend">
          <span>
            <i className="sure" />
            {t('sure')}
          </span>
          <span>
            <i className="check" />
            {t('please check')}
          </span>
          <span>
            <i className="gap" />
            {t('no counterpart')}
          </span>
          <span>
            <i className="hand" />
            {t('by hand')}
          </span>
        </div>
      </div>
      <div className="autosync-strip">
        {bars.map((bar, index) => {
          const state = stateOf(bar);
          const label = `${labelOf(index)} · ${formatTime(mediaOf(index))} · ${
            state === 'hand' ? t('by hand') : state === 'check' ? t('please check') : t('sure')
          }`;
          return (
            <button
              key={index}
              className={`autosync-bar ${state}${index === pick ? ' selected' : ''}`}
              title={label}
              aria-label={label}
              aria-pressed={index === pick}
              onClick={() => choose(index)}
            >
              {state === 'hand' && <MapPin size={10} aria-hidden="true" />}
            </button>
          );
        })}
        {tail > 0 && (
          <button
            className="autosync-bar gap"
            style={{ flexGrow: tail / Math.max(0.5, barLength) }}
            title={t('Recording without notes: {from}–{to}', {
              from: formatTime(notesEnd),
              to: formatTime(songDuration),
            })}
            aria-label={t('Recording without notes')}
            onClick={() => seek(notesEnd, true)}
          />
        )}
      </div>
      <div className="autosync-ticks">
        {ticks.map((index) => (
          <span key={index}>
            {labelOf(index)} · {formatTime(mediaOf(index))}
          </span>
        ))}
        {tail > 0 && <span>{t('End {time}', { time: formatTime(songDuration) })}</span>}
      </div>
      <p className="muted autosync-tip">{t('Tap a bar: the recording jumps there, to listen and check.')}</p>

      {pick !== null && (
        <div className="autosync-fix">
          <div className="autosync-fix-head">
            <strong>
              {t('{bar} starts in the recording at {time}', {
                bar: labelOf(pick),
                time: formatTime(mediaOf(pick)),
              })}
            </strong>
            <span className={`autosync-state ${pickState}`}>
              {pickState === 'hand'
                ? t('set by hand')
                : pickState === 'check'
                  ? t('please check')
                  : t('sure')}
            </span>
          </div>
          {following && (
            <span className="muted">
              {t('Recording at {time}', { time: formatTime(mediaTimeAt(sync, time)) })}
            </span>
          )}
          <div className="autosync-fix-actions">
            <button className="button subtle small" onClick={() => seek(mediaOf(pick) - 2, true)}>
              <Play size={13} aria-hidden="true" /> {t('Listen from shortly before')}
            </button>
            <button
              className="button light small"
              disabled={busy}
              title={t('Pause the recording exactly where the bar begins, then press.')}
              onClick={() => void run(withHand(pick, media.current?.currentTime ?? mediaOf(pick)))}
            >
              <MapPin size={13} aria-hidden="true" /> {t('{bar} starts here', { bar: labelOf(pick) })}
            </button>
            <button
              className="button subtle small"
              disabled={busy}
              onClick={() => void run(withHand(pick, mediaOf(pick) - beatLength(pick)))}
            >
              {t('One beat earlier')}
            </button>
            <button
              className="button subtle small"
              disabled={busy}
              onClick={() => void run(withHand(pick, mediaOf(pick) + beatLength(pick)))}
            >
              {t('One beat later')}
            </button>
            {pickState === 'hand' && (
              <button
                className="button subtle small"
                disabled={busy}
                onClick={() => void run(withHand(pick, null))}
              >
                {t('Remove the anchor set by hand')}
              </button>
            )}
          </div>
          <p className="muted">
            {t(
              'Your anchor stays fixed. The rest is then calculated again so that it goes through this bar; the bars around it follow.',
            )}
          </p>
        </div>
      )}

      {(places.length > 0 || auto.gaps.length > 0 || tail > 0) && (
        <div className="autosync-places">
          <strong>{t('Places to check')}</strong>
          <ul>
            {places.map((place) => (
              <li key={`c${place.score}`}>
                <i className="check" />
                <span>
                  {place.fromBar === place.toBar
                    ? t('Bar {bar}', { bar: place.fromBar })
                    : t('Bars {from}–{to}', { from: place.fromBar, to: place.toBar })}
                </span>
                <span className="muted">{formatTime(mediaTimeAt(sync, place.score))}</span>
                <span>{t(REASONS[place.reason])}</span>
                <button
                  className="button subtle small"
                  onClick={() => seek(mediaTimeAt(sync, place.score) - 1, true)}
                >
                  {t('Listen')}
                </button>
              </li>
            ))}
            {auto.gaps.map((gap) => (
              <li key={`g${gap.scoreStart}:${gap.mediaStart}`}>
                <i className="gap" />
                <span>{formatTime(gap.mediaStart)}</span>
                <span className="muted">
                  {formatTime(gap.mediaEnd - gap.mediaStart)} {t('long')}
                </span>
                <span>
                  {gap.kind === 'extraInRecording'
                    ? t('The recording has more here than the notes; the notes wait.')
                    : t('The recording leaves out notes here.')}
                </span>
                <button className="button subtle small" onClick={() => seek(gap.mediaStart - 1, true)}>
                  {t('Listen')}
                </button>
              </li>
            ))}
            {tail > 0 && (
              <li>
                <i className="gap" />
                <span>{t('After the last bar')}</span>
                <span className="muted">{formatTime(notesEnd)}</span>
                <span>
                  {t('The recording goes on for {seconds} s without notes.', {
                    seconds: tail.toLocaleString(undefined, { maximumFractionDigits: 1 }),
                  })}
                </span>
                <button className="button subtle small" onClick={() => seek(notesEnd - 1, true)}>
                  {t('Listen')}
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
