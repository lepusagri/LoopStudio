import {
  describeTrigger,
  MIDI_ACTIONS,
  unbind,
  type MidiAction,
  type MidiPrefs,
  type MidiStatus,
  type MidiTrigger,
} from './midiControl';
import { t } from './i18n';

type Props = {
  prefs: MidiPrefs;
  onPrefs: (prefs: MidiPrefs) => void;
  status: MidiStatus;
  devices: string[];
  backend?: 'system' | 'web';
  error?: string;
  raw?: string;
  learning: MidiAction | null;
  onLearn: (action: MidiAction | null) => void;
  last: MidiTrigger | null;
};

/** MIDI on/off, connected devices and “MIDI learn” for each action. */
export function MidiSettings({
  prefs,
  onPrefs,
  status,
  devices,
  backend,
  error,
  raw,
  learning,
  onLearn,
  last,
}: Props) {
  const statusText =
    status === 'unsupported'
      ? t('MIDI is not available in this version of the app.')
      : status === 'denied'
        ? t('Access to MIDI devices was refused.')
        : status === 'connecting'
          ? t('Looking for MIDI devices …')
          : status === 'ready'
            ? devices.length
              ? t('Connected: {devices}', { devices: devices.join(', ') })
              : t('No MIDI device found. Plug one in; it is detected automatically.')
            : '';
  return (
    <section className="instrument-card midi-settings">
      <div className="instrument-toolbar">
        <strong>{t('MIDI control')}</strong>
      </div>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={prefs.enabled}
          onChange={(e) => {
            if (!e.target.checked) onLearn(null);
            onPrefs({ ...prefs, enabled: e.target.checked });
          }}
        />
        {t('Control LoopStudio with a MIDI device (foot switch, pad, keyboard)')}
      </label>
      {statusText && (
        <p role="status">
          {statusText}
          {backend && ` (${backend === 'system' ? t('system MIDI') : 'Web MIDI'})`}
        </p>
      )}
      {error && prefs.enabled && <p className="analysis-error">{error}</p>}
      {prefs.enabled && (
        <>
          <p>
            {t(
              'Click “Assign” and press a key, pad or pedal on your device. The controls work in the practice room, like the keyboard shortcuts.',
            )}
          </p>
          <div className="midi-bindings">
            {MIDI_ACTIONS.map(({ id, label }) => {
              const trigger = prefs.bindings[id];
              return (
                <div key={id} className={`midi-binding ${learning === id ? 'learning' : ''}`}>
                  <span>{t(label)}</span>
                  <code>
                    {learning === id ? t('Press a control …') : trigger ? describeTrigger(trigger) : '–'}
                  </code>
                  <div>
                    <button
                      className="button subtle small"
                      onClick={() => onLearn(learning === id ? null : id)}
                    >
                      {learning === id ? t('Cancel') : t('Assign')}
                    </button>
                    <button
                      className="button subtle small"
                      disabled={!trigger}
                      title={t('Remove assignment')}
                      onClick={() => onPrefs({ ...prefs, bindings: unbind(prefs.bindings, id) })}
                    >
                      {t('Remove')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <small>
            {raw ? t('Last message: {bytes}', { bytes: raw }) : t('Nothing received yet.')}
            {last ? ` · ${t('Last received: {control}', { control: describeTrigger(last) })}` : ''}{' '}
            {t('Controls show as note, CC (controller) or PC (program change) with the MIDI channel.')}
          </small>
        </>
      )}
    </section>
  );
}
