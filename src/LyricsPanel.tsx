import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { FileText, Flag, Mic, Search, Sparkles, Square, Undo2 } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  clearSync,
  lineText,
  markLineEnd,
  markSync,
  MAX_LYRICS_LENGTH,
  parseLyrics,
  parseMelody,
  previousCursor,
  serializeLyrics,
  summarizeLyrics,
  syncStart,
  type SyncCursor,
} from './lyrics';
import type { LyricsDisplay } from './LyricsOverlay';
import {
  alignAudio,
  alignWords,
  applyWordTimes,
  decodeMono16k,
  downloadModel,
  modelStatus,
  type AlignSource,
} from './lyricsAlign';
import { LrclibSearch } from './LrclibSearch';
import { readLyricsFile } from './lyricsFile';
import { takeStart, type WizardNext } from './wizardStart';
import { t } from './i18n';
import { fileAccept } from './platform';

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
  /** Audio for automatic sync (the separated vocals if available), or null when not possible. */
  alignSource?: AlignSource | null;
  /** Opens the karaoke full screen for the singer. */
  onKaraoke?: () => void;
  /** File name and length of the recording, for the LRCLIB search. */
  recordingName?: string;
  recordingLength?: number;
  /** Shown once a sync the new-project wizard asked for is done. */
  wizardNext?: WizardNext;
};

type AutoSync = {
  busy: string;
  progress: number | null;
  message: string;
  uncertain: string[];
  error: boolean;
};

type Sync = { mode: 'line' | 'word'; cursor: SyncCursor | null };

