import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import { chordName, type ChordEvent } from './chords';
import { timeLyrics, type LyricLine } from './lyrics';
import { voiceLines } from './karaoke';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { t } from './i18n';

type Settings = { size: number; chords: boolean };
const KEY = 'loopstudio.lyricsView';
const SIZES = [24, 30, 36, 44, 54];

function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Settings>;
    return {
      size: typeof raw.size === 'number' && SIZES.includes(raw.size) ? raw.size : 36,
      chords: raw.chords !== false,
    };
  } catch {
    return { size: 36, chords: true };
  }
}

/** A pause this long between two lines leaves a gap, like a new verse. */
const VERSE_GAP = 4;

type Props = {
  lyrics: LyricLine[];
  clock: PlaybackClock;
  duration: number;
  title: string;
  chords: ChordEvent[];
  /** Turns a time in the recording into the score's time (chords are in score time). */
  toScore: (time: number) => number;
  /** Transposition of the playback, so the chords match what sounds. */
  semitones: number;
  onSeek: (time: number) => void;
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
  semitones,
  onSeek,
  onClose,
}: Props) {
  const [settings, setSettings] = useState(loadSettings);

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
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);

  return (
    <div className="lyrics-view" style={{ ['--lyrics-size' as string]: `${settings.size}px` }}>
      <header className="lyrics-view-head">
        <div className="fullscreen-titlebar">
          <h1 className="fullscreen-title">{title}</h1>
          <button className="karaoke-button fullscreen-close" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <span className="lyrics-view-spacer" />
        {chords.length > 0 && (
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
      <LyricsLines
        lyrics={lyrics}
        clock={clock}
        duration={duration}
        chords={settings.chords ? chords : []}
        toScore={toScore}
        semitones={semitones}
        onSeek={onSeek}
      />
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
};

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
  useEffect(() => {
    refs.current[Math.max(0, current)]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [current]);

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
          <button
            key={`${line.start}-${i}`}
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
        );
      })}
    </main>
  );
}
