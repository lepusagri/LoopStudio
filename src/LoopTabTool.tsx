import { loopForScore } from './loopResize';
import { TabStringSelection } from './TabStringSelection';
import { useEffect, useRef, useState, type RefObject, type PointerEvent } from 'react';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { parseGuitarPro } from './guitarPro';
import { ensureGp7 } from './gp7Document';
import { serializeScore, restoreScore } from './loopMaterials';
import { FretworkEditor } from './FretworkEditor';
import { loopScoreFit, replaceScoreTrack, type TabDraft } from './loopTabs';
import type { Loop } from './music';
import type { ScoreDocument } from './ScoreStudio';
type Crop = { x: number; y: number; width: number; height: number };
const full: Crop = { x: 0, y: 0, width: 1, height: 1 };
async function imageData(path: string) {
  const response = await fetch(convertFileSrc(path));
  if (!response.ok) throw new Error('Bild/PDF konnte nicht gelesen werden.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  let value = '';
  for (let i = 0; i < bytes.length; i += 32768) value += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(value);
}
function buffer(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0)).buffer;
}
export function LoopTabTool({
  loop,
  source,
  blob,
  player,
  draft,
  onDraft,
  onApply,
  active,
  activeDocument,
  onResize,
  mediaDuration,
}: {
  loop: Loop;
  source?: string;
  blob?: Blob;
  player: RefObject<HTMLVideoElement | null>;
  draft: TabDraft;
  onDraft: (draft: TabDraft) => void;
  onApply: (document: ScoreDocument, align: boolean) => Promise<void>;
  active: boolean;
  activeDocument: ScoreDocument | null;
  mediaDuration: number;
  onResize: (doc: ScoreDocument, useFirstBeat: boolean) => Promise<void>;
}) {
  const [opened, setOpened] = useState(false),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false),
    [frame, setFrame] = useState(''),
    [frameTime, setFrameTime] = useState(0),
    [crop, setCrop] = useState(full),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [editing, setEditing] = useState(false);
  const alive = useRef(true),
    job = useRef<string | null>(null),
    drag = useRef<{ x: number; y: number } | null>(null);
  const [target, setTarget] = useState('all'),
    [useFirstBeat, setUseFirstBeat] = useState(false);
  const [strings, setStrings] = useState(6);
  const candidate = draft.candidate ? restoreScore(draft.candidate) : null;
  const fit = candidate ? loopScoreFit(candidate, loop) : null;
  let resized: Loop | null = null,
    resizeError = '';
  if (candidate) {
    try {
      resized = loopForScore(loop, candidate, mediaDuration, useFirstBeat);
    } catch (e) {
      resizeError = String(e);
    }
  }
  async function resize() {
    if (!candidate) return;
    setBusy(true);
    setError('');
    try {
      await onResize(candidate, useFirstBeat);
      if (alive.current) setMessage('Loopdauer und gesamte Partitur übernommen.');
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void invoke<{ pdf: boolean }>('tab_tools_status')
      .then((v) => {
        if (alive.current) setReady(v.pdf);
      })
      .catch(() => {});
    return () => {
      alive.current = false;
      if (job.current) void invoke('cancel_tab_tool', { jobId: job.current }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!active) setEditing(false);
  }, [active]);
  async function sourcePath() {
    return (
      source ??
      (blob
        ? await invoke<string>('stage_media', await blob.arrayBuffer())
        : Promise.reject(new Error('Die lokale Aufnahme fehlt.')))
    );
  }
  async function capture() {
    if (player.current?.seeking) {
      setError('Bitte warten, bis das Video an der gewählten Position angekommen ist.');
      return;
    }
    player.current?.pause();
    const time = player.current?.currentTime ?? loop.start;
    setBusy(true);
    setError('');
    try {
      const path = await invoke<string>('extract_tab_frame', {
        source: await sourcePath(),
        time,
        crop: null,
      });
      if (alive.current) {
        setFrame(path);
        setFrameTime(time);
        setCrop(full);
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function coordinate(e: PointerEvent<HTMLImageElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    };
  }
  function changeClips(clips: TabDraft['clips']) {
    onDraft({ ...draft, clips, pdf: undefined, candidate: undefined });
    setMessage('Ausschnitte geändert. Erkennung kann neu gestartet werden.');
  }
  async function add() {
    setBusy(true);
    setError('');
    try {
      const path = await invoke<string>('extract_tab_frame', {
        source: await sourcePath(),
        time: frameTime,
        crop,
      });
      const image = await imageData(path);
      if (draft.clips.reduce((n, c) => n + c.image.length, 0) + image.length > 24 * 1024 * 1024)
        throw new Error('Die Ausschnitte sind zusammen zu groß. Bitte kleinere Tab-Bereiche wählen.');
      if (alive.current) changeClips([...draft.clips, { id: crypto.randomUUID(), time: frameTime, image }]);
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function compose(destination: string | null = null) {
    const sources = [];
    for (const clip of draft.clips) {
      const staged = await invoke<{ path: string }>('stage_tab_input', buffer(clip.image));
      sources.push(staged.path);
    }
    return invoke<string>('compose_tab_pdf', { sources, destination });
  }
  async function exportPdf() {
    try {
      const destination = await save({
        defaultPath: `${loop.name}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!destination) return;
      setBusy(true);
      await compose(destination);
      if (alive.current) setMessage('PDF gespeichert. Die Ausschnitte bleiben beim Loop erhalten.');
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function recognize() {
    const id = crypto.randomUUID();
    job.current = id;
    setBusy(true);
    setError('');
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; message: string }>('tab-tool-progress', (event) => {
        if (alive.current && event.payload.jobId === id) setMessage(event.payload.message);
      });
      const source = await compose();
      if (!alive.current) return;
      const pdf = await imageData(source);
      const result = await invoke<{ gp5: string; report: { warnings?: string[] } }>('run_tab_tool', {
        source,
        engine: 'pdf',
        strings,
        bpm: Math.round(loop.rhythm!.bpm!),
        numerator: loop.rhythm!.beatsPerBar,
        denominator: loop.rhythm!.beatUnit,
        jobId: id,
      });
      if (!alive.current) return;
      const bytes = buffer(result.gp5),
        parsed = await parseGuitarPro(bytes);
      const doc = await ensureGp7({
        ...parsed,
        id: crypto.randomUUID(),
        name: `${loop.name} · erkannte Tabs.gp`,
        gp: bytes,
      });
      if (alive.current) {
        onDraft({ ...draft, pdf, warnings: result.report.warnings, candidate: serializeScore(doc) });
        setMessage('Ergebnis gespeichert. Takte vergleichen und vor dem Übernehmen prüfen.');
      }
    } catch (e) {
      if (alive.current) {
        setMessage('');
        setError(String(e));
      }
    } finally {
      unlisten?.();
      job.current = null;
      if (alive.current) setBusy(false);
    }
  }
  async function apply(align: boolean, doc = candidate) {
    if (!doc) return;
    setBusy(true);
    setError('');
    try {
      const next =
        target !== 'all' && doc === candidate && activeDocument
          ? await replaceScoreTrack(activeDocument, doc, +target)
          : doc;
      await onApply(next, align);
      if (alive.current) setMessage('Partitur für diesen Loop übernommen.');
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <details
      className="instrument-card tool-panel loop-tab-tool"
      onToggle={(e) => setOpened(e.currentTarget.open)}
    >
      <summary>
        Tabs aus dem Video übernehmen · {draft.clips.length} Ausschnitte
        {candidate ? ' · Ergebnis vorhanden' : ''}
      </summary>
      {opened && (
        <>
          <p className="analysis-hint score-description">
            Video oben abspielen oder mit dem Schieber zur Tabulatur gehen. Ganze Takte mit allen sechs Saiten
            ausschneiden; doppelte Takte vermeiden. Die Ausschnitte werden auf einer PDF-Seite untereinander
            angeordnet.
          </p>
          <div className="score-controls">
            <button className="button subtle" disabled={busy} onClick={() => void capture()}>
              Aktuelles Standbild ausschneiden
            </button>
            <button
              className="button subtle"
              disabled={busy || !draft.clips.length}
              onClick={() => void exportPdf()}
            >
              PDF speichern
            </button>
            <button
              className="button light"
              disabled={busy || !ready || !draft.clips.length || !loop.rhythm?.bpm}
              onClick={() => void recognize()}
            >
              {busy ? 'Wird verarbeitet …' : 'Tabs erkennen'}
            </button>
            {busy && job.current && (
              <button
                className="button subtle"
                onClick={() => void invoke('cancel_tab_tool', { jobId: job.current })}
              >
                Abbrechen
              </button>
            )}
          </div>
          <div className="score-controls">
            <TabStringSelection value={strings} onChange={setStrings} disabled={busy} />
          </div>
          {!loop.rhythm?.bpm && (
            <p className="analysis-hint score-description">
              Vor der Erkennung das Tempo des Loops bestätigen.
            </p>
          )}
          {!ready && (
            <p className="analysis-hint score-description">Die optionale PDF-to-GP5-Laufzeit fehlt.</p>
          )}
          {frame && (
            <>
              <div className="tool-frame">
                <img
                  src={convertFileSrc(frame)}
                  draggable={false}
                  alt="Standbild zum Ausschneiden"
                  onPointerDown={(e) => {
                    drag.current = coordinate(e);
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (drag.current) {
                      const p = coordinate(e);
                      setCrop({
                        x: Math.min(p.x, drag.current.x),
                        y: Math.min(p.y, drag.current.y),
                        width: Math.max(0.01, Math.abs(p.x - drag.current.x)),
                        height: Math.max(0.01, Math.abs(p.y - drag.current.y)),
                      });
                    }
                  }}
                  onPointerUp={() => {
                    drag.current = null;
                  }}
                  onPointerCancel={() => {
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
                <span>Standbild bei {frameTime.toFixed(2)} s</span>
                <button
                  className="button light"
                  disabled={busy || draft.clips.length >= 8}
                  onClick={() => void add()}
                >
                  Ausschnitt hinzufügen
                </button>
              </div>
            </>
          )}
          <div className="tool-pages tool-page-list">
            {draft.clips.map((clip, i) => (
              <div className="tool-page" key={clip.id}>
                <img src={`data:image/png;base64,${clip.image}`} alt={`Tab-Ausschnitt ${i + 1}`} />
                <span>
                  {i + 1} · {clip.time.toFixed(2)} s
                </span>
                {[-1, 1].map((delta) => (
                  <button
                    key={delta}
                    className="button subtle"
                    disabled={busy || i + delta < 0 || i + delta >= draft.clips.length}
                    onClick={() => {
                      const next = [...draft.clips];
                      [next[i], next[i + delta]] = [next[i + delta], next[i]];
                      changeClips(next);
                    }}
                  >
                    {delta < 0 ? '↑' : '↓'}
                  </button>
                ))}
                <button
                  className="button subtle"
                  disabled={busy}
                  onClick={() => changeClips(draft.clips.filter((c) => c.id !== clip.id))}
                >
                  Entfernen
                </button>
              </div>
            ))}
          </div>
          {candidate && fit && (
            <>
              <div className="score-controls">
                <strong>
                  Ergebnis: {candidate.barCount ?? '?'} Takte · {candidate.bpm} BPM ·{' '}
                  {candidate.duration.toFixed(2)} s
                </strong>
                <button className="button subtle" disabled={busy} onClick={() => setEditing(true)}>
                  Prüfen / bearbeiten
                </button>
              </div>
              {fit.problems.map((problem) => (
                <p key={problem} className="analysis-hint score-description">
                  {problem}
                </p>
              ))}
              <div className="score-controls">
                {activeDocument && (
                  <label>
                    Übernahmeziel{' '}
                    <select disabled={busy} value={target} onChange={(e) => setTarget(e.target.value)}>
                      <option value="all">Gesamte Partitur</option>
                      {activeDocument.tracks.map((track) => (
                        <option key={track.id} value={track.id}>
                          Nur {track.name} ersetzen
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button className="button light" disabled={busy} onClick={() => void apply(false)}>
                  Als Loop-Partitur übernehmen
                </button>
                <button
                  className="button subtle"
                  disabled={busy || !fit.canAlign}
                  onClick={() => void apply(true)}
                >
                  Übernehmen und mit Loop verknüpfen
                </button>
                <span>Dauerabweichung: {fit.durationDifference.toFixed(2)} s</span>
              </div>
            </>
          )}
          {candidate && (
            <details className="tool-raw">
              <summary>Loopdauer an Partitur anpassen</summary>
              <p>
                Die gesamte erkannte Partitur wird übernommen. Loop-Tempo, Taktart und Taktzahl folgen der
                Partitur; der gewählte Start gilt als deren Beginn. Die bisherige Partitur bleibt
                wiederherstellbar.
              </p>
              <div className="score-controls">
                <label>
                  Startpunkt{' '}
                  <select
                    disabled={busy}
                    value={useFirstBeat ? 'beat' : 'a'}
                    onChange={(e) => setUseFirstBeat(e.target.value === 'beat')}
                  >
                    <option value="a">A beibehalten ({loop.start.toFixed(3)} s)</option>
                    {(loop.rhythm?.firstBeat ?? 0) > 0 && (
                      <option value="beat">
                        Gespeicherten Taktbeginn verwenden (+{loop.rhythm!.firstBeat!.toFixed(3)} s)
                      </option>
                    )}
                  </select>
                </label>
                {resized && (
                  <span>
                    A: {resized.start.toFixed(3)} s · B: {resized.end.toFixed(3)} s · Länge:{' '}
                    {candidate.duration.toFixed(3)} s (
                    {Math.abs(candidate.duration - (loop.end - loop.start)).toFixed(3)} s{' '}
                    {candidate.duration < loop.end - loop.start ? 'kürzer' : 'länger'})
                  </span>
                )}
                <button className="button light" disabled={busy || !resized} onClick={() => void resize()}>
                  Loop {candidate.duration < loop.end - loop.start ? 'kürzen' : 'anpassen'} und gesamte
                  Partitur übernehmen
                </button>
              </div>
              {resizeError && <p className="analysis-hint">{resizeError}</p>}
            </details>
          )}
          {draft.previousScore && (
            <div className="score-controls">
              <button
                className="button subtle"
                disabled={busy}
                onClick={() => void apply(false, restoreScore(draft.previousScore!))}
              >
                Vorherige Partitur wiederherstellen
              </button>
            </div>
          )}
          {candidate &&
            draft.warnings?.map((warning, index) => (
              <p key={index} className="analysis-hint score-description">
                {warning}
              </p>
            ))}
          {message && (
            <p className="analysis-hint score-description" role="status">
              {message}
            </p>
          )}
          {error && (
            <p className="analysis-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
      {editing && candidate && (
        <FretworkEditor
          document={candidate}
          track={candidate.tracks[0]?.id ?? -1}
          onClose={() => setEditing(false)}
          onSave={(doc) => onDraft({ ...draft, candidate: serializeScore(doc) })}
        />
      )}
    </details>
  );
}
