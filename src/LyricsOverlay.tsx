import { useEffect, useMemo, useRef } from 'react';
import { lyricsAt, wordProgress, type TimedLine } from './lyrics';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';

export type LyricsDisplay = { show: boolean; mode: 'wipe' | 'ticker'; size: 's' | 'm' | 'l' };
const KEY = 'loopstudio.lyrics.display';
export const defaultLyricsDisplay = (): LyricsDisplay => ({ show: true, mode: 'wipe', size: 'm' });

export function loadLyricsDisplay(): LyricsDisplay {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<LyricsDisplay>;
    return {
      show: raw.show !== false,
      mode: raw.mode === 'ticker' ? 'ticker' : 'wipe',
      size: raw.size === 's' || raw.size === 'l' ? raw.size : 'm',
    };
  } catch {
    return defaultLyricsDisplay();
  }
}

export function saveLyricsDisplay(display: LyricsDisplay) {
  try {
    localStorage.setItem(KEY, JSON.stringify(display));
  } catch {
    // Remembering the display is a convenience only.
  }
}

type Props = {
  lines: TimedLine[];
  clock: PlaybackClock;
  display: LyricsDisplay;
  /**
   * “video”: over the picture; “band”: a strip below the audio player; “panel”: several lines
   * filling free height (phone, audio without notes).
   */
  placement: 'video' | 'band' | 'panel';
};

/** Synced lyrics as one large line, karaoke style. */
export function LyricsOverlay({ lines, clock, display, placement }: Props) {
  if (!display.show || !lines.length) return null;
  return (
    <div className={`lyrics-overlay ${placement} size-${display.size}`} aria-live="off">
      {placement === 'panel' ? (
        <Panel lines={lines} clock={clock} />
      ) : display.mode === 'ticker' ? (
        <Ticker lines={lines} clock={clock} />
      ) : (
        <Wipe lines={lines} clock={clock} />
      )}
    </div>
  );
}

function Wipe({ lines, clock }: { lines: TimedLine[]; clock: PlaybackClock }) {
  const time = usePlaybackTime(clock);
  const { line, upcoming, following } = lyricsAt(lines, time);
  const progress = line && !upcoming ? wordProgress(line, time) : [];
  return (
    <>
      <div className={`lyrics-line ${upcoming ? 'upcoming' : ''}`}>
        {line?.words.map((word, i) => (
          <span
            key={`${line.start}:${i}`}
            className="lyrics-word"
            style={{ '--sung': `${Math.round((progress[i] ?? 0) * 1000) / 10}%` } as React.CSSProperties}
          >
            {word.text}
          </span>
        ))}
      </div>
      <div className="lyrics-next">{!upcoming && following ? following.text : ''}</div>
    </>
  );
}

/** The sung line large, with the line before it and the next two around it. */
function Panel({ lines, clock }: { lines: TimedLine[]; clock: PlaybackClock }) {
  const time = usePlaybackTime(clock);
  const { line, upcoming } = lyricsAt(lines, time);
  let index = line ? lines.indexOf(line) : -1;
  // Between lines: the next one to come takes the middle.
  if (index < 0) {
    index = lines.findIndex((item) => item.start > time);
    if (index < 0) index = lines.length - 1;
  }
  const current = lines[index];
  const progress = line && !upcoming ? wordProgress(line, time) : [];
  return (
    <>
      <p className="lyrics-panel-other before">{lines[index - 1]?.text ?? ''}</p>
      <div className={`lyrics-line ${line && !upcoming ? '' : 'upcoming'}`}>
        {current?.words.map((word, i) => (
          <span
            key={`${current.start}:${i}`}
            className="lyrics-word"
            style={{ '--sung': `${Math.round((progress[i] ?? 0) * 1000) / 10}%` } as React.CSSProperties}
          >
            {word.text}
          </span>
        ))}
      </div>
      {lines.slice(index + 1, index + 3).map((item, i) => (
        <p key={item.start} className={`lyrics-panel-other after-${i + 1}`}>
          {item.text}
        </p>
      ))}
    </>
  );
}

/** All words on one running strip; the sung position stays under a fixed marker. */
function Ticker({ lines, clock }: { lines: TimedLine[]; clock: PlaybackClock }) {
  const words = useMemo(
    () => lines.flatMap((line) => line.words.map((w, i) => ({ ...w, first: i === 0 }))),
    [lines],
  );
  const strip = useRef<HTMLDivElement>(null);
  const spans = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let current = '';
    const update = () => {
      const element = strip.current;
      if (!element || !words.length) return;
      const time = clock.get();
      let index = -1;
      for (let i = 0; i < words.length && words[i].start <= time; i++) index = i;
      const at = (i: number) => spans.current[Math.max(0, Math.min(words.length - 1, i))]?.offsetLeft ?? 0;
      let x = at(0);
      if (index >= 0 && index < words.length - 1) {
        const from = words[index].start,
          to = words[index + 1].start;
        const f = Math.max(0, Math.min(1, (time - from) / Math.max(0.01, to - from)));
        x = at(index) + (at(index + 1) - at(index)) * f;
      } else if (index >= 0) x = at(index);
      element.style.transform = `translateX(${-x}px)`;
      const done = index >= 0 && time >= words[index].end;
      if (`${index}:${done}` !== current) {
        current = `${index}:${done}`;
        spans.current.forEach((span, i) => {
          if (!span) return;
          span.classList.toggle('sung', i < index || (i === index && done));
          span.classList.toggle('current', i === index && !done);
        });
      }
    };
    update();
    const unsubscribe = clock.subscribe(update);
    window.addEventListener('resize', update);
    return () => {
      unsubscribe();
      window.removeEventListener('resize', update);
    };
  }, [clock, words]);
  return (
    <div className="lyrics-ticker">
      <div className="lyrics-strip" ref={strip}>
        {words.map((word, i) => (
          <span
            key={i}
            ref={(element) => {
              spans.current[i] = element;
            }}
            className={`lyrics-word ${word.first && i > 0 ? 'line-start' : ''}`}
          >
            {word.text}
          </span>
        ))}
      </div>
      <div className="lyrics-marker" />
    </div>
  );
}
