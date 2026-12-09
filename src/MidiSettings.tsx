import {
  describeTrigger,
  MIDI_ACTIONS,
  programConflicts,
  unbind,
  type MidiSoundPrefs,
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
      {prefs.enabled && <SoundByMidi prefs={prefs} onPrefs={onPrefs} />}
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

/** Guitar presets by program change and scenes by a controller. */
function SoundByMidi({ prefs, onPrefs }: { prefs: MidiPrefs; onPrefs: (prefs: MidiPrefs) => void }) {
  const sound = prefs.sound;
  const set = (patch: Partial<MidiSoundPrefs>) => onPrefs({ ...prefs, sound: { ...sound, ...patch } });
  const conflicts = sound.presets ? programConflicts(prefs) : [];
  const label = (id: MidiAction) => t(MIDI_ACTIONS.find((a) => a.id === id)?.label ?? id);
  return (
    <div className="midi-sound">
      <label className="checkbox">
        <input type="checkbox" checked={sound.presets} onChange={(e) => set({ presets: e.target.checked })} />
        {t('Call up guitar presets 1–99 by program change')}
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={sound.scenes} onChange={(e) => set({ scenes: e.target.checked })} />
        {t('Call up scenes by a controller (value 0 = scene 1 … 7 = scene 8)')}
      </label>
      {(sound.presets || sound.scenes) && (
        <div className="midi-sound-fields">
          <label>
            <small>{t('MIDI channel')}</small>
            <select value={sound.channel} onChange={(e) => set({ channel: Number(e.target.value) })}>
              <option value={0}>{t('Any channel')}</option>
              {Array.from({ length: 16 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {t('Channel {number}', { number: i + 1 })}
                </option>
              ))}
            </select>
          </label>
          {sound.presets && (
            <label>
              <small>{t('Numbering of the device')}</small>
              <select
                value={sound.firstIsOne ? 'one' : 'raw'}
                onChange={(e) => set({ firstIsOne: e.target.value === 'one' })}
              >
                <option value="one">{t('Program 1 = preset 1 (as devices show it)')}</option>
                <option value="raw">{t('Program value = preset number (raw)')}</option>
              </select>
            </label>
          )}
          {sound.scenes && (
            <label>
              <small>{t('Controller (CC) for scenes')}</small>
              <input
                type="number"
                min={0}
                max={127}
                value={sound.sceneCc}
                onChange={(e) =>
                  set({ sceneCc: Math.max(0, Math.min(127, Math.round(Number(e.target.value)) || 0)) })
                }
              />
            </label>
          )}
        </div>
      )}
      {(sound.presets || sound.scenes) && (
        <div className="midi-sound-hold" role="radiogroup" aria-label={t('When the next loop comes')}>
          <small>{t('When the next loop comes')}</small>
          <label className="checkbox">
            <input
              type="radio"
              checked={!sound.keepAcrossLoops}
              onChange={() => set({ keepAcrossLoops: false })}
            />
            {t('The loop’s sound again (a preset called up holds until the loop or song changes)')}
          </label>
          <label className="checkbox">
            <input
              type="radio"
              checked={sound.keepAcrossLoops}
              onChange={() => set({ keepAcrossLoops: true })}
            />
            {t('Keep the preset called up until the song changes')}
          </label>
        </div>
      )}
      {conflicts.map(({ place, action }) => (
        <p key={action} className="midi-sound-note">
          {t('Program {number} is assigned to “{action}”: preset {number} cannot be called up by MIDI.', {
            number: place,
            action: label(action),
          })}
        </p>
      ))}
    </div>
  );
}
