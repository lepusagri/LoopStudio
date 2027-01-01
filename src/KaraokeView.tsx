import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Moon, Plus, Sun, X } from 'lucide-react';
import { karaokeAt, lineMelody, vocalSections, voiceLines } from './karaoke';
import {
  hasSecondVoice,
  timeLyrics,
  wordProgress,
  type LyricLine,
  type MelodyNote,
  type TimedLine,
} from './lyrics';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { FullscreenTransport } from './FullscreenTransport';
import { t } from './i18n';
import { holdScreenAwake } from './keepAwake';

export type KaraokeSettings = { size: 0 | 1 | 2; theme: 'dark' | 'light'; voice: 1 | 2 };
const KEY = 'loopstudio.karaoke';

export function loadKaraokeSettings(): KaraokeSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<KaraokeSettings>;
    return {
      size: raw.size === 0 || raw.size === 2 ? raw.size : 1,
      theme: raw.theme === 'light' ? 'light' : 'dark',
      voice: raw.voice === 2 ? 2 : 1,
    };
  } catch {
    return { size: 1, theme: 'dark', voice: 1 };
  }
}

function saveKaraokeSettings(settings: KaraokeSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Remembering the settings is a convenience only.
  }
}

function clockTime(seconds: number) {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

type Props = {
  lyrics: LyricLine[];
  /** Notes of the sung melody (from an UltraStar import), shown as bars over the line. */
  melody?: MelodyNote[];
  clock: PlaybackClock;
  duration: number;
  title: string;
  bpm?: number | null;
  /** The A/B loop, marked on the timeline. */
  loop?: { a: number; b: number } | null;
  playing: boolean;
  onPlayPause: () => void;
  onSongStart: () => void;
  /** Moves the playback by this many seconds. */
  onSkip: (delta: number) => void;
  looping: boolean;
  /** Switches the loop on or off; missing while no loop passage is set. */
  onLoop?: () => void;
  onClose: () => void;
};

/**
 * Lyrics over the whole screen for the singer: timeline with the sung sections, the current line
 * filling up word by word, the next line, and a countdown before each entry after a pause.
 * Follows the playback clock, so on a band tablet it follows the master by itself.
 */
export function KaraokeView({
  lyrics,
  melody = [],
  clock,
  duration,
  title,
  bpm,
  loop,
  playing,
  onPlayPause,
  onSongStart,
  onSkip,
  looping,
  onLoop,
  onClose,
}: Props) {
  const time = usePlaybackTime(clock);
  const [settings, setSettings] = useState(loadKaraokeSettings);
  const [controls, setControls] = useState(true);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
  // In a duet each singer follows their own voice; the other one runs along small.
  const duet = useMemo(() => hasSecondVoice(lyrics), [lyrics]);
  const mine = duet ? settings.voice : 1;
  const theirs = mine === 1 ? 2 : 1;
  const lines = useMemo(
    () => timeLyrics(voiceLines(lyrics, mine), duration || Infinity),
    [lyrics, mine, duration],
  );
  const others = useMemo(
    () => (duet ? timeLyrics(voiceLines(lyrics, theirs), duration || Infinity) : []),
    [lyrics, duet, theirs, duration],
  );
  const sections = useMemo(() => vocalSections(lines), [lines]);
  const otherSections = useMemo(() => vocalSections(others), [others]);
  const frame = karaokeAt(lines, time);
  const other = duet ? karaokeAt(others, time).line : null;
  const notes = frame.line ? lineMelody(melody, mine, frame.line) : [];
  const progress = frame.line ? wordProgress(frame.line, time) : [];
  const length = duration > 0 ? duration : Math.max(1, ...lines.map((l) => l.end));
  const share = (value: number) => `${Math.max(0, Math.min(100, (value / length) * 100))}%`;

  // The bar hides while the song runs; paused, it stays, so Play is always in sight.
  const showControls = useCallback(() => {
    setControls(true);
    if (hide.current) clearTimeout(hide.current);
    hide.current = setTimeout(() => setControls(false), 4000);
  }, []);
  function change(next: KaraokeSettings) {
    setSettings(next);
    saveKaraokeSettings(next);
    showControls();
  }

  useEffect(() => {
    hide.current = setTimeout(() => setControls(false), 4000);
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else showControls();
    };
    window.addEventListener('keydown', close);
    // Keep the screen on while singing.
    const release = holdScreenAwake();
    return () => {
      if (hide.current) clearTimeout(hide.current);
      window.removeEventListener('keydown', close);
      release();
    };
  }, [onClose, showControls]);

  return (
    <div
      className={`karaoke-view theme-${settings.theme} size-${settings.size}`}
      role="dialog"
      aria-label={t('Karaoke full screen')}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse') showControls();
      }}
      onPointerDown={showControls}
    >
      <header className="karaoke-head with-title">
        <div className="fullscreen-titlebar">
          <h1 className="fullscreen-title">{title}</h1>
          <button className="karaoke-button fullscreen-close" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <div className="karaoke-meta">
          <span>
            {bpm ? `${Math.round(bpm)} bpm · ` : ''}
            {clockTime(time)} / {clockTime(length)}
          </span>
        </div>
      </header>
      <div className="karaoke-timeline" aria-hidden="true">
        {loop && loop.b > loop.a && (
          <div className="karaoke-loop" style={{ left: share(loop.a), width: share(loop.b - loop.a) }} />
        )}
        {otherSections.map((section, i) => (
          <div
            key={`o${i}`}
            className="karaoke-section other"
            style={{ left: share(section.start), width: share(section.end - section.start) }}
          />
        ))}
        {sections.map((section, i) => (
          <div
            key={i}
            className="karaoke-section"
            style={{ left: share(section.start), width: share(section.end - section.start) }}
          />
        ))}
        <div className="karaoke-position" style={{ left: share(time) }} />
      </div>
      <div className="karaoke-body">
        {frame.countdown ? (
          <div className="karaoke-countdown">
            <div className="karaoke-count">{frame.countdown.seconds}</div>
            <div className="karaoke-count-label">
              {t('Entry in {seconds} s', { seconds: frame.countdown.seconds })}
            </div>
            <div className="karaoke-bar">
              <div style={{ width: `${Math.round(frame.countdown.fraction * 1000) / 10}%` }} />
            </div>
          </div>
        ) : (
          <>
            {notes.length > 0 && frame.line && <MelodyBars notes={notes} line={frame.line} time={time} />}
            <div className="karaoke-line">
              {frame.line?.words.map((word, i) => (
                <span
                  key={`${frame.line!.start}:${i}`}
                  className="karaoke-word"
                  style={
                    { '--sung': `${Math.round((progress[i] ?? 0) * 1000) / 10}%` } as React.CSSProperties
                  }
                >
                  {word.text}
                </span>
              ))}
            </div>
          </>
        )}
        <div className={`karaoke-next${frame.countdown ? ' entry' : ''}`}>{frame.next?.text ?? ''}</div>
        {other && (
          <div className="karaoke-other">
            P{theirs} · {other.text}
          </div>
        )}
        {!lines.length && <p className="karaoke-empty">{t('This song has no synced lyrics yet.')}</p>}
      </div>
      <div className={`instrument-bar karaoke-controls${controls || !playing ? ' shown' : ''}`}>
        <FullscreenTransport
          time={time}
          duration={duration}
          playing={playing}
          onPlayPause={onPlayPause}
          onSongStart={onSongStart}
          onSkip={onSkip}
          looping={looping}
          onLoop={onLoop}
        />
        <div className="instrument-settings">
          <button
            className="karaoke-button"
            aria-label={t('Smaller text')}
            disabled={settings.size === 0}
            onClick={() => change({ ...settings, size: (settings.size - 1) as KaraokeSettings['size'] })}
          >
            <Minus size={20} />
          </button>
          <button
            className="karaoke-button"
            aria-label={t('Larger text')}
            disabled={settings.size === 2}
            onClick={() => change({ ...settings, size: (settings.size + 1) as KaraokeSettings['size'] })}
          >
            <Plus size={20} />
          </button>
          <button
            className="karaoke-button"
            aria-label={settings.theme === 'dark' ? t('Light background') : t('Dark background')}
            onClick={() => change({ ...settings, theme: settings.theme === 'dark' ? 'light' : 'dark' })}
          >
            {settings.theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
          </button>
          {duet && (
            <button
              className="karaoke-button voice"
              aria-label={t('Sing voice {voice}', { voice: theirs })}
              onClick={() => change({ ...settings, voice: theirs })}
            >
              P{mine}
            </button>
          )}
          <button className="karaoke-button bar-close" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** The notes of the current line as bars by pitch; sung parts fill in, a line marks the position. */
function MelodyBars({ notes, line, time }: { notes: MelodyNote[]; line: TimedLine; time: number }) {
  const width = 1000,
    height = 120,
    bar = 12;
  const from = Math.min(line.start, ...notes.map((n) => n.time));
  const to = Math.max(line.end, ...notes.map((n) => n.time + n.duration));
  const low = Math.min(...notes.map((n) => n.pitch)) - 2,
    high = Math.max(...notes.map((n) => n.pitch)) + 2;
  const x = (seconds: number) => ((seconds - from) / Math.max(0.01, to - from)) * width;
  const y = (pitch: number) => ((high - pitch) / Math.max(1, high - low)) * (height - bar);
  return (
    <svg
      className="karaoke-melody"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {notes.map((note, i) => {
        const left = x(note.time),
          length = Math.max(4, x(note.time + note.duration) - left - 3);
        const sung = Math.max(0, Math.min(length, x(time) - left));
        return (
          <g key={i}>
            <rect
              x={left}
              y={y(note.pitch)}
              width={length}
              height={bar}
              rx={bar / 2}
              className="karaoke-note"
            />
            {sung > 0 && (
              <rect
                x={left}
                y={y(note.pitch)}
                width={sung}
                height={bar}
                rx={bar / 2}
                className="karaoke-note sung"
              />
            )}
          </g>
        );
      })}
      <line x1={x(time)} x2={x(time)} y1={0} y2={height} className="karaoke-playhead" />
    </svg>
  );
}
