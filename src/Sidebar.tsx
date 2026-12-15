import type React from 'react';
import {
  AudioWaveform,
  FolderOpen,
  HelpCircle,
  Link2,
  Music2,
  Repeat2,
  Settings,
  SlidersHorizontal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { formatTime, type Loop } from './music';
import { practiceSummary } from './loopPractice';
import { loopColor } from './loopColors';
import { LANGUAGES, setLanguage, t, useLanguage, type Language } from './i18n';
import { webClient } from './platform';
import { BrandLogo } from './BrandLogo';

export type Area = 'projects' | 'studio' | 'tools' | 'sound' | 'connect' | 'settings';
/** A section of the editor, chosen as a sub-item of "Editor". */
export type EditorSectionItem<T extends string = string> = { id: T; label: string; badge?: string };
type Props = {
  area: Area;
  loops: Loop[];
  selectedLoopId: string | null;
  onProjects: () => void;
  onStudio: () => void;
  onTools: () => void;
  /** Absent where the native audio engine is missing: then there is no Sound page. */
  onSound?: () => void;
  onSettings: () => void;
  /** Band session, jam, PC and browsers; absent in a browser. */
  onConnect?: () => void;
  /** How many connections run now, shown as a dot with the number. */
  connected?: number;
  /** A song is open on a PC: only a narrow bar of symbols, the settings at the bottom. */
  slim?: boolean;
  onChooseLoop: (loop: Loop) => void;
  onDeleteLoop: (id: string) => void;
  /** False for loops that cannot be deleted here (in a browser: the master's loops). */
  canDelete?: (id: string) => boolean;
  onHelp: () => void;
  sections?: EditorSectionItem[];
  section?: string;
  onSection?: (id: string) => void;
};

/** Navigation, current recording and saved loops. */
export function Sidebar({
  area,
  loops,
  selectedLoopId,
  onProjects,
  onStudio,
  onTools,
  onSound,
  onSettings,
  onConnect,
  connected = 0,
  slim = false,
  onChooseLoop,
  onDeleteLoop,
  canDelete = () => true,
  onHelp,
  sections = [],
  section,
  onSection,
}: Props) {
  const language = useLanguage();
  const connectBadge = connected > 0 && (
    <span className="nav-live" aria-label={t('{count} running', { count: connected })}>
      {connected}
    </span>
  );
  if (slim) {
    const item = (
      here: boolean,
      label: string,
      icon: React.ReactNode,
      onClick: () => void,
      extra?: React.ReactNode,
      short = label,
    ) => (
      <button
        className={`slim-item ${here ? 'here' : ''}`}
        title={label}
        aria-label={label}
        onClick={onClick}
      >
        {icon}
        <span>{short}</span>
        {extra}
      </button>
    );
    return (
      <aside className="sidebar slim">
        <span className="brand-icon">
          <BrandLogo />
        </span>
        {item(area === 'projects', t('Projects'), <FolderOpen size={20} />, onProjects)}
        {item(area === 'studio', t('Song'), <Music2 size={20} />, onStudio)}
        {!webClient && item(area === 'tools', t('Tools'), <Wrench size={20} />, onTools)}
        {!webClient && onSound && item(area === 'sound', t('Sound'), <AudioWaveform size={20} />, onSound)}
        {onConnect && item(area === 'connect', t('Connect'), <Link2 size={20} />, onConnect, connectBadge)}
        <span className="slim-gap" />
        {item(false, t('Help & shortcuts'), <HelpCircle size={20} />, onHelp, undefined, t('Help'))}
        {!webClient &&
          item(
            area === 'settings',
            t('Global settings'),
            <Settings size={20} />,
            onSettings,
            undefined,
            t('Settings'),
          )}
      </aside>
    );
  }
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-icon">
          <BrandLogo />
        </span>
        <span className="brand-text">
          LoopStudio
          <small>{t('Guitar practice studio')}</small>
        </span>
      </div>
      <div className="sidebar-caption">{t('YOUR PRACTICE ROOM')}</div>
      <button
        className={area === 'projects' ? 'nav-active' : 'nav-button'}
        title={t('Projects')}
        onClick={onProjects}
      >
        <FolderOpen size={18} /> {t('Projects')} {area === 'projects' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'studio' ? 'nav-active' : 'nav-button'}
        title={t('Editor')}
        onClick={onStudio}
      >
        <SlidersHorizontal size={18} /> {webClient ? t('Practice') : t('Editor')}{' '}
        {area === 'studio' && <span className="nav-dot" />}
      </button>
      {area === 'studio' && sections.length > 0 && (
        <div className="editor-nav" role="tablist" aria-label={t('Editor sections')}>
          {sections.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={item.id === section}
              onClick={() => onSection?.(item.id)}
            >
              <span>{item.label}</span>
              {item.badge && <small>{item.badge}</small>}
            </button>
          ))}
        </div>
      )}
      {!webClient && (
        <>
          <button
            className={area === 'tools' ? 'nav-active' : 'nav-button'}
            title={t('Tab and notation tools')}
            onClick={onTools}
          >
            <Music2 size={18} /> {t('Tools')} {area === 'tools' && <span className="nav-dot" />}
          </button>
          {onSound && (
            <button
              className={area === 'sound' ? 'nav-active' : 'nav-button'}
              title={t('Effect chains for guitar and vocals')}
              onClick={onSound}
            >
              <AudioWaveform size={18} /> {t('Sound')} {area === 'sound' && <span className="nav-dot" />}
            </button>
          )}
          {onConnect && (
            <button
              className={area === 'connect' ? 'nav-active' : 'nav-button'}
              title={t('Band session, jam, PC and browsers')}
              onClick={onConnect}
            >
              <Link2 size={18} /> {t('Connect')} {connectBadge}
              {area === 'connect' && <span className="nav-dot" />}
            </button>
          )}
          <button
            className={area === 'settings' ? 'nav-active' : 'nav-button'}
            title={t('Global settings')}
            onClick={onSettings}
          >
            <Settings size={18} /> {t('Global settings')}{' '}
            {area === 'settings' && <span className="nav-dot" />}
          </button>
        </>
      )}
      <div style={{ display: area === 'studio' ? undefined : 'none' }}>
        <div className="sidebar-caption section-gap">
          {t('SAVED LOOPS')} <span>{loops.length.toString().padStart(2, '0')}</span>
        </div>
        <div className="saved-loops">
          {loops.length === 0 ? (
            <div className="empty-loops">
              <Repeat2 size={22} />
              <p>
                {t('Found a good passage?')}
                <br />
                {t('Set A and B and save it here.')}
              </p>
            </div>
          ) : (
            loops.map((loop, index) => (
              <div
                className={`saved-loop ${loop.id === selectedLoopId ? 'selected' : ''}`}
                key={loop.id}
                style={{ '--loop-color': loopColor(index) } as React.CSSProperties}
              >
                <button aria-current={loop.id === selectedLoopId} onClick={() => onChooseLoop(loop)}>
                  <span className="loop-dot" aria-hidden="true" />
                  <span>
                    <strong>{loop.name}</strong>
                    <small>
                      {formatTime(loop.start)} – {formatTime(loop.end)}
                    </small>
                    {practiceSummary(loop.practice) && (
                      <small className="loop-practice" title={t('Saved practice settings')}>
                        {practiceSummary(loop.practice)}
                      </small>
                    )}
                  </span>
                </button>
                {canDelete(loop.id) && (
                  <button
                    className="delete"
                    title={t('Delete loop {name}', { name: loop.name })}
                    onClick={() => onDeleteLoop(loop.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
      <div className="sidebar-bottom">
        <button className="nav-button" onClick={onHelp}>
          <HelpCircle size={16} /> {t('Help & shortcuts')}
        </button>
        <label className="language-select">
          <span>{t('Language')}</span>
          <select
            aria-label={t('Language')}
            value={language}
            onChange={(event) => setLanguage(event.target.value as Language)}
          >
            {LANGUAGES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <small>
          LoopStudio{' '}
          <span>
            {__APP_VERSION__} · {webClient ? t('Browser') : 'Local Studio'}
          </span>
        </small>
      </div>
    </aside>
  );
}
