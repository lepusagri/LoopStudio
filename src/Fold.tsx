import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

const KEY = 'loopstudio.fold.';

function readOpen(id: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(KEY + id);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

function writeOpen(id: string, open: boolean) {
  try {
    localStorage.setItem(KEY + id, open ? '1' : '0');
  } catch {
    // Not remembering the state is fine.
  }
}

type Props = {
  /** Remembers the open state under this name. */
  id: string;
  title: ReactNode;
  /** Short status shown next to the title, also while folded. */
  meta?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  hidden?: boolean;
  children: ReactNode;
};

/** A full-width section of the practice room that can be folded away. */
export function Fold({ id, title, meta, defaultOpen = true, className, hidden, children }: Props) {
  const [open, setOpen] = useState(() => readOpen(id, defaultOpen));
  return (
    <details
      className={`fold ${className ?? ''}`}
      open={open}
      hidden={hidden}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        writeOpen(id, next);
      }}
    >
      <summary>
        <ChevronRight size={16} className="fold-chevron" aria-hidden="true" />
        <span className="fold-title">{title}</span>
        {meta ? <span className="fold-meta">{meta}</span> : null}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
