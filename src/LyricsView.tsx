import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Minus, Pause, Play, Plus, Repeat2, X } from 'lucide-react';
import { formatTime } from './music';
import { chordName, type ChordEvent } from './chords';
import { timeLyrics, type LyricLine } from './lyrics';
import { voiceLines } from './karaoke';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { chartBars } from './barChart';
import { BarChartView } from './BarChartView';
import { t } from './i18n';

type Settings = {
  size: number;
  chords: boolean;
  /** Lyrics line by line, or the chords bar by bar. */
  mode: 'lines' | 'bars';
  /** Bars to a row in the bar chart. */
  perRow: PerRow;
  /** Words small above the bars. */
  words: boolean;
};
type PerRow = 2 | 4 | 8;
const PER_ROW: PerRow[] = [2, 4, 8];
const KEY = 'loopstudio.lyricsView';
/** On a phone four bars to a row no longer fit their chords; two do. */
function defaultPerRow(): PerRow {
  return typeof window !== 'undefined' && Math.min(window.innerWidth, window.innerHeight) <= 520 ? 2 : 4;
}
const SIZES = [24, 30, 36, 44, 54];

function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Settings>;
    return {
      size: typeof raw.size === 'number' && SIZES.includes(raw.size) ? raw.size : 36,
      chords: raw.chords !== false,
      mode: raw.mode === 'bars' ? 'bars' : 'lines',
      perRow: raw.perRow && PER_ROW.includes(raw.perRow) ? raw.perRow : defaultPerRow(),
      words: raw.words !== false,
    };
  } catch {
    return { size: 36, chords: true, mode: 'lines', perRow: defaultPerRow(), words: true };
  }
}

/** A pause this long between two lines leaves a gap, like a new verse. */
const VERSE_GAP = 4;
/** How long the playback bar stays over the lyrics after the last touch. */
const HIDE_AFTER = 2000;

type Props = {
  lyrics: LyricLine[];
  clock: PlaybackClock;
  duration: number;
  title: string;
  chords: ChordEvent[];
  /** Turns a time in the recording into the score's time (chords are in score time). */
  toScore: (time: number) => number;
  /** Turns a score time into the recording's time; the reverse of `toScore`. */
  toMedia: (time: number) => number;
  /** Played bars of the score in score time (none: no bar chart). */
  bars: { time: number; bar: number }[];
  scoreDuration: number;
  beatsPerBar: number;
  /** Transposition of the playback, so the chords match what sounds. */
  semitones: number;
  onSeek: (time: number) => void;
  playing: boolean;
  onPlayPause: () => void;
  /** Moves the playback by this many seconds. */
  onSkip: (delta: number) => void;
  looping: boolean;
  /** Switches the loop on or off; missing while no loop passage is set. */
  onLoop?: () => void;
  onClose: () => void;
};

/**
 * The whole lyrics over the screen: sung lines dimmed, the current line large, the next ones
 * below, chords above the words. Scrolls along with playback; a tap on a line jumps there.
 */
