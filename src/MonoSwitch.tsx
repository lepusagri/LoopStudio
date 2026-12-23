import { t } from './i18n';

/** Mixes left and right into one for a single speaker; stands below the choice of the outputs. */
export function MonoSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button className="mono-switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="mono-switch-text">
        <strong>{t('Mono output')}</strong>
        <small>
          {t('For a single speaker: left and right are mixed. Applies to song and guitar on this device.')}
        </small>
      </span>
      <span className="mono-switch-track" aria-hidden="true" />
    </button>
  );
}
