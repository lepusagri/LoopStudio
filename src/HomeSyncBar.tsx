import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CloudDownload, RefreshCw } from 'lucide-react';
import { locale, t } from './i18n';
import {
  homeSyncSettings,
  homeSyncStatus,
  onMobileData,
  runHomeSync,
  type SyncChange,
  type SyncProgress,
  type SyncReport,
} from './homeSync';

/** Automatic syncs come at most this often (the list opens again and again). */
const AUTO_GAP_MS = 60_000;
let lastAuto = 0;

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

function changeText(change: SyncChange): string {
  switch (change.what) {
    case 'fetched':
      return t('fetched from the PC');
    case 'updated':
      return t('updated from the PC');
    case 'sent':
      return t('sent to the PC');
    case 'merged':
      return t('changes from both sides merged');
    case 'copy':
      return t('kept as a copy: both sides changed the same thing');
    case 'deletedHere':
      return t('deleted here, as on the PC');
    default:
      return t('deleted on the PC (recycle bin)');
  }
}

type Props = {
  busy: boolean;
  /** The project open in the practice room: the sync leaves it alone. */
  openPath?: string;
  /** After projects changed here. */
  onChanged: () => void;
  /** Project files of this device that take part in the sync. */
  onLinked: (paths: string[]) => void;
};

/** Tablet and phone: the project list's sync with the paired PC. */
export function HomeSyncBar({ busy, openPath, onChanged, onLinked }: Props) {
  const [pc, setPc] = useState<string | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [error, setError] = useState('');
  const [fetching, setFetching] = useState<string | null>(null);
  const callbacks = useRef({ onChanged, onLinked, openPath });
  useEffect(() => {
    callbacks.current = { onChanged, onLinked, openPath };
  });

  async function sync(only?: string) {
    setRunning(true);
    setError('');
    setFetching(only ?? null);
    try {
      const next = await runHomeSync({ skip: callbacks.current.openPath, only });
      setReport(next);
      callbacks.current.onLinked(next.linked);
      if (next.changes.length) callbacks.current.onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
      setProgress(null);
      setFetching(null);
    }
  }

  useEffect(() => {
    let alive = true;
    const stop = listen<SyncProgress>('home-sync-progress', (event) => {
      if (alive) setProgress(event.payload);
    });
    void invoke<{ name: string } | null>('home_link_status').then(async (link) => {
      if (!alive || !link) return;
      setPc(link.name);
      const status = await homeSyncStatus().catch(() => null);
      if (!alive) return;
      if (status) {
        setReport(status);
        callbacks.current.onLinked(status.linked);
      }
      const settings = homeSyncSettings();
      if (settings.auto && !(settings.wifiOnly && onMobileData()) && Date.now() - lastAuto > AUTO_GAP_MS) {
        lastAuto = Date.now();
        void sync();
      }
    });
    return () => {
      alive = false;
      void stop.then((unlisten) => unlisten());
    };
    // Once when the list opens.
  }, []);

  if (!pc) return null;
  const last = report?.lastSync
    ? new Date(report.lastSync * 1000).toLocaleString(locale(), {
        day: 'numeric',
        month: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;
  return (
    <section className="home-sync" aria-label={t('Sync with the PC')}>
      <div className="home-sync-bar">
        <span className={`home-sync-dot ${running ? 'running' : error ? 'error' : last ? 'ok' : ''}`} />
        <span className="home-sync-text">
          <strong>{t('Synced with {name}', { name: pc })}</strong>
          <small>
            {running
              ? progress
                ? progress.percent === null
                  ? progress.message
                  : `${progress.message} ${Math.round(progress.percent)} %`
                : t('Syncing …')
              : last
                ? t('Last sync: {time}', { time: last })
                : t('Not synced yet')}
          </small>
        </span>
        <button className="button subtle" disabled={busy || running} onClick={() => void sync()}>
          <RefreshCw size={15} /> {t('Sync now')}
        </button>
      </div>
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
      {!running && !!report?.changes.length && (
        <ul className="home-sync-changes">
          {report.changes.map((change, index) => (
            <li key={`${change.name}-${index}`}>
              <strong>{change.name}</strong> · {changeText(change)}
            </li>
          ))}
        </ul>
      )}
      {!!report?.errors.length && (
        <ul className="home-sync-changes errors">
          {report.errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      {!!report?.remoteOnly.length && (
        <div className="home-sync-remote">
          <h3>{t('Only on the PC')}</h3>
          {report.remoteOnly.map((project) => (
            <div className="home-sync-row" key={project.id}>
              <CloudDownload size={20} />
              <span>
                <strong>{project.name}</strong>
                <small>
                  {formatSize(project.size)}
                  {project.updatedAt
                    ? ` · ${new Date(project.updatedAt * 1000).toLocaleDateString(locale())}`
                    : ''}
                </small>
              </span>
              <button
                className="button subtle"
                disabled={busy || running}
                onClick={() => void sync(project.id)}
              >
                {fetching === project.id ? t('Fetching …') : t('Fetch to this device')}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
