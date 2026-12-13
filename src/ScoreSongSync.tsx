import { useMemo, useState, type RefObject } from 'react';
import { MapPin, Trash2 } from 'lucide-react';
import { AutoSyncPanel } from './AutoSyncPanel';
import { Fold } from './Fold';
import type { AutoSyncSource } from './scoreAutoSync';
import { formatTime } from './music';
import type { ScoreDocument } from './ScoreStudio';
import {
  barAt,
  cleanAnchors,
  mediaTimeAt,
  nearestBar,
  overallRate,
  rateForLength,
  rateForTempo,
  syncStart,
  validRate,
  withAnchor,
  withoutAnchor,
  withRate,
  withStart,
  type ScoreBar,
  type ScoreSync,
} from './scoreSync';
import { t } from './i18n';

const EMPTY: ScoreSync = { rate: 1, anchors: [] };
const number = (value: number, digits = 1) =>
  value.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Played bars of the score; derived from tempo and meter for older scores without bar data. */
export function scoreBars(doc: ScoreDocument): ScoreBar[] {
  if (doc.bars?.length) return doc.bars;
  if (doc.variableTiming || !(doc.bpm > 0)) return [];
  const meter = doc.meter ?? { numerator: 4, denominator: 4 },
    length = (meter.numerator * (4 / meter.denominator) * 60) / doc.bpm;
  if (!(length > 0)) return [];
  const count = Math.min(4096, Math.ceil(doc.duration / length - 1e-6));
  return Array.from({ length: count }, (_, i) => ({ time: i * length, bar: i + 1 }));
}

