import type React from 'react';
import {
  AudioWaveform,
  FolderOpen,
  HelpCircle,
  Music2,
  Repeat2,
  Settings,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { formatTime, type Loop } from './music';
import { practiceSummary } from './loopPractice';
import { loopColor } from './loopColors';
import { LANGUAGES, setLanguage, t, useLanguage, type Language } from './i18n';
import { androidPreview, webClient } from './platform';
import { BrandLogo } from './BrandLogo';

export type Area = 'projects' | 'studio' | 'tools' | 'sound' | 'settings';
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
  onChooseLoop,
  onDeleteLoop,
  canDelete = () => true,
  onHelp,
  sections = [],
  section,
  onSection,
}: Props) {
  const language = useLanguage();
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
            disabled={androidPreview}
            onClick={onTools}
          >
            <Music2 size={18} /> {t('Tools')} {area === 'tools' && <span className="nav-dot" />}
          </button>
          {onSound && (
            <button
              className={area === 'sound' ? 'nav-active' : 'nav-button'}
              title={t('Effect chains for guitar and vocals')}
              disabled={androidPreview}
              onClick={onSound}
            >
              <AudioWaveform size={18} /> {t('Sound')} {area === 'sound' && <span className="nav-dot" />}
            </button>
          )}
          <button
            className={area === 'settings' ? 'nav-active' : 'nav-button'}
            title={t('Global settings')}
            disabled={androidPreview}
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
