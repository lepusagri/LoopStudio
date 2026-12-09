import { useEffect, useState } from 'react';
import {
  ChevronRight,
  FileAudio,
  FolderOpen,
  HardDrive,
  Languages,
  LogOut,
  MoreHorizontal,
  RotateCw,
  Search,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { language, LANGUAGES, locale, setLanguage, t, useLanguage } from './i18n';
import type { RecentProject } from './projects';
import { useBandSession } from './bandSession';
import { PhoneMenu } from './PhoneUi';
import { webBandPort, webLogout, webMasterName, webStorageUsed } from './webClient';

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

const VIDEO = /\.(mp4|m4v|mov|mkv|webm|avi)$/i;

/** “1 hour ago”, “yesterday”, “6 days ago”; older ones as a date. */
function when(seconds: number, now: number) {
  const days = Math.floor((now - seconds) / 86_400);
  const format = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (days >= 7) return new Date(seconds * 1000).toLocaleDateString(locale());
  if (days >= 1) return format.format(-days, 'day');
  const hours = Math.floor((now - seconds) / 3600);
  return hours >= 1 ? format.format(-hours, 'hour') : t('just now');
}

/** Projects in a browser: those of the master, for practising only. */
export function WebProjectHome({ projects, busy, error, openPath, onOpen, onRefresh, onBand }: Props) {
  useLanguage();
  const [query, setQuery] = useState('');
  const [used, setUsed] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [master, setMaster] = useState('');
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    void webMasterName().then(setMaster);
  }, []);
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
      <header className="web-head">
        <span className="brand-icon" aria-hidden="true">
          <BrandLogo />
        </span>
        <span className="web-head-title">
          <strong>LoopStudio</strong>
          {master && (
            <small>
              <span className="web-dot" aria-hidden="true" />
              {t('Connected to {name}', { name: master })}
            </small>
          )}
        </span>
        <button className="phone-icon" aria-label={t('More')} onClick={() => setMenu(true)}>
          <MoreHorizontal size={20} />
        </button>
      </header>
      <PhoneMenu
        open={menu}
        onClose={() => setMenu(false)}
        groups={[
          {
            title: t('Language'),
            items: LANGUAGES.filter((item) => item.id !== language()).map((item) => ({
              icon: <Languages size={22} />,
              label: item.label,
              onClick: () => setLanguage(item.id),
            })),
          },
          {
            items: [
              ...(used !== null
                ? [
                    {
                      icon: <HardDrive size={22} />,
                      label: t('Storage used in this browser: {size}', { size: formatSize(used) }),
                      hint: t('Your loops and practice settings'),
                      onClick: () => {},
                    },
                  ]
                : []),
              {
                icon: <LogOut size={22} />,
                label: t('Leave the master'),
                hint: t('This browser asks for the code again'),
                onClick: webLogout,
              },
            ],
          },
        ]}
      />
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
          <button className="button subtle" disabled={!!busy} aria-label={t('Refresh')} onClick={onRefresh}>
            <RotateCw size={16} /> <span>{t('Refresh')}</span>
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
                      <FileAudio size={13} /> <span className="web-media-name">{item.mediaName}</span>
                      <span className="web-media-kind">
                        {VIDEO.test(item.mediaName) ? t('Video') : t('Audio')}
                      </span>{' '}
                      · {item.loopCount} {item.loopCount === 1 ? t('loop') : t('loops')}
                    </small>
                  </span>
                  <time>{when(item.updatedAt, now)}</time>
                  <ChevronRight className="web-chevron" size={16} aria-hidden="true" />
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
