import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Popover } from './Popover';
import { usePhoneLayout, useSwipeToClose } from './PhoneUi';
import { t } from './i18n';

export type Action = {
  icon: ReactNode;
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

type Props = { title: string; actions: Action[]; note?: string; onClose: () => void };

/**
 * A few actions behind one button: a sheet from below on a phone, a small window at the button
 * elsewhere. Stands in a positioned element together with its button.
 */
export function ActionMenu(props: Props) {
  const { phone } = usePhoneLayout();
  if (phone)
    return (
      <Sheet title={props.title} onClose={props.onClose}>
        <Actions {...props} />
      </Sheet>
    );
  return (
    <Popover label={props.title} className="action-popover" onClose={props.onClose}>
      <Actions {...props} />
    </Popover>
  );
}

function Actions({ actions, note, onClose }: Props) {
  return (
    <div className="action-list">
      {actions.map((action) => (
        <button
          key={action.label}
          className={action.danger ? 'danger' : undefined}
          disabled={action.disabled}
          onClick={() => {
            onClose();
            action.onClick();
          }}
        >
          {action.icon}
          <span>
            <strong>{action.label}</strong>
            {action.hint && <small>{action.hint}</small>}
          </span>
        </button>
      ))}
      {note && <p>{note}</p>}
    </div>
  );
}

/** A window over the page: a sheet from below on a phone, in the middle elsewhere. */
export function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const sheet = useSwipeToClose<HTMLDivElement>(true, onClose);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  // Focus moves once, when the sheet opens.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheet.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, [sheet]);
  return createPortal(
    <>
      <div className="sheet-backdrop action-backdrop" onClick={onClose} />
      <div
        ref={sheet}
        className="action-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <span className="action-grip" aria-hidden="true" />
        <header>
          <h2>{title}</h2>
          <button className="icon-round" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </>,
    document.querySelector('.app') ?? document.body,
  );
}
