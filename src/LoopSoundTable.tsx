import { useState, type ReactNode } from 'react';
import { formatTime, type Loop } from './music';
import { ROLES, roleName, soundFor, type LoopSound, type Preset, type Role } from './sound';
import { presetLabel, sceneLabel, usedScenes } from './presetBank';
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
  /** The scenes of the guitar preset that `sound` ends up with; nothing with fewer than two. */
  const sceneChoice = (
    sound: LoopSound,
    own: number | undefined,
    onChange: (n: number) => void,
    label: string,
  ) => {
    const preset = presets.find((p) => p.id === sound.guitar && p.role === 'guitar');
    const scenes = usedScenes(preset);
    if (scenes.length < 2) return null;
    return (
      <select
        aria-label={label}
        value={sound.scene ?? 1}
        className={own ? '' : 'inherited'}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {scenes.map((n) => (
          <option key={n} value={n}>
            {sceneLabel(preset?.scenes, n, t('Scene'))}
          </option>
        ))}
      </select>
    );
  };
  const row = (
    key: string,
    title: string,
    range: string,
    classes: string,
    preset: ReactNode,
    scene: ReactNode,
  ) => (
    <li key={key} className={`loop-sound-row ${classes}`}>
      <span className="loop-sound-name">
        <strong>{title}</strong>
        <small>{range}</small>
      </span>
      <span className="loop-sound-choice">
        {preset}
        {scene}
      </span>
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
            choice(
              projectSound?.[role],
              undefined,
              (id) => onProject(role, id),
              t('Default {role} sound', { role: name }),
            ),
            role === 'guitar' &&
              sceneChoice(projectSound ?? {}, projectSound?.scene, onProjectScene, t('Default scene')),
          )}
          {loops.map((loop) =>
            row(
              loop.id,
              loop.name,
              `${formatTime(loop.start)}–${formatTime(loop.end)}`,
              loop.id === selectedLoopId ? 'selected' : '',
              choice(
                loop.sound?.[role],
                projectSound?.[role] ?? '',
                (id) => onLoop(loop.id, role, id),
                t('{role} sound of {loop}', { role: name, loop: loop.name }),
              ),
              role === 'guitar' &&
                sceneChoice(
                  soundFor(loop.sound, projectSound),
                  loop.sound?.scene,
                  (n) => onLoopScene(loop.id, n),
                  t('Scene of {loop}', { loop: loop.name }),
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
