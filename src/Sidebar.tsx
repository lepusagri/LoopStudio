import {
  Activity,
  FolderOpen,
  HelpCircle,
  Music2,
  Plus,
  Repeat2,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { formatTime, type Loop } from './music';
import { practiceSummary } from './loopPractice';
import { LANGUAGES, setLanguage, t, useLanguage, type Language } from './i18n';
import { androidPreview } from './platform';

export type Area = 'projects' | 'studio' | 'tools' | 'settings';
type Props = {
  area: Area;
  hasProject: boolean;
  media: { name: string; kind: 'audio' | 'video'; demo?: boolean; midiOnly?: boolean } | null;
  loops: Loop[];
  onProjects: () => void;
  onStudio: () => void;
  onTools: () => void;
  onSettings: () => void;
  onChooseMedia: () => void;
  onChooseLoop: (loop: Loop) => void;
  onDeleteLoop: (id: string) => void;
  onHelp: () => void;
};

/** Navigation, current recording and saved loops. */
export function Sidebar({
  area,
  hasProject,
  media,
  loops,
  onProjects,
  onStudio,
  onTools,
  onSettings,
  onChooseMedia,
  onChooseLoop,
  onDeleteLoop,
  onHelp,
}: Props) {
  const language = useLanguage();
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-icon">
          <Activity size={22} />
        </span>
        Loop<span>Studio</span>
      </div>
      <div className="sidebar-caption">{t('YOUR PRACTICE ROOM')}</div>
      <button
        className={area === 'projects' ? 'nav-active' : 'nav-button'}
        title={t('Projects')}
        onClick={onProjects}
      >
        <FolderOpen size={17} /> {t('Projects')} {area === 'projects' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'studio' ? 'nav-active' : 'nav-button'}
        title={t('Practice room')}
        onClick={onStudio}
      >
        <SlidersHorizontal size={17} /> {t('Practice room')}{' '}
        {area === 'studio' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'tools' ? 'nav-active' : 'nav-button'}
        title={t('Tab and notation tools')}
        disabled={androidPreview}
        onClick={onTools}
      >
        <Music2 size={17} /> {t('Tools')} {area === 'tools' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'settings' ? 'nav-active' : 'nav-button'}
        title={t('Global settings')}
        disabled={androidPreview}
        onClick={onSettings}
      >
        <SlidersHorizontal size={17} /> {t('Global settings')}{' '}
        {area === 'settings' && <span className="nav-dot" />}
      </button>
      <div style={{ display: area === 'studio' ? undefined : 'none' }}>
        <button className="nav-button" onClick={onChooseMedia}>
          <FolderOpen size={17} /> {hasProject ? t('Switch project') : t('Open file')} <Plus size={15} />
        </button>
        <div className="sidebar-caption section-gap">{t('CURRENT SESSION')}</div>
        <div className="current-file">
          <span className="file-icon">
            <Music2 size={18} />
          </span>
          <div>
            <strong>{media?.name || t('No file')}</strong>
            <small>
              {media?.demo
                ? 'Demo · C / Am / F / G'
                : media?.kind === 'video'
                  ? t('Local music video')
                  : media?.midiOnly
                    ? t('Score file · synthesised playback')
                    : t('Local audio file')}
            </small>
          </div>
        </div>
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
            loops.map((loop) => (
              <div className="saved-loop" key={loop.id}>
                <button onClick={() => onChooseLoop(loop)}>
                  <Repeat2 size={15} />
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
                <button
                  className="delete"
                  title={t('Delete loop {name}', { name: loop.name })}
                  onClick={() => onDeleteLoop(loop.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
      <div className="sidebar-bottom">
        <div className="local-badge">
          <span /> {t('Local on your device')}
        </div>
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
          LoopStudio <span>{__APP_VERSION__} · Local Studio</span>
        </small>
      </div>
    </aside>
  );
}
