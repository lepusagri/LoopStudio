import { useMemo } from 'react';
import { Pencil, RotateCcw, Star } from 'lucide-react';
import { SCENE_COUNT, sceneName, sceneUsed, type Scene, type SceneInfo } from './presetBank';
import type { ChainSpec, LibraryItem, Preset } from './sound';
import { entryTones, sceneEntries, tagsInUse, toneName } from './tones';
import { Popover } from './Popover';
import { Sheet } from './Sheet';
import { ToneEditor } from './TonePicker';
import { t } from './i18n';

const NUMBERS = Array.from({ length: SCENE_COUNT }, (_, i) => i + 1);

/** Scenes 1 to 8 of the guitar preset with name and sound: which one is shown and heard. */
export function SceneBar({
  base,
  chain,
  scenes,
  scene,
  onScene,
  editing,
  onEditing,
  onRename,
  onCopy,
  onClear,
  onInfo,
  presets,
  library,
  small,
}: {
  /** The chain as the preset keeps it, and as the chosen scene makes it. */
  base: ChainSpec;
  chain: ChainSpec;
  scenes: Scene[] | undefined;
  scene: number;
  onScene: (n: number) => void;
  editing: boolean;
  onEditing: (on: boolean) => void;
  onRename: (name: string) => void;
  /** The chosen scene changes the same as scene `from`. */
  onCopy: (from: number) => void;
  onClear: () => void;
  onInfo: (info: SceneInfo) => void;
  /** For the tags already in use. */
  presets: Preset[];
  library: LibraryItem[];
  /** Phones and upright tablets: small buttons below a line that says the chosen scene in full. */
  small: boolean;
}) {
  /** How each scene in use sounds, in short. */
  const tones = useMemo(() => {
    const shown: Preset = { id: '', name: '', role: 'guitar', chain: base, scenes };
    return new Map(
      sceneEntries([shown], library).map((entry) => [entry.n, entryTones(entry).map(toneName).join(', ')]),
    );
  }, [base, scenes, library]);
  const title = (n: number) => sceneName(scenes, n) || t('Scene {number}', { number: n });
  const form = (
    <SceneForm
      key={scene}
      scenes={scenes}
      scene={scene}
      chain={chain}
      known={tagsInUse(sceneEntries(presets))}
      onRename={onRename}
      onCopy={onCopy}
      onClear={onClear}
      onInfo={onInfo}
      onClose={() => onEditing(false)}
      focusName={!small}
    />
  );
  const edit = (
    <button
      className="fx-scene-edit"
      aria-label={t('Edit scene {number}', { number: scene })}
      title={t('Edit scene {number}', { number: scene })}
      aria-haspopup="dialog"
      aria-expanded={editing}
      onClick={() => onEditing(!editing)}
    >
      <Pencil size={16} />
    </button>
  );
  return (
    <div className="fx-scenes">
      {small && (
        <div className="fx-scene-head">
          <strong>
            {t('Scene {number}', { number: scene })}
            {sceneName(scenes, scene) && ` · ${sceneName(scenes, scene)}`}
          </strong>
          {scenes?.[scene - 1]?.fav && <Star size={14} className="fx-scene-fav" aria-label={t('Favorite')} />}
          <small>{tones.get(scene)}</small>
          {edit}
        </div>
      )}
      <div className="fx-scene-cards" role="group" aria-label={t('Scenes')}>
        {NUMBERS.map((n) => {
          const used = sceneUsed(scenes, n);
          const on = n === scene;
          return (
            <div
              key={n}
              className={['fx-scene-card', on ? 'active' : '', used ? '' : 'free'].filter(Boolean).join(' ')}
            >
              <button
                className="fx-scene"
                aria-pressed={on}
                aria-label={`${t('Scene {number}', { number: n })}${
                  sceneName(scenes, n) ? ` · ${sceneName(scenes, n)}` : used ? '' : ` (${t('free')})`
                }`}
                title={
                  n === 1
                    ? t('The base setting: the other scenes start from it.')
                    : t('Switches blocks and changes values of the same chain, at once and without loading.')
                }
                onClick={() => onScene(n)}
              >
                <b>{n}</b>
                <span>{used ? title(n) : on ? t('New') : t('free')}</span>
                {used && (
                  <small>
                    {scenes?.[n - 1]?.fav && (
                      <Star size={12} className="fx-scene-fav" aria-label={t('Favorite')} />
                    )}
                    {tones.get(n) || t('No tone chosen')}
                  </small>
                )}
              </button>
              {on && !small && (
                <>
                  {edit}
                  {editing && (
                    <Popover
                      label={t('Edit scene {number}', { number: n })}
                      className={n > SCENE_COUNT / 2 ? 'scene-form right' : 'scene-form'}
                      onClose={() => onEditing(false)}
                    >
                      {form}
                    </Popover>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      {small && editing && (
        <Sheet title={title(scene)} onClose={() => onEditing(false)}>
          <div className="fx-sheet-body scene-form">{form}</div>
        </Sheet>
      )}
    </div>
  );
}

/** Name, sound and favourite of the chosen scene, and what else can be done with it. */
function SceneForm({
  scenes,
  scene,
  chain,
  known,
  onRename,
  onCopy,
  onClear,
  onInfo,
  onClose,
  focusName,
}: {
  scenes: Scene[] | undefined;
  scene: number;
  chain: ChainSpec;
  known: string[];
  onRename: (name: string) => void;
  onCopy: (from: number) => void;
  onClear: () => void;
  onInfo: (info: SceneInfo) => void;
  onClose: () => void;
  focusName: boolean;
}) {
  const own = scenes?.[scene - 1];
  const others = NUMBERS.filter((n) => n !== scene && n > 1 && sceneUsed(scenes, n));
  return (
    <>
      <div className="scene-form-name">
        <input
          type="text"
          // On a phone the keyboard would cover the rest of the sheet.
          autoFocus={focusName}
          aria-label={t('Name of scene {number}', { number: scene })}
          value={sceneName(scenes, scene)}
          maxLength={40}
          placeholder={scene === 1 ? t('e.g. Clean') : t('e.g. Lead')}
          onChange={(event) => onRename(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && onClose()}
        />
        <button
          className={own?.fav ? 'icon-button scene-star on' : 'icon-button scene-star'}
          aria-label={t('Favorite')}
          title={t('Favorite')}
          aria-pressed={!!own?.fav}
          onClick={() => onInfo({ fav: !own?.fav })}
        >
          <Star size={16} />
        </button>
      </div>
      <small>
        {scene > 1
          ? t('Changes to the pedals apply only in this scene.')
          : t('The base setting: the other scenes start from it.')}
      </small>
      <ToneEditor scene={own ?? {}} chain={chain} known={known} onInfo={onInfo} />
      {scene > 1 && (others.length > 0 || sceneUsed(scenes, scene)) && (
        <div className="scene-form-more">
          {others.length > 0 && (
            <select
              value=""
              aria-label={t('Same as scene …')}
              onChange={(event) => {
                onCopy(Number(event.target.value));
                onClose();
              }}
            >
              <option value="" disabled>
                {t('Same as scene …')}
              </option>
              {others.map((n) => (
                <option key={n} value={n}>
                  {`${n}${sceneName(scenes, n) ? ` · ${sceneName(scenes, n)}` : ''}`}
                </option>
              ))}
            </select>
          )}
          {sceneUsed(scenes, scene) && (
            <button
              className="button subtle"
              onClick={() => {
                onClear();
                onClose();
              }}
            >
              <RotateCcw size={14} /> {t('Reset to scene 1')}
            </button>
          )}
        </div>
      )}
      <button className="button light" onClick={onClose}>
        {t('Done')}
      </button>
    </>
  );
}
