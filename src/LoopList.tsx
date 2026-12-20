import { useEffect, useRef, useState } from 'react';
import { Pencil, Repeat2, Trash2, Undo2, X } from 'lucide-react';
import { t } from './i18n';
import { formatTime, type Loop } from './music';
import { loopColor } from './loopColors';

/** How long a deleted loop can be brought back. */
const UNDO_MS = 8000;

type Props = {
  loops: Loop[];
  selectedId: string | null;
  disabled?: boolean;
  canDelete: (id: string) => boolean;
  summary: (loop: Loop) => string;
  onChoose: (loop: Loop) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  /** Puts a deleted loop back at its old place. */
  onRestore: (loop: Loop, index: number) => void;
};

/**
 * The saved loops of the song in the editor on the PC: choose, rename in place and delete,
 * with a few seconds to take a deletion back. The colours match the bars under the waveform.
 */
export function LoopList(props: Props) {
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleted, setDeleted] = useState<{ loop: Loop; index: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const finishRename = () => {
    if (renaming && renaming.name.trim()) props.onRename(renaming.id, renaming.name.trim().slice(0, 100));
    setRenaming(null);
  };
  const remove = (loop: Loop, index: number) => {
    props.onDelete(loop.id);
    setDeleted({ loop, index });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDeleted(null), UNDO_MS);
  };
  const undo = () => {
    if (!deleted) return;
    window.clearTimeout(timer.current);
    props.onRestore(deleted.loop, deleted.index);
    setDeleted(null);
  };

  return (
    <div className="loop-list">
      {props.loops.length === 0 ? (
        <p className="loop-list-empty">
          <Repeat2 size={18} aria-hidden="true" /> {t('Set A and B and save it here.')}
        </p>
      ) : (
        <ul>
          {props.loops.map((loop, index) => {
            const selected = loop.id === props.selectedId;
            const info = [`${formatTime(loop.start)} – ${formatTime(loop.end)}`, props.summary(loop)]
              .filter(Boolean)
              .join(' · ');
            return (
              <li
                key={loop.id}
                className={selected ? 'selected' : ''}
                style={{ '--loop-color': loopColor(index) } as React.CSSProperties}
              >
                <span className="loop-dot" aria-hidden="true" />
                {renaming?.id === loop.id ? (
                  <form
                    className="loop-list-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      finishRename();
                    }}
                  >
                    <input
                      autoFocus
                      aria-label={t('Loop name')}
                      maxLength={100}
                      value={renaming.name}
                      onChange={(event) => setRenaming({ id: loop.id, name: event.target.value })}
                      onBlur={finishRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setRenaming(null);
                      }}
                    />
                    <small>{info}</small>
                  </form>
                ) : (
                  <button
                    className="loop-list-main"
                    aria-pressed={selected}
                    disabled={props.disabled}
                    onClick={() => props.onChoose(loop)}
                    onDoubleClick={() => setRenaming({ id: loop.id, name: loop.name })}
                  >
                    <strong>{loop.name}</strong>
                    <small>{info}</small>
                  </button>
                )}
                <button
                  className="icon-button"
                  title={t('Rename loop {name}', { name: loop.name })}
                  aria-label={t('Rename loop {name}', { name: loop.name })}
                  onClick={() => setRenaming({ id: loop.id, name: loop.name })}
                >
                  <Pencil size={15} />
                </button>
                {props.canDelete(loop.id) && (
                  <button
                    className="icon-button loop-list-delete"
                    title={t('Delete loop {name}', { name: loop.name })}
                    aria-label={t('Delete loop {name}', { name: loop.name })}
                    onClick={() => remove(loop, index)}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {deleted && (
        <div className="loop-list-undo" role="status">
          <span>{t('Loop {name} deleted.', { name: deleted.loop.name })}</span>
          <button className="button subtle small" onClick={undo}>
            <Undo2 size={14} /> {t('Undo')}
          </button>
          <button
            className="icon-button"
            title={t('Close notice')}
            aria-label={t('Close notice')}
            onClick={() => setDeleted(null)}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

/** Practice view on the PC: a compact choice of the saved loops next to the A/B markers. */
export function LoopPicker(props: {
  loops: Loop[];
  selectedId: string | null;
  disabled?: boolean;
  onChoose: (loop: Loop) => void;
}) {
  if (props.loops.length === 0) return null;
  const known = props.loops.some((loop) => loop.id === props.selectedId);
  return (
    <label className="loop-picker">
      <span>{t('Loop')}</span>
      <select
        aria-label={t('Choose a saved loop')}
        value={known ? props.selectedId! : ''}
        disabled={props.disabled}
        onChange={(event) => {
          const loop = props.loops.find((item) => item.id === event.target.value);
          if (loop) props.onChoose(loop);
        }}
      >
        {!known && (
          <option value="" disabled>
            {t('Choose …')}
          </option>
        )}
        {props.loops.map((loop) => (
          <option key={loop.id} value={loop.id}>
            {loop.name} ({formatTime(loop.start)} – {formatTime(loop.end)})
          </option>
        ))}
      </select>
    </label>
  );
}
