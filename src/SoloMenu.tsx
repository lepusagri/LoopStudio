import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Guitar } from 'lucide-react';
import type { ScoreDocument } from './ScoreStudio';
import { sectionName, takenSections, useSoloPrefs, type SoloView } from './soloSections';
import { t } from './i18n';

const views = (): [SoloView, string, string][] => [
  ['switch', t('Switch'), t('One line: during the solo it shows the solo track.')],
  ['stack', t('One below the other'), t('During the solo the solo track comes under your own.')],
  ['chords', t('Chords and lyrics'), t('Lyrics with chords; notes only for the solo.')],
];

/**
 * Taking over a solo on this device: on or off, which solos, and how the full-screen notes show
 * them. In the practice view and in the full-screen notes; each musician chooses on his device.
 */
export function SoloMenu({
  doc,
  ownTrack,
  className = '',
}: {
  doc: ScoreDocument;
  ownTrack: number;
  className?: string;
}) {
  const [prefs, setPrefs] = useSoloPrefs();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null),
    pop = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  // The dialog hangs on the page itself (the notes card cuts off what sticks out), next to the
  // button: below it, or above it when there is more room there; scrolls when it doesn't fit.
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const rect = box.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(380, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const below = window.innerHeight - rect.bottom - 16,
        above = rect.top - 16;
      setPlace(
        below >= 420 || below >= above
          ? { left, width, top: rect.bottom + 8, maxHeight: below }
          : { left, width, bottom: window.innerHeight - rect.top + 8, maxHeight: above },
      );
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !pop.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const setup = doc.solo;
  if (!setup?.sections.length) return null;
  const soloTrack = doc.tracks.find((item) => item.id === setup.track);
  const own = setup.track === ownTrack;
  const taken = takenSections(setup, prefs, ownTrack);
  const label = own
    ? t('Solo track')
    : taken.length
      ? '+ ' + taken.map((section) => sectionName(setup, section)).join(', ')
      : t('Solo');

  return (
    <span className={`solo-menu ${className}`} ref={box}>
      <button
        type="button"
        className={`solo-chip icon-only${taken.length ? ' on' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        // Only the guitar: listing the chosen solos made the button grow past any screen.
        title={`${t('Take over a solo')} · ${label}`}
        aria-label={`${t('Take over a solo')} · ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
      >
        <Guitar size={16} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className="solo-pop"
            role="dialog"
            aria-label={t('Take over a solo')}
            style={place}
            onClick={(event) => event.stopPropagation()}
          >
            {own ? (
              <p className="solo-pop-note">
                {t('Your own track is the solo track; it already shows every solo.')}
              </p>
            ) : (
              <>
                <label className="solo-pop-switch">
                  <span>{t('Take over the solo')}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={prefs.on}
                    onChange={(event) => setPrefs({ ...prefs, on: event.target.checked })}
                  />
                </label>
                {prefs.on && (
                  <div className="solo-pop-list">
                    {setup.sections.map((section) => {
                      const on = !prefs.skipped.includes(section.id);
                      return (
                        <label key={section.id} className="solo-pop-item">
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() =>
                              setPrefs({
                                ...prefs,
                                skipped: on
                                  ? [...prefs.skipped, section.id]
                                  : prefs.skipped.filter((id) => id !== section.id),
                              })
                            }
                          />
                          <strong>{sectionName(setup, section)}</strong>
                          <span className="muted">
                            {t('Bars {from}–{to}', { from: section.from, to: section.to })}
                          </span>
                        </label>
                      );
                    })}
                    <span className="solo-pop-note">
                      {t(
                        'From the track “{track}”. If you share the solos, each of you ticks only his own.',
                        {
                          track: soloTrack?.name ?? '',
                        },
                      )}
                    </span>
                  </div>
                )}
                <div className="solo-pop-views" role="radiogroup" aria-label={t('Full-screen display')}>
                  <span className="solo-pop-label">{t('Full-screen display')}</span>
                  {views().map(([view, title, text]) => (
                    <label key={view} className={`solo-pop-view${prefs.view === view ? ' on' : ''}`}>
                      <input
                        type="radio"
                        name="solo-view"
                        checked={prefs.view === view}
                        onChange={() => setPrefs({ ...prefs, view })}
                      />
                      <span>
                        <strong>{title}</strong>
                        <small>{text}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
            <span className="solo-pop-note">
              {t('Applies to this device. In a rehearsal each musician chooses on his tablet.')}
            </span>
          </div>,
          document.body,
        )}
    </span>
  );
}
