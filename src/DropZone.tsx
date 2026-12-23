import { useState, type ReactNode } from 'react';
import { FileDown } from 'lucide-react';
import {
  canDropFiles,
  fitsEnding,
  readDropped,
  sortDropped,
  useDropTarget,
  type DroppedFile,
} from './fileDrag';
import { t } from './i18n';

type Props = {
  /** File endings without the dot. */
  accept: string[];
  multiple?: boolean;
  disabled?: boolean;
  /** Takes the files themselves; for recordings and other large files use `onPaths`. */
  onFiles?: (files: File[]) => void;
  /** Takes the paths, like the file dialog answers them; nothing is read or copied. */
  onPaths?: (files: DroppedFile[]) => void;
  /** Shown instead of the endings. */
  hint?: string;
  /** A high area with everything centred. */
  big?: boolean;
  children?: ReactNode;
};

/**
 * A marked place to drop files on, around the button that opens the file dialog. As soon as a
 * file that fits is dragged over the window it lights up, stronger under the pointer. Only the
 * desktop app has it; elsewhere only `children` show.
 */
export function DropZone(props: Props) {
  return canDropFiles ? <Zone {...props} /> : <>{props.children}</>;
}

function Zone({ accept, multiple = true, disabled = false, onFiles, onPaths, hint, big, children }: Props) {
  const [problem, setProblem] = useState('');
  const endings = accept.map((ending) => `.${ending}`).join(', ');
  function drop(files: DroppedFile[]) {
    const { fitting, others } = sortDropped(files, accept);
    const taken = multiple ? fitting : fitting.slice(0, 1);
    setProblem(
      others.length
        ? t('Does not fit here: {names}. Only {endings}.', {
            names: others.map((file) => file.name).join(', '),
            endings: hint ?? endings,
          })
        : '',
    );
    if (!taken.length) return;
    onPaths?.(taken);
    if (onFiles)
      Promise.all(taken.map(readDropped)).then(onFiles, () =>
        setProblem(t('{names} could not be read.', { names: taken.map((file) => file.name).join(', ') })),
      );
  }
  const { ref, now, over: here } = useDropTarget({ accept, disabled, drop });
  const dragged = !!now && !disabled;
  const fits = dragged && now.names.some((name) => fitsEnding(name, accept));
  const over = dragged && here;
  const state = !dragged ? '' : `${fits ? 'ready' : 'unfit'} ${over ? 'over' : ''}`;
  const idle = children
    ? multiple
      ? t('or drag files here')
      : t('or drag a file here')
    : t('Drag a file here');
  const active = [t('This file does not fit here'), t('Let go to drop'), t('Drop here')];
  const label = !dragged ? idle : !fits ? active[0] : over ? active[1] : active[2];
  return (
    <div ref={ref} className={`drop-zone ${big ? 'big' : ''} ${state}`}>
      {children}
      <span className="drop-zone-hint">
        <FileDown size={big ? 30 : 18} aria-hidden="true" />
        <span className="drop-zone-label">
          <span>{label}</span>
          {/* Keeps the width: a zone that shrank under the pointer would lose the file. */}
          {[idle, ...active].map((text) => (
            <span key={text} className="drop-zone-spare" aria-hidden="true">
              {text}
            </span>
          ))}
        </span>
        <small>{hint ?? endings}</small>
      </span>
      {problem && !dragged && (
        <small className="drop-zone-problem" role="alert">
          {problem}
        </small>
      )}
    </div>
  );
}
