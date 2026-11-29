import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Moon, Plus, Sun, X } from 'lucide-react';
import { karaokeAt, vocalSections } from './karaoke';
import { wordProgress, type TimedLine } from './lyrics';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import { t } from './i18n';

export type KaraokeSettings = { size: 0 | 1 | 2; theme: 'dark' | 'light' };
const KEY = 'loopstudio.karaoke';

export function loadKaraokeSettings(): KaraokeSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<KaraokeSettings>;
    return {
      size: raw.size === 0 || raw.size === 2 ? raw.size : 1,
      theme: raw.theme === 'light' ? 'light' : 'dark',
    };
  } catch {
    return { size: 1, theme: 'dark' };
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
  lines: TimedLine[];
  clock: PlaybackClock;
  duration: number;
  title: string;
  bpm?: number | null;
  /** The A/B loop, marked on the timeline. */
  loop?: { a: number; b: number } | null;
  onClose: () => void;
};

/**
 * Lyrics over the whole screen for the singer: timeline with the sung sections, the current line
 * filling up word by word, the next line, and a countdown before each entry after a pause.
 * Follows the playback clock, so on a band tablet it follows the master by itself.
 */
export function KaraokeView({ lines, clock, duration, title, bpm, loop, onClose }: Props) {
  const time = usePlaybackTime(clock);
  const [settings, setSettings] = useState(loadKaraokeSettings);
  const [controls, setControls] = useState(true);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sections = useMemo(() => vocalSections(lines), [lines]);
  const frame = karaokeAt(lines, time);
  const progress = frame.line ? wordProgress(frame.line, time) : [];
  const length = duration > 0 ? duration : Math.max(1, ...lines.map((l) => l.end));
  const share = (value: number) => `${Math.max(0, Math.min(100, (value / length) * 100))}%`;

  function showControls() {
    setControls(true);
    if (hide.current) clearTimeout(hide.current);
    hide.current = setTimeout(() => setControls(false), 4000);
  }
  function change(next: KaraokeSettings) {
    setSettings(next);
    saveKaraokeSettings(next);
    showControls();
  }

  useEffect(() => {
    hide.current = setTimeout(() => setControls(false), 4000);
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', close);
    // Keep the tablet screen on while singing; not every web view offers this.
    let lock: { release: () => Promise<void> } | null = null;
    let closed = false;
    const wake = (
      navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<typeof lock> } }
    ).wakeLock;
    wake
      ?.request('screen')
      .then((sentinel) => {
        if (closed) void sentinel?.release();
        else lock = sentinel;
      })
      .catch(() => {});
    return () => {
      closed = true;
      if (hide.current) clearTimeout(hide.current);
      window.removeEventListener('keydown', close);
      void lock?.release().catch(() => {});
    };
  }, [onClose]);

  return (
    <div
      className={`karaoke-view theme-${settings.theme} size-${settings.size}`}
      role="dialog"
      aria-label={t('Karaoke full screen')}
      onClick={showControls}
    >
      <header className="karaoke-head">
        <span className="karaoke-title">{title}</span>
        <span>
          {bpm ? `${Math.round(bpm)} bpm · ` : ''}
          {clockTime(time)} / {clockTime(length)}
        </span>
      </header>
      <div className="karaoke-timeline" aria-hidden="true">
        {loop && loop.b > loop.a && (
          <div className="karaoke-loop" style={{ left: share(loop.a), width: share(loop.b - loop.a) }} />
        )}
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
          <div className="karaoke-line">
            {frame.line?.words.map((word, i) => (
              <span
                key={`${frame.line!.start}:${i}`}
                className="karaoke-word"
                style={{ '--sung': `${Math.round((progress[i] ?? 0) * 1000) / 10}%` } as React.CSSProperties}
              >
                {word.text}
              </span>
            ))}
          </div>
        )}
        <div className={`karaoke-next${frame.countdown ? ' entry' : ''}`}>{frame.next?.text ?? ''}</div>
        {!lines.length && <p className="karaoke-empty">{t('This song has no synced lyrics yet.')}</p>}
      </div>
      <div
        className={`karaoke-controls${controls ? ' shown' : ''}`}
        onClick={(event) => event.stopPropagation()}
      >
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
        <button className="karaoke-button" aria-label={t('Close')} onClick={onClose}>
          <X size={20} />
        </button>
      </div>
    </div>
  );
}
