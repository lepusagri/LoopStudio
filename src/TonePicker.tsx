import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isTauri } from '@tauri-apps/api/core';
import { Check, Star, X } from 'lucide-react';
import { t } from './i18n';
import { presetLabel, sceneName, type Scene, type SceneInfo } from './presetBank';
import { measureTones, savePreset, useFx, type ChainSpec, type LibraryItem, type Preset } from './sound';
import { chainTone } from './libraryChain';
import {
  effectName,
  EFFECTS,
  effectsIn,
  filtering,
  matches,
  noFilter,
  sameTag,
  sceneEntries,
  suggestTones,
  TAG_LENGTH,
  tagsInUse,
  takeSuggestions,
  toggled,
  toneFromName,
  toneName,
  TONES,
  type Effect,
  type Suggestion,
  type Tone,
  type ToneFilter,
} from './tones';

/** "Scene 3 · Lead", or only the name where the number is shown beside it. */
const sceneText = (scenes: Scene[] | undefined, n: number) =>
  sceneName(scenes, n) || t('Scene {number}', { number: n });

/** A scene's tones, effects and tags as small labels. */
export function ToneBadges({
  scene,
  amp,
  effects = [],
}: {
  scene: Scene | undefined;
  /** The amp model's tone, shown while the scene has none of its own. */
  amp?: Tone | null;
  effects?: Effect[];
}) {
  const { tones = [], tags = [] } = scene ?? {};
  return (
    <>
      {tones.map((tone) => (
        <span key={tone} className="tone-badge">
          {toneName(tone)}
        </span>
      ))}
      {!tones.length && amp && (
        <span className="tone-badge auto" title={t('From the amp model')}>
          {toneName(amp)}
        </span>
      )}
      {effects.map((effect) => (
        <span key={`+${effect}`} className="tone-badge effect">
          {effectName(effect)}
        </span>
      ))}
      {tags.map((tag) => (
        <span key={`#${tag}`} className="tone-badge own">
          {tag}
        </span>
      ))}
    </>
  );
}

/** A sheet from below on phones, a window on larger screens. */
function ToneSheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      // Not further to the app's own shortcuts (space, loops, leaving a view).
      event.stopPropagation();
      if (event.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      before?.focus?.();
    };
  }, []);
  // In the body: a container query around the caller would hold a fixed box inside it.
  return createPortal(
    <div className="tone-backdrop" onClick={onClose}>
      <section
        className="tone-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2>{title}</h2>
          <button
            autoFocus
            className="icon-button"
            aria-label={t('Close')}
            title={t('Close')}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}

function Chip({ on, count, onClick, children }: ChipProps) {
  return (
    <button className={on ? 'tone-chip on' : 'tone-chip'} aria-pressed={on} onClick={onClick}>
      {children}
      {count !== undefined && <span>{count}</span>}
    </button>
  );
}
type ChipProps = { on: boolean; count?: number; onClick: () => void; children: ReactNode };

/** The filter stays as it was while the app runs: choosing for one loop after another. */
let lastFilter: ToneFilter = noFilter;

type PickerProps = {
  title: string;
  presets: Preset[];
  /** What is chosen now; none: nothing of its own. */
  current: { preset: string; scene: number } | null;
  onPick: (preset: string, scene: number) => void;
  /** Offers "nothing of its own" under this name. */
  none?: { label: string; onPick: () => void };
  /** Whether tones may be suggested and saved here (not over unsaved changes). */
  suggest?: boolean;
  onClose: () => void;
};

