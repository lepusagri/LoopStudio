import { Headphones } from 'lucide-react';
import { ROLES, chainSummary, roleName, type LoopSound, type Role, type SoundState } from './sound';
import { t } from './i18n';

type Props = {
  sound: SoundState;
  /** The selected loop's own choice (none: the project's default is shown and changed). */
  loopSound: LoopSound | undefined;
  /** Name of the selected loop; none when no loop is selected. */
  loopName: string | null;
  onChoose: (role: Role, id: string | null) => void;
  onEdit: () => void;
};

/**
 * The practice room's sound: per role the preset of this loop and a bypass. Building and
 * changing chains happens on the Sound page, not here.
 */
export function SoundPanel({ sound, loopSound, loopName, onChoose, onEdit }: Props) {
  return (
    <section className="sound-panel" aria-label={t('Sound')}>
      <div className="sound-panel-head">
        <strong>{t('Sound')}</strong>
        <small>{loopName ? t('Loop “{name}”', { name: loopName }) : t('Project default')}</small>
      </div>
      {ROLES.map((role) => {
        const input = sound.inputs[role];
        const presets = sound.presets.filter((preset) => preset.role === role);
        const id = sound.chosen[role] ?? '';
        const own = !!loopSound?.[role];
        const chain = sound.presets.find((preset) => preset.id === id)?.chain;
        const off = !!sound.bypass[role];
        const live = !!sound.monitor[role] && input !== null;
        return (
          <div key={role} className={`sound-role ${off ? 'off' : ''}`}>
            <div className="sound-role-head">
              <span className="sound-role-name">{roleName(role)}</span>
              <small>{input === null ? t('No input') : t('Input {number}', { number: input + 1 })}</small>
              <button
                className={`button subtle small sound-monitor ${live ? 'selected' : ''}`}
                aria-pressed={live}
                disabled={input === null}
                title={t('Hear this input live through its chain')}
                onClick={() => sound.toggleMonitor(role)}
              >
                <Headphones size={13} /> {live ? t('On') : t('Off')}
              </button>
              <button
                className={`button subtle small ${off ? 'selected' : ''}`}
                aria-pressed={off}
                title={t('Hear this role without effects')}
                onClick={() => sound.toggleBypass(role)}
              >
                {t('Bypass')}
              </button>
            </div>
            <label className="sound-select">
              <small>{loopName ? t('Preset for this loop') : t('Preset')}</small>
              <select
                value={id}
                disabled={input === null}
                onChange={(event) => onChoose(role, event.target.value || null)}
              >
                <option value="">{t('No effects')}</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
            </label>
            {loopName && !own && id && <small className="sound-note">{t('From the project default')}</small>}
            {chain && <small className="sound-chain">{chainSummary(chain, sound.infos)}</small>}
          </div>
        );
      })}
      {sound.monitoring && (
        <small className="sound-note">
          {t('Switch off direct monitoring on the interface, or you hear yourself twice.')}
        </small>
      )}
      <div className="sound-panel-foot">
        <small>{t('Takes play through the chain of their input.')}</small>
        <button className="link-button" onClick={onEdit}>
          {t('Edit sound…')}
        </button>
      </div>
    </section>
  );
}
