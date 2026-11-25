import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { ScoreDocument } from './ScoreStudio';
import { exportExternalScore, gpHash, prepareExternalImport } from './externalScore';
import { t } from './i18n';

export function ExternalScoreEditor({
  document: doc,
  context,
  project,
  active,
  disabled,
  onChange,
  onPause,
  onBusyChange,
}: {
  document: ScoreDocument;
  context: string;
  project?: string;
  active: boolean;
  disabled: boolean;
  onChange: (document: ScoreDocument) => Promise<void> | void;
  onPause: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [path, setPath] = useState('');
  const [retry, setRetry] = useState(false);
  const alive = useRef(true),
    flight = useRef(false),
    pending = useRef<ScoreDocument | null>(null);
  const pendingBase = useRef<ArrayBuffer | undefined>(undefined);
  const current = useRef({ doc, context, project, active, onChange, onPause, onBusyChange });
  current.current = { doc, context, project, active, onChange, onPause, onBusyChange };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      current.current.onBusyChange(false);
    };
  }, []);
  const edit = doc.externalEdit?.context === context ? doc.externalEdit : undefined;
  function setWorking(value: boolean) {
    flight.current = value;
    if (alive.current) {
      setBusy(value);
      current.current.onBusyChange(value);
    }
  }
  async function chooseProgram() {
    const selected = await open({
      title: t('Choose GuitarPro.exe'),
      multiple: false,
      filters: [{ name: 'Guitar Pro', extensions: ['exe'] }],
    });
    if (typeof selected !== 'string') return false;
    await invoke('set_guitar_pro_path', { path: selected });
    return true;
  }
  async function configure() {
    if (flight.current) return;
    setWorking(true);
    setError('');
    try {
      if (await chooseProgram()) setMessage(t('Guitar Pro is set up.'));
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      setWorking(false);
    }
  }
  async function launch(forceNew = false) {
    if (flight.current) return;
    const owner = current.current;
    const isCurrent = () =>
      alive.current &&
      current.current.active &&
      current.current.doc === owner.doc &&
      current.current.context === owner.context &&
      current.current.project === owner.project;
    setWorking(true);
    setError('');
    setMessage(t('Preparing the score for Guitar Pro …'));
    owner.onPause();
    try {
      if (!(await invoke<string | null>('guitar_pro_path')) && !(await chooseProgram())) {
        if (alive.current) setMessage(t('No application selected.'));
        return;
      }
      if (!isCurrent()) throw new Error(t('The loop or the score has changed.'));
      let bound = owner.doc;
      const existing = bound.externalEdit?.context === owner.context ? bound.externalEdit : undefined;
      const reuse =
        !forceNew &&
        existing &&
        bound.gp &&
        !bound.edited &&
        (await gpHash(bound.gp)) === existing.baselineHash;
      if (!isCurrent()) throw new Error(t('The loop or the score has changed.'));
      if (!reuse) {
        const exported = await exportExternalScore(bound, owner.context, owner.project, isCurrent);
        bound = exported.document;
      }
      // Retry a previously failed save even when reusing an existing working copy.
      await owner.onChange(bound);
      if (
        !alive.current ||
        current.current.context !== owner.context ||
        current.current.project !== owner.project ||
        !current.current.active
      )
        throw new Error(t('The loop or the score has changed.'));
      const working = await invoke<string>('launch_external_score', {
        project: owner.project ?? null,
        sessionId: bound.externalEdit!.sessionId,
        documentId: bound.id,
        context: owner.context,
      });
      if (alive.current) {
        setPath(working);
        setMessage(t('Edit in Guitar Pro and save with Ctrl+S. Then choose “Take over changes” here.'));
      }
    } catch (e) {
      if (alive.current) {
        setError(String(e));
        setMessage('');
      }
    } finally {
      setWorking(false);
    }
  }
  async function accept() {
    if (flight.current) return;
    const owner = current.current;
    const isCurrent = () =>
      alive.current &&
      current.current.active &&
      current.current.doc === owner.doc &&
      current.current.context === owner.context &&
      current.current.project === owner.project;
    setWorking(true);
    setError('');
    setMessage(t('Checking the external score …'));
    owner.onPause();
    try {
      if (!pending.current) {
        const imported = await prepareExternalImport(owner.doc, owner.context, owner.project, isCurrent);
        setPath(imported.path);
        if (!imported.document) {
          setMessage(t('The file is unchanged. Please save your changes in Guitar Pro with Ctrl+S first.'));
          return;
        }
        pendingBase.current = owner.doc.gp;
        pending.current = imported.document;
        setRetry(true);
      } else if (
        pending.current.id !== owner.doc.id ||
        (owner.doc.gp !== pending.current.gp && owner.doc.gp !== pendingBase.current)
      ) {
        throw new Error(t('The score has changed. Please save the current notes first.'));
      }
      if (!isCurrent()) throw new Error(t('The loop or the score has changed.'));
      await owner.onChange(pending.current);
      pending.current = null;
      pendingBase.current = undefined;
      setRetry(false);
      if (alive.current)
        setMessage(
          t(
            'Changes taken over. The previous version is backed up in the history folder next to the working copy. If the rhythm changed, check the synchronisation again.',
          ),
        );
    } catch (e) {
      if (alive.current) {
        setError(String(e));
        setMessage(
          pending.current ? t('The changes have not been saved permanently yet. Please save again.') : '',
        );
      }
    } finally {
      setWorking(false);
    }
  }
  if (!isTauri()) return null;
  return (
    <div className="external-score-editor">
      <div className="score-controls">
        <button
          className="button subtle"
          disabled={disabled || busy || retry || !active}
          onClick={() => void launch()}
        >
          {t('Edit in Guitar Pro')}
        </button>
        {edit && (
          <button
            className="button subtle small"
            disabled={disabled || busy || retry || !active}
            onClick={() => void launch(true)}
          >
            {t('New working copy')}
          </button>
        )}
        {edit && (
          <button
            className="button light"
            disabled={disabled || busy || !active}
            onClick={() => void accept()}
          >
            {retry ? t('Save the changes again') : t('Take over changes from Guitar Pro')}
          </button>
        )}
        <button
          className="button subtle small"
          disabled={disabled || busy || !active}
          onClick={() => void configure()}
        >
          {t('Choose Guitar Pro …')}
        </button>
      </div>
      {path && (
        <p className="analysis-hint score-description" style={{ overflowWrap: 'anywhere' }}>
          {t('Working copy: {path}', { path })}
        </p>
      )}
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
    </div>
  );
}
