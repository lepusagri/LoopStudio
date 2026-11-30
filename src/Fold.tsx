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
  /** Always open, without folding: a section of the editor chosen in the sidebar. */
  fixed?: boolean;
  children: ReactNode;
};

/** A full-width section of the practice room that can be folded away. */
export function Fold({ id, title, meta, defaultOpen = true, className, hidden, fixed, children }: Props) {
  const [open, setOpen] = useState(() => readOpen(id, defaultOpen));
  if (fixed)
    return (
      <section
        className={`fold fixed ${className ?? ''}`}
        hidden={hidden}
        aria-label={typeof title === 'string' ? title : undefined}
      >
        <SectionHeading title={title} meta={meta} />
        <div className="fold-body">{children}</div>
      </section>
    );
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

/** Heading of an always open section, laid out like the summary of a fold. */
export function SectionHeading({ title, meta }: { title: ReactNode; meta?: ReactNode }) {
  return (
    <div className="section-heading">
      <span className="fold-title">{title}</span>
      {meta ? <span className="fold-meta">{meta}</span> : null}
    </div>
  );
}
