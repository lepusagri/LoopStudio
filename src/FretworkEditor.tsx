import { useEffect, useRef, useState } from 'react';
import type { ScoreDocument } from './ScoreStudio';
import { ensureGp7, updatedGp7 } from './gp7Document';
import { registerEditorFlush } from './editorSession';
import { t } from './i18n';

export function FretworkEditor({
  document: doc,
  track,
  onSave,
  onClose,
}: {
  document: ScoreDocument;
  track: number;
  onSave: (doc: ScoreDocument) => Promise<void> | void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    frame = useRef<HTMLIFrameElement>(null),
    token = useRef(crypto.randomUUID());
  const [error, setError] = useState(''),
    [status, setStatus] = useState(() => t('Preparing the score …')),
    [ready, setReady] = useState(false),
    [saving, setSaving] = useState(false),
    [dirty, setDirty] = useState(false);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const commitRef = useRef<() => Promise<void>>(async () => {
    throw new Error(t('The score is still being prepared.'));
  });
  useEffect(() => {
    dialog.current?.showModal();
    let disposed = false,
      childReady = false,
      loaded = false,
      canonical: ScoreDocument | null = null,
      flight: Promise<void> | null = null;
    let pending: {
      id: string;
      resolve: (b: ArrayBuffer) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    const send = (type: string, extra: Record<string, unknown> = {}) =>
      frame.current?.contentWindow?.postMessage(
        { channel: 'loopstudio-fretwork', token: token.current, type, ...extra },
        location.origin,
      );
    const load = () => {
      if (childReady && canonical?.gp)
        send('load', {
          bytes: canonical.gp,
          track:
            canonical.origin?.trackIds && doc.gpFormat !== 'gp7'
              ? Math.max(0, canonical.origin.trackIds.indexOf(track))
              : track,
        });
    };
    const receive = (event: MessageEvent) => {
      const m = event.data;
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== location.origin ||
        m?.channel !== 'loopstudio-fretwork' ||
        m.token !== token.current
      )
        return;
      if (m.type === 'ready') {
        childReady = true;
        load();
      }
      if (m.type === 'loaded') {
        loaded = true;
        setReady(true);
        setStatus(t('Score ready'));
      }
      if (m.type === 'changed') {
        setDirty(true);
        setStatus(t('Unsaved changes'));
      }
      if (m.type === 'error') {
        setError(String(m.message));
        if (pending && m.request === pending.id) {
          clearTimeout(pending.timer);
          pending.reject(new Error(String(m.message)));
          pending = null;
        }
      }
      if (m.type === 'snapshot' && pending && m.request === pending.id && m.bytes instanceof ArrayBuffer) {
        clearTimeout(pending.timer);
        pending.resolve(m.bytes);
        pending = null;
      }
    };
    window.addEventListener('message', receive);
    void ensureGp7(doc)
      .then((result) => {
        if (disposed) return;
        canonical = result;
        load();
      })
      .catch((e) => {
        if (!disposed) {
          setError(String(e));
          setStatus(t('The score could not be opened'));
        }
      });
    const commit = (): Promise<void> => {
      if (flight) return flight;
      if (!loaded || !canonical)
        return Promise.reject(
          new Error(t('The score is not ready yet. Please let the editor finish loading or discard.')),
        );
      setSaving(true);
      setError('');
      setStatus(t('Saving the score in the loop …'));
      flight = (async () => {
        const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
          const id = crypto.randomUUID(),
            timer = setTimeout(() => {
              pending = null;
              reject(new Error(t('The editor is not responding. The changes were not discarded.')));
            }, 15000);
          pending = { id, resolve, reject, timer };
          send('snapshot', { request: id });
        });
        const next = await updatedGp7(canonical!, bytes);
        await saveRef.current(next);
        canonical = next;
        if (!disposed) {
          setDirty(false);
          setStatus(t('Saved'));
        }
      })()
        .catch((e) => {
          if (!disposed) {
            setError(String(e));
            setStatus(t('Saving failed – the editor stays open'));
          }
          throw e;
        })
        .finally(() => {
          flight = null;
          if (!disposed) {
            send('unlock');
            setSaving(false);
          }
        });
      return flight;
    };
    commitRef.current = commit;
    const unregister = registerEditorFlush(commit);
    return () => {
      disposed = true;
      unregister();
      window.removeEventListener('message', receive);
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(t('Editor closed.')));
      }
      dialog.current?.close();
    };
  }, [doc.id]);
  return (
    <dialog
      className="fretwork-dialog"
      ref={dialog}
      aria-label={t('Edit loop score')}
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="fretwork-heading">
        <div>
          <strong>{t('Edit loop score')}</strong>
          <small>
            {doc.name} · {status}
          </small>
        </div>
        <button
          className="button subtle"
          disabled={saving}
          onClick={() => {
            if (!dirty || window.confirm(t('Discard changes to this score?'))) onClose();
          }}
        >
          {dirty ? t('Discard') : t('Close')}
        </button>
        <button
          className="button light"
          disabled={!ready || saving}
          onClick={() =>
            void commitRef
              .current()
              .then(() => closeRef.current())
              .catch(() => {})
          }
        >
          {saving ? t('Saving …') : t('Apply & close')}
        </button>
      </div>
      {doc.conversionNote && <p className="score-description">{doc.conversionNote}</p>}
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      <iframe
        ref={frame}
        title={t('Fretwork score editor')}
        src={`/fretwork/index.html?session=${token.current}`}
        allow="autoplay"
      />
    </dialog>
  );
}
