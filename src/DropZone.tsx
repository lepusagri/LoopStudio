import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { FileDown } from 'lucide-react';
import { mobileApp } from './platform';
import { t } from './i18n';

/** Whether files can be dragged here at all: not on phones and tablets. */
const canDrop = () => !mobileApp && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

const hasFiles = (event: { dataTransfer: DataTransfer | null }) =>
  !!event.dataTransfer?.types.includes('Files');

/**
 * Whether files are being dragged over the window. The browser repeats `dragover` all the time;
 * when it stops, the files left the window or were dropped (a leave event is not reliable).
 */
export function useFilesDragged(): boolean {
  const [dragged, setDragged] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      setDragged(false);
    };
    const over = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return;
      setDragged(true);
      clearTimeout(timer);
      timer = setTimeout(stop, 600);
    };
    window.addEventListener('dragover', over, true);
    window.addEventListener('drop', stop, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('dragover', over, true);
      window.removeEventListener('drop', stop, true);
    };
  }, []);
  return dragged;
}

/** Splits dropped files into those with one of the endings in `accept` and the others. */
export function sortDropped<F extends { name: string }>(files: F[], accept: string[]) {
  const fits = (file: F) => accept.some((ending) => file.name.toLowerCase().endsWith(`.${ending}`));
  return { fitting: files.filter(fits), others: files.filter((file) => !fits(file)) };
}

/**
 * A marked place to drop files on, around the button that opens the file dialog. It lights up as
 * soon as files are dragged over the window, stronger under the pointer. On phones and tablets
 * only `children` show.
 */
export function DropZone({
  accept,
  multiple = true,
  disabled = false,
  onFiles,
  children,
}: {
  /** File endings without the dot. */
  accept: string[];
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  children?: ReactNode;
}) {
  const [here] = useState(canDrop);
  const dragged = useFilesDragged();
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState('');
  /** Enter and leave also come from the elements inside. */
  const depth = useRef(0);
  if (!here) return <>{children}</>;
  const endings = accept.map((ending) => `.${ending}`).join(', ');
  const ready = dragged && !disabled;
  const leave = () => {
    depth.current = 0;
    setOver(false);
  };
  const drop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    leave();
    if (disabled) return;
    const { fitting, others } = sortDropped([...event.dataTransfer.files], accept);
    const taken = multiple ? fitting : fitting.slice(0, 1);
    setProblem(
      others.length
        ? t('Does not fit here: {names}. Only {endings}.', {
            names: others.map((file) => file.name).join(', '),
            endings,
          })
        : '',
    );
    if (taken.length) onFiles(taken);
  };
  return (
    <div
      className={`drop-zone ${ready ? 'ready' : ''} ${ready && over ? 'over' : ''}`}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        depth.current += 1;
        setOver(true);
      }}
      onDragLeave={() => {
        depth.current -= 1;
        if (depth.current <= 0) leave();
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      }}
      onDrop={drop}
    >
      {children}
      <span className="drop-zone-hint">
        <FileDown size={18} aria-hidden="true" />
        {ready ? t('Drop here') : multiple ? t('or drag files here') : t('or drag a file here')}
        <small>{endings}</small>
      </span>
      {problem && (
        <small className="drop-zone-problem" role="alert">
          {problem}
        </small>
      )}
    </div>
  );
}
