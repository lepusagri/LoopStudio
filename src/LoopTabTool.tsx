import { ChevronRight } from 'lucide-react';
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
import { appendScoreBars, loopScoreFit, replaceScoreTrack, type TabDraft } from './loopTabs';
import type { Loop } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { t } from './i18n';
import { invokeBinary, stageMedia } from './stageMedia';
type Crop = { x: number; y: number; width: number; height: number };
const full: Crop = { x: 0, y: 0, width: 1, height: 1 };
async function imageData(path: string) {
  const response = await fetch(convertFileSrc(path));
  if (!response.ok) throw new Error(t('The image/PDF could not be read.'));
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
  player: RefObject<HTMLMediaElement | null>;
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
    cancelled = useRef(false),
    drag = useRef<{ x: number; y: number } | null>(null);
  const [target, setTarget] = useState('all'),
    [useFirstBeat, setUseFirstBeat] = useState(false);
  const [strings, setStrings] = useState(6),
    [backend, setBackend] = useState('');
  const [appendTrack, setAppendTrack] = useState(0);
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
      if (alive.current) setMessage(t('Loop duration and the whole score taken over.'));
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void invoke<{ pdf: boolean; backend?: string }>('tab_tools_status')
      .then((v) => {
        if (!alive.current) return;
        setReady(v.pdf);
        setBackend(v.backend ?? '');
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
      (blob ? await stageMedia(blob) : Promise.reject(new Error(t('The local recording is missing.'))))
    );
  }
  async function capture() {
    if (player.current?.seeking) {
      setError(t('Please wait until the video has reached the chosen position.'));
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
    setMessage(t('Clips changed. Recognition can be started again.'));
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
        throw new Error(t('The clips are too large together. Please choose smaller tab areas.'));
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
      const staged = await invokeBinary<{ path: string }>('stage_tab_input', buffer(clip.image));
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
      if (alive.current) setMessage(t('PDF saved. The clips stay with the loop.'));
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  /** Recognises one clip image on its own (no PDF in between) and returns it as a GP7 score. */
  async function recognizeClip(clip: TabDraft['clips'][number]) {
    const id = crypto.randomUUID();
    job.current = id;
    const staged = await invokeBinary<{ path: string }>('stage_tab_input', buffer(clip.image));
    const result = await invoke<{ gp5: string; report: { warnings?: string[] } }>('run_tab_tool', {
      source: staged.path,
      engine: 'pdf',
      strings,
      bpm: Math.round(loop.rhythm!.bpm!),
      numerator: loop.rhythm!.beatsPerBar,
      denominator: loop.rhythm!.beatUnit,
      jobId: id,
    });
    const bytes = buffer(result.gp5),
      parsed = await parseGuitarPro(bytes);
    const doc = await ensureGp7({
      ...parsed,
      id: crypto.randomUUID(),
      name: `${loop.name} · ${t('detected tabs')}.gp`,
      gp: bytes,
    });
    return { doc, warnings: result.report.warnings ?? [] };
  }
  /** Each clip is recognised separately; the results are joined in clip order like “Append to the score”. */
  async function recognize() {
    cancelled.current = false;
    setBusy(true);
    setError('');
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; message: string }>('tab-tool-progress', (event) => {
        if (alive.current && event.payload.jobId === job.current) setMessage(event.payload.message);
      });
      const total = draft.clips.length,
        warnings: string[] = [];
      let combined: ScoreDocument | null = null,
        skipped = 0;
      for (const [index, clip] of draft.clips.entries()) {
        if (cancelled.current || !alive.current) return;
        const label = t('Clip {n} of {total}', { n: index + 1, total });
        if (total > 1) setMessage(`${label} …`);
        try {
          const result = await recognizeClip(clip);
          warnings.push(...result.warnings.map((w) => (total > 1 ? `${label}: ${w}` : w)));
          if (!combined) combined = result.doc;
          else {
            const joined = await appendScoreBars(combined, result.doc, 0);
            combined = joined.document;
            skipped += joined.skipped;
          }
        } catch (e) {
          throw new Error(total > 1 ? `${label}: ${String(e)}` : String(e), { cause: e });
        }
      }
      if (!combined || !alive.current) return;
      if (skipped) warnings.push(t('{skipped} repeated bars between the clips were left out.', { skipped }));
      onDraft({
        ...draft,
        pdf: undefined,
        warnings,
        candidate: serializeScore(combined),
      });
      setMessage(t('Result saved. Compare the bars and check before taking it over.'));
    } catch (e) {
      if (alive.current) {
        setMessage('');
        setError(cancelled.current ? t('Recognition cancelled.') : String(e));
      }
    } finally {
      unlisten?.();
      job.current = null;
      if (alive.current) setBusy(false);
    }
  }
  /** Differences that change the music when bars are appended: shown on the button, never fixed silently. */
  const appendChanges =
    candidate && activeDocument
      ? [
          candidate.meter &&
          activeDocument.meter &&
          (candidate.meter.numerator !== activeDocument.meter.numerator ||
            candidate.meter.denominator !== activeDocument.meter.denominator)
            ? t('time signature {meter}', {
                meter: `${candidate.meter.numerator}/${candidate.meter.denominator}`,
              })
            : '',
          Math.abs(candidate.bpm - activeDocument.bpm) > 0.5
            ? t('tempo {bpm} BPM', { bpm: Math.round(candidate.bpm) })
            : '',
        ].filter(Boolean)
      : [];
  async function append() {
    if (!candidate || !activeDocument) return;
    setBusy(true);
    setError('');
    try {
      const result = await appendScoreBars(activeDocument, candidate, appendTrack);
      await onApply(result.document, false);
      if (!alive.current) return;
      // Ready for the next passage: the used clips and the result are cleared, the old score stays restorable.
      onDraft({
        ...draft,
        clips: [],
        pdf: undefined,
        warnings: undefined,
        candidate: undefined,
        previousScore: serializeScore(activeDocument),
      });
      setFrame('');
      setMessage(
        (result.skipped
          ? t('{added} bars appended; {skipped} bars at the seam were already in the score.', {
              added: result.added,
              skipped: result.skipped,
            })
          : t('{added} bars appended to the score.', { added: result.added })) +
          ' ' +
          t('Cut out the next passage to continue.'),
      );
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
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
      if (alive.current) setMessage(t('Score taken over for this loop.'));
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <details
      className="fold instrument-card tool-panel loop-tab-tool"
      onToggle={(e) => setOpened(e.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={16} className="fold-chevron" aria-hidden="true" />
        <span className="fold-title">{t('Take tabs from the video')}</span>
        <span className="fold-meta">
          {t('{count} clips', { count: draft.clips.length })}
          {candidate ? ` · ${t('result available')}` : ''}
        </span>
      </summary>
      {opened && (
        <>
          <p className="analysis-hint score-description">
            {t(
              'Play the video above or move the slider to the tablature. Cut out whole bars with all six strings. Each clip is recognised on its own and the results are joined in order; bars repeated at the joins are left out.',
            )}
          </p>
          <div className="score-controls">
            <button className="button subtle" disabled={busy} onClick={() => void capture()}>
              {t('Cut out the current frame')}
            </button>
            <button
              className="button subtle"
              disabled={busy || !draft.clips.length}
              onClick={() => void exportPdf()}
            >
              {t('Save PDF')}
            </button>
            <button
              className="button light"
              disabled={busy || !ready || !draft.clips.length || !loop.rhythm?.bpm}
              onClick={() => void recognize()}
            >
              {busy ? t('Processing …') : t('Recognise tabs')}
            </button>
            {busy && (
              <button
                className="button subtle"
                onClick={() => {
                  cancelled.current = true;
                  if (job.current) void invoke('cancel_tab_tool', { jobId: job.current });
                }}
              >
                {t('Cancel')}
              </button>
            )}
          </div>
          <div className="score-controls">
            {backend === 'Python' ? (
              <TabStringSelection value={strings} onChange={setStrings} disabled={busy} />
            ) : (
              <span className="analysis-hint">{t('Native recognition reads 6-string tablature.')}</span>
            )}
          </div>
          {!loop.rhythm?.bpm && (
            <p className="analysis-hint score-description">
              {t('Confirm the loop tempo before recognition.')}
            </p>
          )}
          {!ready && (
            <p className="analysis-hint score-description">
              {t('The optional PDF-to-GP5 runtime is missing.')}
            </p>
          )}
          {frame && (
            <>
              <div className="tool-frame">
                <img
                  src={convertFileSrc(frame)}
                  draggable={false}
                  alt={t('Frame to cut from')}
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
                <span>{t('Frame at {seconds} s', { seconds: frameTime.toFixed(2) })}</span>
                <button
                  className="button light"
                  disabled={busy || draft.clips.length >= 8}
                  onClick={() => void add()}
                >
                  {t('Add clip')}
                </button>
              </div>
            </>
          )}
          <div className="tool-pages tool-page-list">
            {draft.clips.map((clip, i) => (
              <div className="tool-page" key={clip.id}>
                <img src={`data:image/png;base64,${clip.image}`} alt={t('Tab clip {n}', { n: i + 1 })} />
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
                  {t('Remove')}
                </button>
              </div>
            ))}
          </div>
          {candidate && fit && (
            <>
              <div className="score-controls">
                <strong>
                  {t('Result: {bars} bars · {bpm} BPM · {seconds} s', {
                    bars: candidate.barCount ?? '?',
                    bpm: candidate.bpm,
                    seconds: candidate.duration.toFixed(2),
                  })}
                </strong>
                <button className="button subtle" disabled={busy} onClick={() => setEditing(true)}>
                  {t('Check / edit')}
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
                    {t('Target')}{' '}
                    <select disabled={busy} value={target} onChange={(e) => setTarget(e.target.value)}>
                      <option value="all">{t('Whole score')}</option>
                      {activeDocument.tracks.map((track) => (
                        <option key={track.id} value={track.id}>
                          {t('Replace only {track}', { track: track.name })}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button className="button light" disabled={busy} onClick={() => void apply(false)}>
                  {t('Take over as loop score')}
                </button>
                <button
                  className="button subtle"
                  disabled={busy || !fit.canAlign}
                  onClick={() => void apply(true)}
                >
                  {t('Take over and link with the loop')}
                </button>
                <span>
                  {t('Duration difference: {seconds} s', { seconds: fit.durationDifference.toFixed(2) })}
                </span>
              </div>
              {activeDocument && (
                <div className="score-controls">
                  {activeDocument.tracks.length > 1 && (
                    <label>
                      {t('Extend')}{' '}
                      <select
                        disabled={busy}
                        value={appendTrack}
                        onChange={(e) => setAppendTrack(+e.target.value)}
                      >
                        {activeDocument.tracks.map((track, index) => (
                          <option key={track.id} value={index}>
                            {track.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button
                    className={appendChanges.length ? 'button subtle' : 'button light'}
                    disabled={busy}
                    title={t('Adds the recognised bars after the last bar of the current loop score.')}
                    onClick={() => void append()}
                  >
                    {appendChanges.length
                      ? t('Append anyway ({changes})', { changes: appendChanges.join(', ') })
                      : t('Append to the score')}
                  </button>
                  <span>{t('Current score: {bars} bars', { bars: activeDocument.barCount ?? '?' })}</span>
                </div>
              )}
            </>
          )}
          {candidate && (
            <details className="tool-raw">
              <summary>{t('Fit the loop duration to the score')}</summary>
              <p>
                {t(
                  'The whole recognised score is taken over. Loop tempo, time signature and number of bars follow the score; the chosen start counts as its beginning. The previous score can be restored.',
                )}
              </p>
              <div className="score-controls">
                <label>
                  {t('Start point')}{' '}
                  <select
                    disabled={busy}
                    value={useFirstBeat ? 'beat' : 'a'}
                    onChange={(e) => setUseFirstBeat(e.target.value === 'beat')}
                  >
                    <option value="a">{t('Keep A ({seconds} s)', { seconds: loop.start.toFixed(3) })}</option>
                    {(loop.rhythm?.firstBeat ?? 0) > 0 && (
                      <option value="beat">
                        {t('Use the stored downbeat (+{seconds} s)', {
                          seconds: loop.rhythm!.firstBeat!.toFixed(3),
                        })}
                      </option>
                    )}
                  </select>
                </label>
                {resized && (
                  <span>
                    {t('A: {a} s · B: {b} s · length: {length} s', {
                      a: resized.start.toFixed(3),
                      b: resized.end.toFixed(3),
                      length: candidate.duration.toFixed(3),
                    })}{' '}
                    (
                    {t(
                      candidate.duration < loop.end - loop.start
                        ? '{seconds} s shorter'
                        : '{seconds} s longer',
                      {
                        seconds: Math.abs(candidate.duration - (loop.end - loop.start)).toFixed(3),
                      },
                    )}
                    )
                  </span>
                )}
                <button className="button light" disabled={busy || !resized} onClick={() => void resize()}>
                  {candidate.duration < loop.end - loop.start
                    ? t('Shorten the loop and take over the whole score')
                    : t('Adjust the loop and take over the whole score')}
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
                {t('Restore the previous score')}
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
