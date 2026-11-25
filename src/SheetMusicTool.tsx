import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { ScoreStudio, type ScoreDocument, type ScorePlaybackState } from './ScoreStudio';
import { SHEET_INSTRUMENTS, sheetMusicDocument, type SheetInstrument } from './sheetMusic';

type Page = { id: string; path: string; kind: string; name: string };
type Recognition = {
  jobId: string;
  musicxml: string;
  title: string | null;
  pages: number;
  staves: number;
  seconds: number;
};
type Status = { ready: boolean; supported: boolean; setupScript: string };
const MAX_PAGES = 8;
const INSTRUMENT_KEY = 'loopstudio.sheetMusic.instrument';

function storedInstrument(): SheetInstrument {
  try {
    return localStorage.getItem(INSTRUMENT_KEY) === 'guitar' ? 'guitar' : 'piano';
  } catch {
    return 'piano';
  }
}

/** Noten aus Fotos oder Scans erkennen (homr), anhören, prüfen und in den Übungsraum übernehmen. */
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
          `${converted.document.notes.length} Noten in ${converted.document.barCount ?? '—'} Takten erkannt. Bitte mit der Vorlage vergleichen.`,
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
      setError('Die Notenerkennung ist in der Desktop-App verfügbar.');
      return;
    }
    setError('');
    try {
      const staged: Page[] = [];
      for (const file of Array.from(files)) {
        if (file.size > 40 * 1024 * 1024) throw new Error(`${file.name}: maximal 40 MB pro Datei.`);
        const data = await invoke<{ path: string; kind: string }>(
          'stage_tab_input',
          await file.arrayBuffer(),
        );
        if (data.kind === 'webp') throw new Error(`${file.name}: Bitte PNG, JPEG oder PDF verwenden.`);
        staged.push({ ...data, id: crypto.randomUUID(), name: file.name });
      }
      setPages((old) => {
        const next = staged.some((p) => p.kind === 'pdf')
          ? staged.filter((p) => p.kind === 'pdf').slice(0, 1)
          : [...old.filter((p) => p.kind !== 'pdf'), ...staged];
        if (next.length > MAX_PAGES) {
          setError(`Maximal ${MAX_PAGES} Seiten; überzählige Seiten wurden nicht übernommen.`);
          return next.slice(0, MAX_PAGES);
        }
        return next;
      });
      if (staged.some((p) => p.kind === 'pdf') && staged.length > 1)
        setError('Ein PDF wird einzeln erkannt; weitere Dateien wurden nicht übernommen.');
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
    setMessage('Erkennung wird vorbereitet …');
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

  async function cancel() {
    if (job.current) {
      generation.current++;
      await invoke('cancel_notes_ocr', { jobId: job.current });
      setMessage('Erkennung abgebrochen.');
      setRunning(false);
      setBusy(false);
    }
  }

  async function saveMusicXml() {
    if (!recognition) return;
    try {
      const name = (document?.name ?? 'Erkannte Noten.gp').replace(/\.gp$/, '');
      const path = await save({
        defaultPath: `${name}.musicxml`,
        filters: [{ name: 'MusicXML', extensions: ['musicxml'] }],
      });
      if (path) {
        await invoke('save_notes_ocr_result', { jobId: recognition.jobId, destination: path });
        setMessage('MusicXML gespeichert.');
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
      // Nur eine Bequemlichkeit; ohne Speicher gilt die Auswahl für diese Sitzung.
    }
    if (recognition) void convert(recognition, next, bpm);
  }

  const drop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!busy && e.dataTransfer.files.length) void add(e.dataTransfer.files);
  };
  const unavailable = !status.supported
    ? 'Die Notenerkennung braucht die Desktop-App; auf Android ist sie noch nicht verfügbar.'
    : !isTauri()
      ? 'Die Notenerkennung braucht die lokale Desktop-App.'
      : !status.ready
        ? `Die Notenerkennung ist noch nicht eingerichtet. Einmal ${status.setupScript} im LoopStudio-Ordner ausführen (lädt etwa 180 MB Modelle) und die App neu starten.`
        : '';

  return (
    <div onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <section className="instrument-card tool-panel">
        <div className="instrument-toolbar">
          <strong>Noten aus Foto / Scan</strong>
          <button className="button subtle" disabled={busy} onClick={() => input.current?.click()}>
            {pages.length ? 'Weitere Seiten hinzufügen' : 'Foto / Scan auswählen'}
          </button>
        </div>
        <input
          hidden
          ref={input}
          type="file"
          multiple
          accept=".png,.jpg,.jpeg,.pdf"
          onChange={(e) => {
            if (e.target.files?.length) void add(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="score-controls">
          <label>
            Instrument{' '}
            <select
              aria-label="Instrument der Noten"
              value={instrument}
              disabled={busy}
              onChange={(e) => chooseInstrument(e.target.value as SheetInstrument)}
            >
              {Object.entries(SHEET_INSTRUMENTS).map(([id, item]) => (
                <option key={id} value={id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tempo (BPM){' '}
            <input
              aria-label="Tempo der erkannten Noten"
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
                : `${pages.length} Seiten`
              : 'Noch kein Notenbild ausgewählt'}
          </span>
          <button
            className="button light"
            disabled={busy || !pages.length || !!unavailable}
            onClick={() => void run()}
          >
            Noten erkennen
          </button>
          {running && (
            <button className="button subtle" onClick={() => void cancel()}>
              Abbrechen
            </button>
          )}
        </div>
        {unavailable && <p className="analysis-hint score-description">{unavailable}</p>}
        <p className="analysis-hint score-description">
          Fotografiert oder gescannt: gedruckte Noten im Violin- und Bassschlüssel, auch Klaviersatz mit zwei
          Systemen. Am besten gerade von oben, gut ausgeleuchtet und ohne Schatten. Mehrere Fotos werden in
          der gewählten Reihenfolge zu einem Stück zusammengesetzt. Handschrift und Tabulaturen werden nicht
          erkannt – für Tabs die beiden anderen Werkzeuge verwenden.
          {instrument === 'guitar' &&
            ' Gitarre: Die Noten erklingen wie üblich eine Oktave tiefer als notiert und bekommen automatisch Griffe; Rhythmen werden dabei auf Sechzehntel gerundet.'}
        </p>
        {pages.length > 0 && (
          <section className="tool-pages">
            <div className="tool-page-list">
              {pages.map((page, index) => (
                <div className="tool-page" key={page.id}>
                  {page.kind === 'pdf' ? (
                    <span className="tool-page-pdf">PDF</span>
                  ) : (
                    <img src={convertFileSrc(page.path)} alt={`Notenseite ${index + 1}`} />
                  )}
                  <span>
                    {pages.length > 1 ? `Seite ${index + 1} · ` : ''}
                    {page.name}
                  </span>
                  {pages.length > 1 && (
                    <>
                      <button
                        className="button subtle"
                        disabled={busy || index === 0}
                        aria-label={`Seite ${index + 1} nach oben`}
                        onClick={() => move(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        className="button subtle"
                        disabled={busy || index === pages.length - 1}
                        aria-label={`Seite ${index + 1} nach unten`}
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
                    Entfernen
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
            <strong>Prüfen und weiterverwenden</strong>
            <span>
              {recognition.staves} Notensysteme · {Math.round(recognition.seconds)} s
            </span>
            <button className="button subtle" disabled={busy} onClick={() => void saveMusicXml()}>
              MusicXML speichern
            </button>
            <button
              className="button light"
              disabled={busy}
              onClick={() => onImport({ ...document, id: crypto.randomUUID() })}
            >
              Im Übungsraum öffnen
            </button>
          </div>
          {warnings.map((warning, i) => (
            <p key={i} className="analysis-hint score-description">
              {warning}
            </p>
          ))}
          <p className="analysis-hint score-description">
            Abspielen, Klang wählen und einzelne Noten im Editor korrigieren. Das MusicXML lässt sich auch in
            MuseScore oder Guitar Pro öffnen.
          </p>
        </section>
      )}
      {document && (
        <ScoreStudio
          loadLabel="Anderes Notenbild wählen"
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
