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
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-icon">
          <Activity size={22} />
        </span>
        Loop<span>Studio</span>
      </div>
      <div className="sidebar-caption">DEIN ÜBUNGSRAUM</div>
      <button
        className={area === 'projects' ? 'nav-active' : 'nav-button'}
        title="Projekte"
        onClick={onProjects}
      >
        <FolderOpen size={17} /> Projekte {area === 'projects' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'studio' ? 'nav-active' : 'nav-button'}
        title="Übungsraum"
        onClick={onStudio}
      >
        <SlidersHorizontal size={17} /> Übungsraum {area === 'studio' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'tools' ? 'nav-active' : 'nav-button'}
        title="Tab- und Notenwerkzeuge"
        disabled={androidPreview}
        onClick={onTools}
      >
        <Music2 size={17} /> Werkzeuge {area === 'tools' && <span className="nav-dot" />}
      </button>
      <button
        className={area === 'settings' ? 'nav-active' : 'nav-button'}
        title="Globale Einstellungen"
        disabled={androidPreview}
        onClick={onSettings}
      >
        <SlidersHorizontal size={17} /> Globale Einstellungen{' '}
        {area === 'settings' && <span className="nav-dot" />}
      </button>
      <div style={{ display: area === 'studio' ? undefined : 'none' }}>
        <button className="nav-button" onClick={onChooseMedia}>
          <FolderOpen size={17} /> {hasProject ? 'Projekt wechseln' : 'Datei öffnen'} <Plus size={15} />
        </button>
        <div className="sidebar-caption section-gap">AKTUELLE SESSION</div>
        <div className="current-file">
          <span className="file-icon">
            <Music2 size={18} />
          </span>
          <div>
            <strong>{media?.name || 'Keine Datei'}</strong>
            <small>
              {media?.demo
                ? 'Demo · C / Am / F / G'
                : media?.kind === 'video'
                  ? 'Lokales Musikvideo'
                  : media?.midiOnly
                    ? 'Notendatei · synthetische Wiedergabe'
                    : 'Lokale Audiodatei'}
            </small>
          </div>
        </div>
        <div className="sidebar-caption section-gap">
          GESPEICHERTE LOOPS <span>{loops.length.toString().padStart(2, '0')}</span>
        </div>
        <div className="saved-loops">
          {loops.length === 0 ? (
            <div className="empty-loops">
              <Repeat2 size={22} />
              <p>
                Eine gute Passage?
                <br />
                Setze A und B und speichere sie hier.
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
                      <small className="loop-practice" title="Gespeicherte Übungseinstellungen">
                        {practiceSummary(loop.practice)}
                      </small>
                    )}
                  </span>
                </button>
                <button
                  className="delete"
                  title={`Loop ${loop.name} löschen`}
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
          <span /> Lokal auf deinem Gerät
        </div>
        <button className="nav-button" onClick={onHelp}>
          <HelpCircle size={16} /> Hilfe & Tastenkürzel
        </button>
        <small>
          LoopStudio <span>{__APP_VERSION__} · Local Studio</span>
        </small>
      </div>
    </aside>
  );
}