/** Chooses a guitar preset and its scene in one step, by how the scenes sound. */
export function TonePicker({ title, presets, current, onPick, none, suggest = true, onClose }: PickerProps) {
  const [filter, setWholeFilter] = useState(lastFilter);
  useEffect(() => {
    lastFilter = filter;
  }, [filter]);
  const [suggesting, setSuggesting] = useState(false);
  const setFilter = (change: Partial<ToneFilter>) => setWholeFilter({ ...filter, ...change });
  const { library } = useFx();
  const entries = sceneEntries(presets, library);
  const tags = tagsInUse(entries);
  // Tags that no scene has any more do not filter.
  const active = { ...filter, tags: filter.tags.filter((tag) => tags.includes(tag)) };
  const shown = entries.filter((entry) => matches(entry, active));
  const count = (only: Partial<ToneFilter>) =>
    entries.filter((entry) => matches(entry, { ...noFilter, ...only })).length;
  const untold = count({ untold: true });
  /** Scenes without a tone of their own, whatever their amp model says. */
  const open = entries.filter((entry) => !entry.scene.tones?.length).length;
  const chip = (key: string, label: string, on: boolean, found: number, change: Partial<ToneFilter>) =>
    (found > 0 || on) && (
      <Chip key={key} on={on} count={found} onClick={() => setFilter(change)}>
        {label}
      </Chip>
    );
  const pick = (action: () => void) => {
    action();
    onClose();
  };
  if (suggesting) return <SuggestSheet presets={presets} onClose={() => setSuggesting(false)} />;
  return (
    <ToneSheet title={title} onClose={onClose}>
      <div className="tone-chips" role="group" aria-label={t('Filter by sound')}>
        {TONES.map((tone) =>
          chip(tone, toneName(tone), active.tones.includes(tone), count({ tones: [tone] }), {
            tones: toggled(filter.tones, tone),
          }),
        )}
        {untold < entries.length &&
          chip('untold', t('Without a tone'), active.untold, untold, { untold: !filter.untold })}
        {EFFECTS.map((effect) =>
          chip(
            `+${effect}`,
            effectName(effect),
            active.effects.includes(effect),
            count({ effects: [effect] }),
            {
              effects: toggled(filter.effects, effect),
            },
          ),
        )}
        {chip('fav', t('Favorites'), active.fav, count({ fav: true }), { fav: !filter.fav })}
        {tags.map((tag) =>
          chip(`#${tag}`, tag, active.tags.includes(tag), count({ tags: [tag] }), {
            tags: toggled(active.tags, tag),
          }),
        )}
      </div>
      <div className="tone-found">
        <span role="status">
          {t('{shown} of {all} scenes', { shown: shown.length, all: entries.length })}
        </span>
        {filtering(active) && (
          <button className="button subtle small" onClick={() => setFilter(noFilter)}>
            {t('Clear filter')}
          </button>
        )}
      </div>
      <div className="tone-list">
        {none && (
          <button className={current ? 'tone-row' : 'tone-row on'} onClick={() => pick(none.onPick)}>
            <em>–</em>
            <span>{none.label}</span>
          </button>
        )}
        {shown.map(({ preset, n, scene, amp, effects }, i) => {
          const on = current?.preset === preset.id && current.scene === n;
          return (
            <div key={`${preset.id}/${n}`}>
              {shown[i - 1]?.preset !== preset && <h3>{presetLabel(preset)}</h3>}
              <button
                className={on ? 'tone-row on' : 'tone-row'}
                aria-current={on}
                onClick={() => pick(() => onPick(preset.id, n))}
              >
                <em>{n}</em>
                <span>
                  {sceneText(preset.scenes, n)}
                  <ToneBadges scene={scene} amp={amp} effects={effects} />
                </span>
                {scene.fav && <Star size={15} className="tone-star" aria-label={t('Favorite')} />}
              </button>
            </div>
          );
        })}
        {!shown.length && <p>{t('No scene fits all the chosen filters.')}</p>}
        {suggest && open > 0 && isTauri() && (
          <button className="button subtle tone-suggest" onClick={() => setSuggesting(true)}>
            {t('Suggest tones for scenes without one ({n})', { n: open })}
          </button>
        )}
      </div>
    </ToneSheet>
  );
}

