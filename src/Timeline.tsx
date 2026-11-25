import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { formatTime, validLoop, type Loop } from './music';
import { loopColor } from './loopColors';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { moveMarker, pointerTime, type Range } from './timelineRange';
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
  onSeek: (time: number) => void;
  onRange: (range: Range) => void;
};
type Drag = { pointer: number; marker: 'a' | 'b'; range: Range };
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
  function move(event: PointerEvent<HTMLButtonElement>, finish = false) {
    const drag = dragging.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const next = moveMarker(drag.range, drag.marker, at(event), duration);
    if (finish) {
      dragging.current = null;
      setPreview(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      if (next.a !== a || next.b !== b) onRange(next);
    } else setPreview(next);
  }
  return (
    <div className="timeline-wrap">
      <div className="time-labels">
        <span>{formatTime(time)}</span>
        <span>
          {preview
            ? `${formatTime(range.a ?? 0)} – ${formatTime(range.b ?? duration)}`
            : waveState ||
              (looping && valid ? `Loop · ${formatTime(range.b! - range.a!)}` : t('YOUR PASSAGE IN VIEW'))}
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
            className="loop-region"
            style={{
              left: `${(range.a! / duration) * 100}%`,
              width: `${((range.b! - range.a!) / duration) * 100}%`,
            }}
          />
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
                title={`${marker.toUpperCase()} · ${formatTime(range[marker]!)} · ${t('drag with the mouse')}`}
                disabled={disabled || duration < 0.1}
                style={{ left: `${(range[marker]! / (duration || 1)) * 100}%` }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.focus();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  dragging.current = { pointer: event.pointerId, marker, range: { a, b } };
                  setPreview({ a, b });
                }}
                onPointerMove={(event) => move(event)}
                onPointerUp={(event) => move(event, true)}
                onPointerCancel={() => {
                  dragging.current = null;
                  setPreview(null);
                }}
                onLostPointerCapture={() => {
                  dragging.current = null;
                  setPreview(null);
                }}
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
                  onRange(moveMarker({ a, b }, marker, target, duration));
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
