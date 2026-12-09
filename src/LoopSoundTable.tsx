import { formatTime, type Loop } from './music';
import { roleName, soundFor, type LoopSound, type Preset, type Role } from './sound';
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
};

/**
 * Preparation: the presets per loop, the guitar preset's scene, and the project's default for
 * loops without their own.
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
}: Props) {
  const choice = (
    role: Role,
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
        {presets
          .filter((preset) => preset.role === role)
          .map((preset) => (
            <option key={preset.id} value={preset.id}>
              {presetLabel(preset)}
            </option>
          ))}
      </select>
    );
  };
  /** The scenes of the guitar preset that `sound` ends up with. */
  const sceneChoice = (
    sound: LoopSound,
    own: number | undefined,
    onChange: (n: number) => void,
    label: string,
  ) => {
    const preset = presets.find((p) => p.id === sound.guitar && p.role === 'guitar');
    const scenes = usedScenes(preset);
    if (scenes.length < 2) return <span className="muted">–</span>;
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
  const guitar = roleName('guitar'),
    vocals = roleName('vocals');
  return (
    <div className="loop-sound">
      <div className="loop-sound-row head">
        <span>{t('Loop')}</span>
        <span>{t('Range')}</span>
        <span>{t('{role} sound', { role: guitar })}</span>
        <span>{t('Scene')}</span>
        <span>{t('{role} sound', { role: vocals })}</span>
      </div>
      <div className="loop-sound-row default">
        <strong>{t('Project default')}</strong>
        <span className="muted">{t('whole song')}</span>
        <span>
          {choice(
            'guitar',
            projectSound?.guitar,
            undefined,
            (id) => onProject('guitar', id),
            t('Default {role} sound', { role: guitar }),
          )}
        </span>
        <span>
          {sceneChoice(projectSound ?? {}, projectSound?.scene, onProjectScene, t('Default scene'))}
        </span>
        <span>
          {choice(
            'vocals',
            projectSound?.vocals,
            undefined,
            (id) => onProject('vocals', id),
            t('Default {role} sound', { role: vocals }),
          )}
        </span>
      </div>
      {loops.map((loop) => (
        <div key={loop.id} className={`loop-sound-row ${loop.id === selectedLoopId ? 'selected' : ''}`}>
          <span>{loop.name}</span>
          <span className="muted">
            {formatTime(loop.start)}–{formatTime(loop.end)}
          </span>
          <span>
            {choice(
              'guitar',
              loop.sound?.guitar,
              projectSound?.guitar ?? '',
              (id) => onLoop(loop.id, 'guitar', id),
              t('{role} sound of {loop}', { role: guitar, loop: loop.name }),
            )}
          </span>
          <span>
            {sceneChoice(
              soundFor(loop.sound, projectSound),
              loop.sound?.scene,
              (n) => onLoopScene(loop.id, n),
              t('Scene of {loop}', { loop: loop.name }),
            )}
          </span>
          <span>
            {choice(
              'vocals',
              loop.sound?.vocals,
              projectSound?.vocals ?? '',
              (id) => onLoop(loop.id, 'vocals', id),
              t('{role} sound of {loop}', { role: vocals, loop: loop.name }),
            )}
          </span>
        </div>
      ))}
      {loops.length === 0 && (
        <small className="muted">{t('No loops yet. Each loop can have its own sound.')}</small>
      )}
      <small className="muted">{t('Takes of a loop always play with the loop’s sound.')}</small>
    </div>
  );
}
