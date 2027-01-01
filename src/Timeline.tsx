import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { ChevronFirst, Grid3x3, Maximize2, Minus, Plus, ScanSearch } from 'lucide-react';
import { formatTime, validLoop, type Loop } from './music';
import { loopColor } from './loopColors';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { moveMarker, pointerTime, type Range } from './timelineRange';
import { beatSeconds, exactBars, moveRange, snapRange } from './tempo';
import {
  centerView,
  clampView,
  followView,
  fullView,
  gridLines,
  isZoomed,
  loopView,
  panView,
  visiblePeaks,
  zoomView,
  type View,
} from './waveView';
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
  /** Solo sections taken over by guitarists: a tap jumps there, a double tap makes them the A/B. */
  marks?: { id: string; start: number; end: number; label: string }[];
  /** Tempo for the bar grid and snapping; without BPM there is no grid. */
  rhythm?: Pick<LoopRhythm, 'bpm' | 'beatsPerBar' | 'beatUnit'> | null;
  snap?: boolean;
  onSeek: (time: number) => void;
  /** Back to the very beginning of the song. */
  onSongStart: () => void;
  /** `moved` says which marker changed; 'both' moves the whole loop. */
  onRange: (range: Range, moved: 'a' | 'b' | 'both') => void;
  /** Increments to request a quick zoom on the current A/B (e.g. from a keyboard shortcut). */
  zoomRequest?: number;
  /** Practice view: no bar grid and no grid switch. */
  practice?: boolean;
  /** Phone: a flat waveform without the zoom tools. */
  compact?: boolean;
};
const GRID_KEY = 'loopstudio.timeline.grid';
function readGrid() {
  try {
    return localStorage.getItem(GRID_KEY) !== '0';
  } catch {
    return true;
  }
}
const COLUMNS = 600;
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
  marks = [],
  rhythm = null,
  snap = false,
  onSeek,
  onSongStart,
  onRange,
  zoomRequest = 0,
  practice = false,
  compact = false,
}: Props) {
  const playbackTime = usePlaybackTime(clock);
  const waveform = useRef<HTMLDivElement>(null),
    dragging = useRef<Drag | null>(null);
  const [showGrid, setShowGrid] = useState(readGrid);
  // Position while the playhead is dragged; the recording is seeked along the way.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubbing = useRef<{ pointer: number; sent: number } | null>(null);
  const time = scrub ?? playbackTime;
  const [preview, setPreview] = useState<Range | null>(null);
  // Zoomed part of the recording; null shows everything.
  const [zoom, setZoom] = useState<View | null>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    dragging.current = null;
    setPreview(null);
  }, [a, b, duration, disabled]);
  const range = preview ?? { a, b },
    valid = validLoop(range.a, range.b, duration);
  const view = zoom ? clampView(zoom, duration) : fullView(duration);
  const zoomed = isZoomed(view, duration);
  const span = view.end - view.start || 1;
  /** Position in percent of the visible part. */
  const x = (time: number) => ((time - view.start) / span) * 100;
  const selectionId = useId();
  const columns = visiblePeaks(peaks, duration, view, COLUMNS);
  const bars = columns.map((peak, i) => (
    <rect
      key={i}
      x={(i / COLUMNS) * 1000}
      y={31 - Math.max(1, peak * 27)}
      width={(1000 / COLUMNS) * 0.65}
      height={Math.max(2, peak * 54)}
      rx="0.5"
    />
  ));
  function at(event: { clientX: number }) {
    const box = waveform.current!.getBoundingClientRect();
    return view.start + pointerTime(event.clientX, box.left, box.width, span);
  }
  /** Click, tap or drag anywhere on the waveform: the playhead goes exactly there. */
  function scrubStart(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !(duration > 0)) return;
    const position = Math.max(0, Math.min(duration, at(event)));
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubbing.current = { pointer: event.pointerId, sent: performance.now() };
    setScrub(position);
    onSeek(position);
  }
  function scrubMove(event: PointerEvent<HTMLDivElement>, finish = false) {
    const drag = scrubbing.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const position = Math.max(0, Math.min(duration, at(event)));
    const now = performance.now();
    // Seeking a video on every pointer move stutters; send at most every 80 ms while dragging.
    if (finish || now - drag.sent > 80) {
      drag.sent = now;
      onSeek(position);
    }
    if (finish) {
      scrubbing.current = null;
      setScrub(null);
    } else setScrub(position);
  }
  function scrubCancel() {
    scrubbing.current = null;
    setScrub(null);
  }
  // Width for the grid density; the waveform itself scales with the SVG.
  useEffect(() => {
    const element = waveform.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth || 1000));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Ctrl/Cmd + wheel zooms at the pointer; the wheel pans while zoomed in.
  const latest = useRef({ view, zoomed, duration });
  latest.current = { view, zoomed, duration };
  useEffect(() => {
    const element = waveform.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      const { view, zoomed, duration } = latest.current;
      if (!(duration > 0)) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const box = element!.getBoundingClientRect();
        const anchor = view.start + ((event.clientX - box.left) / box.width) * (view.end - view.start);
        setZoom(zoomView(view, event.deltaY < 0 ? 1.25 : 0.8, anchor, duration));
      } else if (zoomed) {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (!delta) return;
        event.preventDefault();
        setZoom(panView(view, (delta / element!.clientWidth) * (view.end - view.start), duration));
      }
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);
  // Follow the playhead while zoomed in.
  useEffect(() => {
    if (zoom && (time < view.start || time > view.end)) setZoom(followView(view, time, duration));
  }, [time]); // eslint-disable-line react-hooks/exhaustive-deps
  function zoomToLoop() {
    if (validLoop(a, b, duration)) setZoom(loopView(a!, b!, rhythm, duration));
  }
  const lastRequest = useRef(zoomRequest);
  useEffect(() => {
    if (zoomRequest === lastRequest.current) return;
    lastRequest.current = zoomRequest;
    if (zoomed) setZoom(null);
    else zoomToLoop();
  }, [zoomRequest]); // eslint-disable-line react-hooks/exhaustive-deps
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
  // Bar, beat and half-beat lines from A across the visible part, as long as they stay readable.
  const beat = rhythm ? beatSeconds(rhythm) : null;
  const gridOn = showGrid && !practice;
  const grid = gridOn && valid && rhythm ? gridLines(range.a!, range.b!, rhythm, view, width) : [];
  const zoomFactor = duration > 0 ? duration / span : 1;
  return (
    <div className={`timeline-wrap ${compact ? 'compact' : ''}`}>
      <div className="time-labels">
        <span>
          {compact && (
            <button
              className="phone-icon song-start"
              title={t('To the song start (Home)')}
              aria-label={t('To the song start (Home)')}
              disabled={!duration}
              onClick={onSongStart}
            >
              <ChevronFirst size={20} />
            </button>
          )}
          {formatTime(time)}
          {compact && <small> / {formatTime(duration)}</small>}
        </span>
        <span>
          {preview
            ? `${formatTime(range.a ?? 0)} – ${formatTime(range.b ?? duration)} · ${lengthText}`
            : waveState || (valid ? `Loop · ${lengthText}` : t('YOUR PASSAGE IN VIEW'))}
        </span>
        <span className="zoom-tools" hidden={compact}>
          <button
            type="button"
            className="icon-button"
            title={t('Zoom out (Ctrl + mouse wheel)')}
            aria-label={t('Zoom out')}
            disabled={!zoomed}
            onClick={() => setZoom(zoomView(view, 0.5, (view.start + view.end) / 2, duration))}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            title={t('Zoom in (Ctrl + mouse wheel)')}
            aria-label={t('Zoom in')}
            disabled={!(duration > 0) || span <= 0.51}
            onClick={() =>
              setZoom(
                zoomView(
                  view,
                  2,
                  valid && zoomed ? (view.start + view.end) / 2 : valid ? (range.a! + range.b!) / 2 : time,
                  duration,
                ),
              )
            }
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className={`zoom-button ${zoomed ? '' : 'primary'}`}
            title={t('Show the loop with one bar before A and after B (Z)')}
            disabled={!validLoop(a, b, duration)}
            onClick={zoomToLoop}
          >
            <ScanSearch size={14} /> {t('Zoom to loop')}
          </button>
          <button
            type="button"
            className="zoom-button"
            title={t('Back to the whole recording (Z)')}
            disabled={!zoomed}
            onClick={() => setZoom(null)}
          >
            <Maximize2 size={13} />{' '}
            {zoomed
              ? `${t('Whole song')} · ×${zoomFactor < 10 ? zoomFactor.toFixed(1) : Math.round(zoomFactor)}`
              : t('Whole song')}
          </button>
          {!practice && (
            <button
              type="button"
              className={`zoom-button ${showGrid ? 'active' : ''}`}
              aria-pressed={showGrid}
              title={
                rhythm
                  ? t('Show or hide the bar grid in the waveform')
                  : t('The bar grid appears once the song tempo is known.')
              }
              onClick={() => {
                const next = !showGrid;
                setShowGrid(next);
                try {
                  localStorage.setItem(GRID_KEY, next ? '1' : '0');
                } catch {
                  // Not remembering the choice is fine.
                }
              }}
            >
              <Grid3x3 size={13} /> {t('Bar grid')}
            </button>
          )}
          <span className="zoom-end">{formatTime(duration)}</span>
        </span>
      </div>
      {zoomed && (
        <div
          className="zoom-overview"
          title={t('Overview: click to show this part')}
          onPointerDown={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setZoom(centerView(view, ((event.clientX - box.left) / box.width) * duration, duration));
          }}
        >
          {valid && (
            <i
              className="overview-loop"
              style={{
                left: `${(range.a! / duration) * 100}%`,
                width: `${((range.b! - range.a!) / duration) * 100}%`,
              }}
            />
          )}
          <i
            className="overview-window"
            style={{ left: `${(view.start / duration) * 100}%`, width: `${(span / duration) * 100}%` }}
          />
          <i className="overview-playhead" style={{ left: `${(time / duration) * 100}%` }} />
        </div>
      )}
      {loops.length > 0 && duration > 0 && (
        <div className="loop-lane" aria-label={t('Saved loops')}>
          {loops.map((loop, index) => (
            <button
              key={loop.id}
              type="button"
              className={`lane-loop ${loop.id === selectedLoopId ? 'selected' : ''}`}
              aria-pressed={loop.id === selectedLoopId}
              disabled={disabled}
              title={`${loop.name} · ${formatTime(loop.start)} – ${formatTime(loop.end)} · ${t('double-click to zoom')}`}
              hidden={loop.end < view.start || loop.start > view.end}
              style={{
                left: `${Math.max(0, x(loop.start))}%`,
                width: `${Math.min(100, x(loop.end)) - Math.max(0, x(loop.start))}%`,
                ['--loop-color' as string]: loopColor(index),
              }}
              onClick={() => onChooseLoop?.(loop)}
              onDoubleClick={() => setZoom(loopView(loop.start, loop.end, rhythm, duration))}
            >
              <span>{loop.name}</span>
            </button>
          ))}
        </div>
      )}
      {marks.length > 0 && duration > 0 && (
        <div className="loop-lane solo-lane" aria-label={t('Solo sections')}>
          {marks.map((mark) => (
            <button
              key={mark.id}
              type="button"
              className="lane-loop lane-solo"
              disabled={disabled}
              title={`${mark.label} · ${formatTime(mark.start)} – ${formatTime(mark.end)} · ${t('double-click to practise it as A/B')}`}
              hidden={mark.end < view.start || mark.start > view.end}
              style={{
                left: `${Math.max(0, x(mark.start))}%`,
                width: `${Math.min(100, x(mark.end)) - Math.max(0, x(mark.start))}%`,
              }}
              onClick={() => onSeek(mark.start)}
              onDoubleClick={() => onRange({ a: mark.start, b: mark.end }, 'both')}
            >
              <span>{mark.label}</span>
            </button>
          ))}
        </div>
      )}
      <div className="waveform">
        <div
          className={`wave-area ${scrub !== null ? 'scrubbing' : ''}`}
          ref={waveform}
          onPointerDown={scrubStart}
          onPointerMove={(event) => scrubMove(event)}
          onPointerUp={(event) => scrubMove(event, true)}
          onPointerCancel={scrubCancel}
          onLostPointerCapture={scrubCancel}
        >
          <svg viewBox="0 0 1000 62" preserveAspectRatio="none" aria-hidden="true">
            {peaks.length ? (
              <>
                <g fill="#434f60">{bars}</g>
                {valid && (
                  <>
                    <defs>
                      <clipPath id={selectionId}>
                        <rect
                          x={x(range.a!) * 10}
                          y="0"
                          width={(x(range.b!) - x(range.a!)) * 10}
                          height="62"
                        />
                      </clipPath>
                    </defs>
                    <g fill="#f5a524" clipPath={`url(#${selectionId})`}>
                      {bars}
                    </g>
                  </>
                )}
              </>
            ) : (
              <line x1="0" x2="1000" y1="31" y2="31" stroke="#434f60" strokeWidth="2" />
            )}
          </svg>
          {valid && (
            <div
              className={`loop-region ${looping ? '' : 'inactive'}`}
              style={{
                left: `${x(range.a!)}%`,
                width: `${x(range.b!) - x(range.a!)}%`,
              }}
            />
          )}
          {grid.map((line) => (
            <i
              key={line.time}
              className={`bar-line ${line.kind} ${line.inside ? 'inside' : ''}`}
              style={{ left: `${x(line.time)}%` }}
              aria-hidden="true"
            >
              {line.kind === 'bar' && zoomed && line.bar >= 1 && <b>{line.bar}</b>}
            </i>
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
                left: `${Math.max(0, x(range.a!))}%`,
                width: `${Math.min(100, x(range.b!)) - Math.max(0, x(range.a!))}%`,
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
          <div
            className="playhead"
            hidden={time < view.start || time > view.end}
            style={{ transform: `translateX(${(x(time) / 100) * width}px)` }}
            aria-hidden="true"
          >
            <i className="playhead-line" />
            <i className="playhead-knob" />
          </div>
          <input
            className="seek"
            tabIndex={0}
            aria-label={t('Playback position')}
            type="range"
            min={view.start}
            max={view.end || 1}
            step="0.01"
            value={Math.max(view.start, Math.min(time, view.end || 1))}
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
                    snap && beat ? t('drag; snaps to whole bars (Alt: free)') : t('drag with the mouse')
                  }`}
                  disabled={disabled || duration < 0.1}
                  hidden={range[marker]! < view.start - 1e-6 || range[marker]! > view.end + 1e-6}
                  style={{ left: `${x(range[marker]!)}%` }}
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
