import { LockOpen } from 'lucide-react';
import { Sheet } from './ActionMenu';
import { t } from './i18n';

/** Asked when someone wants to prepare a locked project. One tap unlocks it; there is no password. */
export function UnlockQuestion({
  name,
  onUnlock,
  onClose,
}: {
  name: string;
  onUnlock: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={t('The project is locked')} onClose={onClose}>
      <div className="replace-recording">
        <p>{t('To prepare “{name}” you have to unlock it.', { name })}</p>
        <div className="replace-row">
          <button className="button subtle" onClick={onClose}>
            {t('Keep practising')}
          </button>
          <button
            className="button light"
            onClick={() => {
              onClose();
              onUnlock();
            }}
          >
            <LockOpen size={18} /> {t('Unlock')}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