/** Lyrics text, display options and tap sync for the karaoke overlay. */
export function LyricsPanel({
  lyrics,
  onLyrics,
  display,
  onDisplay,
  now,
  onSeek,
  tapRef,
  disabled,
  alignSource,
  onKaraoke,
  recordingName = '',
  recordingLength = 0,
  wizardNext,
}: Props) {
  const lines = useMemo(() => parseLyrics(lyrics), [lyrics]);
  // The melody from an UltraStar import stays when markers change.
  const melody = useMemo(() => parseMelody(lyrics), [lyrics]);
  const [granularity, setGranularity] = useState<'line' | 'word'>('line');
  const [sync, setSync] = useState<Sync | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const summary = summarizeLyrics(lines);
  const [auto, setAuto] = useState<AutoSync | null>(null);
  const autoBusy = !!auto?.busy;
  const [lrclib, setLrclib] = useState(false);
  const [notice, setNotice] = useState('');
  const [fromWizard, setFromWizard] = useState(false);

  /** Lets the alignment model listen to the singing and sets the markers it finds. */
  async function autoSync() {
    if (!alignSource || autoBusy) return;
    if (summary.synced && !window.confirm(t('Replace the existing sync markers?'))) return;
    const show = (patch: Partial<AutoSync>) =>
      setAuto((current) => ({
        busy: '',
        progress: null,
        message: '',
        uncertain: [],
        error: false,
        ...current,
        ...patch,
      }));
    setAuto(null);
    show({ busy: t('Checking the model …') });
    const unlisten = await listen<{ stage: string; done: number; total: number }>(
      'lyrics-align-progress',
      (event) =>
        show({
          busy:
            event.payload.stage === 'download'
              ? t('Downloading the model …')
              : t('Listening to the singing …'),
          progress: event.payload.total ? event.payload.done / event.payload.total : null,
        }),
    );
    try {
      const status = await modelStatus();
      if (!status.installed) {
        const size = Math.round(status.size / 1e6);
        if (
          !window.confirm(
            t(
              'Automatic sync needs a speech model ({size} MB), downloaded once. Its licence (CC BY-NC 4.0) allows non-commercial use only. Download now?',
              { size },
            ),
          )
        ) {
          setAuto(null);
          return;
        }
        show({ busy: t('Downloading the model …'), progress: 0 });
        await downloadModel();
      }
      show({ busy: t('Reading the audio …'), progress: null });
      const samples = await decodeMono16k(alignSource.url);
      show({ busy: t('Listening to the singing …'), progress: 0 });
      const times = await alignAudio(alignWords(lines), samples);
      const outcome = applyWordTimes(lines, times, granularity, alignSource.offset);
      onLyrics(serializeLyrics(outcome.lines, melody));
      show({
        busy: '',
        progress: null,
        message: t('{placed} of {lines} lines synced automatically.', {
          placed: outcome.placed,
          lines: summary.lines,
        }),
        uncertain: outcome.uncertain.map((index) => lineText(outcome.lines[index])),
      });
    } catch (e) {
      show({ busy: '', progress: null, message: String(e), error: true });
    } finally {
      unlisten();
    }
  }

  function tap() {
    if (!sync?.cursor) return;
    const result = markSync(lines, sync.cursor, sync.mode, now());
    onLyrics(serializeLyrics(result.lines, melody));
    setSync({ ...sync, cursor: result.next });
  }
  /** Marks that the singing stops now, so the line disappears and a countdown can start. */
  function lineEnd() {
    const ended = markLineEnd(lines, now());
    if (ended !== lines) onLyrics(serializeLyrics(ended, melody));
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
  // The new-project wizard can ask for the automatic sync; it starts once the audio is known.
  const latestAutoSync = useRef(autoSync);
  useEffect(() => {
    latestAutoSync.current = autoSync;
  });
  const canStart = !!alignSource && summary.lines > 0 && !summary.synced;
  useEffect(() => {
    if (!canStart) return;
    const timer = setTimeout(() => {
      if (takeStart('lyrics')) {
        setFromWizard(true);
        void latestAutoSync.current();
      }
    });
    return () => clearTimeout(timer);
  }, [canStart]);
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
        {onKaraoke && (
          <button
            className="button light small"
            disabled={!summary.synced}
            title={t('Lyrics over the whole screen for the singer, with a countdown before each entry.')}
            onClick={onKaraoke}
          >
            <Mic size={14} /> {t('Karaoke full screen')}
          </button>
        )}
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
          <FileText size={14} /> {t('Load text, LRC or UltraStar file')}
        </button>
        <button
          className="button subtle small"
          disabled={!!sync || disabled || lrclib}
          title={t('Find lyrics with sync markers in the free LRCLIB database.')}
          onClick={() => {
            setNotice('');
            setLrclib(true);
          }}
        >
          <Search size={14} /> {t('Search LRCLIB')}
        </button>
        <button
          className="button subtle small"
          disabled={!!sync || disabled || !summary.synced}
          onClick={() => {
            if (window.confirm(t('Remove all sync markers? The text stays.')))
              onLyrics(serializeLyrics(clearSync(lines), melody));
          }}
        >
          {t('Remove markers')}
        </button>
        <input
          ref={file}
          type="file"
          hidden
          accept={fileAccept('.lrc,.txt,text/plain')}
          onChange={async (e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (!chosen) return;
            if (lyrics.trim() && !window.confirm(t('Replace the current lyrics?'))) return;
            setNotice('');
            try {
              const read = await readLyricsFile(chosen);
              onLyrics(read.text);
              setNotice(read.notice);
            } catch (error) {
              setNotice(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      </div>
      {lrclib && (
        <LrclibSearch
          recordingName={recordingName}
          recordingLength={recordingLength}
          onClose={() => setLrclib(false)}
          onTake={(text, hit) => {
            if (lyrics.trim() && !window.confirm(t('Replace the current lyrics?'))) return;
            onLyrics(text.slice(0, MAX_LYRICS_LENGTH));
            setLrclib(false);
            setNotice(
              hit.kind !== 'synced'
                ? t('Lyrics taken over without markers. Sync them by tapping or automatically.')
                : hit.fits
                  ? t('Lyrics with markers taken over from LRCLIB.')
                  : t(
                      'Lyrics taken over. This version has a different length, so the markers may be off; check them or sync automatically.',
                    ),
            );
          }}
        />
      )}
      {notice && <small className="lrclib-notice">{notice}</small>}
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
              disabled={disabled || !summary.lines || autoBusy}
              onClick={() => setSync({ mode: granularity, cursor: syncStart(lines, granularity, now()) })}
            >
              {t('Start sync')}
            </button>
          )}
          {!sync && isTauri() && (
            <button
              className="button subtle small"
              disabled={disabled || !summary.lines || !alignSource || autoBusy}
              title={t('The app listens to the singing and sets the markers itself.')}
              onClick={() => void autoSync()}
            >
              <Sparkles size={14} /> {t('Sync automatically')}
            </button>
          )}
        </div>
        {!sync && alignSource && !auto && summary.lines > 0 && (
          <small>
            {alignSource.vocals
              ? t('Automatic sync listens to the separated vocals.')
              : t(
                  'Automatic sync listens to the whole recording. It is more reliable when the tracks of the whole song have been separated first.',
                )}
          </small>
        )}
        {auto && (
          <div className={`lyrics-auto${auto.error ? ' error' : ''}`} role="status">
            {auto.busy ? (
              <p>
                {auto.busy}
                {auto.progress !== null && ` ${Math.floor(auto.progress * 100)} %`}
              </p>
            ) : (
              <p>{auto.message}</p>
            )}
            {auto.uncertain.length > 0 && (
              <>
                <p>{t('Please check these lines, the model was unsure:')}</p>
                <ul>
                  {auto.uncertain.slice(0, 8).map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                  {auto.uncertain.length > 8 && <li>…</li>}
                </ul>
              </>
            )}
            {fromWizard && wizardNext && !auto.busy && !auto.error && (
              <button className="button light small" onClick={wizardNext.run}>
                {wizardNext.label}
              </button>
            )}
          </div>
        )}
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
              <button
                className="button subtle"
                title={t('Press when the singing stops, before a longer pause.')}
                onClick={lineEnd}
              >
                <Square size={14} /> {t('Line ends')}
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