export function LyricsView({
  lyrics,
  clock,
  duration,
  title,
  chords,
  toScore,
  toMedia,
  bars,
  scoreDuration,
  beatsPerBar,
  semitones,
  onSeek,
  playing,
  onPlayPause,
  onSkip,
  looping,
  onLoop,
  onClose,
}: Props) {
  const [settings, setSettings] = useState(loadSettings);
  const time = usePlaybackTime(clock);
  const timed = useMemo(
    () => timeLyrics(voiceLines(lyrics, 1), duration || Infinity).filter((line) => line.text.trim()),
    [lyrics, duration],
  );
  const chart = useMemo(
    () =>
      bars.length && chords.length ? chartBars(bars, scoreDuration, chords, timed, toScore, semitones) : [],
    [bars, scoreDuration, chords, timed, toScore, semitones],
  );
  const barMode = settings.mode === 'bars' && chart.length > 0;
  // The playback bar lies over the lyrics: a touch, the mouse or a key shows it, it hides again
  // shortly after, but not while the pointer is on it.
  const [controls, setControls] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onBar = useRef(false);
  const showControls = useCallback(() => {
    setControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = onBar.current ? null : setTimeout(() => setControls(false), HIDE_AFTER);
  }, []);

  function change(next: Settings) {
    setSettings(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Remembering the settings is a convenience only.
    }
  }
  const step = (by: number) => {
    const index = SIZES.indexOf(settings.size) + by;
    if (index >= 0 && index < SIZES.length) change({ ...settings, size: SIZES[index] });
  };

  useEffect(() => {
    hideTimer.current = setTimeout(() => setControls(false), HIDE_AFTER);
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else showControls();
    };
    window.addEventListener('keydown', close);
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      window.removeEventListener('keydown', close);
    };
  }, [onClose, showControls]);

  return (
    <div
      className="lyrics-view"
      style={{ ['--lyrics-size' as string]: `${settings.size}px` }}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse') showControls();
      }}
      onPointerDown={showControls}
    >
      <header className="lyrics-view-head">
        <div className="fullscreen-titlebar">
          <h1 className="fullscreen-title">{title}</h1>
          <button className="karaoke-button fullscreen-close" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <span className="lyrics-view-spacer" />
        {chart.length > 0 && (
          <div className="segmented" role="radiogroup" aria-label={t('Show as')}>
            {(
              [
                ['lines', t('Lyrics')],
                ['bars', t('Bars')],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                role="radio"
                aria-checked={barMode === (mode === 'bars')}
                className={barMode === (mode === 'bars') ? 'button light' : 'button subtle'}
                onClick={() => change({ ...settings, mode })}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {barMode && timed.length > 0 && (
          <button
            className="button subtle"
            aria-pressed={settings.words}
            onClick={() => change({ ...settings, words: !settings.words })}
          >
            {settings.words ? t('Words on') : t('Words off')}
          </button>
        )}
        {barMode && (
          <button
            className="button subtle"
            title={t('Bars per row')}
            onClick={() =>
              change({
                ...settings,
                perRow: PER_ROW[(PER_ROW.indexOf(settings.perRow) + 1) % PER_ROW.length],
              })
            }
          >
            {t('{count} bars per row', { count: settings.perRow })}
          </button>
        )}
        {!barMode && chords.length > 0 && (
          <button
            className="button subtle"
            aria-pressed={settings.chords}
            onClick={() => change({ ...settings, chords: !settings.chords })}
          >
            {settings.chords ? t('Chords on') : t('Chords off')}
          </button>
        )}
        <button
          className="button subtle"
          aria-label={t('Smaller text')}
          title={t('Smaller text')}
          disabled={settings.size === SIZES[0]}
          onClick={() => step(-1)}
        >
          <Minus size={16} />
        </button>
        <button
          className="button subtle"
          aria-label={t('Larger text')}
          title={t('Larger text')}
          disabled={settings.size === SIZES[SIZES.length - 1]}
          onClick={() => step(1)}
        >
          <Plus size={16} />
        </button>
        <button className="button subtle bar-close" onClick={onClose}>
          <X size={16} /> {t('Close')}
        </button>
      </header>
      {barMode ? (
        <BarChartView
          chart={chart}
          clock={clock}
          toScore={toScore}
          onSeek={(at) => onSeek(toMedia(at))}
          perRow={settings.perRow}
          words={settings.words}
          beatsPerBar={beatsPerBar}
        />
      ) : (
        <LyricsLines
          lyrics={lyrics}
          clock={clock}
          duration={duration}
          chords={settings.chords ? chords : []}
          toScore={toScore}
          semitones={semitones}
          onSeek={onSeek}
        />
      )}
      <div
        className={`instrument-bar lyrics-view-bar${controls ? ' shown' : ''}`}
        onPointerEnter={() => {
          onBar.current = true;
          showControls();
        }}
        onPointerLeave={() => {
          onBar.current = false;
          showControls();
        }}
      >
        <div className="instrument-playback">
          <button className="karaoke-button" title={t('Back 5 seconds (←)')} onClick={() => onSkip(-5)}>
            <ArrowLeft size={20} />
          </button>
          <button
            className="karaoke-button play"
            title={playing ? t('Pause (space)') : t('Play (space)')}
            disabled={!duration}
            onClick={onPlayPause}
          >
            {playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
          </button>
          <button className="karaoke-button" title={t('Forward 5 seconds (→)')} onClick={() => onSkip(5)}>
            <ArrowRight size={20} />
          </button>
          <span className="instrument-time">
            {formatTime(time)} / {formatTime(duration)}
          </span>
          <button
            className={`karaoke-button${looping && onLoop ? ' active' : ''}`}
            title={t('Toggle loop (L)')}
            aria-pressed={looping}
            disabled={!onLoop}
            onClick={onLoop}
          >
            <Repeat2 size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

type LinesProps = {
  lyrics: LyricLine[];
  clock: PlaybackClock;
  duration: number;
  /** Chords to place over the words (none: no chord line). */
  chords: ChordEvent[];
  toScore: (time: number) => number;
  semitones: number;
  onSeek: (time: number) => void;
  className?: string;
  /**
   * Blocks set between the lines at a score time (e.g. a solo's notes). While one has `focus`,
   * the lines do not scroll: the block keeps its own position in view (its notes follow the
   * cursor row by row).
   */
  inserts?: LyricsInsert[];
};
export type LyricsInsert = { key: string; at: number; focus: boolean; node: ReactNode };

/**
 * The lyrics lines that scroll along with playback: sung lines dimmed, the current one large,
 * chords above the words; a tap on a line jumps there. Text size from `--lyrics-size`.
 */
export function LyricsLines({
  lyrics,
  clock,
  duration,
  chords,
  toScore,
  semitones,
  onSeek,
  className = '',
  inserts = [],
}: LinesProps) {
  const time = usePlaybackTime(clock);
  const lines = useMemo(
    () => timeLyrics(voiceLines(lyrics, 1), duration || Infinity).filter((line) => line.text.trim()),
    [lyrics, duration],
  );
  let current = -1;
  lines.forEach((line, i) => {
    if (line.start <= time) current = i;
  });
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const focused = inserts.find((item) => item.focus)?.key ?? '';
  useEffect(() => {
    if (focused) return;
    refs.current[Math.max(0, current)]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [current, focused]);
  /** Each block before the first line that starts with or after it; the rest at the end. */
  const placed = new Map<number, LyricsInsert[]>();
  for (const item of inserts) {
    let index = lines.findIndex((line) => toScore(line.start) >= item.at - 0.05);
    if (index < 0) index = lines.length;
    placed.set(index, [...(placed.get(index) ?? []), item]);
  }
  const block = (item: LyricsInsert) => (
    <div key={item.key} className="lyrics-view-insert">
      {item.node}
    </div>
  );

  /** Chords that start within a line, placed by their share of the line's length. */
  const lineChords = (start: number, end: number) => {
    if (!chords.length) return [];
    const from = toScore(start),
      to = toScore(end);
    const length = Math.max(0.001, to - from);
    return chords
      .filter((chord) => chord.time >= from && chord.time < to)
      .map((chord) => ({
        name: chordName(chord, semitones),
        left: Math.min(92, ((chord.time - from) / length) * 100),
      }));
  };

  return (
    <main className={`lyrics-view-lines ${className}`}>
      {lines.length === 0 && <p className="lyrics-view-empty">{t('This song has no timed lyrics yet.')}</p>}
      {lines.map((line, i) => {
        const gap = i > 0 && line.start - lines[i - 1].end > VERSE_GAP;
        const state = i === current ? 'current' : i < current ? 'past' : 'next';
        const marks = lineChords(line.start, line.end);
        return (
          <Fragment key={`${line.start}-${i}`}>
            {placed.get(i)?.map(block)}
            <button
              ref={(element) => {
                refs.current[i] = element;
              }}
              className={`lyrics-view-line ${state} ${gap ? 'verse' : ''}`}
              aria-current={state === 'current' ? 'true' : undefined}
              title={t('Play from here')}
              onClick={() => onSeek(line.start)}
            >
              {marks.length > 0 && (
                <span className="lyrics-view-chords" aria-hidden="true">
                  {marks.map((mark, j) => (
                    <span key={j} style={{ left: `${mark.left}%` }}>
                      {mark.name}
                    </span>
                  ))}
                </span>
              )}
              <span className="lyrics-view-text">{line.text}</span>
            </button>
          </Fragment>
        );
      })}
      {placed.get(lines.length)?.map(block)}
    </main>
  );
}
