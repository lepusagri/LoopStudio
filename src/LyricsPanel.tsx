import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { FileText, Flag, Undo2 } from 'lucide-react';
import {
  clearSync,
  lineText,
  markSync,
  MAX_LYRICS_LENGTH,
  parseLyrics,
  previousCursor,
  serializeLyrics,
  summarizeLyrics,
  syncStart,
  type SyncCursor,
} from './lyrics';
import type { LyricsDisplay } from './LyricsOverlay';
import { t } from './i18n';

type Props = {
  lyrics: string;
  onLyrics: (lyrics: string) => void;
  display: LyricsDisplay;
  onDisplay: (display: LyricsDisplay) => void;
  /** Current position of the recording in seconds. */
  now: () => number;
  onSeek: (time: number) => void;
  /** Set while syncing: the M key and the MIDI action place the next marker through it. */
  tapRef: RefObject<(() => void) | null>;
  disabled?: boolean;
};

type Sync = { mode: 'line' | 'word'; cursor: SyncCursor | null };

/** Lyrics text, display options and tap sync for the karaoke overlay. */
export function LyricsPanel({ lyrics, onLyrics, display, onDisplay, now, onSeek, tapRef, disabled }: Props) {
  const lines = useMemo(() => parseLyrics(lyrics), [lyrics]);
  const [granularity, setGranularity] = useState<'line' | 'word'>('line');
  const [sync, setSync] = useState<Sync | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const summary = summarizeLyrics(lines);

  function tap() {
    if (!sync?.cursor) return;
    const result = markSync(lines, sync.cursor, sync.mode, now());
    onLyrics(serializeLyrics(result.lines));
    setSync({ ...sync, cursor: result.next });
  }
  function stepBack() {
    if (!sync) return;
    const cursor = previousCursor(lines, sync.cursor, sync.mode);
    if (!cursor) return;
    setSync({ ...sync, cursor });
    const line = lines[cursor.line];
    const time = cursor.word > 0 ? line.words[cursor.word].time : line.time;
    if (time !== null) onSeek(Math.max(0, time - 2));
  }
  useEffect(() => {
    tapRef.current = sync?.cursor ? tap : null;
  });
  useEffect(
    () => () => {
      tapRef.current = null;
    },
    [tapRef],
  );

  const next = sync?.cursor ? lines[sync.cursor.line] : null;
  return (
    <div className="lyrics-panel">
      <div className="score-controls lyrics-display">
        <label className="checkbox">
          <input
            type="checkbox"
            checked={display.show}
            onChange={(e) => onDisplay({ ...display, show: e.target.checked })}
          />
          {t('Show lyrics over the video')}
        </label>
        <div role="radiogroup" aria-label={t('Lyrics display')} className="segmented">
          {(
            [
              ['wipe', t('One line')],
              ['ticker', t('Running text')],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              role="radio"
              aria-checked={display.mode === mode}
              className={display.mode === mode ? 'button light small' : 'button subtle small'}
              onClick={() => onDisplay({ ...display, mode })}
            >
              {label}
            </button>
          ))}
        </div>
        <label>
          {t('Size')}
          <select
            value={display.size}
            onChange={(e) => onDisplay({ ...display, size: e.target.value as LyricsDisplay['size'] })}
          >
            <option value="s">{t('Small')}</option>
            <option value="m">{t('Medium')}</option>
            <option value="l">{t('Large')}</option>
          </select>
        </label>
      </div>
      <textarea
        className="lyrics-text"
        rows={8}
        spellCheck={false}
        maxLength={MAX_LYRICS_LENGTH}
        readOnly={!!sync || disabled}
        value={lyrics}
        placeholder={t('Paste the lyrics here, one sung line per row. Plain text or LRC with time markers.')}
        onChange={(e) => onLyrics(e.target.value)}
      />
      <div className="score-controls">
        <button
          className="button subtle small"
          disabled={!!sync || disabled}
          onClick={() => file.current?.click()}
        >
          <FileText size={14} /> {t('Load text or LRC file')}
        </button>
        <button
          className="button subtle small"
          disabled={!!sync || disabled || !summary.synced}
          onClick={() => {
            if (window.confirm(t('Remove all sync markers? The text stays.')))
              onLyrics(serializeLyrics(clearSync(lines)));
          }}
        >
          {t('Remove markers')}
        </button>
        <input
          ref={file}
          type="file"
          hidden
          accept=".lrc,.txt,text/plain"
          onChange={async (e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (!chosen) return;
            if (lyrics.trim() && !window.confirm(t('Replace the current lyrics?'))) return;
            onLyrics((await chosen.text()).slice(0, MAX_LYRICS_LENGTH));
          }}
        />
      </div>
      <div className="lyrics-sync">
        <div className="score-controls">
          <strong>{t('Sync')}</strong>
          <div role="radiogroup" aria-label={t('Sync markers per')} className="segmented">
            {(
              [
                ['line', t('Lines')],
                ['word', t('Words')],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                role="radio"
                aria-checked={granularity === mode}
                disabled={!!sync}
                className={granularity === mode ? 'button light small' : 'button subtle small'}
                onClick={() => setGranularity(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          {sync ? (
            <button className="button subtle small" onClick={() => setSync(null)}>
              {t('Finish sync')}
            </button>
          ) : (
            <button
              className="button light small"
              disabled={disabled || !summary.lines}
              onClick={() => setSync({ mode: granularity, cursor: syncStart(lines, granularity, now()) })}
            >
              {t('Start sync')}
            </button>
          )}
        </div>
        {sync ? (
          <div className="lyrics-sync-box">
            {next && sync.cursor ? (
              <p className="lyrics-sync-next">
                <span>{t('Next marker:')}</span>{' '}
                {sync.mode === 'word' ? (
                  next.words.map((w, i) => (
                    <span
                      key={i}
                      className={i === sync.cursor!.word ? 'target' : i < sync.cursor!.word ? 'done' : ''}
                    >
                      {w.text}{' '}
                    </span>
                  ))
                ) : (
                  <span className="target">{lineText(next)}</span>
                )}
              </p>
            ) : (
              <p className="lyrics-sync-next">{t('All markers are set.')}</p>
            )}
            <div className="score-controls">
              <button className="button light" disabled={!sync.cursor} onClick={tap}>
                <Flag size={16} /> {t('Set marker')} <kbd>M</kbd>
              </button>
              <button className="button subtle" onClick={stepBack}>
                <Undo2 size={16} /> {t('One step back')}
              </button>
            </div>
            <small>
              {t(
                'Start playback and press M, the button or your MIDI pedal exactly when the line or word begins. For word markers, slow the tempo down; the markers stay right at every speed.',
              )}
            </small>
          </div>
        ) : (
          <small>
            {t('{synced} of {lines} lines synced', { synced: summary.synced, lines: summary.lines })}
            {summary.wordsSynced > 0 &&
              ` · ${t('{synced} of {words} words', { synced: summary.wordsSynced, words: summary.words })}`}
          </small>
        )}
      </div>
    </div>
  );
}
