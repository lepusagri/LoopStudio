import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { t } from './i18n';

/** The open sheets, the topmost last: only that one hears Escape. */
const open: object[] = [];

/** A sheet from below on phones, a window on larger screens. */
export function Sheet({
  title,
  className = '',
  onClose,
  children,
}: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const self = {};
    open.push(self);
    const onKey = (event: KeyboardEvent) => {
      // Not further to the app's own shortcuts (space, loops, leaving a view).
      event.stopPropagation();
      if (open[open.length - 1] !== self) return;
      if (event.key === 'Escape') {
        // Nor to the sheet below, which would close with this one.
        event.stopImmediatePropagation();
        close.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      open.splice(open.indexOf(self), 1);
      before?.focus?.();
    };
  }, []);
  // In the body: a container query around the caller would hold a fixed box inside it.
  return createPortal(
    <div
      className="tone-backdrop"
      onClick={(event) => {
        // React passes clicks on to the sheet this one was opened from.
        event.stopPropagation();
        onClose();
      }}
    >
      <section
        className={`tone-sheet ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2>{title}</h2>
          <button
            autoFocus
            className="icon-button"
            aria-label={t('Close')}
            title={t('Close')}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}

/** A filter that is on or off, with how many it leaves. */
export function Chip({
  on,
  count,
  onClick,
  children,
}: {
  on: boolean;
  count?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button className={on ? 'tone-chip on' : 'tone-chip'} aria-pressed={on} onClick={onClick}>
      {children}
      {count !== undefined && <span>{count}</span>}
    </button>
  );
}