export function ScoreSongSync({
  doc,
  media,
  time,
  songDuration,
  songBpm,
  following,
  onFollow,
  onChange,
  autoSource,
  onSeparateSong,
  wizardNext,
}: {
  wizardNext?: import('./wizardStart').WizardNext;
  doc: ScoreDocument;
  media: RefObject<HTMLMediaElement | null>;
  /** Current position in the score (seconds at the file tempo). */
  time: number;
  songDuration: number;
  songBpm?: number | null;
  following: boolean;
  onFollow: (follow: boolean) => void;
  /** `follow`: the notes follow the recording from now on (an automatic sync was applied). */
  onChange: (sync: ScoreSync | undefined, options?: { follow?: boolean }) => void;
  /** What the automatic sync listens to; none where it cannot run (browser). */
  autoSource?: AutoSyncSource | null;
  onSeparateSong?: () => void;
}) {
  const sync = doc.recordingSync ?? EMPTY,
    configured = !!doc.recordingSync,
    anchors = cleanAnchors(sync.anchors),
    byAnchors = anchors.length >= 2,
    rate = overallRate(sync),
    start = syncStart(sync),
    fileBpm = doc.bpm > 0 ? doc.bpm : 120;
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const [chosenBar, setChosenBar] = useState<number | null>(null);
  const nearest = nearestBar(bars, time),
    suggestedBar = nearest ? bars.indexOf(nearest) : 0;
  const barIndex = chosenBar !== null && chosenBar < bars.length ? chosenBar : suggestedBar;
  const occurrence = (index: number) =>
    bars.slice(0, index + 1).filter((bar) => bar.bar === bars[index].bar).length;
  const barLabel = (index: number) =>
    occurrence(index) > 1
      ? t('Bar {bar} ({n}. time)', { bar: bars[index].bar, n: occurrence(index) })
      : t('Bar {bar}', { bar: bars[index].bar });
  const labelFor = (scoreTime: number) => {
    const bar = barAt(bars, scoreTime),
      index = bar ? bars.indexOf(bar) : -1;
    return index >= 0 && Math.abs(bars[index].time - scoreTime) < 0.02
      ? barLabel(index)
      : t('Notes at {time}', { time: formatTime(scoreTime) });
  };

  const notesEnd = mediaTimeAt(sync, doc.duration),
    endGap = songDuration > 0 ? notesEnd - songDuration : 0,
    lengthHint = songDuration > 1 ? doc.duration / Math.max(1, songDuration - start) - 1 : 0;
  const tempoRate = rateForTempo(fileBpm, songBpm),
    lengthRate = rateForLength(doc.duration, songDuration, start);
  const mediaNow = () => media.current?.currentTime ?? 0;
  // A change by hand ends what the automatic sync found (its bar states no longer apply).
  const change = (next: ScoreSync) => onChange({ rate: next.rate, anchors: next.anchors });
  const auto = doc.recordingSync?.auto;

  const status = !configured
    ? Math.abs(lengthHint) > 0.01 && songDuration > 0
      ? lengthHint > 0
        ? t('Notes {percent} % longer than the song', { percent: number(lengthHint * 100) })
        : t('Notes {percent} % shorter than the song', { percent: number(-lengthHint * 100) })
      : t('Not adjusted')
    : following
      ? auto
        ? auto.fixed.length
          ? t('Follows the recording · {count} anchors by hand', { count: auto.fixed.length })
          : t('Follows the recording · automatic')
        : t('Follows the recording')
      : t('Adjusted');

  const manualControls = (
    <>
      <div className="score-controls">
        <label>
          {t('First bar starts at')}{' '}
          <input
            aria-label={t('First bar starts at')}
            type="number"
            min="0"
            step=".01"
            value={Math.round(start * 100) / 100}
            onChange={(e) => {
              const value = +e.target.value;
              if (Number.isFinite(value) && value >= 0) change(withStart(sync, value));
            }}
          />{' '}
          s
        </label>
        <button
          className="button subtle small"
          title={t('Press while the recording plays, exactly when the first bar begins.')}
          onClick={() => change(withStart(sync, mediaNow()))}
        >
          <MapPin size={14} aria-hidden="true" /> {t('Set here')}
        </button>
      </div>
      <div className="score-controls">
        <label>
          {t('Tempo')}{' '}
          <input
            aria-label={t('Tempo of the notes in BPM')}
            type="number"
            min={Math.round(fileBpm * 0.5)}
            max={Math.round(fileBpm * 2)}
            step=".1"
            disabled={byAnchors}
            value={Math.round(fileBpm * rate * 10) / 10}
            onChange={(e) => {
              const next = +e.target.value / fileBpm;
              if (validRate(next)) change(withRate(sync, next));
            }}
          />{' '}
          BPM
        </label>
        <input
          aria-label={t('Tempo of the notes in percent')}
          className="song-sync-rate"
          type="range"
          min="0.85"
          max="1.15"
          step="0.001"
          disabled={byAnchors}
          value={Math.min(1.15, Math.max(0.85, rate))}
          onChange={(e) => change(withRate(sync, +e.target.value))}
        />
        {!byAnchors && tempoRate && (
          <button className="button subtle small" onClick={() => change(withRate(sync, tempoRate))}>
            {t('Use song tempo ({bpm} BPM)', { bpm: number(fileBpm * tempoRate) })}
          </button>
        )}
        {!byAnchors && lengthRate && (
          <button
            className="button subtle small"
            title={t('The notes end exactly when the recording ends. Intro and outro make this approximate.')}
            onClick={() => change(withRate(sync, lengthRate))}
          >
            {t('Fit to song length')}
          </button>
        )}
        {byAnchors && <span>{t('Calculated from the anchors.')}</span>}
      </div>

      <div className="score-controls song-sync-anchor">
        <span>{t('Anchor:')}</span>
        {bars.length > 0 && (
          <select
            aria-label={t('Bar for the anchor')}
            value={barIndex}
            onChange={(e) => setChosenBar(+e.target.value)}
          >
            {bars.map((_, index) => (
              <option key={index} value={index}>
                {barLabel(index)}
              </option>
            ))}
          </select>
        )}
        <button
          className="button subtle small"
          title={t('Pause the recording where the chosen bar begins, then set the anchor.')}
          onClick={() => {
            const scoreTime = bars.length ? bars[barIndex].time : time;
            change(withAnchor(sync, { score: scoreTime, media: mediaNow() }));
            setChosenBar(null);
          }}
        >
          <MapPin size={14} aria-hidden="true" /> {t('Set anchor at the recording position')}
        </button>
        {doc.gpSyncPoints?.length ? (
          <button
            className="button subtle small"
            onClick={() => change({ rate: sync.rate, anchors: doc.gpSyncPoints! })}
          >
            {t('Use the {count} sync points from Guitar Pro', { count: doc.gpSyncPoints.length })}
          </button>
        ) : null}
      </div>
      {anchors.length > 0 && (
        <table className="song-sync-anchors">
          <tbody>
            {anchors.map((anchor, index) => {
              const previous = anchors[index - 1];
              const segment = previous
                ? (anchor.score - previous.score) / (anchor.media - previous.media)
                : null;
              return (
                <tr key={`${anchor.score}:${anchor.media}`}>
                  <td>{labelFor(anchor.score)}</td>
                  <td>{formatTime(anchor.media)}</td>
                  <td>
                    {segment
                      ? t('{bpm} BPM up to here', { bpm: number(fileBpm * segment) })
                      : index === 0 && anchors.length === 1
                        ? t('Start point')
                        : ''}
                  </td>
                  <td>
                    <button
                      className="icon-button"
                      aria-label={t('Remove anchor')}
                      title={t('Remove anchor')}
                      onClick={() => change(withoutAnchor(sync, index))}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );

  return (
    <Fold
      id="score-song-sync"
      defaultOpen={!configured}
      className="score-sync score-song-sync"
      title={t('Sync with the whole song')}
      meta={status}
    >
      <div className="song-sync-metrics">
        <div>
          <span>{t('Notes (file)')}</span>
          <strong>{formatTime(doc.duration)}</strong>
          <span>
            {t('{bars} bars · {bpm} BPM', { bars: doc.barCount ?? bars.length, bpm: number(fileBpm, 0) })}
            {doc.variableTiming ? ` · ${t('tempo changes')}` : ''}
          </span>
        </div>
        <div>
          <span>{t('Song')}</span>
          <strong>{songDuration > 0 ? formatTime(songDuration) : '–'}</strong>
          <span>{t('First bar at {time}', { time: formatTime(start) })}</span>
        </div>
        <div>
          <span>{t('Notes end in the recording at')}</span>
          <strong>{formatTime(notesEnd)}</strong>
          <span className={Math.abs(endGap) > 1 ? 'song-sync-warn' : undefined}>
            {songDuration > 0
              ? endGap >= 0
                ? t('{seconds} s after the song ends', { seconds: number(endGap) })
                : t('{seconds} s before the song ends', { seconds: number(-endGap) })
              : ''}
          </span>
        </div>
        <div>
          <span>{t('Tempo of the notes')}</span>
          <strong>{number(fileBpm * rate)} BPM</strong>
          <span>{t('{percent} % of the file tempo', { percent: number(rate * 100) })}</span>
        </div>
      </div>

      {autoSource && (
        <AutoSyncPanel
          doc={doc}
          sync={doc.recordingSync}
          bars={bars}
          media={media}
          time={time}
          following={following}
          songDuration={songDuration}
          source={autoSource}
          onSeparateSong={onSeparateSong}
          wizardNext={wizardNext}
          onApply={(next) => onChange(next, { follow: true })}
          onReset={() => onChange(undefined)}
        />
      )}
      {autoSource ? (
        <Fold
          id="score-song-sync-manual"
          defaultOpen={configured && !auto}
          className="autosync-manual"
          title={t('Set by hand')}
          meta={byAnchors ? t('{count} anchors', { count: anchors.length }) : t('Start point and tempo')}
        >
          {manualControls}
        </Fold>
      ) : (
        manualControls
      )}
      <div className="score-controls">
        <button className="button subtle" onClick={() => onFollow(!following)}>
          {following ? t('Unlink') : t('Follow recording')}
        </button>
        {configured && !(autoSource && auto) && (
          <button className="button subtle" onClick={() => onChange(undefined)}>
            {t('Reset')}
          </button>
        )}
        <span className="muted">
          {t('The notes follow the whole recording. The score file stays unchanged.')}
        </span>
      </div>
    </Fold>
  );
}
