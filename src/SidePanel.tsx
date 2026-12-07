import { useState, type ReactNode } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import type { AnalysisResult, StemLevel } from './analysis';
import { DEFAULT_LEVEL } from './useStemMix';
import { t } from './i18n';

const KEY = 'loopstudio.sidePanel.open';
const TAB_KEY = 'loopstudio.sidePanel.tab';
type Tab = 'practice' | 'mix';

function loadTab(): Tab {
  try {
    return localStorage.getItem(TAB_KEY) === 'mix' ? 'mix' : 'practice';
  } catch {
    return 'practice';
  }
}

export function loadSidePanelOpen(): boolean {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored !== null) return stored !== 'false';
  } catch {
    // Without storage the panel opens where it has room.
  }
  // On narrow screens the open panel covers the content, so it starts collapsed there.
  return typeof window === 'undefined' || window.innerWidth > 1000;
}
export function saveSidePanelOpen(open: boolean): void {
  try {
    localStorage.setItem(KEY, String(open));
  } catch {
    // Storage may be unavailable; the choice then lasts for this session only.
  }
}

type Props = {
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Tempo in percent, shown on the collapsed strip. */
  speed: number;
  /** Practice settings: tempo, pitch, count-in, speed trainer. */
  practice: ReactNode;
  /** Effects: the presets of this loop per role. */
  sound?: ReactNode;
  /** The track mixer, once tracks were separated. */
  mixer?: ReactNode;
  /** Shown instead of the mixer while no tracks are separated; nothing when omitted. */
  mixerHint?: string;
  /** For the collapsed strip: the separated tracks and their levels. */
  result?: AnalysisResult | null;
  levels: Record<number, StemLevel>;
  mixing: boolean;
  onChange: (id: number, patch: Partial<StemLevel>) => void;
};

/**
 * Practice settings and track mixer beside the player. Collapses to a narrow strip that still
 * shows the tempo and which tracks are muted or solo; on narrow screens it opens as a drawer.
 */
export function SidePanel(props: Props) {
  const { open, result, levels } = props;
  const [tab, setTab] = useState<Tab>(loadTab);
  const choose = (next: Tab) => {
    setTab(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      // Without storage the panel opens on "Practice".
    }
  };
  const anySolo = !!result?.stems.some((stem) => levels[stem.id]?.solo);
  if (!open)
    return (
      <aside className="side-panel collapsed" aria-label={t('Practice and mix')}>
        <button
          className="side-toggle"
          aria-label={t('Show practice and mix (P)')}
          title={t('Show practice and mix (P)')}
          onClick={() => props.onOpen(true)}
        >
          <PanelRightOpen size={18} />
        </button>
        <button
          className="side-tempo"
          title={t('Tempo')}
          aria-label={t('Tempo {percent} %', { percent: Math.round(props.speed * 100) })}
          onClick={() => props.onOpen(true)}
        >
          <small>{t('Tempo')}</small>
          <strong>{Math.round(props.speed * 100)}%</strong>
        </button>
        {result && result.stems.length > 0 && (
          <>
            <span className="side-divider" aria-hidden="true" />
            <small className="side-source">{props.mixing ? t('Tracks') : t('Original')}</small>
            {result.stems.map((stem) => {
              const level = levels[stem.id] ?? DEFAULT_LEVEL;
              const silent = level.muted || (anySolo && !level.solo);
              return (
                <button
                  key={stem.id}
                  className={`side-stem ${silent ? 'silent' : ''}`}
                  title={stem.name}
                  aria-label={t('Mute {name}', { name: stem.name })}
                  aria-pressed={level.muted}
                  onClick={() => props.onChange(stem.id, { muted: !level.muted })}
                >
                  <span className={`stem-dot ${stem.source}`} aria-hidden="true" />
                  <small className={level.muted ? 'mute' : level.solo ? 'solo' : ''}>
                    {level.muted ? 'M' : level.solo ? 'S' : '·'}
                  </small>
                </button>
              );
            })}
          </>
        )}
      </aside>
    );
  return (
    <>
      <div className="side-backdrop" aria-hidden="true" onClick={() => props.onOpen(false)} />
      <aside className="side-panel" aria-label={t('Practice and mix')}>
        <div className="side-header">
          <strong>{t('Practice and mix')}</strong>
          <button
            className="side-toggle"
            aria-label={t('Hide practice and mix (P)')}
            title={t('Hide practice and mix (P)')}
            onClick={() => props.onOpen(false)}
          >
            <PanelRightClose size={18} />
          </button>
        </div>
        <div className="side-tabs" role="tablist" aria-label={t('Practice and mix')}>
          {(
            [
              ['practice', t('Practice')],
              ['mix', t('Mix')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'active' : ''}
              onClick={() => choose(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'practice' ? (
          <>
            <section className="side-practice" aria-label={t('Practice settings')}>
              {props.practice}
            </section>
            {props.sound}
          </>
        ) : (
          (props.mixer ?? <p className="side-hint">{props.mixerHint || t('No tracks separated yet.')}</p>)
        )}
      </aside>
    </>
  );
}
