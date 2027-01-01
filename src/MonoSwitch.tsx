import { t } from './i18n';

function DeviceSwitch({
  on,
  onChange,
  name,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  name: string;
  children: string;
}) {
  return (
    <button className="mono-switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="mono-switch-text">
        <strong>{name}</strong>
        <small>{children}</small>
      </span>
      <span className="mono-switch-track" aria-hidden="true" />
    </button>
  );
}

/** Mixes left and right into one for a single speaker; stands below the choice of the outputs. */
export function MonoSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <DeviceSwitch on={on} onChange={onChange} name={t('Mono output')}>
      {t('For a single speaker: left and right are mixed. Applies to song and guitar on this device.')}
    </DeviceSwitch>
  );
}

/** Passes over the chains' cabinets when the output drives a real one; stands below mono. */
export function RealCabSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <DeviceSwitch on={on} onChange={onChange} name={t('Real guitar cabinet')}>
        {t(
          'Bypasses all cabinets in the effect chains. Applies on this device, your presets stay as they are.',
        )}
      </DeviceSwitch>
      {on && (
        <small className="real-cab-song">
          {t('The song uses the same output. Through a guitar cabinet it sounds dull too.')}
        </small>
      )}
    </>
  );
}