/** Tones for all scenes that have none, from their names and measured, to be taken over or not. */
function SuggestSheet({ presets, onClose }: { presets: Preset[]; onClose: () => void }) {
  const [found, setFound] = useState<Suggestion[] | null>(null);
  const [off, setOff] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // As the presets are when the sheet opens: saving them must not measure again.
  const [open] = useState(presets);
  const untold = sceneEntries(open).filter((entry) => !entry.scene.tones?.length).length;
  useEffect(() => {
    let alive = true;
    suggestTones(open, measureTones).then(
      (list) => alive && setFound(list),
      (e) => alive && setError(String(e)),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  const taken = (found ?? []).filter((one) => !off.includes(one));
  const take = async () => {
    setBusy(true);
    setError('');
    try {
      for (const preset of takeSuggestions(taken)) await savePreset(preset);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  return (
    <ToneSheet title={t('Suggested tones')} onClose={onClose}>
      <p className="tone-note">
        {t(
          'From the scene’s name, else measured by how much it distorts. Tap a scene to leave it out; every tone can be changed later.',
        )}
      </p>
      <div className="tone-list">
        {!found && !error && <p role="status">{t('Measuring …')}</p>}
        {found?.map((one, i) => {
          const on = !off.includes(one);
          return (
            <div key={`${one.preset.id}/${one.n}`}>
              {found[i - 1]?.preset !== one.preset && <h3>{presetLabel(one.preset)}</h3>}
              <button
                className={on ? 'tone-row' : 'tone-row off'}
                aria-pressed={on}
                onClick={() => setOff(toggled(off, one))}
              >
                <em>{one.n}</em>
                <span>
                  {sceneText(one.preset.scenes, one.n)}
                  <span className="tone-badge">{toneName(one.tone)}</span>
                  <small>{one.measured ? t('measured') : t('from the name')}</small>
                </span>
                {on && <Check size={16} className="tone-star" />}
              </button>
            </div>
          );
        })}
        {found && found.length < untold && (
          <p>
            {t('{n} scenes cannot be judged: no amp model that is on, a plugin or a missing file.', {
              n: untold - found.length,
            })}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        <button className="button light" disabled={busy || !taken.length} onClick={() => void take()}>
          {t('Take over {n}', { n: taken.length })}
        </button>
      </footer>
    </ToneSheet>
  );
}

/** Shows what a guitar sound is and opens the chooser. */
export function ToneButton({
  label,
  text,
  scene,
  inherited,
  disabled,
  children,
}: {
  label: string;
  text: string;
  scene?: Scene;
  inherited?: boolean;
  disabled?: boolean;
  /** The chooser, given how to close it. */
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={inherited ? 'tone-button inherited' : 'tone-button'}
        aria-label={`${label}: ${text}`}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <span>
          <strong>{text}</strong>
          <ToneBadges scene={scene} />
        </span>
      </button>
      {open && children(() => setOpen(false))}
    </>
  );
}

/** Below the scene's name on the Sound page: how it sounds, and changing that. */
export function SceneTones({
  scenes,
  n,
  chain,
  presets,
  library,
  onInfo,
}: {
  scenes: Scene[] | undefined;
  n: number;
  /** The chain as the scene makes it, to measure. */
  chain: ChainSpec;
  /** For the tags already in use. */
  presets: Preset[];
  library: LibraryItem[];
  onInfo: (info: SceneInfo) => void;
}) {
  const [open, setOpen] = useState(false);
  const scene = scenes?.[n - 1];
  const tones = scene?.tones ?? [];
  const amp = chainTone(chain.links, library);
  const effects = effectsIn(chain);
  const named = tones.length ? undefined : toneFromName(scene?.name);
  return (
    <div className="scene-tones">
      <button className="tone-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span>
          {!tones.length && !amp && t('No tone chosen')}
          <ToneBadges scene={scene} amp={amp} effects={effects} />
        </span>
      </button>
      {named && (
        <button className="button subtle small" onClick={() => onInfo({ tones: [named] })}>
          {t('Use “{tone}” from the name', { tone: toneName(named) })}
        </button>
      )}
      {open && (
        <TellSheet
          title={sceneText(scenes, n)}
          scene={scene ?? {}}
          chain={chain}
          known={tagsInUse(sceneEntries(presets))}
          onInfo={onInfo}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function TellSheet({
  title,
  scene,
  chain,
  known,
  onInfo,
  onClose,
}: {
  title: string;
  scene: Scene;
  chain: ChainSpec;
  known: string[];
  onInfo: (info: SceneInfo) => void;
  onClose: () => void;
}) {
  const [tag, setTag] = useState('');
  const [made, setMade] = useState<string[]>([]);
  const [heard, setHeard] = useState<Tone | null | 'busy' | undefined>();
  const [error, setError] = useState('');
  const { tones = [], tags = [] } = scene;
  const all = [...known, ...tags, ...made].filter(
    (one, i, list) => list.findIndex((other) => sameTag(other, one)) === i,
  );
  const add = () => {
    const next = tag.trim();
    setTag('');
    if (!next) return;
    // A tag written differently before keeps its spelling.
    const spelled = all.find((one) => sameTag(one, next)) ?? next;
    setMade((old) => [...old, spelled]);
    if (!tags.includes(spelled)) onInfo({ tags: [...tags, spelled] });
  };
  const measure = async () => {
    setHeard('busy');
    setError('');
    try {
      setHeard((await measureTones([chain]))[0] ?? null);
    } catch (e) {
      setHeard(undefined);
      setError(String(e));
    }
  };
  return (
    <ToneSheet title={title} onClose={onClose}>
      <div className="tone-list">
        <h3>{t('Tone, more than one if you like')}</h3>
        <div className="tone-chips">
          {TONES.map((tone) => (
            <Chip
              key={tone}
              on={tones.includes(tone)}
              onClick={() => onInfo({ tones: TONES.filter((x) => toggled(tones, tone).includes(x)) })}
            >
              {toneName(tone)}
            </Chip>
          ))}
        </div>
        {isTauri() && (
          <div className="tone-measure">
            <button className="button subtle" disabled={heard === 'busy'} onClick={() => void measure()}>
              {heard === 'busy' ? t('Measuring …') : t('Measure')}
            </button>
            <span role="status">
              {heard === null
                ? t('Cannot be judged: no amp model that is on, a plugin or a missing file.')
                : heard && heard !== 'busy'
                  ? t('Sounds like {tone}', { tone: toneName(heard) })
                  : heard === undefined && t('By how much it distorts')}
            </span>
            {heard && heard !== 'busy' && !tones.includes(heard) && (
              <button
                className="button light"
                onClick={() => onInfo({ tones: TONES.filter((x) => x === heard || tones.includes(x)) })}
              >
                {t('Use')}
              </button>
            )}
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <h3>{t('Own tags')}</h3>
        <div className="tone-chips">
          {all.map((one) => (
            <Chip key={one} on={tags.includes(one)} onClick={() => onInfo({ tags: toggled(tags, one) })}>
              {one}
            </Chip>
          ))}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <input
            type="text"
            value={tag}
            maxLength={TAG_LENGTH}
            aria-label={t('New tag')}
            placeholder={t('e.g. a song’s name')}
            onChange={(event) => setTag(event.target.value)}
          />
          <button className="button subtle">{t('Add')}</button>
        </form>
      </div>
      <footer>
        <button className="button light" onClick={onClose}>
          {t('Done')}
        </button>
      </footer>
    </ToneSheet>
  );
}
