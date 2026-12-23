import { useState, type ReactNode } from 'react';
import { formatTime, type Loop } from './music';
import { ROLES, roleName, soundFor, type LoopSound, type Preset, type Role } from './sound';
import { presetLabel, sceneName, usedScenes } from './presetBank';
import { ToneButton, TonePicker } from './TonePicker';
import { t } from './i18n';

type Props = {
  loops: Loop[];
  presets: Preset[];
  projectSound: LoopSound | undefined;
  selectedLoopId: string | null;
  onProject: (role: Role, id: string | null) => void;
  onLoop: (loopId: string, role: Role, id: string | null) => void;
  onProjectScene: (n: number) => void;
  onLoopScene: (loopId: string, n: number) => void;
  /** Opens the Sound page, to make presets; none where it does not exist. */
  onOpenSound?: () => void;
};

const ROLE_KEY = 'loopstudio.loopSound.role';

function storedRole(): Role {
  try {
    return localStorage.getItem(ROLE_KEY) === 'vocals' ? 'vocals' : 'guitar';
  } catch {
    return 'guitar';
  }
}

/**
 * Preparation: the presets per loop for one role at a time (guitar with the preset's scene), and
 * the project's default for loops without their own. One row per loop: name and range, then the
 * choice; on a phone the choice goes below.
 */
export function LoopSoundTable({
  loops,
  presets,
  projectSound,
  selectedLoopId,
  onProject,
  onLoop,
  onProjectScene,
  onLoopScene,
  onOpenSound,
}: Props) {
  const [role, setRole] = useState<Role>(storedRole);
  const chooseRole = (next: Role) => {
    setRole(next);
    try {
      localStorage.setItem(ROLE_KEY, next);
    } catch {
      // Not kept; the choice still holds for now.
    }
  };
  const ofRole = presets.filter((preset) => preset.role === role);
  const name = roleName(role);

  const choice = (
    value: string | undefined,
    fallback: string | undefined,
    onChange: (id: string | null) => void,
    label: string,
  ) => {
    const fallbackPreset = presets.find((p) => p.id === fallback);
    const fallbackName = fallbackPreset ? presetLabel(fallbackPreset) : undefined;
    return (
      <select
        aria-label={label}
        value={value ?? ''}
        className={value ? '' : 'inherited'}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">
          {fallback === undefined
            ? t('No effects')
            : t('Default ({name})', { name: fallbackName ?? t('No effects') })}
        </option>
        {ofRole.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {presetLabel(preset)}
          </option>
        ))}
      </select>
    );
  };
  /**
   * Guitar: preset and scene in one choice, by how the scenes sound. `own` is what the loop (or
   * the project) chose itself, `sound` what it ends up with.
   */
  const guitarChoice = (
    own: LoopSound | undefined,
    sound: LoopSound,
    none: string,
    onPreset: (id: string | null) => void,
    onScene: (n: number) => void,
    label: string,
    title: string,
  ) => {
    const preset = presets.find((p) => p.id === sound.guitar && p.role === 'guitar');
    const n = sound.scene ?? 1;
    const name = sceneName(preset?.scenes, n);
    const text = preset
      ? [
          presetLabel(preset),
          usedScenes(preset).length > 1 || name ? name || t('Scene {number}', { number: n }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : t('No effects');
    // A loop may keep the project's preset and choose only another scene of it.
    const chosen = !!(own?.guitar || own?.scene);
    return (
      <ToneButton
        label={label}
        text={chosen || !preset || own === projectSound ? text : t('Default ({name})', { name: text })}
        scene={preset?.scenes?.[n - 1]}
        inherited={!chosen}
      >
        {(close) => (
          <TonePicker
            title={title}
            presets={presets}
            current={chosen && preset ? { preset: preset.id, scene: n } : null}
            onPick={(id, scene) => {
              onPreset(id);
              onScene(scene);
            }}
            none={{ label: none, onPick: () => onPreset(null) }}
            onClose={close}
          />
        )}
      </ToneButton>
    );
  };
  const row = (key: string, title: string, range: string, classes: string, choice: ReactNode) => (
    <li key={key} className={`loop-sound-row ${classes}`}>
      <span className="loop-sound-name">
        <strong>{title}</strong>
        <small>{range}</small>
      </span>
      <span className="loop-sound-choice">{choice}</span>
    </li>
  );

  return (
    <div className="loop-sound">
      <div className="loop-sound-head">
        <div role="tablist" aria-label={t('Sound for')} className="sound-tabs">
          {ROLES.map((r) => (
            <button
              key={r}
              role="tab"
              aria-selected={r === role}
              className={r === role ? 'active' : ''}
              onClick={() => chooseRole(r)}
            >
              {roleName(r)}
            </button>
          ))}
        </div>
      </div>
      {ofRole.length === 0 ? (
        <div className="loop-sound-empty">
          <span className="muted">
            {t('No {role} presets yet – make them on the Sound page.', { role: name })}
          </span>
          {onOpenSound && (
            <button className="button subtle small" onClick={onOpenSound}>
              {t('Open the Sound page')}
            </button>
          )}
        </div>
      ) : (
        <ul className="loop-sound-list">
          {row(
            'default',
            t('Project default'),
            t('whole song'),
            'default',
            role === 'guitar'
              ? guitarChoice(
                  projectSound,
                  projectSound ?? {},
                  t('No effects'),
                  (id) => onProject('guitar', id),
                  onProjectScene,
                  t('Default {role} sound', { role: name }),
                  t('Sound of the whole song'),
                )
              : choice(
                  projectSound?.[role],
                  undefined,
                  (id) => onProject(role, id),
                  t('Default {role} sound', { role: name }),
                ),
          )}
          {loops.map((loop) =>
            row(
              loop.id,
              loop.name,
              `${formatTime(loop.start)}–${formatTime(loop.end)}`,
              loop.id === selectedLoopId ? 'selected' : '',
              role === 'guitar'
                ? guitarChoice(
                    loop.sound,
                    soundFor(loop.sound, projectSound),
                    t('Like the project default'),
                    (id) => onLoop(loop.id, 'guitar', id),
                    (n) => onLoopScene(loop.id, n),
                    t('{role} sound of {loop}', { role: name, loop: loop.name }),
                    t('Sound of “{loop}”', { loop: loop.name }),
                  )
                : choice(
                    loop.sound?.[role],
                    projectSound?.[role] ?? '',
                    (id) => onLoop(loop.id, role, id),
                    t('{role} sound of {loop}', { role: name, loop: loop.name }),
                  ),
            ),
          )}
        </ul>
      )}
      {loops.length === 0 && (
        <small className="muted">{t('No loops yet. Each loop can have its own sound.')}</small>
      )}
      <small className="muted">{t('Takes of a loop always play with the loop’s sound.')}</small>
    </div>
  );
}
