import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ChevronRight, Film, Folder, LoaderCircle, LogOut, Music, Search, Trash2, X } from 'lucide-react';
import { formatTime } from './music';
import { t } from './i18n';

type Status = { server: string; userName: string };
export type JellyfinItem = {
  id: string;
  name: string;
  kind: string;
  folder: boolean;
  playable: boolean;
  audio: boolean;
  seconds: number | null;
  detail: string | null;
  container: string | null;
  size: number | null;
  supported: boolean;
};
export type JellyfinFetched = { path: string; name: string; key: string; audio: boolean };
type Crumb = { id: string; name: string };
type Transfer = { jobId: string; name: string; received: number; total: number | null };

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Sign in to Jellyfin, browse the libraries and open a video or song in the practice room. */
export function JellyfinDialog({
  onOpen,
  onClose,
  title,
}: {
  onOpen: (media: JellyfinFetched) => void;
  onClose: () => void;
  /** Heading when the dialog picks a recording for something else, e.g. a new project. */
  title?: string;
}) {
  const [status, setStatus] = useState<Status | null | undefined>(undefined);
  const [server, setServer] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [path, setPath] = useState<Crumb[]>([]);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState('');
  const [items, setItems] = useState<JellyfinItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [cacheSize, setCacheSize] = useState<number | null>(null);
  const request = useRef(0);

  useEffect(() => {
    invoke<Status | null>('jellyfin_status')
      .then(setStatus)
      .catch((e) => {
        setStatus(null);
        setError(String(e));
      });
    void invoke<number>('jellyfin_cache_size').then(setCacheSize, () => {});
    const unlisten = listen<{ jobId: string; received: number; total: number | null }>(
      'jellyfin-progress',
      ({ payload }) =>
        setTransfer((current) =>
          current && current.jobId === payload.jobId
            ? { ...current, received: payload.received, total: payload.total }
            : current,
        ),
    );
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  const parent = path[path.length - 1]?.id ?? null;
  useEffect(() => {
    if (!status) return;
    const token = ++request.current;
    setLoading(true);
    setError('');
    invoke<{ items: JellyfinItem[]; total: number }>('jellyfin_items', {
      parentId: searching ? null : parent,
      search: searching || null,
      start: 0,
    })
      .then((result) => {
        if (token !== request.current) return;
        setItems(result.items);
        setTotal(result.total);
      })
      .catch((e) => {
        if (token === request.current) setError(String(e));
      })
      .finally(() => {
        if (token === request.current) setLoading(false);
      });
  }, [status, parent, searching]);

  async function login() {
    setLoading(true);
    setError('');
    try {
      const next = await invoke<Status>('jellyfin_login', { server, user, password });
      setPassword('');
      setPath([]);
      setStatus(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  async function logout() {
    await invoke('jellyfin_logout').catch(() => {});
    setStatus(null);
    setItems([]);
    setPath([]);
  }
  async function open(item: JellyfinItem) {
    if (item.folder) {
      setSearching('');
      setQuery('');
      setPath((old) => [...old, { id: item.id, name: item.name }]);
      return;
    }
    if (!item.playable || transfer) return;
    const jobId = crypto.randomUUID();
    setTransfer({ jobId, name: item.name, received: 0, total: item.size });
    setError('');
    try {
      const fetched = await invoke<JellyfinFetched>('jellyfin_fetch', { itemId: item.id, jobId });
      onOpen(fetched);
    } catch (e) {
      setError(String(e));
    } finally {
      setTransfer(null);
      void invoke<number>('jellyfin_cache_size').then(setCacheSize, () => {});
    }
  }

  const percent =
    transfer && transfer.total ? Math.min(100, Math.round((transfer.received / transfer.total) * 100)) : null;
  return (
    <div className="modal-backdrop" onClick={transfer ? undefined : onClose}>
      <section
        className="jellyfin-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title ?? t('Open from Jellyfin')}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="jellyfin-head">
          <div>
            <h2>{title ?? t('Open from Jellyfin')}</h2>
            {status && (
              <small>
                {status.userName} · {status.server}
              </small>
            )}
          </div>
          {status && (
            <button className="button subtle small" onClick={() => void logout()} disabled={!!transfer}>
              <LogOut size={14} /> {t('Sign out')}
            </button>
          )}
          <button className="icon-button" title={t('Close')} onClick={onClose} disabled={!!transfer}>
            <X size={18} />
          </button>
        </header>

        {status === undefined && <p className="analysis-hint">{t('Checking the sign-in …')}</p>}

        {status === null && (
          <form
            className="jellyfin-login"
            onSubmit={(event) => {
              event.preventDefault();
              void login();
            }}
          >
            <p className="analysis-hint">
              {t(
                'LoopStudio fetches the chosen video from your Jellyfin server and opens it like a local file. Only a sign-in token is stored on this device, not the password.',
              )}
            </p>
            <label>
              {t('Server address')}
              <input
                autoFocus
                placeholder="http://192.168.1.10:8096"
                value={server}
                onChange={(e) => setServer(e.target.value)}
              />
            </label>
            <label>
              {t('User name')}
              <input autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} />
            </label>
            <label>
              {t('Password')}
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button className="button light" disabled={loading || !server.trim() || !user.trim()}>
              {loading ? <LoaderCircle size={15} className="spinner" /> : null} {t('Sign in')}
            </button>
          </form>
        )}

        {status && (
          <>
            <div className="jellyfin-nav">
              <nav className="jellyfin-path" aria-label={t('Folder')}>
                <button
                  className="link-button"
                  onClick={() => {
                    setPath([]);
                    setSearching('');
                    setQuery('');
                  }}
                >
                  {t('Libraries')}
                </button>
                {!searching &&
                  path.map((crumb, index) => (
                    <span key={crumb.id}>
                      <ChevronRight size={13} />
                      <button className="link-button" onClick={() => setPath(path.slice(0, index + 1))}>
                        {crumb.name}
                      </button>
                    </span>
                  ))}
                {searching && (
                  <span>
                    <ChevronRight size={13} /> {t('Search: „{term}“', { term: searching })}
                  </span>
                )}
              </nav>
              <form
                className="jellyfin-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSearching(query.trim());
                }}
              >
                <Search size={14} />
                <input
                  placeholder={t('Search all libraries …')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </form>
            </div>
            <div className="jellyfin-list" aria-busy={loading}>
              {loading && <p className="analysis-hint">{t('Loading …')}</p>}
              {!loading && !items.length && !error && (
                <p className="analysis-hint">{t('Nothing to show here.')}</p>
              )}
              {!loading &&
                items.map((item) => (
                  <button
                    key={item.id}
                    className="jellyfin-item"
                    disabled={(!item.folder && !item.playable) || !!transfer}
                    title={
                      item.playable && !item.supported
                        ? t('The format {format} may not play in LoopStudio.', {
                            format: item.container ?? '?',
                          })
                        : undefined
                    }
                    onClick={() => void open(item)}
                  >
                    {item.folder ? (
                      <Folder size={16} />
                    ) : item.audio ? (
                      <Music size={16} />
                    ) : (
                      <Film size={16} />
                    )}
                    <span className="jellyfin-name">
                      <strong>{item.name}</strong>
                      {item.detail && <small>{item.detail}</small>}
                    </span>
                    <span className="jellyfin-meta">
                      {item.playable && !item.supported && <em>{t('format?')}</em>}
                      {item.seconds ? formatTime(item.seconds).replace(/\.\d$/, '') : ''}
                      {item.size ? ` · ${formatSize(item.size)}` : ''}
                    </span>
                    {item.folder && <ChevronRight size={15} />}
                  </button>
                ))}
              {!loading && total > items.length && (
                <p className="analysis-hint">
                  {t('Showing {shown} of {total}. Use the search to narrow it down.', {
                    shown: items.length,
                    total,
                  })}
                </p>
              )}
            </div>
          </>
        )}

        {transfer && (
          <div className="jellyfin-transfer" role="status">
            <span>
              {t('Fetching „{name}“ …', { name: transfer.name })} {formatSize(transfer.received)}
              {transfer.total ? ` / ${formatSize(transfer.total)}` : ''}
            </span>
            <progress max={100} value={percent ?? undefined} />
            <button
              className="button subtle small"
              onClick={() => void invoke('jellyfin_cancel', { jobId: transfer.jobId })}
            >
              {t('Cancel')}
            </button>
          </div>
        )}
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        {status && cacheSize !== null && cacheSize > 0 && !transfer && (
          <footer className="jellyfin-foot">
            <span>
              {t('Fetched files on this device: {size}. Projects keep their own copy.', {
                size: formatSize(cacheSize),
              })}
            </span>
            <button
              className="button subtle small"
              onClick={() =>
                void invoke('jellyfin_clear_cache')
                  .then(() => setCacheSize(0))
                  .catch((e) => setError(String(e)))
              }
            >
              <Trash2 size={13} /> {t('Delete fetched files')}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
}
