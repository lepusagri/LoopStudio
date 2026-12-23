import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { invokeBinary } from './stageMedia';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import { parseGuitarPro } from './guitarPro';
import { TabStringSelection } from './TabStringSelection';
import { ScoreStudio, type ScoreDocument, type ScorePlaybackState } from './ScoreStudio';
import { SheetMusicTool } from './SheetMusicTool';
import { SectionLayout, SectionNav, rememberArea, rememberedArea } from './SectionNav';
import { DropZone } from './DropZone';
import { t } from './i18n';
import { fileAccept, mobileApp } from './platform';

type Crop = { x: number; y: number; width: number; height: number };
type Result = {
  engine: string;
  filename: string;
  gp5: string;
  tokens: string;
  report: { notes?: number; measures?: number; bars?: number; warnings?: string[]; [key: string]: unknown };
  jobId: string;
};
type Work = {
  path: string;
  kind: string;
  name: string;
  result?: Result;
  document?: ScoreDocument;
  state?: ScorePlaybackState;
};
type Clip = { id: string; path: string; time: number };
type Tool = 'pdf' | 'omr' | 'video' | 'notes';
// Android: only the sheet music recognition runs inside the app so far.
const TOOLS: Tool[] = mobileApp ? ['notes'] : ['pdf', 'omr', 'video', 'notes'];
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov', 'm4v'];
const TOOL_KEY = 'loopstudio.tools.section';
const full: Crop = { x: 0, y: 0, width: 1, height: 1 };
export function TabTools({ onImport, active }: { active: boolean; onImport: (doc: ScoreDocument) => void }) {
  const [tool, setTool] = useState<Tool>(() => rememberedArea(TOOL_KEY, TOOLS)),
    // Clips from a video go onto one PDF page (PDF-to-GP5) or, one at a time, to Guitar Tab OMR.
    [videoEngine, setVideoEngine] = useState<'pdf' | 'omr'>('pdf'),
    engine: 'pdf' | 'omr' = tool === 'omr' ? 'omr' : tool === 'video' ? videoEngine : 'pdf',
    [work, setWork] = useState<Partial<Record<'pdf' | 'omr', Work>>>({});
  const [status, setStatus] = useState({
      pdf: false,
      omr: false,
      backend: 'Rust',
      setupScript: 'setup-tab-tools.ps1',
    }),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
  const [bpm, setBpm] = useState(120),
    [video, setVideo] = useState(''),
    [time, setTime] = useState(30),
    [duration, setDuration] = useState(0),
    [frame, setFrame] = useState(''),
    [crop, setCrop] = useState<Crop>(full),
    [clips, setClips] = useState<Clip[]>([]);
  const [progress, setProgress] = useState(0);
  const [strings, setStrings] = useState(6);
  const input = useRef<HTMLInputElement>(null),
    job = useRef<string | null>(null),
    alive = useRef(true),
    generation = useRef(0),
    drag = useRef<{ x: number; y: number } | null>(null);
  const noMedia = useRef<HTMLVideoElement | null>(null),
    videoPlayer = useRef<HTMLVideoElement | null>(null);
  const current = work[engine];
  const rememberState = useCallback(
    (state: ScorePlaybackState) =>
      setWork((old) => (old[engine] ? { ...old, [engine]: { ...old[engine]!, state } } : old)),
    [engine],
  );
  useEffect(() => {
    alive.current = true;
    if (isTauri())
      void invoke<typeof status>('tab_tools_status')
        .then(setStatus)
        .catch(() => {});
    return () => {
      alive.current = false;
      generation.current++;
      if (job.current) void invoke('cancel_tab_tool', { jobId: job.current });
    };
  }, []);
  const toolList: { id: Tool; label: string; intro: string; badge?: string }[] = [
    {
      id: 'pdf',
      label: t('Tabs from PDF / image'),
      intro: t('PDF or screenshot → Guitar Pro (PDF-to-GP5).'),
    },
    {
      id: 'omr',
      label: t('Tab line (OMR)'),
      badge: t('Beta'),
      intro: t('A single tab line → recognised notes (Guitar Tab OMR).'),
    },
    {
      id: 'video',
      label: t('Tabs from video'),
      intro: t('Cut tab overlays from a video and recognise them.'),
    },
    { id: 'notes', label: t('Notes from photo'), intro: t('Piano / guitar sheet music → playable score') },
  ];
  const shown = toolList.filter((item) => TOOLS.includes(item.id));
  const toolInfo = shown.find((item) => item.id === tool) ?? shown[0];
  function changeEngine(next: Tool) {
    setTool(next);
    rememberArea(TOOL_KEY, next);
    setError('');
    setMessage('');
  }
  async function load(file: File) {
    if (!isTauri()) {
      setError(t('The local tab tools are available in the desktop app.'));
      return;
    }
    setError('');
    try {
      if (file.size > 40 * 1024 * 1024) throw new Error(t('At most 40 MB per file.'));
      const data = await invokeBinary<{ path: string; kind: string }>(
        'stage_tab_input',
        await file.arrayBuffer(),
      );
      if (engine === 'pdf') setClips([]);
      setWork((old) => ({ ...old, [engine]: { ...data, name: file.name } }));
    } catch (e) {
      setError(String(e));
    }
  }
  async function chooseVideo() {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: t('Local video'), extensions: VIDEO_EXTENSIONS }],
      });
      if (typeof path === 'string') await takeVideo(path);
    } catch (e) {
      setError(String(e));
    }
  }
  /** A video on this computer, chosen in the dialog or dropped. */
  async function takeVideo(path: string) {
    try {
      setVideo(await invoke<string>('prepare_tab_video', { source: path }));
      setTime(0);
      setDuration(0);
      setFrame('');
      setCrop(full);
    } catch (e) {
      setError(String(e));
    }
  }
  function seek(value: number) {
    const next = Math.max(0, Math.min(duration || 86400, value));
    setTime(next);
    if (videoPlayer.current) videoPlayer.current.currentTime = next;
    setFrame('');
  }
  async function getFrame() {
    videoPlayer.current?.pause();
    setBusy(true);
    setError('');
    try {
      const path = await invoke<string>('extract_tab_frame', { source: video, time, crop: null });
      setFrame(path);
      setCrop(full);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function coordinate(e: PointerEvent<HTMLImageElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    };
  }
  async function applyCrop() {
    setBusy(true);
    setError('');
    try {
      const path = await invoke<string>('extract_tab_frame', { source: video, time, crop });
      if (engine === 'pdf') {
        if (clips.length >= 8) throw new Error(t('At most eight clips per PDF.'));
        setClips((old) => [...old, { id: crypto.randomUUID(), path, time }]);
        setWork((old) => ({ ...old, pdf: undefined }));
        setMessage(t('Clip added to the shared PDF page.'));
      } else {
        setWork((old) => ({
          ...old,
          [engine]: { path, kind: 'png', name: t('Video tab at {seconds} s', { seconds: time.toFixed(2) }) },
        }));
        setMessage(t('Image clip taken over. Now start the recognition.'));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function exportPdf() {
    try {
      const destination = await save({
        defaultPath: 'Videotabs.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (destination) {
        setBusy(true);
        await invoke('compose_tab_pdf', { sources: clips.map((item) => item.path), destination });
        setMessage(t('Combined PDF saved.'));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (!current && !(engine === 'pdf' && clips.length)) return;
    const id = crypto.randomUUID(),
      token = ++generation.current;
    job.current = id;
    setBusy(true);
    setError('');
    setProgress(0);
    setMessage(t('Preparing the tool …'));
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; message: string; percent: number }>(
        'tab-tool-progress',
        (e) => {
          if (alive.current && e.payload.jobId === id) {
            setMessage(e.payload.message);
            setProgress(e.payload.percent);
          }
        },
      );
      const source =
        engine === 'pdf' && clips.length
          ? await invoke<string>('compose_tab_pdf', {
              sources: clips.map((item) => item.path),
              destination: null,
            })
          : current!.path;
      const result = await invoke<Result>('run_tab_tool', {
        source,
        engine,
        bpm,
        strings: engine === 'pdf' ? strings : 0,
        jobId: id,
      });
      if (!alive.current || token !== generation.current) return;
      const bytes = Uint8Array.from(atob(result.gp5), (c) => c.charCodeAt(0)).buffer,
        parsed = await parseGuitarPro(bytes);
      if (!alive.current || token !== generation.current) return;
      setWork((old) => ({
        ...old,
        [engine]: {
          ...(current ?? { path: source, kind: 'pdf', name: 'Videotabs.pdf' }),
          path: source,
          kind: engine === 'pdf' && clips.length ? 'pdf' : (current?.kind ?? 'pdf'),
          result,
          document: { ...parsed, id: crypto.randomUUID(), name: result.filename, gp: bytes },
          state: undefined,
        },
      }));
      setMessage(t('Result ready. Please check it against the image.'));
    } catch (e) {
      if (alive.current && token === generation.current) {
        setMessage('');
        setError(String(e));
      }
    } finally {
      unlisten?.();
      job.current = null;
      if (alive.current) setBusy(false);
    }
  }
  async function cancel() {
    if (job.current) {
      generation.current++;
      await invoke('cancel_tab_tool', { jobId: job.current });
      setMessage(t('Cancelling the recognition …'));
    }
  }
  async function exportResult(kind: 'gp5' | 'json' | 'tokens') {
    if (!current?.result) return;
    try {
      const path = await save({
        defaultPath:
          kind === 'gp5' ? current.result.filename : `tab-result.${kind === 'tokens' ? 'txt' : 'json'}`,
        filters: [
          {
            name: kind === 'gp5' ? 'Guitar Pro 5' : kind === 'tokens' ? t('Raw OMR data') : t('Check report'),
            extensions: [kind === 'tokens' ? 'txt' : kind],
          },
        ],
      });
      if (path) await invoke('save_tab_artifact', { jobId: current.result.jobId, kind, destination: path });
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <main className="tab-tools">
      <header className="topbar">
        <div className="breadcrumb">
          {t('Tools')} <span>/</span> <strong>{toolInfo.label}</strong>
        </div>
        <span className="privacy">{t('LOCAL FILES · SEPARATE WORKSPACE')}</span>
      </header>
      <div className="workspace">
        <SectionLayout
          nav={
            <SectionNav
              label={t('Tools')}
              groups={[{ items: shown }]}
              current={tool}
              onChoose={changeEngine}
              disabled={busy}
            />
          }
        >
          <section className="heading">
            <div>
              <h1>{toolInfo.label}</h1>
              <p>{toolInfo.intro}</p>
            </div>
          </section>
          {/* Bleibt beim Wechsel zwischen den Werkzeugen erhalten, damit das Erkennungsergebnis nicht verloren geht. */}
          <div hidden={tool !== 'notes'}>
            <SheetMusicTool active={active && tool === 'notes'} onImport={onImport} />
          </div>
          {tool !== 'notes' && (
            <>
              {tool === 'video' && (
                <section className="instrument-card tool-panel">
                  <div className="instrument-toolbar">
                    <strong>{t('Video')}</strong>
                    <span className="score-controls" role="radiogroup" aria-label={t('Recognise clips with')}>
                      {(['pdf', 'omr'] as const).map((item) => (
                        <button
                          key={item}
                          role="radio"
                          aria-checked={videoEngine === item}
                          className={videoEngine === item ? 'button light' : 'button subtle'}
                          disabled={busy}
                          onClick={() => setVideoEngine(item)}
                        >
                          {item === 'pdf' ? 'PDF-to-GP5' : 'Guitar Tab OMR'}
                        </button>
                      ))}
                    </span>
                  </div>
                  <div className="score-controls">
                    <DropZone
                      accept={VIDEO_EXTENSIONS}
                      multiple={false}
                      disabled={busy}
                      onPaths={([file]) => void takeVideo(file.path)}
                    >
                      <button
                        className="button subtle"
                        disabled={busy || !isTauri()}
                        onClick={() => void chooseVideo()}
                      >
                        {t('Choose video')}
                      </button>
                    </DropZone>
                    <span className="tool-path">{video || t('Separate video choice for the tab tools')}</span>
                  </div>
                  {video && (
                    <>
                      <video
                        className="tool-video"
                        ref={videoPlayer}
                        src={convertFileSrc(video)}
                        controls
                        preload="metadata"
                        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
                        onTimeUpdate={(e) => {
                          setTime(e.currentTarget.currentTime);
                          setFrame('');
                        }}
                      />
                      <div className="tool-scrub">
                        <button className="button subtle" disabled={busy} onClick={() => seek(time - 0.1)}>
                          −{t('0.1 s')}
                        </button>
                        <input
                          aria-label={t('Video position')}
                          type="range"
                          min="0"
                          max={duration || 1}
                          step=".04"
                          value={Math.min(time, duration || 1)}
                          disabled={busy || !duration}
                          onChange={(e) => seek(+e.target.value)}
                        />
                        <button className="button subtle" disabled={busy} onClick={() => seek(time + 0.1)}>
                          +{t('0.1 s')}
                        </button>
                        <span>{time.toFixed(2)} s</span>
                        <button className="button light" disabled={busy} onClick={() => void getFrame()}>
                          {t('Take frame')}
                        </button>
                      </div>
                    </>
                  )}
                  {frame && (
                    <>
                      <p className="analysis-hint score-description">
                        {t(
                          'Drag a rectangle around a complete tab line in the image. Leave out cut-off bars if possible.',
                        )}
                      </p>
                      <div className="tool-frame">
                        <img
                          draggable={false}
                          src={convertFileSrc(frame)}
                          alt={t('Video frame for choosing the tab area')}
                          onPointerDown={(e) => {
                            drag.current = coordinate(e);
                            e.currentTarget.setPointerCapture(e.pointerId);
                          }}
                          onPointerMove={(e) => {
                            if (drag.current) {
                              const end = coordinate(e);
                              setCrop({
                                x: Math.min(drag.current.x, end.x),
                                y: Math.min(drag.current.y, end.y),
                                width: Math.max(0.01, Math.abs(end.x - drag.current.x)),
                                height: Math.max(0.01, Math.abs(end.y - drag.current.y)),
                              });
                            }
                          }}
                          onPointerCancel={() => {
                            drag.current = null;
                          }}
                          onPointerUp={() => {
                            drag.current = null;
                          }}
                        />
                        <div
                          className="tool-crop"
                          style={{
                            left: `${crop.x * 100}%`,
                            top: `${crop.y * 100}%`,
                            width: `${crop.width * 100}%`,
                            height: `${crop.height * 100}%`,
                          }}
                        />
                      </div>
                      <div className="score-controls">
                        <button
                          className="button light"
                          disabled={busy || (engine === 'pdf' && clips.length >= 8)}
                          onClick={() => void applyCrop()}
                        >
                          {engine === 'pdf' ? t('Add to PDF page') : t('Use for Guitar Tab OMR')}
                        </button>
                        <button className="button subtle" onClick={() => setCrop(full)}>
                          {t('Whole image')}
                        </button>
                      </div>
                    </>
                  )}
                  {engine === 'pdf' && clips.length > 0 && (
                    <section className="tool-pages">
                      <div className="score-controls">
                        <strong>Ausschnitte von oben nach unten ({clips.length}/8)</strong>
                        <button className="button subtle" disabled={busy} onClick={() => void exportPdf()}>
                          {t('Save PDF')}
                        </button>
                      </div>
                      <div className="tool-page-list">
                        {clips.map((item, index) => (
                          <div className="tool-page" key={item.id}>
                            <img src={convertFileSrc(item.path)} alt={t('Clip {n}', { n: index + 1 })} />
                            <span>
                              {t('Clip {n}', { n: index + 1 })} · {item.time.toFixed(2)} s
                            </span>
                            <button
                              className="button subtle"
                              disabled={busy || index === 0}
                              onClick={() => {
                                setClips((old) => {
                                  const next = [...old];
                                  [next[index - 1], next[index]] = [next[index], next[index - 1]];
                                  return next;
                                });
                                setWork((old) => ({ ...old, pdf: undefined }));
                              }}
                            >
                              ↑
                            </button>
                            <button
                              className="button subtle"
                              disabled={busy || index === clips.length - 1}
                              onClick={() => {
                                setClips((old) => {
                                  const next = [...old];
                                  [next[index], next[index + 1]] = [next[index + 1], next[index]];
                                  return next;
                                });
                                setWork((old) => ({ ...old, pdf: undefined }));
                              }}
                            >
                              ↓
                            </button>
                            <button
                              className="button subtle"
                              disabled={busy}
                              onClick={() => {
                                setClips((old) => old.filter((clip) => clip.id !== item.id));
                                setWork((old) => ({ ...old, pdf: undefined }));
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
              )}
              <section className="instrument-card tool-panel">
                <div className="instrument-toolbar">
                  <strong>{engine === 'pdf' ? 'PDF-to-GP5' : 'Guitar Tab OMR'}</strong>
                </div>
                {tool !== 'video' && (
                  <DropZone
                    big={!current}
                    accept={engine === 'pdf' ? ['pdf', ...IMAGE_EXTENSIONS] : IMAGE_EXTENSIONS}
                    multiple={false}
                    disabled={busy}
                    onFiles={([file]) => void load(file)}
                  >
                    <button className="button subtle" disabled={busy} onClick={() => input.current?.click()}>
                      {engine === 'pdf' ? t('Choose PDF / image') : t('Choose tab image')}
                    </button>
                  </DropZone>
                )}
                <input
                  hidden
                  ref={input}
                  type="file"
                  accept={fileAccept(
                    engine === 'pdf' ? '.pdf,.png,.jpg,.jpeg,.webp' : '.png,.jpg,.jpeg,.webp',
                  )}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void load(file);
                    e.target.value = '';
                  }}
                />
                <div className="score-controls">
                  <label>
                    Tempo (BPM){' '}
                    <input
                      aria-label={t('Tool tempo')}
                      type="number"
                      min="20"
                      max="400"
                      value={bpm}
                      disabled={busy}
                      onChange={(e) => setBpm(+e.target.value)}
                    />
                  </label>
                  <span>
                    {engine === 'pdf' && clips.length
                      ? t('{count} clips on one PDF page', { count: clips.length })
                      : current?.name || t('No file chosen yet')}
                  </span>
                  <button
                    className="button light"
                    disabled={
                      busy ||
                      (!current && !(engine === 'pdf' && clips.length)) ||
                      !status[engine] ||
                      (engine === 'omr' && current?.kind === 'pdf')
                    }
                    onClick={() => void run()}
                  >
                    {t('Start recognition')}
                  </button>
                  {busy && job.current && (
                    <button className="button subtle" onClick={() => void cancel()}>
                      {t('Cancel')}
                    </button>
                  )}
                </div>
                {engine === 'pdf' && (
                  <div className="score-controls">
                    <TabStringSelection value={strings} onChange={setStrings} disabled={busy} />
                  </div>
                )}
                {!status[engine] && (
                  <p className="analysis-hint score-description">
                    {isTauri()
                      ? t('The optional tool runtime is missing. Run {script} once.', {
                          script: status.setupScript,
                        })
                      : t('Recognition needs the local desktop app.')}
                  </p>
                )}
                <p className="analysis-hint score-description">
                  {engine === 'pdf'
                    ? t(
                        'Reads PDFs and clear tab images with the local PDF-to-GP5 converter. In images, numbers and rhythm may be misread.',
                      )
                    : t(
                        'Reads a single, cleanly cropped tab line with the published Guitar Tab OMR model. Always check output and bar lines. Currently CPU; separate optional test runtime.',
                      )}
                </p>
                {current && current.kind !== 'pdf' && (
                  <img
                    className="tool-input-preview"
                    src={convertFileSrc(current.path)}
                    alt={t('Input image for tab recognition')}
                  />
                )}
              </section>
              {message && (
                <div className="notice" role="status">
                  {message}
                  {busy && <progress max="100" value={progress} />}
                </div>
              )}
              {error && (
                <p className="analysis-error" role="alert">
                  {error}
                </p>
              )}
              {current?.result && (
                <section className="instrument-card tool-panel">
                  <div className="score-controls">
                    <strong>{t('Check and use')}</strong>
                    <span>
                      {t('{entries} entries · {bars} bars', {
                        entries: current.result.report.notes ?? '—',
                        bars: current.result.report.measures ?? current.result.report.bars ?? '—',
                      })}
                    </span>
                    <button className="button subtle" onClick={() => void exportResult('gp5')}>
                      {t('Save recognised GP5')}
                    </button>
                    <button className="button subtle" onClick={() => void exportResult('json')}>
                      {t('Save check report')}
                    </button>
                    {current.result.tokens && (
                      <button className="button subtle" onClick={() => void exportResult('tokens')}>
                        {t('Save raw OMR data')}
                      </button>
                    )}
                    <button
                      className="button light"
                      disabled={!current.document}
                      onClick={() => {
                        if (current.document) onImport({ ...current.document, id: crypto.randomUUID() });
                      }}
                    >
                      {t('Open edited version in the practice room')}
                    </button>
                  </div>
                  {current.result.report.warnings?.map((warning, i) => (
                    <p key={i} className="analysis-hint score-description">
                      {warning}
                    </p>
                  ))}
                  <p className="analysis-hint score-description">
                    {t(
                      'The GP5 file contains the direct recognition result. Corrections in the preview are passed on as a loop version when you explicitly take it over.',
                    )}
                  </p>
                  {current.result.tokens && (
                    <details className="tool-raw">
                      <summary>{t('Show recognised OMR symbols')}</summary>
                      <pre>{current.result.tokens}</pre>
                    </details>
                  )}
                </section>
              )}
              {current?.document && (
                <ScoreStudio
                  loadLabel={t('Choose another PDF / tab image')}
                  active={active}
                  key={current.document.id}
                  document={current.document}
                  media={noMedia}
                  mediaKey="tab-tools"
                  a={null}
                  b={null}
                  onLoad={() => input.current?.click()}
                  initialState={current.state}
                  onStateChange={rememberState}
                  onChange={(document) =>
                    setWork((old) => ({ ...old, [engine]: { ...old[engine]!, document } }))
                  }
                />
              )}
            </>
          )}
          <p className="analysis-hint">
            {t('Tools')}:{' '}
            <a href="https://github.com/F100Pilot/PDF-to-GP5" target="_blank" rel="noreferrer">
              PDF-to-GP5 (MIT)
            </a>{' '}
            ·{' '}
            <a href="https://huggingface.co/kk9293/guitar-tab-omr" target="_blank" rel="noreferrer">
              {t('Guitar Tab OMR (experimental, model licence “other”)')}
            </a>{' '}
            ·{' '}
            <a href="https://github.com/liebharc/homr" target="_blank" rel="noreferrer">
              homr (AGPL-3.0)
            </a>
            . {t('Model weights are downloaded separately to this computer.')}
          </p>
        </SectionLayout>
      </div>
    </main>
  );
}
