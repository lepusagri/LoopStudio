import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { formatTime, validLoop, type Loop } from './music';
import { loopColor } from './loopColors';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { moveMarker, pointerTime, type Range } from './timelineRange';
import { barSeconds, beatSeconds, exactBars, moveRange, snapRange } from './tempo';
import type { LoopRhythm } from './music';
import { t } from './i18n';

type Props = Range & {
  peaks: number[];
  duration: number;
  clock: PlaybackClock;
  looping: boolean;
  waveState: string;
  disabled: boolean;
  loops?: Loop[];
  selectedLoopId?: string | null;
  onChooseLoop?: (loop: Loop) => void;
  /** Tempo for the bar grid and snapping; without BPM there is no grid. */
  rhythm?: Pick<LoopRhythm, 'bpm' | 'beatsPerBar' | 'beatUnit'> | null;
  snap?: boolean;
  onSeek: (time: number) => void;
  /** `moved` says which marker changed; 'both' moves the whole loop. */
  onRange: (range: Range, moved: 'a' | 'b' | 'both') => void;
};
type Marker = 'a' | 'b' | 'both';
type Drag = { pointer: number; marker: Marker; range: Range; from: number };
export function Timeline({
  peaks,
  duration,
  clock,
  a,
  b,
  looping,
  waveState,
  disabled,
  loops = [],
  selectedLoopId = null,
  onChooseLoop,
  rhythm = null,
  snap = false,
  onSeek,
  onRange,
}: Props) {
  const time = usePlaybackTime(clock);
  const waveform = useRef<HTMLDivElement>(null),
    dragging = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Range | null>(null);
  useEffect(() => {
    dragging.current = null;
    setPreview(null);
  }, [a, b, duration, disabled]);
  const range = preview ?? { a, b },
    valid = validLoop(range.a, range.b, duration);
  const selectionId = useId();
  const bars = peaks.map((peak, i) => (
    <rect
      key={i}
      x={(i / peaks.length) * 1000}
      y={31 - Math.max(1, peak * 27)}
      width={(1000 / peaks.length) * 0.65}
      height={Math.max(2, peak * 54)}
      rx="0.5"
    />
  ));
  function at(event: PointerEvent) {
    const box = waveform.current!.getBoundingClientRect();
    return pointerTime(event.clientX, box.left, box.width, duration);
  }
  /** The range after a drag; marker drags snap to whole bars unless Alt is held. */
  function dragged(drag: Drag, time: number, free: boolean): Range {
    if (drag.marker === 'both') return moveRange(drag.range, time - drag.from, duration);
    const next = moveMarker(drag.range, drag.marker, time, duration);
    return snap && rhythm && !free ? snapRange(next, drag.marker, rhythm, duration) : next;
  }
  function start(event: PointerEvent<HTMLButtonElement>, marker: Marker) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = { pointer: event.pointerId, marker, range: { a, b }, from: at(event) };
    setPreview({ a, b });
  }
  function cancel() {
    dragging.current = null;
    setPreview(null);
  }
  function move(event: PointerEvent<HTMLButtonElement>, finish = false) {
    const drag = dragging.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const next = dragged(drag, at(event), event.altKey);
    if (finish) {
      dragging.current = null;
      setPreview(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      if (next.a !== a || next.b !== b) onRange(next, drag.marker);
    } else setPreview(next);
  }
  const length = valid ? range.b! - range.a! : null;
  const barCount = length !== null && rhythm ? exactBars(length, rhythm) : null;
  const lengthText =
    length === null
      ? ''
      : `${length.toFixed(2)} s${barCount !== null ? ` · ${t('{bars} bars', { bars: barCount })}` : ''}`;
  // Bar and beat lines from A, as long as they stay readable.
  const bar = rhythm ? barSeconds(rhythm) : null,
    beat = rhythm ? beatSeconds(rhythm) : null;
  const grid: { time: number; downbeat: boolean }[] = [];
  if (valid && bar && beat && duration > 0) {
    const showBeats = (beat / duration) * 1000 > 6;
    const step = showBeats ? beat : bar;
    const perBar = showBeats ? rhythm!.beatsPerBar : 1;
    for (let i = 1; range.a! + i * step < range.b! - 1e-3 && grid.length < 400; i++)
      grid.push({ time: range.a! + i * step, downbeat: i % perBar === 0 });
  }
  return (
    <div className="timeline-wrap">
      <div className="time-labels">
        <span>{formatTime(time)}</span>
        <span>
          {preview
            ? `${formatTime(range.a ?? 0)} – ${formatTime(range.b ?? duration)} · ${lengthText}`
            : waveState || (valid ? `Loop · ${lengthText}` : t('YOUR PASSAGE IN VIEW'))}
        </span>
        <span>{formatTime(duration)}</span>
      </div>
      {loops.length > 0 && duration > 0 && (
        <div className="loop-lane" aria-label={t('Saved loops')}>
          {loops.map((loop, index) => (
            <button
              key={loop.id}
              type="button"
              className={`lane-loop ${loop.id === selectedLoopId ? 'selected' : ''}`}
              aria-pressed={loop.id === selectedLoopId}
              disabled={disabled}
              title={`${loop.name} · ${formatTime(loop.start)} – ${formatTime(loop.end)}`}
              style={{
                left: `${(Math.max(0, loop.start) / duration) * 100}%`,
                width: `${(Math.max(0, Math.min(duration, loop.end) - Math.max(0, loop.start)) / duration) * 100}%`,
                ['--loop-color' as string]: loopColor(index),
              }}
              onClick={() => onChooseLoop?.(loop)}
            >
              <span>{loop.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="waveform" ref={waveform}>
        <svg viewBox="0 0 1000 62" preserveAspectRatio="none" aria-hidden="true">
          {peaks.length ? (
            <>
              <g fill="#455e50">{bars}</g>
              {valid && (
                <>
                  <defs>
                    <clipPath id={selectionId}>
                      <rect
                        x={(range.a! / duration) * 1000}
                        y="0"
                        width={((range.b! - range.a!) / duration) * 1000}
                        height="62"
                      />
                    </clipPath>
                  </defs>
                  <g fill="#bbef8d" clipPath={`url(#${selectionId})`}>
                    {bars}
                  </g>
                </>
              )}
            </>
          ) : (
            <line x1="0" x2="1000" y1="31" y2="31" stroke="#455e50" strokeWidth="2" />
          )}
        </svg>
        {valid && (
          <div
            className={`loop-region ${looping ? '' : 'inactive'}`}
            style={{
              left: `${(range.a! / duration) * 100}%`,
              width: `${((range.b! - range.a!) / duration) * 100}%`,
            }}
          />
        )}
        {grid.map((line) => (
          <i
            key={line.time}
            className={`bar-line ${line.downbeat ? 'downbeat' : ''}`}
            style={{ left: `${(line.time / duration) * 100}%` }}
            aria-hidden="true"
          />
        ))}
        {valid && (
          <button
            type="button"
            role="slider"
            className="loop-grip"
            aria-label={t('Move the whole loop')}
            aria-valuemin={0}
            aria-valuemax={Math.max(0, duration - (range.b! - range.a!))}
            aria-valuenow={range.a!}
            aria-valuetext={`${formatTime(range.a!)} – ${formatTime(range.b!)}`}
            title={t(
              'Drag to move the whole loop; the length stays the same. Arrow keys: 10 ms, with Shift: one beat.',
            )}
            disabled={disabled || duration < 0.1}
            style={{
              left: `${(range.a! / duration) * 100}%`,
              width: `${((range.b! - range.a!) / duration) * 100}%`,
            }}
            onPointerDown={(event) => start(event, 'both')}
            onPointerMove={(event) => move(event)}
            onPointerUp={(event) => move(event, true)}
            onPointerCancel={cancel}
            onLostPointerCapture={cancel}
            onKeyDown={(event) => {
              const direction = ['ArrowLeft', 'ArrowDown'].includes(event.key)
                ? -1
                : ['ArrowRight', 'ArrowUp'].includes(event.key)
                  ? 1
                  : 0;
              if (!direction) return;
              event.preventDefault();
              event.stopPropagation();
              const step = event.shiftKey ? (beat ?? 0.1) : 0.01;
              onRange(moveRange({ a, b }, direction * step, duration), 'both');
            }}
          >
            <span aria-hidden="true">⟷</span>
          </button>
        )}
        <div className="playhead" style={{ left: `${(time / (duration || 1)) * 100}%` }} />
        <input
          className="seek"
          aria-label={t('Playback position')}
          type="range"
          min="0"
          max={duration || 1}
          step="0.01"
          value={Math.min(time, duration || 1)}
          onChange={(event) => onSeek(+event.target.value)}
        />
        {(['a', 'b'] as const).map(
          (marker) =>
            range[marker] !== null && (
              <button
                key={marker}
                type="button"
                role="slider"
                className={`loop-marker ${marker === 'b' ? 'b-marker' : ''}`}
                aria-label={marker === 'a' ? t('Move loop start A') : t('Move loop end B')}
                aria-valuemin={marker === 'a' ? 0 : (a ?? 0) + 0.1}
                aria-valuemax={marker === 'b' ? duration : (b ?? duration) - 0.1}
                aria-valuenow={range[marker]!}
                aria-valuetext={formatTime(range[marker]!)}
                title={`${marker.toUpperCase()} · ${formatTime(range[marker]!)} · ${
                  snap && bar ? t('drag; snaps to whole bars (Alt: free)') : t('drag with the mouse')
                }`}
                disabled={disabled || duration < 0.1}
                style={{ left: `${(range[marker]! / (duration || 1)) * 100}%` }}
                onPointerDown={(event) => start(event, marker)}
                onPointerMove={(event) => move(event)}
                onPointerUp={(event) => move(event, true)}
                onPointerCancel={cancel}
                onLostPointerCapture={cancel}
                onKeyDown={(event) => {
                  const current = range[marker]!;
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    dragging.current = null;
                    setPreview(null);
                    return;
                  }
                  const target =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? duration
                        : ['ArrowLeft', 'ArrowDown'].includes(event.key)
                          ? current - (event.shiftKey ? 1 : 0.1)
                          : ['ArrowRight', 'ArrowUp'].includes(event.key)
                            ? current + (event.shiftKey ? 1 : 0.1)
                            : null;
                  if (target === null) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onRange(moveMarker({ a, b }, marker, target, duration), marker);
                }}
              >
                <span>{marker.toUpperCase()}</span>
              </button>
            ),
        )}
      </div>
    </div>
  );
}

/** Large current position and length next to the play button. */
export function PlaybackTime({ clock, duration }: { clock: PlaybackClock; duration: number }) {
  const time = usePlaybackTime(clock);
  return (
    <span className="playback-time" aria-label={t('Playback position')}>
      <strong>{formatTime(time)}</strong>
      <small> / {formatTime(duration)}</small>
    </span>
  );
}
