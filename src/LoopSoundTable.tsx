import { formatTime, type Loop } from './music';
import { ROLES, roleName, type LoopSound, type Preset, type Role } from './sound';
import { t } from './i18n';

type Props = {
  loops: Loop[];
  presets: Preset[];
  projectSound: LoopSound | undefined;
  selectedLoopId: string | null;
  onProject: (role: Role, id: string | null) => void;
  onLoop: (loopId: string, role: Role, id: string | null) => void;
};

/** Preparation: the presets per loop and the project's default for loops without their own. */
export function LoopSoundTable({ loops, presets, projectSound, selectedLoopId, onProject, onLoop }: Props) {
  const choice = (
    role: Role,
    value: string | undefined,
    fallback: string | undefined,
    onChange: (id: string | null) => void,
    label: string,
  ) => {
    const fallbackName = presets.find((p) => p.id === fallback)?.name;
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
        {presets
          .filter((preset) => preset.role === role)
          .map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.name}
            </option>
          ))}
      </select>
    );
  };
  return (
    <div className="loop-sound">
      <div className="loop-sound-row head">
        <span>{t('Loop')}</span>
        <span>{t('Range')}</span>
        {ROLES.map((role) => (
          <span key={role}>{t('{role} sound', { role: roleName(role) })}</span>
        ))}
      </div>
      <div className="loop-sound-row default">
        <strong>{t('Project default')}</strong>
        <span className="muted">{t('whole song')}</span>
        {ROLES.map((role) => (
          <span key={role}>
            {choice(
              role,
              projectSound?.[role],
              undefined,
              (id) => onProject(role, id),
              t('Default {role} sound', { role: roleName(role) }),
            )}
          </span>
        ))}
      </div>
      {loops.map((loop) => (
        <div key={loop.id} className={`loop-sound-row ${loop.id === selectedLoopId ? 'selected' : ''}`}>
          <span>{loop.name}</span>
          <span className="muted">
            {formatTime(loop.start)}–{formatTime(loop.end)}
          </span>
          {ROLES.map((role) => (
            <span key={role}>
              {choice(
                role,
                loop.sound?.[role],
                projectSound?.[role] ?? '',
                (id) => onLoop(loop.id, role, id),
                t('{role} sound of {loop}', { role: roleName(role), loop: loop.name }),
              )}
            </span>
          ))}
        </div>
      ))}
      {loops.length === 0 && (
        <small className="muted">{t('No loops yet. Each loop can have its own sound.')}</small>
      )}
      <small className="muted">{t('Takes of a loop always play with the loop’s sound.')}</small>
    </div>
  );
}
