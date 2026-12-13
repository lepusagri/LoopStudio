import { validLoop, type LoopRhythm } from './music';
import { beatSeconds, exactBars, moveRange, validBpm } from './tempo';
import type { Range } from './timelineRange';
import { t } from './i18n';

/** The loop's length and four steps that move the whole loop, keeping its length. */
export function LoopShift({
  a,
  b,
  duration,
  rhythm,
  onMove,
}: {
  a: number | null;
  b: number | null;
  duration: number;
  rhythm: Pick<LoopRhythm, 'bpm' | 'beatUnit' | 'beatsPerBar'>;
  onMove: (range: Range) => void;
}) {
  if (!validLoop(a, b, duration) || a === null || b === null) return null;
  const bars = exactBars(b - a, rhythm);
  const beat = beatSeconds(rhythm) ?? 0.1;
  const steps = [
    [-beat, validBpm(rhythm.bpm) ? t('1 beat earlier') : t('0.1 s earlier'), '‹‹'],
    [-0.01, t('10 ms earlier'), '‹'],
    [0.01, t('10 ms later'), '›'],
    [beat, validBpm(rhythm.bpm) ? t('1 beat later') : t('0.1 s later'), '››'],
  ] as const;
  return (
    <div className="loop-shift" role="group" aria-label={t('Move the whole loop')}>
      <span className="loop-length" title={t('Loop length')}>
        {(b - a).toFixed(2)} s{bars !== null && ` · ${t('{bars} bars', { bars })}`}
      </span>
      {steps.map(([delta, label, symbol]) => (
        <button
          key={symbol}
          className="icon-button"
          title={t('Move the whole loop: {step}', { step: label })}
          aria-label={t('Move the whole loop: {step}', { step: label })}
          onClick={() => onMove(moveRange({ a, b }, delta, duration))}
        >
          {symbol}
        </button>
      ))}
    </div>
  );
}
