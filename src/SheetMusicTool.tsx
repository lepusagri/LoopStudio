import { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { invokeBinary } from './stageMedia';
import { DropZone } from './DropZone';
import { canDropFiles } from './fileDrag';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { ScoreStudio, type ScoreDocument, type ScorePlaybackState } from './ScoreStudio';
import { SHEET_INSTRUMENTS, sheetMusicDocument, type SheetInstrument } from './sheetMusic';
import { t } from './i18n';
import { fileAccept, mobileApp } from './platform';

type Page = { id: string; path: string; kind: string; name: string };
type Recognition = {
  jobId: string;
  musicxml: string;
  title: string | null;
  pages: number;
  staves: number;
  seconds: number;
};
type Status = {
  ready: boolean;
  supported: boolean;
  setupScript: string;
  /** Android and light installation: the models are downloaded inside the app, no setup script. */
  download?: { megabytes: number } | null;
};
const MAX_PAGES = 8;
const INSTRUMENT_KEY = 'loopstudio.sheetMusic.instrument';

function storedInstrument(): SheetInstrument {
  try {
    return localStorage.getItem(INSTRUMENT_KEY) === 'guitar' ? 'guitar' : 'piano';
  } catch {
    return 'piano';
  }
}

/** Recognise notes from photos or scans (homr), listen, check and take them into the practice room. */
export function SheetMusicTool({
  active,
  onImport,
}: {
  active: boolean;
  onImport: (doc: ScoreDocument) => void;
}) {
  const [status, setStatus] = useState<Status>({
      ready: false,
      supported: true,
      setupScript: 'setup-notes-ocr.ps1',
    }),
    [pages, setPages] = useState<Page[]>([]),
    [instrument, setInstrument] = useState<SheetInstrument>(storedInstrument),
    [bpm, setBpm] = useState(90),
    [busy, setBusy] = useState(false),
    [running, setRunning] = useState(false),
    [progress, setProgress] = useState(0),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [warnings, setWarnings] = useState<string[]>([]),
    [recognition, setRecognition] = useState<Recognition | null>(null),
    [document, setDocument] = useState<ScoreDocument | null>(null),
    [playback, setPlayback] = useState<ScorePlaybackState | undefined>();
  const input = useRef<HTMLInputElement>(null),
    job = useRef<string | null>(null),
    alive = useRef(true),
    generation = useRef(0),
    noMedia = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    alive.current = true;
    if (isTauri())
      void invoke<Status>('notes_ocr_status')
        .then((s) => alive.current && setStatus(s))
        .catch(() => {});
    return () => {
      alive.current = false;
      generation.current++;
      if (job.current) void invoke('cancel_notes_ocr', { jobId: job.current });
    };
  }, []);

  const convert = useCallback(
    async (result: Recognition, choice: SheetInstrument, tempo: number) => {
      const token = ++generation.current;
      setBusy(true);
      setError('');
      try {
        const converted = await sheetMusicDocument(result.musicxml, {
          instrument: choice,
          bpm: tempo,
          title: result.title,
          fileName: pages[0]?.name,
        });
        if (!alive.current || token !== generation.current) return;
        setDocument(converted.document);
        setPlayback(undefined);
        setWarnings(converted.warnings);
        setMessage(
          t('{notes} notes in {bars} bars recognised. Please compare with the original.', {
            notes: converted.document.notes.length,
            bars: converted.document.barCount ?? '—',
          }),
        );
      } catch (e) {
        if (alive.current && token === generation.current) setError(String(e));
      } finally {
        if (alive.current && token === generation.current) setBusy(false);
      }
    },
    [pages],
  );

  async function add(files: FileList | File[]) {
    if (!isTauri()) {
      setError(t('Sheet music recognition is available in the desktop app.'));
      return;
    }
    setError('');
    try {
      const staged: Page[] = [];
      for (const file of Array.from(files)) {
        if (file.size > 40 * 1024 * 1024) throw new Error(`${file.name}: ${t('at most 40 MB per file.')}`);
        const data = await invokeBinary<{ path: string; kind: string }>(
          'stage_tab_input',
          await file.arrayBuffer(),
        );
        if (data.kind === 'webp') throw new Error(`${file.name}: ${t('Please use PNG, JPEG or PDF.')}`);
        staged.push({ ...data, id: crypto.randomUUID(), name: file.name });
      }
      setPages((old) => {
        const next = staged.some((p) => p.kind === 'pdf')
          ? staged.filter((p) => p.kind === 'pdf').slice(0, 1)
          : [...old.filter((p) => p.kind !== 'pdf'), ...staged];
        if (next.length > MAX_PAGES) {
          setError(t('At most {pages} pages; extra pages were not taken over.', { pages: MAX_PAGES }));
          return next.slice(0, MAX_PAGES);
        }
        return next;
      });
      if (staged.some((p) => p.kind === 'pdf') && staged.length > 1)
        setError(t('A PDF is recognised on its own; further files were not taken over.'));
      setRecognition(null);
      setDocument(null);
      setWarnings([]);
      setMessage('');
    } catch (e) {
      setError(String(e));
    }
  }

  function move(index: number, by: number) {
    setPages((old) => {
      const next = [...old];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
    setRecognition(null);
    setDocument(null);
  }

  async function run() {
    if (!pages.length) return;
    const id = crypto.randomUUID(),
      token = ++generation.current;
    job.current = id;
    setRunning(true);
    setBusy(true);
    setError('');
    setWarnings([]);
    setProgress(0);
    setMessage(t('Preparing recognition …'));
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; message: string; percent: number }>(
        'notes-ocr-progress',
        (e) => {
          if (alive.current && e.payload.jobId === id) {
            setMessage(e.payload.message);
            setProgress(e.payload.percent);
          }
        },
      );
      const result = await invoke<Recognition>('run_notes_ocr', {
        sources: pages.map((p) => p.path),
        jobId: id,
      });
      if (!alive.current || token !== generation.current) return;
      setRecognition(result);
      job.current = null;
      setRunning(false);
      await convert(result, instrument, bpm);
    } catch (e) {
      if (alive.current && token === generation.current) {
        setMessage('');
        setError(String(e));
      }
    } finally {
      unlisten?.();
      job.current = null;
      if (alive.current) setRunning(false);
      if (alive.current && token === generation.current) setBusy(false);
    }
  }

  /** Download and verify the recognition models once (Android, light installation). */
  async function downloadModels() {
    const id = crypto.randomUUID();
    job.current = id;
    setRunning(true);
    setBusy(true);
    setError('');
    setProgress(0);
    setMessage(t('Preparing download …'));
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; message: string; percent: number }>(
        'notes-ocr-progress',
        (e) => {
          if (alive.current && e.payload.jobId === id) {
            setMessage(e.payload.message);
            setProgress(e.payload.percent);
          }
        },
      );
      await invoke('install_notes_ocr_models', { jobId: id });
      const next = await invoke<Status>('notes_ocr_status');
      if (!alive.current) return;
      setStatus(next);
      setMessage(t('Recognition models ready.'));
    } catch (e) {
      if (alive.current) {
        setMessage('');
        setError(String(e));
      }
    } finally {
      unlisten?.();
      job.current = null;
      if (alive.current) {
        setRunning(false);
        setBusy(false);
      }
    }
  }

  async function cancel() {
    if (job.current) {
      generation.current++;
      await invoke('cancel_notes_ocr', { jobId: job.current });
      setMessage(t('Recognition cancelled.'));
      setRunning(false);
      setBusy(false);
    }
  }

  async function saveMusicXml() {
    if (!recognition) return;
    try {
      const name = (document?.name ?? `${t('Recognised notes')}.gp`).replace(/\.gp$/, '');
      const path = await save({
        defaultPath: `${name}.musicxml`,
        filters: [{ name: 'MusicXML', extensions: ['musicxml'] }],
      });
      if (path) {
        await invoke('save_notes_ocr_result', { jobId: recognition.jobId, destination: path });
        setMessage(t('MusicXML saved.'));
      }
    } catch (e) {
      setError(String(e));
    }
  }

  function chooseInstrument(next: SheetInstrument) {
    setInstrument(next);
    try {
      localStorage.setItem(INSTRUMENT_KEY, next);
    } catch {
      // Only a convenience; without storage the choice lasts for this session.
    }
    if (recognition) void convert(recognition, next, bpm);
  }

  const unavailable = !status.supported
    ? t('Sheet music recognition needs the desktop app; it is not available on phones and tablets yet.')
    : !isTauri()
      ? t('Sheet music recognition needs the local desktop app.')
      : !status.ready && status.download
        ? t(
            'The recognition models (about {megabytes} MB) are downloaded once from the homr project and then work offline.',
            { megabytes: status.download.megabytes },
          )
        : !status.ready
          ? t(
              'Sheet music recognition is not set up yet. Run {script} once in the LoopStudio folder (downloads about 160 MB of models) and restart the app.',
              { script: status.setupScript },
            )
          : '';
  const chooseButton = (
    <button className="button subtle" disabled={busy} onClick={() => input.current?.click()}>
      {pages.length ? t('Add more pages') : t('Choose photo / scan')}
    </button>
  );

  return (
    <div>
      <section className="instrument-card tool-panel">
        <div className="instrument-toolbar">
          <strong>{t('Notes from photo / scan')}</strong>
          {!canDropFiles && chooseButton}
        </div>
        {canDropFiles && (
          <DropZone
            big={!pages.length}
            accept={['pdf', 'png', 'jpg', 'jpeg']}
            disabled={busy}
            onFiles={(files) => void add(files)}
          >
            {chooseButton}
          </DropZone>
        )}
        <input
          hidden
          ref={input}
          type="file"
          multiple
          accept={fileAccept('.png,.jpg,.jpeg,.pdf')}
          onChange={(e) => {
            if (e.target.files?.length) void add(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="score-controls">
          <label>
            Instrument{' '}
            <select
              aria-label={t('Instrument of the notes')}
              value={instrument}
              disabled={busy}
              onChange={(e) => chooseInstrument(e.target.value as SheetInstrument)}
            >
              {Object.entries(SHEET_INSTRUMENTS).map(([id, item]) => (
                <option key={id} value={id}>
                  {t(item.label)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tempo (BPM){' '}
            <input
              aria-label={t('Tempo of the recognised notes')}
              type="number"
              min="20"
              max="400"
              value={bpm}
              disabled={busy}
              onChange={(e) => setBpm(+e.target.value)}
              onBlur={() => {
                const tempo = Math.round(Math.min(400, Math.max(20, bpm || 90)));
                setBpm(tempo);
                if (recognition && document && document.bpm !== tempo)
                  void convert(recognition, instrument, tempo);
              }}
            />
          </label>
          <span>
            {pages.length
              ? pages.length === 1
                ? pages[0].name
                : t('{count} pages', { count: pages.length })
              : t('No sheet music image chosen yet')}
          </span>
          <button
            className="button light"
            disabled={busy || !pages.length || !!unavailable}
            onClick={() => void run()}
          >
            {t('Recognise notes')}
          </button>
          {running && (
            <button className="button subtle" onClick={() => void cancel()}>
              {t('Cancel')}
            </button>
          )}
        </div>
        {unavailable && <p className="analysis-hint score-description">{unavailable}</p>}
        {!status.ready && status.download && (
          <div className="score-controls">
            <button className="button light" disabled={busy} onClick={() => void downloadModels()}>
              {t('Download recognition models')}
            </button>
          </div>
        )}
        <p className="analysis-hint score-description">
          {t(
            'Photographed or scanned: printed notes in treble and bass clef, including piano music with two staves. Best taken straight from above, well lit and without shadows. Several photos are joined into one piece in the chosen order. Handwriting and tablature are not recognised – use the other two tools for tabs.',
          )}
          {instrument === 'guitar' &&
            ` ${t('Guitar: as usual, the notes sound an octave lower than written and get fingerings automatically; rhythms are rounded to sixteenths.')}`}
        </p>
        {pages.length > 0 && (
          <section className="tool-pages">
            <div className="tool-page-list">
              {pages.map((page, index) => (
                <div className="tool-page" key={page.id}>
                  {page.kind === 'pdf' ? (
                    <span className="tool-page-pdf">PDF</span>
                  ) : (
                    <img src={convertFileSrc(page.path)} alt={t('Sheet music page {n}', { n: index + 1 })} />
                  )}
                  <span>
                    {pages.length > 1 ? `${t('Page {n}', { n: index + 1 })} · ` : ''}
                    {page.name}
                  </span>
                  {pages.length > 1 && (
                    <>
                      <button
                        className="button subtle"
                        disabled={busy || index === 0}
                        aria-label={t('Move page {n} up', { n: index + 1 })}
                        onClick={() => move(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        className="button subtle"
                        disabled={busy || index === pages.length - 1}
                        aria-label={t('Move page {n} down', { n: index + 1 })}
                        onClick={() => move(index, 1)}
                      >
                        ↓
                      </button>
                    </>
                  )}
                  <button
                    className="button subtle"
                    disabled={busy}
                    onClick={() => {
                      setPages((old) => old.filter((p) => p.id !== page.id));
                      setRecognition(null);
                      setDocument(null);
                    }}
                  >
                    {t('Remove')}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </section>
      {message && (
        <div className="notice" role="status">
          {message}
          {running && <progress max="100" value={progress} />}
        </div>
      )}
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
      {recognition && document && (
        <section className="instrument-card tool-panel">
          <div className="score-controls">
            <strong>{t('Check and use')}</strong>
            <span>
              {t('{count} staves', { count: recognition.staves })} · {Math.round(recognition.seconds)} s
            </span>
            {!mobileApp && (
              <button className="button subtle" disabled={busy} onClick={() => void saveMusicXml()}>
                {t('Save MusicXML')}
              </button>
            )}
            <button
              className="button light"
              disabled={busy}
              onClick={() => onImport({ ...document, id: crypto.randomUUID() })}
            >
              {t('Open in the practice room')}
            </button>
          </div>
          {warnings.map((warning, i) => (
            <p key={i} className="analysis-hint score-description">
              {warning}
            </p>
          ))}
          <p className="analysis-hint score-description">
            {t(
              'Play, choose a sound and correct single notes in the editor. The MusicXML can also be opened in MuseScore or Guitar Pro.',
            )}
          </p>
        </section>
      )}
      {document && (
        <ScoreStudio
          loadLabel={t('Choose another sheet music image')}
          active={active}
          key={document.id}
          document={document}
          media={noMedia}
          mediaKey="sheet-music"
          a={null}
          b={null}
          onLoad={() => input.current?.click()}
          initialState={playback}
          onStateChange={setPlayback}
          onChange={setDocument}
        />
      )}
    </div>
  );
}
