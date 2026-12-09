import { ROLES, chainSummary, roleName, type LoopSound, type Role, type SoundState } from './sound';
import { t } from './i18n';
import { presetLabel, sceneLabel, usedScenes } from './presetBank';

type Props = {
  sound: SoundState;
  /** The selected loop's own choice (none: the project's default is shown and changed). */
  loopSound: LoopSound | undefined;
  /** Name of the selected loop; none when no loop is selected. */
  loopName: string | null;
  onChoose: (role: Role, id: string | null) => void;
  /** The guitar preset's scene for the selected loop (or the project). */
  onScene: (n: number) => void;
  onEdit: () => void;
  /** Opens the recording settings, where inputs are chosen; for a role without an input. */
  onSetUpInput: () => void;
};

function Switch({
  label,
  on,
  disabled,
  title,
  onToggle,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  title: string;
  onToggle: () => void;
}) {
  return (
    <button
      className={`sound-switch-button ${on ? 'on' : ''}`}
      role="switch"
      aria-checked={on}
      disabled={disabled}
      title={title}
      onClick={onToggle}
    >
      <span>{label}</span>
      <span className="sound-switch-track" aria-hidden="true" />
    </button>
  );
}

/**
 * The practice room's sound: per role the preset of this loop and a bypass. Building and
 * changing chains happens on the Sound page, not here.
 */
export function SoundPanel({ sound, loopSound, loopName, onChoose, onScene, onEdit, onSetUpInput }: Props) {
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
        const preset = sound.presets.find((p) => p.id === id);
        const chain = preset?.chain;
        const scenes = role === 'guitar' ? usedScenes(preset) : [];
        const picked = role === 'guitar' && sound.picked;
        const off = !!sound.bypass[role];
        const live = !!sound.monitor[role] && input !== null;
        if (input === null)
          return (
            <div key={role} className="sound-role empty">
              <span className="sound-role-name">{roleName(role)}</span>
              <small>· {t('No input')}</small>
              <button className="link-button" onClick={onSetUpInput}>
                {t('Set up')}
              </button>
            </div>
          );
        return (
          <div key={role} className={`sound-role ${off ? 'off' : ''}`}>
            <div className="sound-role-head">
              <span className="sound-role-name">{roleName(role)}</span>
              <small>{t('Input {number}', { number: input + 1 })}</small>
            </div>
            <div className="sound-switches">
              <Switch
                label={t('Monitor')}
                on={live}
                title={t('Hear this input live through its chain')}
                onToggle={() => sound.toggleMonitor(role)}
              />
              <Switch
                label={t('Effects')}
                on={!off}
                title={t('Switch off to hear this role without effects')}
                onToggle={() => sound.toggleBypass(role)}
              />
            </div>
            <label className="sound-select">
              <small>{loopName ? t('Preset for this loop') : t('Preset')}</small>
              <select value={id} onChange={(event) => onChoose(role, event.target.value || null)}>
                <option value="">{t('No effects')}</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {presetLabel(preset)}
                  </option>
                ))}
              </select>
            </label>
            {scenes.length > 1 && (
              <label className="sound-select">
                <small>{t('Scene')}</small>
                <select
                  value={sound.chosen.scene ?? 1}
                  onChange={(event) => onScene(Number(event.target.value))}
                >
                  {scenes.map((n) => (
                    <option key={n} value={n}>
                      {sceneLabel(preset?.scenes, n, t('Scene'))}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {picked && (
              <small className="sound-note sound-picked">
                {t('Called up by MIDI.')}{' '}
                <button className="link-button" onClick={sound.clearPick}>
                  {t('Back to the loop’s sound')}
                </button>
              </small>
            )}
            {!picked && loopName && !own && id && (
              <small className="sound-note">{t('From the project default')}</small>
            )}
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
