import { useEffect, useState } from 'react';
import { FileAudio, FolderOpen, Search } from 'lucide-react';
import { locale, t } from './i18n';
import type { RecentProject } from './projects';
import { useBandSession } from './bandSession';
import { webBandPort, webStorageUsed } from './webClient';

type Props = {
  projects: RecentProject[];
  busy: string;
  error: string;
  openPath?: string;
  onOpen: (path: string) => void;
  onRefresh: () => void;
  /** Opens the band session panel. */
  onBand: () => void;
};

function formatSize(bytes: number) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

/** Projects in a browser: those of the master, for practising only. */
export function WebProjectHome({ projects, busy, error, openPath, onOpen, onRefresh, onBand }: Props) {
  const [query, setQuery] = useState('');
  const [used, setUsed] = useState<number | null>(null);
  useEffect(() => {
    void webStorageUsed().then(setUsed);
  }, [projects]);
  // Whether the master runs a band session this browser could join.
  const band = useBandSession();
  const [bandRunning, setBandRunning] = useState(false);
  useEffect(() => {
    if (band.role !== 'off') return;
    let alive = true;
    const look = () =>
      void webBandPort()
        .then((port) => alive && setBandRunning(!!port))
        .catch(() => {});
    look();
    const timer = setInterval(look, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [band.role]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = projects.filter((item) => {
    const text = `${item.name} ${item.mediaName}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <main className="project-home web-projects">
      <header className="topbar">
        <div className="breadcrumb">
          {t('Master')} <span>/</span>
          <strong>{t('Projects')}</strong>
        </div>
        <span className="privacy">{t('PRACTICE SETTINGS STAY IN THIS BROWSER')}</span>
      </header>
      <div className="workspace">
        <section className="heading">
          <div>
            <div className="eyebrow">{t('FROM THE MASTER')}</div>
            <h1>{t('Choose a song to practise.')}</h1>
            <p>
              {t(
                'Projects are prepared on the master. Your speed, loops and practice settings are saved in this browser only.',
              )}
            </p>
          </div>
        </section>
        {band.role === 'off' && bandRunning && (
          <div className="web-band-banner">
            <span>
              <strong>{t('Band session running')}</strong>
              <small>{t('Follow the master: it chooses the song and starts playback.')}</small>
            </span>
            <button className="button light" onClick={onBand}>
              {t('Join')}
            </button>
          </div>
        )}
        <div className="project-list-heading">
          <label className="web-search">
            <Search size={16} />
            <input
              value={query}
              placeholder={t('Search projects')}
              aria-label={t('Search projects')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button className="button subtle" disabled={!!busy} onClick={onRefresh}>
            {t('Refresh')}
          </button>
        </div>
        {busy && (
          <div className="notice" role="status">
            {busy}
          </div>
        )}
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        <div className="project-list">
          {shown.map((item) => (
            <div key={item.path} className="project-row">
              <div className="project-row-main">
                <button className="project-card" disabled={!!busy} onClick={() => onOpen(item.path)}>
                  <FolderOpen size={24} />
                  <span>
                    <strong>
                      {item.name}
                      {item.path === openPath && <span className="project-tag">{t('Opened')}</span>}
                    </strong>
                    <small>
                      <FileAudio size={13} /> {item.mediaName} · {item.loopCount}{' '}
                      {item.loopCount === 1 ? t('loop') : t('loops')}
                    </small>
                  </span>
                  <time>{new Date(item.updatedAt * 1000).toLocaleDateString(locale())}</time>
                </button>
              </div>
            </div>
          ))}
          {!busy && shown.length === 0 && (
            <p className="analysis-hint">
              {projects.length
                ? t('No project matches the search.')
                : t('The master has no projects yet. Create them on the master first.')}
            </p>
          )}
        </div>
        {used !== null && (
          <p className="analysis-hint web-storage">
            {t('Storage used in this browser: {size}', { size: formatSize(used) })}
          </p>
        )}
      </div>
    </main>
  );
}
