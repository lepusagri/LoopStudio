import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CopyPlus,
  ExternalLink,
  GripVertical,
  Hand,
  List,
  ListFilter,
  ListOrdered,
  MoreHorizontal,
  Plus,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  AMP_MODELS,
  ROLES,
  ampModelOf,
  ampModels,
  ampSlot,
  deletePreset,
  linkName,
  loadPlugins,
  newPluginLink,
  openPluginWindow,
  pluginFolders,
  pluginFormat,
  pluginInstalled,
  pluginState,
  scanPlugins,
  setPluginFolders,
  capoHint,
  isAmpSlot,
  isLibraryFile,
  nativeText,
  newLink,
  pitchSummary,
  previewChain,
  roleName,
  savePreset,
  shiftLabel,
  useFx,
  type BuiltinInfo,
  type ChainSpec,
  type LibraryCategory,
  type LibraryItem,
  type LibraryKind,
  type LinkSpec,
  type LoopSound,
  type ParamInfo,
  type PluginList,
  type PluginRef,
  type Preset,
  type Role,
} from './sound';
import { inputName, mixesToMono, skipsCabinets } from './nativeAudio';
import { createTapper } from './tapTempo';
import {
  applyScene,
  clearScene,
  copyScene,
  describeScene,
  editScene,
  forgetInScenes,
  freePlace,
  guitarBank,
  insertInScenes,
  keepWindowEdits,
  moveInScenes,
  movePlace,
  PLACES,
  presetLabel,
  removeFromScenes,
  renameScene,
  resetInScene,
  sceneChanges,
  setSceneLevel,
  type Scene,
} from './presetBank';
import { AddSheet, EffectTiles, type EffectChoice } from './AddEffect';
import { category } from './effectCategory';
import { formatValue, knobShare, knobValue } from './knobValue';
import { Pedal } from './Pedal';
import { isSwitch } from './pedalLooks';
import { Popover } from './Popover';
import { presetNotes, PresetList, PresetStrip } from './PresetBar';
import { SceneBar } from './SceneBar';
import { Sheet } from './Sheet';
import { TonePicker } from './TonePicker';
import { useMedia } from './useMedia';
import { ExpressionPedalRow, WahPedal } from './WahEditor';
import { iosApp, mobileApp } from './platform';
import { usePhoneLayout } from './PhoneUi';
import { SoundLibrary } from './SoundLibrary';
import { LibraryInfoButton, libraryLabel, LibraryPicker } from './LibraryPicker';
import { ChainMeter, LevelNote, OutputFader, useChainLevels } from './ChainLevels';
import { ChainWire } from './ChainWire';
import {
  cabinetSwitch,
  doubleCabinet,
  placeInChain,
  realCabinet,
  withFile,
  withoutAmpModel,
} from './libraryChain';
import { t } from './i18n';

/** The expression pedal for the wah, as its settings show it. */
export type ExpressionProps = ComponentProps<typeof ExpressionPedalRow>['expression'];

const empty: ChainSpec = { links: [], levelDb: 0 };
/** In `presetId`: a new chain was asked for, so no preset is shown. */
const NEW = '';
/** A role's presets in the order of the list (guitar: by place). */
const presetsOf = (all: Preset[], role: Role) =>
  role === 'guitar' ? guitarBank(all) : all.filter((preset) => preset.role === role);
/** The preset shown for a role: the chosen one, else (on entry, or once it is gone) the first. */
function shownPreset(all: Preset[], role: Role, wanted: string | undefined): Preset | null {
  if (wanted === NEW) return null;
  const list = presetsOf(all, role);
  return list.find((p) => p.id === wanted) ?? list[0] ?? null;
}
const kindOfSlot = (slot: string): LibraryKind => (isAmpSlot(slot) ? 'model' : 'ir');
/** The unsaved state of one role before a change, for "undo". */
type Snapshot = { draft: ChainSpec | undefined; scenes: { scenes: Scene[] | undefined } | undefined };

/**
 * The time for grouping quick changes. Only event handlers call it; as a function of its own the
 * React compiler does not take `remember` for something that runs while rendering.
 */
function clock(): number {
  return Date.now();
}

/** Plugins can run here: the PC and the Mac, and the iPhone/iPad with Audio Unit extensions. */
const pluginDevice = !mobileApp || iosApp;

/** Why the plugin of `link` is not heard here, or '' when it is (or is no plugin). */
function skipReason(link: LinkSpec, plugins: PluginList | null): string {
  if (!link.external) return '';
  if (!pluginDevice || (plugins && !plugins.supported))
    return t('Only on the PC. Skipped here, the rest of the chain sounds as usual.');
  if (plugins && !pluginInstalled(plugins, link.external))
    return t('Not found on this PC. Skipped until it is installed.');
  return '';
}

/** The open song as the Sound page sees it: its presets now, its name, and assigning a preset. */
export type SongSound = {
  start: LoopSound;
  label: string;
  /** Missing while the project is locked: sounds can be tried but not kept with the song. */
  onUse?: (role: Role, id: string) => void;
};

/**
 * The Sound page: builds the chains for guitar and vocals as a signal path and saves them as
 * presets. While it is open, the chain shown is what the practice room hears for that role.
 * `view` shows the chain or the library of amp models and impulse responses.
 */
export function SoundTool({
  active,
  view,
  onChains,
  onLibrary,
  monitor,
  onMonitor,
  onInputs,
  onCabinets,
  song,
  expression,
  actions,
}: {
  active: boolean;
  view: 'chains' | 'library';
  /** Shows the chains, after a library file was put into one. */
  onChains: () => void;
  /** Shows the library, where files are loaded. */
  onLibrary: () => void;
  /** Which roles are heard live; with `onMonitor` the page can switch it. */
  monitor?: Partial<Record<Role, boolean>>;
  onMonitor?: (role: Role) => void;
  /** Opens the settings where the inputs are chosen. */
  onInputs?: () => void;
  /** Lets the cabinets sound again (no real one on the output any more). */
  onCabinets?: () => void;
  /** With a song open: the presets its loop uses now, shown first, and assigning one to it. */
  song?: SongSound;
  /** The expression pedal that moves the wah. */
  expression?: ExpressionProps;
  /** In the page's top bar: where role, monitor and saving stand on a large screen. */
  actions: HTMLElement | null;
}) {
  const fx = useFx();
  const [role, setRole] = useState<Role>('guitar');
  const [presetId, setPresetId] = useState<Partial<Record<Role, string>>>(() => ({
    guitar: song?.start.guitar,
    vocals: song?.start.vocals,
  }));
  const [drafts, setDrafts] = useState<Partial<Record<Role, ChainSpec>>>({});
  const [naming, setNaming] = useState<string | null>(null);
  /** Where a new block goes while "add effect" is open; null: it is not. */
  const [adding, setAdding] = useState<number | null>(null);
  /** The file slot of the chosen block that a library file is chosen for. */
  const [picking, setPicking] = useState<string | null>(null);
  /** The category the library opens with; null: as it was last. */
  const [pickCategory, setPickCategory] = useState<LibraryCategory | null>(null);
  const openPicker = (slot: string, category: LibraryCategory | null = null) => {
    setPickCategory(category);
    setPicking(slot);
  };
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Plugins on this PC (none on phones and tablets); null until read. */
  const [plugins, setPlugins] = useState<PluginList | null>(null);
  const [scanning, setScanning] = useState(false);
  /** Links whose plugin window is open. */
  const [windows, setWindows] = useState<string[]>([]);
  const [sceneNo, setSceneNo] = useState(1);
  const [sceneDrafts, setSceneDrafts] = useState<Partial<Record<Role, { scenes: Scene[] | undefined }>>>({});
  /** The place a new guitar chain gets when it is saved (chosen in the bank). */
  const [newPlace, setNewPlace] = useState<number | undefined>();
  /** A change of preset waiting for the answer to "save the changes?". */
  const [pending, setPending] = useState<(() => void) | null>(null);
  const { phone } = usePhoneLayout();
  /** Phones and upright tablets: the chain runs downwards and a block opens in place. */
  const fold = useFoldLayout(phone);
  useEffect(() => {
    if (!pluginDevice) return;
    let alive = true;
    void loadPlugins().then((list) => alive && setPlugins(list));
    return () => {
      alive = false;
    };
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  /** The list of all presets: beside or over the chain, on a phone a sheet. */
  const [listOpen, setListOpen] = useState(false);
  /** On a narrow or touch screen the list lies over the chain and closes once a preset is chosen. */
  const listOver = useMedia('(pointer: coarse), (max-width: 1100px)');
  /** A mouse adds effects at a "+" between the pedals, a finger in a window. */
  const mouse = useMedia('(hover: hover) and (pointer: fine)');
  const [dialog, setDialog] = useState<'place' | 'tones' | null>(null);
  /** Where blocks fold, whether the chosen one is open. */
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingScene, setEditingScene] = useState(false);
  /** Held down: the saved version is heard instead of the changes. */
  const [comparing, setComparing] = useState(false);
  const [history, setHistory] = useState<Partial<Record<Role, Snapshot[]>>>({});
  const lastChange = useRef(0);
  const presets = presetsOf(fx.presets, role);
  const preset = shownPreset(fx.presets, role, presetId[role]);
  /** Asking "delete this preset?". */
  const [deleting, setDeleting] = useState(false);
  /** The chain as the preset keeps it (scene 1), with unsaved changes. */
  const base = drafts[role] ?? preset?.chain ?? empty;
  const ownScenes = sceneDrafts[role];
  const scenes = ownScenes ? ownScenes.scenes : preset?.scenes;
  const scene = role === 'guitar' ? sceneNo : 1;
  /** What is shown and heard: the chain in the chosen scene. */
  const chain = applyScene(base, scenes, scene);
  const dirty = !!drafts[role] || !!ownScenes;
  type Shown = { base: ChainSpec; scenes: Scene[] | undefined };
  /** The chain and scenes of each part as they are now, for answers that come later. */
  const latest = useRef({} as Record<Role, Shown>);
  useLayoutEffect(() => {
    for (const r of ROLES) {
      const stored = shownPreset(fx.presets, r, presetId[r]);
      const own = sceneDrafts[r];
      latest.current[r] = {
        base: drafts[r] ?? stored?.chain ?? empty,
        scenes: own ? own.scenes : stored?.scenes,
      };
    }
  });

  // While this page is open the practice room hears the chain shown here (saved or not); the
  // preset of the song or loop holds again only when the page is left. Saving keeps it.
  const previews = useMemo(() => {
    const out: Partial<Record<Role, ChainSpec | null>> = {};
    for (const r of ROLES) {
      const stored = shownPreset(fx.presets, r, presetId[r]);
      const n = r === 'guitar' ? sceneNo : 1;
      if (comparing && dirty && r === role) {
        out[r] = applyScene(stored?.chain ?? empty, stored?.scenes, n);
        continue;
      }
      const own = sceneDrafts[r];
      out[r] = applyScene(drafts[r] ?? stored?.chain ?? empty, own ? own.scenes : stored?.scenes, n);
    }
    return out;
  }, [fx.presets, presetId, drafts, sceneDrafts, sceneNo, comparing, dirty, role]);
  useEffect(() => {
    if (!active) return;
    for (const r of ROLES) previewChain(r, previews[r] ?? null);
    return () => ROLES.forEach((r) => previewChain(r, null));
  }, [active, previews]);

  /** Keeps the state before a change for "undo"; quick changes in a row (a knob turned) are one. */
  const remember = () => {
    const now = clock();
    const quick = now - lastChange.current < 400;
    lastChange.current = now;
    // Changes belong to the preset shown now, even if the list changes before they are saved.
    if (preset && presetId[role] !== preset.id) setPresetId((old) => ({ ...old, [role]: preset.id }));
    if (quick) return;
    const snapshot: Snapshot = { draft: drafts[role], scenes: sceneDrafts[role] };
    setHistory((old) => ({ ...old, [role]: [...(old[role] ?? []), snapshot].slice(-50) }));
  };
  const change = (next: ChainSpec) => {
    remember();
    setDrafts((old) => ({ ...old, [role]: next }));
  };
  const setScenes = (next: Scene[] | undefined) => {
    remember();
    setSceneDrafts((old) => ({ ...old, [role]: { scenes: next } }));
  };
  const forget = () => {
    setDrafts((old) => ({ ...old, [role]: undefined }));
    setSceneDrafts((old) => ({ ...old, [role]: undefined }));
    setHistory((old) => ({ ...old, [role]: undefined }));
  };
  const steps = history[role] ?? [];
  const undo = () => {
    const last = steps[steps.length - 1];
    if (!last) return;
    setHistory((old) => ({ ...old, [role]: steps.slice(0, -1) }));
    setDrafts((old) => ({ ...old, [role]: last.draft }));
    setSceneDrafts((old) => ({ ...old, [role]: last.scenes }));
    lastChange.current = 0;
  };
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: Event) => {
      if (!(event.target as Element | null)?.closest?.('.fx-menu-wrap')) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menuOpen]);
  const defaultsOf = (index: number) =>
    Object.fromEntries(
      (fx.infos.find((info) => info.kind === base.links[index]?.kind)?.params ?? []).map((p) => [
        p.id,
        p.default,
      ]),
    );
  /** In scenes 2 to 8 a switch or value changes the scene; files and all else the preset. */
  const changeLink = (index: number, patch: Partial<LinkSpec>) => {
    if (scene > 1 && !patch.files && !patch.kind && patch.state === undefined) {
      let next = editScene(
        base,
        scenes,
        scene,
        index,
        { bypass: patch.bypass, params: patch.params },
        defaultsOf(index),
      );
      const cabinet = cabinetSwitch(chain.links, applyScene(base, next, scene).links, index, fx.library);
      if (cabinet) next = editScene(base, next, scene, cabinet.index, { bypass: cabinet.bypass });
      setScenes(next);
      return;
    }
    const links = base.links.map((link, i) => (i === index ? { ...link, ...patch } : link));
    const cabinet = cabinetSwitch(base.links, links, index, fx.library);
    if (cabinet) links[cabinet.index] = { ...links[cabinet.index], bypass: cabinet.bypass };
    change({ ...base, links });
  };
  const moveTo = (from: number, to: number) => {
    if (from === to) return;
    const links = [...base.links];
    const [link] = links.splice(from, 1);
    links.splice(to, 0, link);
    change({ ...base, links });
    if (scenes) setScenes(moveInScenes(scenes, from, to));
    setSelected(to);
  };
  const move = (index: number, by: number) => moveTo(index, index + by);
  const chosen = Math.min(selected, Math.max(0, chain.links.length - 1));

  /** Runs `work` with the page locked; false when it failed (the error is shown). */
  async function run(work: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await work();
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const save = (name: string, id: string) =>
    run(async () => {
      const same = !!preset && id === preset.id;
      const number =
        role !== 'guitar' ? undefined : same ? preset?.number : (newPlace ?? freePlace(fx.presets));
      // A plugin whose window is still open gives its settings as they are now.
      const links = await Promise.all(
        base.links.map(async (link) => {
          if (!link.id || !windows.includes(link.id)) return link;
          const state = await pluginState(link.id);
          return state === null ? link : { ...link, state };
        }),
      );
      const saved = await savePreset({ id, name, role, chain: { ...base, links }, number, scenes });
      setPresetId((old) => ({ ...old, [role]: saved.id }));
      forget();
      setNewPlace(undefined);
      setNaming(null);
    });
  /** Deletes `target` and shows the preset after it in the list (or the one before). */
  const remove = (target: Preset) =>
    run(async () => {
      const at = presets.findIndex((p) => p.id === target.id);
      const next = presets[at + 1] ?? presets[at - 1];
      await deletePreset(target.id);
      choosePreset(next?.id ?? NEW);
    });
  /** Puts `target` on place `to`; the preset there gets its old place. */
  const place = (target: Preset, to: number) =>
    run(async () => {
      for (const changed of movePlace(fx.presets, target, to)) await savePreset(changed);
    });
  /**
   * Puts a library file into `slot` of block `index` and lets it sound: another amp model of the
   * block is chosen in the shown scene. Files belong to the preset, that choice to the scene.
   */
  const putInSlot = (index: number, slot: string, item: LibraryItem) => {
    const next = { ...base, links: withFile(base.links, index, slot, item, fx.library) };
    const n = ampModelOf(slot);
    const sounding = Math.round(chain.links[index]?.params?.model ?? 1);
    if (!n || n === sounding) {
      change(next);
      return;
    }
    if (scene < 2) {
      const params = { ...next.links[index].params, model: n };
      const links = next.links.map((l, i) => (i === index ? { ...l, params } : l));
      const cabinet = cabinetSwitch(base.links, links, index, fx.library);
      if (cabinet) links[cabinet.index] = { ...links[cabinet.index], bypass: cabinet.bypass };
      change({ ...next, links });
      return;
    }
    change(next);
    let own = editScene(next, scenes, scene, index, { params: { model: n } }, defaultsOf(index));
    const cabinet = cabinetSwitch(chain.links, applyScene(next, own, scene).links, index, fx.library);
    if (cabinet) own = editScene(next, own, scene, cabinet.index, { bypass: cabinet.bypass });
    setScenes(own);
  };
  /** Puts a library file into the chain and shows it there. */
  const putInChain = (item: LibraryItem) => {
    if (base.links.length >= 32) {
      setError(t('A chain holds at most 32 blocks.'));
      return;
    }
    const placed = placeInChain(base.links, fx.infos, item, fx.library);
    if (!placed) return;
    change({ ...base, links: placed.links });
    if (scenes && placed.inserted && placed.at < base.links.length)
      setScenes(insertInScenes(scenes, placed.at));
    setSelected(placed.at);
    setEditorOpen(true);
    onChains();
  };

  const inputLabel = (channel: number) =>
    fx.settings
      ? inputName(fx.settings, channel, t('Input {number}', { number: channel + 1 }))
      : t('Input {number}', { number: channel + 1 });
  const byKind = useMemo(
    () => ({
      model: fx.library.filter((item) => item.kind === 'model'),
      ir: fx.library.filter((item) => item.kind === 'ir'),
    }),
    [fx.library],
  );

  const notes = useMemo(() => presetNotes(fx.presets, fx.library), [fx.presets, fx.library]);
  const presetIndex = preset ? presets.indexOf(preset) : -1;
  const choosePreset = (id: string) => {
    setPresetId((old) => ({ ...old, [role]: id }));
    setDeleting(false);
    forget();
    setNaming(null);
    setSelected(0);
    setSceneNo(1);
    setNewPlace(undefined);
    setAdding(null);
    setEditorOpen(false);
    setEditingScene(false);
  };
  /** Leaving the shown chain: with unsaved changes only after asking. */
  const leave = (action: () => void) => (dirty ? setPending(() => action) : action());
  const pick = (id: string) => leave(() => choosePreset(id));
  /** A preset with one of its scenes; within the shown preset nothing unsaved is left behind. */
  const pickScene = (id: string, n: number) => {
    const show = () => {
      setSceneNo(n);
      setEditingScene(false);
    };
    if (id === preset?.id) show();
    else
      leave(() => {
        choosePreset(id);
        show();
      });
  };
  /** An empty chain; on guitar on `place`, else on the lowest free place. */
  const startNew = (place?: number) =>
    leave(() => {
      choosePreset(NEW);
      if (role === 'guitar') setNewPlace(place ?? freePlace(fx.presets));
    });
  /** The arrows go through the saved presets; from a new chain, on from its place. */
  const stepPreset = (by: 1 | -1) => {
    if (!presets.length) return;
    let next = presetIndex >= 0 ? (presetIndex + by + presets.length) % presets.length : -1;
    if (next < 0) {
      const at = role === 'guitar' ? (newPlace ?? 0) : 0;
      const places = presets.map((p) => p.number ?? PLACES + 1);
      if (by > 0) next = places.findIndex((n) => n > at);
      else for (let i = places.length - 1; i >= 0 && next < 0; i--) if (places[i] < at) next = i;
      if (next < 0) next = by > 0 ? 0 : presets.length - 1;
    }
    pick(presets[next].id);
  };
  /** The answer to "save the changes?". */
  const answer = (choice: 'save' | 'discard' | 'cancel') => {
    const action = pending;
    setPending(null);
    if (choice === 'discard') action?.();
    else if (choice === 'save') {
      // A new chain needs a name first; the change of preset then waits for the next try.
      if (preset)
        void save(preset.name, preset.id).then((saved) => {
          if (saved) action?.();
        });
      else setNaming('');
    }
  };
  const libraryName = (link: LinkSpec) => {
    if (link.external) return [link.external.vendor, pluginFormat(link.external)].filter(Boolean).join(' · ');
    if (link.kind === 'pitch') return pitchSummary(link.params);
    // An amp block shows the model that sounds (scenes may choose another one).
    const path =
      (link.kind === 'nam' ? link.files?.[ampSlot(Math.round(link.params?.model ?? 1))] : undefined) ??
      link.files?.model ??
      link.files?.ir;
    return path ? (fx.library.find((item) => isLibraryFile(item, path))?.name ?? t('Missing file')) : '';
  };

  if (view === 'library')
    return (
      <div className="sound-tool sound-files">
        {error && (
          <p className="sound-error" role="alert">
            {error}
          </p>
        )}
        <SoundLibrary library={fx.library} busy={busy} run={run} onUse={(item) => putInChain(item)} />
      </div>
    );

  const link = chain.links[chosen];
  const shownPlace = role === 'guitar' ? (preset ? preset.number : newPlace) : undefined;
  const input = fx.inputs[role];
  const live = !!monitor?.[role] && input !== null;
  /** What the chosen scene changes in block `index`, in short ("on here", "Gain 6.0 dB"). */
  const sceneNote = (index: number) => {
    if (scene < 2) return '';
    const own = sceneChanges(scenes, scene, index);
    const shown = chain.links[index];
    const info = fx.infos.find((i) => i.kind === shown?.kind);
    const parts: string[] = [];
    if (own.bypass) parts.push(shown?.bypass ? t('off here') : t('on here'));
    for (const id of own.params) {
      const param = info?.params.find((p) => p.id === id);
      if (shown?.kind === 'nam' && id === 'model')
        parts.push(t('Model {n}', { n: Math.round(shown.params?.model ?? 1) }));
      else if (param)
        parts.push(`${nativeText(param.name)} ${formatValue(param, shown?.params?.[id] ?? param.default)}`);
    }
    if (shown?.external && own.params.length) parts.push(t('{n} plugin values', { n: own.params.length }));
    return parts.length > 2 ? `${parts.slice(0, 2).join(' · ')} …` : parts.join(' · ');
  };
  const select = (index: number) => {
    setSelected(index);
    setEditorOpen(true);
  };
  /** A tap on a block: where blocks fold, a second tap closes it again (nothing is saved). */
  const tapBlock = (index: number) => {
    if (fold && editorOpen && index === chosen) setEditorOpen(false);
    else select(index);
  };
  const pluginsHere = pluginDevice && !!plugins?.supported;
  const pluginWarning = (link: LinkSpec) => skipReason(link, plugins);
  const scan = async (again: boolean) => {
    setScanning(true);
    setError('');
    try {
      setPlugins(await scanPlugins(again));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };
  const addFolder = async () => {
    const folder = await open({ directory: true });
    if (typeof folder !== 'string') return;
    const folders = pluginFolders();
    if (!folders.includes(folder)) setPluginFolders([...folders, folder]);
    await scan(false);
  };
  const addPlugin = (plugin: PluginRef) => {
    const at = Math.min(adding ?? base.links.length, base.links.length);
    const links = [...base.links];
    links.splice(at, 0, newPluginLink(plugin));
    change({ ...base, links });
    if (scenes && at < base.links.length) setScenes(insertInScenes(scenes, at));
    setAdding(null);
    select(at);
  };
  /** Opens the plugin's own window; what was changed there comes back when it closes. */
  const openWindow = async (index: number) => {
    const shown = base.links[index];
    const id = shown?.id;
    if (!shown?.external || !id) return;
    const forRole = role;
    const forScene = scene;
    setWindows((open) => [...open, id]);
    setError('');
    try {
      const result = await openPluginWindow(shown, chain.links[index]?.params);
      if (result === null) return;
      if (preset && presetId[forRole] !== preset.id) setPresetId((old) => ({ ...old, [forRole]: preset.id }));
      // What is shown now: the window may have stayed open while other things changed.
      const now = latest.current[forRole];
      const at = now.base.links.findIndex((l) => l.id === id);
      if (at < 0) return;
      const kept = keepWindowEdits(now.base, now.scenes, forScene, at, result.state, result.edits);
      setDrafts((old) => ({ ...old, [forRole]: kept.chain }));
      if (kept.scenes !== now.scenes)
        setSceneDrafts((old) => ({ ...old, [forRole]: { scenes: kept.scenes } }));
    } catch (e) {
      setError(String(e));
    } finally {
      setWindows((open) => open.filter((w) => w !== id));
    }
  };
  const addEffect = (info: BuiltinInfo) => {
    const at = Math.min(adding ?? base.links.length, base.links.length);
    const links = [...base.links];
    links.splice(at, 0, newLink(info));
    change({ ...base, links });
    if (scenes && at < base.links.length) setScenes(insertInScenes(scenes, at));
    setAdding(null);
    select(at);
    // An amp or cabinet is nothing without its file.
    if (info.kind === 'nam') openPicker(ampSlot(1));
    else if (info.kind === 'cabinet') openPicker('ir');
  };
  /** Takes the file out of `slot` of the chosen block. */
  const clearSlot = (slot: string) => {
    const n = ampModelOf(slot);
    const cleared = (own: LinkSpec) =>
      n
        ? withoutAmpModel(own, n)
        : { ...own, files: Object.fromEntries(Object.entries(own.files ?? {}).filter(([k]) => k !== slot)) };
    change({ ...base, links: base.links.map((l, i) => (i === chosen ? cleared(l) : l)) });
    if (n && scenes) setScenes(forgetInScenes(scenes, chosen, 'model', n));
  };
  /** A real guitar cabinet hangs on the output: what the engine passes over in this chain. */
  const realCab = skipsCabinets(fx.settings) ? realCabinet(chain.links, fx.library) : undefined;
  const cabinetNotice =
    realCab && realCab.rig >= 0 ? (
      <div className="fx-real-cab warn" role="status">
        <p>
          {t(
            'This amp model already has a cabinet. It cannot be switched off, so through your cabinet the sound is filtered twice. Take a model from “Amp heads” instead.',
          )}
        </p>
        <button
          className="button light"
          onClick={() => {
            select(realCab.rig);
            openPicker(ampSlot(Math.round(chain.links[realCab.rig].params?.model ?? 1)), 'head');
          }}
        >
          {t('Choose an amp head')}
        </button>
      </div>
    ) : realCab && realCab.skipped.length > 0 ? (
      <div className="fx-real-cab" role="status">
        <p>{t('The cabinet is bypassed because “Real guitar cabinet” is on.')}</p>
        {onCabinets && (
          <button className="button subtle" onClick={onCabinets}>
            {t('Switch the cabinets on again')}
          </button>
        )}
      </div>
    ) : null;
  const linkWarning = link ? skipReason(link, plugins) : '';
  const linkWindowOpen = !!link?.id && windows.includes(link.id);
  /** The chosen block's settings: under the chain, or where blocks fold, inside the opened block. */
  const editor = link && (
    <LinkEditor
      key={`${role}-${chosen}`}
      index={chosen}
      link={link}
      mono={mixesToMono(fx.settings)}
      info={fx.infos.find((i) => i.kind === link.kind)}
      last={chosen === chain.links.length - 1}
      library={byKind}
      busy={busy}
      slider={fold}
      compact={fold}
      onChange={(patch) => changeLink(chosen, patch)}
      own={sceneChanges(scenes, scene, chosen).params}
      onReset={(id) => setScenes(resetInScene(scenes, scene, chosen, id))}
      onResetAll={() =>
        setScenes(
          sceneChanges(scenes, scene, chosen).params.reduce(
            (left, id) => resetInScene(left, scene, chosen, id),
            scenes,
          ),
        )
      }
      onMove={(by) => move(chosen, by)}
      onRemove={() => {
        change({ ...base, links: base.links.filter((_, i) => i !== chosen) });
        if (scenes) setScenes(removeFromScenes(scenes, chosen));
        setSelected(Math.max(0, chosen - 1));
        setEditorOpen(false);
      }}
      onPickFile={openPicker}
      scene={scene}
      cabinet={doubleCabinet(chain.links, chosen, fx.library)}
      realCab={!!realCab}
      warning={linkWarning}
      windowOpen={linkWindowOpen}
      onWindow={() => void openWindow(chosen)}
      onScan={pluginsHere ? () => void scan(false) : undefined}
      expression={expression}
    />
  );
  const pickedPath = picking ? link?.files?.[picking] : undefined;
  const picker = picking && link && (
    <LibraryPicker
      key={picking}
      kind={kindOfSlot(picking)}
      category={pickCategory}
      library={fx.library}
      current={fx.library.find((item) => isLibraryFile(item, pickedPath))}
      onPick={(item) => putInSlot(chosen, picking, item)}
      onRemove={
        pickedPath
          ? () => {
              setPicking(null);
              clearSlot(picking);
            }
          : undefined
      }
      onLibrary={() => {
        setPicking(null);
        onLibrary();
      }}
      onClose={() => setPicking(null)}
    />
  );
  const songPreset = song && presets.find((p) => p.id === song.start[role]);
  const songNote =
    song && preset ? (
      preset.id === song.start[role] ? (
        <div className="song-sound-note same" role="status">
          {t('This is the sound {name} uses now. You hear changes right away.', { name: song.label })}
        </div>
      ) : (
        <div className="song-sound-note other" role="status">
          <span>
            {songPreset
              ? t('You are trying {preset}. {name} keeps {current} when you go back.', {
                  preset: presetLabel(preset),
                  name: song.label,
                  current: presetLabel(songPreset),
                })
              : t('You are trying {preset}. {name} does not use it when you go back.', {
                  preset: presetLabel(preset),
                  name: song.label,
                })}
          </span>
          {song.onUse && (
            <button className="button light" onClick={() => song.onUse?.(role, preset.id)}>
              {t('Use for {name}', { name: song.label })}
            </button>
          )}
        </div>
      )
    ) : null;
  /** Changed: undo, hear the saved version, save; a new preset needs a name first. */
  const saving =
    naming !== null ? (
      <form
        className="fx-save-name"
        onSubmit={(event) => {
          event.preventDefault();
          if (naming.trim()) void save(naming, '');
        }}
      >
        <input
          autoFocus
          aria-label={t('Preset name')}
          placeholder={t('Preset name')}
          value={naming}
          maxLength={100}
          onChange={(event) => setNaming(event.target.value)}
        />
        <button className="button light" type="submit" disabled={busy || !naming.trim()}>
          {t('Save')}
        </button>
        <button className="button subtle" type="button" onClick={() => setNaming(null)}>
          {t('Cancel')}
        </button>
      </form>
    ) : dirty ? (
      <div className="fx-save" role="group" aria-label={t('Unsaved changes')}>
        <span className="fx-save-state">
          <span className="fx-dirty" aria-hidden="true" /> {t('Changed')}
        </span>
        <button
          className="icon-button"
          disabled={!steps.length}
          aria-label={t('Undo')}
          title={t('Undo')}
          onClick={undo}
        >
          <Undo2 size={16} />
        </button>
        <button
          className={comparing ? 'button subtle fx-compare on' : 'button subtle fx-compare'}
          aria-pressed={comparing}
          aria-label={t('Hold to hear the saved version')}
          title={t('Hold to hear the saved version')}
          onPointerDown={() => setComparing(true)}
          onPointerUp={() => setComparing(false)}
          onPointerLeave={() => setComparing(false)}
          onPointerCancel={() => setComparing(false)}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === ' ' || event.key === 'Enter') {
              event.preventDefault();
              setComparing(true);
            }
          }}
          onKeyUp={() => setComparing(false)}
        >
          A/B
        </button>
        <button
          className="button light"
          disabled={busy}
          onClick={() => (preset ? void save(preset.name, preset.id) : setNaming(''))}
        >
          {t('Save')}
        </button>
      </div>
    ) : null;
  const roles = (
    <div role="tablist" aria-label={t('Chain')} className="sound-tabs">
      {ROLES.map((r) => (
        <button
          key={r}
          role="tab"
          aria-selected={r === role}
          className={r === role ? 'active' : ''}
          onClick={() => {
            setRole(r);
            setDeleting(false);
            setNaming(null);
            setSelected(0);
            setAdding(null);
            setEditorOpen(false);
            setEditingScene(false);
            setMenuOpen(false);
          }}
        >
          {roleName(r)}
          {drafts[r] || sceneDrafts[r] ? ' •' : ''}
        </button>
      ))}
    </div>
  );
  const monitorSwitch = onMonitor && (
    <button
      className={live ? 'fx-monitor on' : 'fx-monitor'}
      aria-pressed={live}
      disabled={input === null}
      title={input === null ? t('No input') : t('Hear this input live through its chain')}
      onClick={() => onMonitor(role)}
    >
      {live ? t('Monitor') : t('Monitor off')}
    </button>
  );
  const item = (label: string, icon: ReactNode, onClick: () => void, className?: string) => (
    <button
      role="menuitem"
      className={className}
      disabled={busy}
      onClick={() => {
        setMenuOpen(false);
        onClick();
      }}
    >
      {icon} {label}
    </button>
  );
  const more = (
    <div className="fx-menu-wrap">
      <button
        className="icon-button"
        aria-label={t('More')}
        title={t('More')}
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen(!menuOpen)}
      >
        <MoreHorizontal size={18} />
      </button>
      {menuOpen && (
        <div className="fx-menu" role="menu">
          {item(t('Save as…'), <CopyPlus size={14} />, () => setNaming(preset ? `${preset.name} 2` : ''))}
          {dirty && item(t('Discard changes'), <RotateCcw size={14} />, forget)}
          {role === 'guitar' &&
            presets.length > 0 &&
            item(t('Filter by sound'), <ListFilter size={14} />, () => setDialog('tones'))}
          {role === 'guitar' &&
            preset &&
            item(t('Move to place…'), <ListOrdered size={14} />, () => setDialog('place'))}
          {preset && item(t('Delete preset…'), <Trash2 size={14} />, () => setDeleting(true), 'danger')}
        </div>
      )}
    </div>
  );
  const arrow = (by: 1 | -1) => {
    const label = by < 0 ? t('Previous preset') : t('Next preset');
    return (
      <button
        className="icon-button"
        disabled={!presets.length}
        aria-label={label}
        title={label}
        onClick={() => stepPreset(by)}
      >
        {by < 0 ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
      </button>
    );
  };
  /** The shown preset in large letters, where there is no strip that marks it. */
  const presetTitle = (
    <>
      {shownPlace !== undefined && <b>{String(shownPlace).padStart(2, '0')}</b>}
      <span>{preset ? preset.name : t('New chain')}</span>
    </>
  );
  const bank = {
    presets,
    current: preset,
    notes,
    places: role === 'guitar',
    newPlace: preset ? undefined : newPlace,
    busy,
  };
  /** Where the list lies over the chain it has done its work once a preset is chosen. */
  const chooseInList = (action: () => void) => {
    if (phone || listOver) setListOpen(false);
    action();
  };
  const list = (head?: ReactNode) => (
    <PresetList
      key={role}
      {...bank}
      head={head}
      onPick={(id) => chooseInList(() => pick(id))}
      onNew={(at) => chooseInList(() => startNew(at))}
      onPlace={(target, to) => void place(target, to)}
      onTones={
        role === 'guitar' && presets.length
          ? () => {
              if (phone) setListOpen(false);
              setDialog('tones');
            }
          : undefined
      }
    />
  );
  const beside = listOpen && !phone && !fold;
  const strip = <PresetStrip {...bank} onPick={pick} onNew={startNew} />;
  const presetBar = phone ? (
    <div className="preset-bar">
      {arrow(-1)}
      <button className="preset-title" aria-haspopup="dialog" onClick={() => setListOpen(true)}>
        {presetTitle}
        <ChevronDown size={18} aria-hidden="true" />
      </button>
      {arrow(1)}
      {more}
    </div>
  ) : (
    <div className="preset-bar">
      {!fold && (
        <button
          className="preset-list-button"
          aria-expanded={listOpen}
          onClick={() => setListOpen(!listOpen)}
        >
          <List size={18} /> {t('List')}
        </button>
      )}
      {beside && !listOver ? (
        <div className="preset-step">
          {arrow(-1)}
          <div className="preset-title">{presetTitle}</div>
          {arrow(1)}
        </div>
      ) : (
        strip
      )}
      {more}
    </div>
  );
  const effects: EffectChoice = {
    infos: fx.infos,
    full: base.links.length >= 32,
    onPick: addEffect,
    plugins:
      pluginsHere && plugins
        ? {
            list: plugins,
            scanning,
            onScan: (again) => void scan(again),
            onFolder: () => void addFolder(),
          }
        : undefined,
    onPlugin: addPlugin,
  };
  return (
    <div className={fold ? 'sound-tool fx-fold' : 'sound-tool'}>
      {!fold &&
        actions &&
        createPortal(
          <>
            {saving}
            {roles}
            {monitorSwitch}
          </>,
          actions,
        )}
      {fold && (
        <div className="fx-head">
          {roles}
          {monitorSwitch}
        </div>
      )}
      {songNote}
      {error && (
        <p className="sound-error" role="alert">
          {error}
        </p>
      )}
      <div className="fx-columns">
        {beside && (
          <aside className={listOver ? 'fx-list over' : 'fx-list'} aria-label={t('Presets')}>
            {list(
              <div className="preset-list-head">
                <h2>
                  {t('Presets')}{' '}
                  {role === 'guitar' && (
                    <small>{t('{count} of 99', { count: presets.filter((p) => p.number).length })}</small>
                  )}
                </h2>
                <button
                  className="icon-button"
                  disabled={busy}
                  aria-label={t('New preset')}
                  title={t('New preset')}
                  onClick={() => chooseInList(() => startNew())}
                >
                  <Plus size={18} />
                </button>
                <button
                  className="icon-button"
                  aria-label={t('Close')}
                  title={t('Close')}
                  onClick={() => setListOpen(false)}
                >
                  <X size={18} />
                </button>
              </div>,
            )}
          </aside>
        )}
        <section className="fx-rack" aria-label={t('Chain')}>
          {presetBar}
          {deleting && preset && (
            <div className="fx-leave fx-delete" role="alertdialog" aria-label={t('Delete')}>
              <span>{t('Delete preset “{name}”?', { name: preset.name })}</span>
              <div>
                <button
                  className="button danger small"
                  disabled={busy}
                  onClick={() => {
                    setDeleting(false);
                    void remove(preset);
                  }}
                >
                  <Trash2 size={14} /> {t('Delete')}
                </button>
                <button className="button subtle small" onClick={() => setDeleting(false)}>
                  {t('Cancel')}
                </button>
              </div>
            </div>
          )}
          {pending && (
            <div className="fx-leave" role="alertdialog" aria-label={t('Unsaved changes')}>
              <span>
                {preset
                  ? t('Save the changes to “{name}”?', { name: preset.name })
                  : t('Save the new chain first?')}
              </span>
              <div>
                <button className="button light small" disabled={busy} onClick={() => answer('save')}>
                  {preset ? t('Save') : t('Name and save…')}
                </button>
                <button className="button subtle small" onClick={() => answer('discard')}>
                  {t('Discard')}
                </button>
                <button className="button subtle small" onClick={() => answer('cancel')}>
                  {t('Cancel')}
                </button>
              </div>
            </div>
          )}
          {role === 'guitar' && (
            <SceneBar
              base={base}
              chain={chain}
              scenes={scenes}
              scene={sceneNo}
              onScene={(n) => {
                setSceneNo(n);
                setEditingScene(false);
              }}
              editing={editingScene}
              onEditing={setEditingScene}
              onRename={(name) => setScenes(renameScene(scenes, sceneNo, name))}
              onCopy={(from) => setScenes(copyScene(scenes, from, sceneNo))}
              onClear={() => setScenes(clearScene(scenes, sceneNo))}
              onInfo={(info) => setScenes(describeScene(scenes, sceneNo, info))}
              presets={fx.presets}
              library={fx.library}
              small={fold}
            />
          )}

          {/* On a phone the chain is longer than the screen: said above it. */}
          {fold && cabinetNotice}
          <SignalPath
            links={chain.links}
            marked={(index) => sceneChanges(scenes, scene, index).bypass || !!sceneNote(index)}
            note={sceneNote}
            infos={fx.infos}
            selected={chosen}
            detail={libraryName}
            warning={pluginWarning}
            onWindow={pluginsHere ? (index) => void openWindow(index) : undefined}
            inputText={input === null ? t('No input') : inputLabel(input)}
            onInputs={onInputs}
            input={input}
            live={onMonitor && input !== null ? live : undefined}
            onSelect={tapBlock}
            fold={
              fold
                ? { open: link && editorOpen ? chosen : null, editor, onClose: () => setEditorOpen(false) }
                : undefined
            }
            onToggle={(index) => changeLink(index, { bypass: !chain.links[index].bypass })}
            onParam={(index, id, value) =>
              changeLink(index, { params: { ...chain.links[index].params, [id]: value } })
            }
            onMove={moveTo}
            adding={adding}
            onAdd={setAdding}
            choice={<EffectTiles {...effects} />}
            mouse={mouse}
            levelDb={chain.levelDb ?? 0}
            mono={mixesToMono(fx.settings)}
            realCab={realCab}
            onLevel={(levelDb) =>
              scene > 1
                ? setScenes(setSceneLevel(base, scenes, scene, levelDb))
                : change({ ...base, levelDb })
            }
          />

          {!fold && cabinetNotice}

          {!fold && link && <div className="fx-editor-wrap">{editor}</div>}
        </section>
      </div>
      {fold && saving && <div className="fx-savebar">{saving}</div>}

      {adding !== null && !mouse && (
        <AddSheet
          {...effects}
          links={chain.links}
          at={Math.min(adding, chain.links.length)}
          onAt={setAdding}
          onClose={() => setAdding(null)}
        />
      )}
      {picker}
      {phone && listOpen && (
        <Sheet title={t('Presets')} onClose={() => setListOpen(false)}>
          {list()}
        </Sheet>
      )}
      {dialog === 'tones' && (
        <TonePicker
          title={t('Choose a preset and scene')}
          presets={fx.presets}
          current={preset && { preset: preset.id, scene: sceneNo }}
          onPick={pickScene}
          suggest={!dirty}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'place' && preset && (
        <Sheet title={t('Move “{name}”', { name: preset.name })} onClose={() => setDialog(null)}>
          <PlaceMover
            presets={fx.presets}
            current={preset}
            busy={busy}
            onPlace={(to) => {
              setDialog(null);
              void place(preset, to);
            }}
          />
        </Sheet>
      )}
    </div>
  );
}

/** Width from which input and output fit beside at least three blocks in a row, in px. */
const SIDE_BY_SIDE = 700;
/** What a pedal needs at least, with the gap before it (narrower without a "+" in it), in px. */
const PEDAL_ROOM = 104;
/** The end of the row with the large "+". */
const END_ROOM = 72;
/** More pedals than this always wrap: smaller ones could not be read. */
const ONE_ROW = 8;

/** The chain from input to output as blocks; a block is chosen with a click and moved by dragging. */
function SignalPath({
  links,
  marked,
  note,
  infos,
  selected,
  detail,
  warning,
  onWindow,
  inputText,
  onInputs,
  input,
  live,
  onSelect,
  fold,
  onToggle,
  onParam,
  onMove,
  adding,
  onAdd,
  choice,
  mouse,
  levelDb,
  onLevel,
  mono,
  realCab,
}: {
  links: LinkSpec[];
  /** Whether the chosen scene switches link `index` (shown with a dot). */
  marked: (index: number) => boolean;
  /** What the chosen scene changes in link `index`, in short. */
  note: (index: number) => string;
  infos: BuiltinInfo[];
  selected: number;
  detail: (link: LinkSpec) => string;
  /** Why a plugin is not heard here ('' when it is). */
  warning: (link: LinkSpec) => string;
  /** Opens the plugin window of link `index` (on the PC). */
  onWindow?: (index: number) => void;
  /** The input this role hears, and where it is chosen. */
  inputText: string;
  onInputs?: () => void;
  /** The device channel measured for the meters. */
  input: number | null;
  /** Whether the input is heard live (only then there are levels); undefined: it cannot be. */
  live?: boolean;
  onSelect: (index: number) => void;
  /** Phones and upright tablets: the block `open` unfolds downwards and shows `editor`. */
  fold?: { open: number | null; editor: ReactNode; onClose: () => void };
  onToggle: (index: number) => void;
  /** A knob on pedal `index` was turned. */
  onParam: (index: number, id: string, value: number) => void;
  onMove: (from: number, to: number) => void;
  /** Where a new block goes while the effects are shown, and showing them (null: no more). */
  adding: number | null;
  onAdd: (at: number | null) => void;
  /** The effects to choose from. */
  choice: ReactNode;
  /** Effects can be added between the pedals; the choice opens at the "+". */
  mouse: boolean;
  levelDb: number;
  onLevel: (levelDb: number) => void;
  /** Whether left and right go out mixed into one. */
  mono: boolean;
  /** With a real guitar cabinet on the output: what it means for the chain (see `realCabinet`). */
  realCab?: ReturnType<typeof realCabinet>;
}) {
  const levels = useChainLevels(live ? input : null);
  const frame = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!frame.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) =>
      setNarrow(entry.borderBoxSize[0].inlineSize < SIDE_BY_SIDE),
    );
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  /** Input and output lie across, above and below the blocks; otherwise they stand at the sides. */
  const across = !!fold || narrow;
  const path = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    if (!path.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setRoom(entry.contentRect.width));
    observer.observe(path.current);
    return () => observer.disconnect();
  }, []);
  /** Up to eight pedals share one row and get narrower, as long as they stay readable. */
  const oneRow = !across && links.length <= ONE_ROW && links.length * PEDAL_ROOM + END_ROOM <= room;
  const blocks = useRef<(HTMLDivElement | null)[]>([]);
  const drag = useRef<{ index: number; x: number; y: number; grip: boolean; moved: boolean } | null>(null);
  /** The opened parts below the blocks, and a swipe on the head of an open block. */
  const folds = useRef<(FoldDrag | null)[]>([]);
  const swipe = useRef<number | null>(null);
  /** A tap on a block; where blocks fold, the tapped block stays put while one above it closes. */
  const choose = (index: number) => {
    const block = blocks.current[index];
    if (fold && block) holdInPlace(block, fold.open !== null && fold.open < index);
    onSelect(index);
  };
  const [target, setTarget] = useState<{ from: number; to: number } | null>(null);
  /** On a phone the path runs downwards; there only the handle moves a block, so the page scrolls. */
  const vertical = () => !!path.current && getComputedStyle(path.current).flexDirection === 'column';
  const slotAt = (x: number, y: number) => {
    const down = vertical();
    let to = 0;
    blocks.current.forEach((block, i) => {
      if (!block) return;
      const box = block.getBoundingClientRect();
      const after = down
        ? y > box.top + box.height / 2
        : y > box.bottom || (y >= box.top && x > box.left + box.width / 2);
      if (after) to = i + 1;
    });
    return to;
  };
  const down = (event: PointerEvent<HTMLDivElement>, index: number) => {
    const element = event.target as HTMLElement;
    if (element.closest('.fx-led, .fx-params, .fx-plus, .pedal-knob, .pedal-slider, .pedal-rocker')) return;
    if (fold?.open === index && !element.closest('.fx-grip')) {
      swipe.current = index;
      folds.current[index]?.grab(event.clientY);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    drag.current = {
      index,
      x: event.clientX,
      y: event.clientY,
      grip: !!element.closest('.fx-grip'),
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (swipe.current !== null) {
      folds.current[swipe.current]?.follow(event.clientY);
      return;
    }
    const d = drag.current;
    if (!d) return;
    if (!d.grip && vertical()) return;
    if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 8) return;
    d.moved = true;
    const slot = slotAt(event.clientX, event.clientY);
    setTarget({ from: d.index, to: slot > d.index ? slot - 1 : slot });
  };
  const up = (index: number, y: number) => {
    if (swipe.current !== null) {
      const swiped = folds.current[swipe.current]?.release(y);
      swipe.current = null;
      if (!swiped) choose(index);
      return;
    }
    const d = drag.current;
    drag.current = null;
    // A tap on the switch or the settings button is theirs alone: no drag began.
    if (!d) return;
    if (d.moved && target) onMove(target.from, target.to);
    else choose(index);
    setTarget(null);
  };
  const source = (
    <button
      className="fx-node fx-in"
      disabled={!onInputs}
      title={t('Inputs are chosen in the settings (Recording).')}
      onClick={onInputs}
    >
      IN <small>{inputText}</small>
    </button>
  );
  /** A "+" that adds a block at `at`; with a mouse the effects open right there. */
  const plus = (at: number) => {
    const last = at === links.length;
    return (
      <div className={last ? 'fx-gap last' : 'fx-gap'}>
        {fold && <span className="fx-wire" />}
        {(last || mouse) && (
          <button
            className={last ? 'fx-add' : 'fx-plus'}
            aria-label={last ? t('Add effect') : t('Add effect here')}
            title={last ? t('Add effect') : t('Add effect here')}
            aria-haspopup="dialog"
            aria-expanded={adding === at}
            onClick={() => onAdd(adding === at ? null : at)}
          >
            <Plus size={last ? 20 : 14} />
            {fold && <span>{t('Add effect')}</span>}
          </button>
        )}
        {mouse && adding === at && (
          <Popover label={t('Add effect')} className="fx-add-popover" onClose={() => onAdd(null)}>
            {choice}
          </Popover>
        )}
      </div>
    );
  };
  const chainPath = (
    <div className={across ? 'fx-path stacked' : 'fx-path'} ref={frame}>
      {live === undefined ? (
        source
      ) : (
        <ChainMeter levels={levels} side="before" across={across} label={t('Input level')}>
          {source}
        </ChainMeter>
      )}
      <div className={oneRow ? 'fx-path-blocks one-row' : 'fx-path-blocks'} ref={path}>
        {!links.length && (
          <div className="fx-start">
            <h2>{t('What does your chain start with?')}</h2>
            <p>{t('Usually with the amp. Everything else goes before or after it.')}</p>
            {choice}
          </div>
        )}
        {!fold && links.length > 0 && <ChainWire container={path} stacked={narrow} />}
        {links.map((link, index) => {
          const cat = category(link.kind);
          const on = !link.bypass;
          const name = linkName(link, infos);
          const skipped = warning(link);
          const passedOver = !!realCab?.skipped.includes(index);
          const windowed = !!link.external && !!onWindow && !skipped;
          const classes = ['fx-block'];
          if (index === selected) classes.push('selected');
          if (!on || skipped || passedOver) classes.push('off');
          if (passedOver) classes.push('passed-over');
          if (marked(index)) classes.push('scene-own');
          if (target?.from === index) classes.push('dragging');
          if (target && target.to === index && target.from !== index) classes.push('drop-here');
          const open = fold?.open === index;
          const info = infos.find((item) => item.kind === link.kind);
          const toggle = (
            <button
              className={on ? 'fx-led on' : 'fx-led'}
              role="switch"
              aria-checked={on}
              aria-label={t('{name} on', { name })}
              title={on ? t('Switch off') : t('Switch on')}
              onClick={(event) => {
                event.stopPropagation();
                onToggle(index);
              }}
            >
              {fold && <Power size={16} />}
            </button>
          );
          const label = (
            <>
              <strong>{name}</strong>
              <span className="fx-detail">{detail(link)}</span>
            </>
          );
          const notes = (
            <>
              {skipped && <span className="fx-plugin-note">{skipped}</span>}
              {passedOver && <span className="fx-passed-over">{t('Bypassed')}</span>}
              {note(index) && <span className="fx-scene-note">{note(index)}</span>}
            </>
          );
          return (
            <div key={index} className={open ? 'fx-slot open' : 'fx-slot'}>
              {fold ? <span className="fx-wire" /> : plus(index)}
              <div
                ref={(element) => {
                  blocks.current[index] = element;
                }}
                className={classes.join(' ')}
                role="button"
                tabIndex={0}
                aria-pressed={fold ? undefined : index === selected}
                aria-expanded={fold ? open : undefined}
                aria-label={`${index + 1}. ${name}${passedOver ? ` (${t('Bypassed')})` : on ? '' : ` (${t('off')})`}`}
                style={{ ['--fx-color' as string]: cat.color }}
                onPointerDown={(event) => down(event, index)}
                onPointerMove={moveDrag}
                onPointerUp={(event) => up(index, event.clientY)}
                onPointerCancel={(event) => {
                  if (swipe.current !== null) folds.current[swipe.current]?.release(event.clientY);
                  swipe.current = null;
                  drag.current = null;
                  setTarget(null);
                }}
                onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    choose(index);
                  }
                }}
              >
                {fold ? (
                  <>
                    <Pedal link={link} info={info} />
                    {label}
                    {notes}
                  </>
                ) : (
                  <>
                    <Pedal
                      link={link}
                      info={info}
                      foot={toggle}
                      turning={{
                        onParam: (id, value) => onParam(index, id, value),
                        onHold: () => index !== selected && onSelect(index),
                      }}
                    >
                      {label}
                    </Pedal>
                    <span className="fx-notes">{notes}</span>
                  </>
                )}
                {marked(index) && <span className="fx-scene-dot" title={t('Switched in this scene')} />}
                <span className="fx-grip" aria-hidden="true">
                  <GripVertical size={16} />
                </span>
                {windowed ? (
                  <button
                    className="fx-params"
                    aria-label={t('Open the window of {name}', { name })}
                    title={t('Open the window of {name}', { name })}
                    onClick={(event) => {
                      event.stopPropagation();
                      onWindow?.(index);
                    }}
                  >
                    <ExternalLink size={14} />
                  </button>
                ) : fold ? (
                  <button
                    className="fx-params"
                    aria-label={t('Settings of {name}', { name })}
                    title={t('Settings of {name}', { name })}
                    aria-expanded={open}
                    onClick={(event) => {
                      event.stopPropagation();
                      choose(index);
                    }}
                  >
                    <SlidersHorizontal size={16} />
                  </button>
                ) : null}
                {fold && toggle}
              </div>
              {fold && (
                <FoldBody
                  ref={(handle) => {
                    folds.current[index] = handle;
                  }}
                  open={open}
                  color={cat.color}
                  onClose={fold.onClose}
                >
                  {open ? fold.editor : null}
                </FoldBody>
              )}
              {/* In one piece with the last pedal: "+" never wraps alone. */}
              {!fold && !oneRow && index === links.length - 1 && plus(links.length)}
            </div>
          );
        })}
        {links.length > 0 && (fold || oneRow) && plus(links.length)}
        {fold && links.length > 0 && <span className="fx-wire" />}
      </div>
      <OutputFader
        value={levelDb}
        onChange={onLevel}
        across={across}
        levels={live === undefined ? undefined : levels}
        mono={mono}
        cabinet={realCab && (realCab.rig >= 0 ? 'amp' : 'none')}
      />
    </div>
  );
  return (
    <div className="fx-stage">
      {chainPath}
      {live !== undefined && <LevelNote levels={levels} live={live} />}
    </div>
  );
}

/** Where the chain runs downwards and a block opens in place: phones, and touch tablets held upright. */
const UPRIGHT_TOUCH = '(orientation: portrait) and (pointer: coarse)';
function useFoldLayout(phone: boolean) {
  const upright = useMedia(UPRIGHT_TOUCH);
  return phone || upright;
}

/** The element that scrolls `element`: the nearest scrolling parent, else the page. */
function scrollerOf(element: HTMLElement): Element {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && parent.scrollHeight > parent.clientHeight)
      return parent;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * Keeps a tapped block where the finger is while a block above it closes, then scrolls just
 * far enough that the opened part is in view (above the save bar).
 */
function holdInPlace(block: HTMLElement, above: boolean) {
  const scroller = scrollerOf(block);
  const top = block.getBoundingClientRect().top;
  const start = performance.now();
  const step = () => {
    const shift = block.getBoundingClientRect().top - top;
    if (above && Math.abs(shift) > 0.5) scroller.scrollBy(0, shift);
    if (performance.now() - start < FOLD_MS + 60) requestAnimationFrame(step);
    else {
      const slot = block.parentElement?.getBoundingClientRect();
      const box = block.getBoundingClientRect();
      const room = window.innerHeight - 140;
      if (slot && slot.bottom > room)
        scroller.scrollBy({ top: Math.min(slot.bottom - room, box.top - 80), behavior: 'smooth' });
    }
  };
  requestAnimationFrame(step);
}

const FOLD_MS = 320;

/** What a block's head passes on to its opened part while it is swiped. */
type FoldDrag = {
  grab: (y: number) => void;
  follow: (y: number) => void;
  /** Ends the swipe; false when the finger hardly moved (a tap). */
  release: (y: number) => boolean;
};

/**
 * The opened part of a block: unfolds downwards in the block's width, and folds up again with
 * a swipe up on the handle at its foot or on the block's head (it follows the finger and
 * closes once pushed far or fast enough, otherwise it springs back). Folding saves nothing.
 */
const FoldBody = forwardRef<
  FoldDrag,
  { open: boolean; color: string; onClose: () => void; children: ReactNode }
>(function FoldBody({ open, color, onClose, children }, ref) {
  const body = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(open);
  const [kept, setKept] = useState<ReactNode>(children);
  if (open && !shown) setShown(true);
  if (open && kept !== children) setKept(children);
  const drag = useRef<{ y: number; height: number; lastY: number; lastT: number; speed: number } | null>(
    null,
  );

  const settle = () => {
    const element = body.current;
    if (!element) return;
    if (open) element.style.height = 'auto';
    else setShown(false);
  };
  const animate = (from: number, to: number) => {
    const element = body.current;
    if (!element) return;
    element.style.height = `${from}px`;
    void element.offsetHeight;
    element.style.height = `${to}px`;
    // Without motion (reduced motion, or a test) no transition ends.
    if (
      getComputedStyle(element)
        .transitionDuration.split(',')
        .every((d) => parseFloat(d) === 0)
    )
      settle();
  };
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const now = element.getBoundingClientRect().height;
    animate(now, open ? element.scrollHeight : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown]);

  const grab = (y: number) => {
    const element = body.current;
    if (!open || !element) return;
    const height = element.getBoundingClientRect().height;
    drag.current = { y, height, lastY: y, lastT: performance.now(), speed: 0 };
    element.classList.add('dragging');
    element.style.height = `${height}px`;
  };
  const follow = (y: number) => {
    const d = drag.current;
    const element = body.current;
    if (!d || !element) return;
    const now = performance.now();
    d.speed = (d.lastY - y) / Math.max(1, now - d.lastT);
    d.lastY = y;
    d.lastT = now;
    const up = d.y - y;
    // Pushed up it shrinks with the finger; pulled down it gives only a little.
    const height = up > 0 ? Math.max(0, d.height - up) : d.height + Math.sqrt(-up) * 3;
    element.style.height = `${height}px`;
  };
  const release = (y: number) => {
    const d = drag.current;
    const element = body.current;
    drag.current = null;
    if (!d || !element) return false;
    element.classList.remove('dragging');
    const up = d.y - y;
    if (Math.abs(up) < 6) {
      element.style.height = 'auto';
      return false;
    }
    if (up > Math.min(90, d.height * 0.3) || d.speed > 0.45) onClose();
    else animate(element.getBoundingClientRect().height, d.height);
    return true;
  };
  useImperativeHandle(ref, () => ({ grab, follow, release }));

  if (!shown) return null;
  return (
    <div
      ref={body}
      className="fx-fold-body"
      inert={!open}
      style={{ ['--fx-color' as string]: color }}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && event.propertyName === 'height') settle();
      }}
    >
      {open ? children : kept}
      <div
        className="fx-fold-tab"
        role="button"
        tabIndex={0}
        aria-label={t('Close settings')}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          grab(event.clientY);
        }}
        onPointerMove={(event) => follow(event.clientY)}
        onPointerUp={(event) => {
          if (!release(event.clientY)) onClose();
        }}
        onPointerCancel={(event) => release(event.clientY)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <ChevronUp size={16} aria-hidden="true" />
        <span>{t('Swipe up to close')}</span>
      </div>
    </div>
  );
});

/** A rotary control: drag up/down or use the wheel, double-click for the default. */
function Knob({
  param,
  value,
  onChange,
  own,
  onReset,
  slider,
}: {
  param: ParamInfo;
  value: number;
  /** A slider across instead of a dial: on a phone a dial fights the page's scrolling. */
  slider?: boolean;
  onChange: (value: number) => void;
  /** Changed in the chosen scene. */
  own?: boolean;
  onReset?: () => void;
}) {
  const span = param.max - param.min;
  const step = span > 50 ? 1 : span > 5 ? 0.1 : 0.01;
  const clamp = (v: number) => knobValue(param, v);
  const start = useRef<{ y: number; value: number } | null>(null);
  const share = knobShare(param, value);
  const angle = -135 + share * 270;
  const point = (deg: number, r: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return `${28 + r * Math.cos(rad)} ${28 + r * Math.sin(rad)}`;
  };
  const arc = (from: number, to: number) =>
    `M ${point(from, 22)} A 22 22 0 ${to - from > 180 ? 1 : 0} 1 ${point(to, 22)}`;
  const name = nativeText(param.name);
  const reset = own && onReset && (
    <button
      className="fx-knob-reset"
      title={t('Changed in this scene: back to scene 1')}
      aria-label={t('{name}: back to scene 1', { name })}
      onClick={onReset}
    >
      <RotateCcw size={11} />
    </button>
  );
  if (slider)
    return (
      <div className={own ? 'fx-slider own' : 'fx-slider'}>
        <span>{name}</span>
        <input
          type="range"
          min={param.min}
          max={param.max}
          step={step}
          value={value}
          aria-label={name}
          aria-valuetext={formatValue(param, value)}
          onChange={(event) => onChange(clamp(Number(event.target.value)))}
          onDoubleClick={() => onChange(param.default)}
        />
        <output>{formatValue(param, value)}</output>
        {reset}
      </div>
    );
  return (
    <div className={own ? 'fx-knob own' : 'fx-knob'}>
      <div
        className="fx-knob-dial"
        role="slider"
        tabIndex={0}
        aria-label={name}
        aria-valuemin={param.min}
        aria-valuemax={param.max}
        aria-valuenow={value}
        aria-valuetext={formatValue(param, value)}
        onPointerDown={(event) => {
          start.current = { y: event.clientY, value };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!start.current) return;
          const fine = event.shiftKey ? 0.2 : 1;
          onChange(clamp(start.current.value + ((start.current.y - event.clientY) / 160) * span * fine));
        }}
        onPointerUp={() => {
          start.current = null;
        }}
        onPointerCancel={() => {
          start.current = null;
        }}
        onDoubleClick={() => onChange(param.default)}
        onWheel={(event) => onChange(clamp(value - Math.sign(event.deltaY) * span * 0.02))}
        onKeyDown={(event) => {
          const by =
            event.key === 'ArrowUp' || event.key === 'ArrowRight'
              ? 0.01
              : event.key === 'ArrowDown' || event.key === 'ArrowLeft'
                ? -0.01
                : event.key === 'PageUp'
                  ? 0.1
                  : event.key === 'PageDown'
                    ? -0.1
                    : 0;
          if (by) {
            event.preventDefault();
            onChange(clamp(value + by * span));
          } else if (event.key === 'Home') onChange(param.min);
          else if (event.key === 'End') onChange(param.max);
        }}
      >
        <svg viewBox="0 0 56 56" aria-hidden="true">
          <path className="fx-knob-track" d={arc(-135, 135)} />
          {share > 0.001 && <path className="fx-knob-value" d={arc(-135, angle)} />}
          <line
            className="fx-knob-needle"
            x1="28"
            y1="28"
            x2={point(angle, 15).split(' ')[0]}
            y2={point(angle, 15).split(' ')[1]}
          />
        </svg>
      </div>
      <span>{name}</span>
      <output>{formatValue(param, value)}</output>
      {reset}
    </div>
  );
}

/** Settings of the chosen block: files, knobs and switches. */
function LinkEditor({
  index,
  link,
  info,
  last,
  library,
  busy,
  slider,
  compact,
  onChange,
  own,
  onReset,
  onResetAll,
  onMove,
  onRemove,
  onPickFile,
  scene,
  cabinet,
  realCab,
  mono,
  warning,
  windowOpen,
  onWindow,
  onScan,
  expression,
}: {
  expression?: ExpressionProps;
  /** A plugin from the PC is set in its window instead of with our knobs: why it is not heard here. */
  warning: string;
  windowOpen: boolean;
  onWindow: () => void;
  onScan?: () => void;
  slider?: boolean;
  /** Inside the opened block: the block's head already shows name and switch; moves go up/down. */
  compact?: boolean;
  index: number;
  link: LinkSpec;
  info: BuiltinInfo | undefined;
  last: boolean;
  library: Record<LibraryKind, LibraryItem[]>;
  busy: boolean;
  onChange: (patch: Partial<LinkSpec>) => void;
  /** Values the chosen scene changes (shown with a dot and a way back). */
  own: string[];
  onReset: (id: string) => void;
  /** Takes all the chosen scene's own values of this block back to the preset's. */
  onResetAll: () => void;
  onMove: (by: number) => void;
  onRemove: () => void;
  /** Opens the library's files for a slot of the block. */
  onPickFile: (slot: string) => void;
  /** The scene shown (1: the preset itself). */
  scene: number;
  /** The chosen amp model has a cabinet of its own: whether the cabinet block behind it is on. */
  cabinet: 'on' | 'off' | null;
  /** A real cabinet hangs on the output: the blocks are passed over, two in a row cannot be. */
  realCab: boolean;
  /** Whether left and right go out mixed into one: then ping-pong does not bounce. */
  mono: boolean;
}) {
  const on = !link.bypass;
  const name = link.external?.name ?? nativeText(info?.name ?? link.kind);
  const cat = category(link.kind);
  const value = (param: ParamInfo) => link.params?.[param.id] ?? param.default;
  const setParam = (id: string, v: number) => onChange({ params: { ...link.params, [id]: v } });
  const wah = link.kind === 'wah';
  const autoWah = wah && (link.params?.auto ?? 0) >= 0.5;
  const knobs = info?.params.filter(
    (param) =>
      !(wah && (param.id === 'position' || (param.id === 'sensitivity' && !autoWah))) &&
      !(link.kind === 'nam' && (param.id === 'size' || param.id === 'model')) &&
      !(link.kind === 'pitch' && param.id === 'semitones') &&
      !isSwitch(param),
  );
  return (
    <section
      className={['fx-editor', on ? '' : 'off', compact ? 'compact' : ''].filter(Boolean).join(' ')}
      aria-label={name}
      style={{ ['--fx-color' as string]: cat.color }}
    >
      <div className="fx-editor-head">
        {!compact && (
          <>
            <span className="fx-swatch" />
            <strong>{name}</strong>
            <small>
              {index + 1} · {cat.label}
            </small>
            <button className="button subtle" onClick={() => onChange({ bypass: on })}>
              <Power size={14} /> {on ? t('Switch off') : t('Switch on')}
            </button>
          </>
        )}
        <button
          className="icon-button"
          disabled={index === 0}
          aria-label={t('Move earlier')}
          title={t('Move earlier')}
          onClick={() => onMove(-1)}
        >
          {compact ? <ArrowUp size={14} /> : <ArrowLeft size={14} />}
        </button>
        <button
          className="icon-button"
          disabled={last}
          aria-label={t('Move later')}
          title={t('Move later')}
          onClick={() => onMove(1)}
        >
          {compact ? <ArrowDown size={14} /> : <ArrowRight size={14} />}
        </button>
        <button
          className="icon-button fx-editor-remove"
          aria-label={t('Remove {name}', { name })}
          title={t('Remove {name}', { name })}
          onClick={onRemove}
        >
          <Trash2 size={14} />
        </button>
      </div>
      {link.external && (
        <div className="fx-plugin">
          <small>{[link.external.vendor, pluginFormat(link.external)].filter(Boolean).join(' · ')}</small>
          {warning ? (
            <p className="fx-plugin-note">
              {warning}{' '}
              {onScan && (
                <button className="button subtle small" onClick={onScan}>
                  {t('Search for plugins')}
                </button>
              )}
            </p>
          ) : (
            <>
              <button className="button light" disabled={windowOpen} onClick={onWindow}>
                <ExternalLink size={14} /> {windowOpen ? t('Plugin window is open') : t('Open plugin window')}
              </button>
              {scene < 2 ? (
                <p className="muted">
                  {t(
                    'The plugin is set in its own window. What you change there is heard at once and kept in the chain when the window closes.',
                  )}
                </p>
              ) : (
                <p className="muted">
                  {own.length
                    ? t('This scene sets {n} plugin values of its own.', { n: own.length })
                    : t('Values turned in the window now apply to this scene only.')}{' '}
                  {own.length > 0 && (
                    <button className="button subtle small" onClick={onResetAll}>
                      {t('Use the preset’s values')}
                    </button>
                  )}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {!info && !link.external && <small className="sound-error">{t('Unknown effect')}</small>}
      {link.kind === 'nam' && (
        <AmpModels
          link={link}
          library={library.model}
          busy={busy}
          scene={scene}
          own={own.includes('model')}
          onChange={onChange}
          onReset={() => onReset('model')}
          onPickFile={onPickFile}
        />
      )}
      {cabinet && !(realCab && cabinet === 'on') && (
        <small className="muted">
          {cabinet === 'off'
            ? t('This amp model already has a cabinet, so the cabinet block behind it is off.')
            : t('This amp model already has a cabinet, but the cabinet block behind it is on: two in a row.')}
        </small>
      )}
      {info?.files
        .filter((slot) => link.kind !== 'nam' || !isAmpSlot(slot.id))
        .map((slot) => {
          const kind = kindOfSlot(slot.id);
          const path = link.files?.[slot.id];
          const item = library[kind].find((i) => isLibraryFile(i, path));
          return (
            <BlockFile
              key={slot.id}
              item={item}
              path={path}
              empty={kind === 'model' ? t('Choose an amp model') : t('Choose a cabinet')}
              busy={busy}
              onPick={() => onPickFile(slot.id)}
            />
          );
        })}
      {mono && link.kind === 'delay' && (link.params?.pingpong ?? 0) >= 0.5 && (
        <small className="muted">{t('Mono output is on: the repeats stay in the middle.')}</small>
      )}
      {wah && !autoWah && (
        <WahPedal
          position={link.params?.position ?? 50}
          onChange={(position) => setParam('position', position)}
          own={own.includes('position')}
          onReset={() => onReset('position')}
        />
      )}
      <div className="fx-switches">
        {info?.params.map((param) => {
          const v = value(param);
          if (link.kind === 'nam' && param.id === 'size')
            return (
              <div
                key={param.id}
                className="sound-segments"
                role="radiogroup"
                aria-label={nativeText(param.name)}
              >
                {[
                  [t('Lite'), 0],
                  [t('Full'), 100],
                ].map(([label, target]) => (
                  <button
                    key={label}
                    role="radio"
                    aria-checked={v >= 50 === (target === 100)}
                    className={v >= 50 === (target === 100) ? 'active' : ''}
                    onClick={() => setParam(param.id, target as number)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            );
          if (link.kind === 'delay' && param.id === 'time')
            return <TapButton key={param.id} onTime={(ms) => setParam(param.id, ms)} />;
          if (wah && param.id === 'auto')
            return (
              <div
                key={param.id}
                className="sound-segments wah-mode"
                role="radiogroup"
                aria-label={t('Mode')}
              >
                {[
                  [t('Pedal'), 0, t('The rocker or your expression pedal moves the wah.')],
                  [t('Auto-wah'), 1, t('The harder you pick, the further the wah opens.')],
                ].map(([label, target, hint]) => (
                  <button
                    key={label}
                    role="radio"
                    title={hint as string}
                    aria-checked={autoWah === (target === 1)}
                    className={autoWah === (target === 1) ? 'active' : ''}
                    onClick={() => setParam(param.id, target as number)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            );
          // With the auto-wah no foot is on the pedal.
          if (autoWah && param.id === 'heelOff') return null;
          if (link.kind === 'pitch' && param.id === 'mode')
            return (
              <div key={param.id} className="sound-segments" role="radiogroup" aria-label={t('Mode')}>
                {[
                  [t('Single notes'), 0, t('Finds the note first: very little latency, firm attack.')],
                  [t('Chords'), 1, t('Moves every frequency: works with chords, about 20 ms latency.')],
                ].map(([label, target, hint]) => (
                  <button
                    key={label}
                    role="radio"
                    title={hint as string}
                    aria-checked={v >= 0.5 === (target === 1)}
                    className={v >= 0.5 === (target === 1) ? 'active' : ''}
                    onClick={() => setParam(param.id, target as number)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            );
          if (link.kind === 'pitch' && param.id === 'semitones')
            return (
              <div key={param.id} className="pitch-shift">
                <div className="pitch-stepper">
                  <button
                    aria-label={t('One semitone down')}
                    disabled={v <= param.min}
                    onClick={() => setParam(param.id, Math.max(param.min, Math.round(v) - 1))}
                  >
                    −
                  </button>
                  <output>{shiftLabel(v)}</output>
                  <button
                    aria-label={t('One semitone up')}
                    disabled={v >= param.max}
                    onClick={() => setParam(param.id, Math.min(param.max, Math.round(v) + 1))}
                  >
                    +
                  </button>
                </div>
                <small>{capoHint(v)}</small>
              </div>
            );
          if (isSwitch(param))
            return (
              <label key={param.id} className="sound-check">
                <input
                  type="checkbox"
                  checked={v >= 0.5}
                  onChange={(event) => setParam(param.id, event.target.checked ? 1 : 0)}
                />
                {nativeText(param.name)}
              </label>
            );
          return null;
        })}
      </div>
      {!!knobs?.length && (
        <div className={slider ? 'fx-knobs sliders' : 'fx-knobs'}>
          {knobs.map((param) => (
            <Knob
              key={param.id}
              slider={slider}
              param={param}
              value={value(param)}
              onChange={(v) => setParam(param.id, v)}
              own={own.includes(param.id)}
              onReset={() => onReset(param.id)}
            />
          ))}
        </div>
      )}
      {wah && !autoWah && expression && <ExpressionPedalRow expression={expression} />}
    </section>
  );
}

/** A block's file: what it is, choosing another from the library, and what is known about it. */
function BlockFile({
  item,
  path,
  no,
  empty,
  busy,
  sounds,
  onSound,
  onPick,
}: {
  item: LibraryItem | undefined;
  path: string | undefined;
  /** Its number, among several amp models. */
  no?: number;
  /** What an empty slot says. */
  empty: string;
  busy: boolean;
  /** Among several amp models: whether this one sounds, and letting it. */
  sounds?: boolean;
  onSound?: () => void;
  onPick: () => void;
}) {
  const fileName = path
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/\.(nam|wav)$/i, '');
  const text = (
    <span className="library-name">
      <strong>
        {no && `${no} · `}
        {item?.name ?? (path ? t('Missing file') : empty)}
      </strong>
      {(item || path) && <small>{item ? libraryLabel(item) : fileName}</small>}
    </span>
  );
  const swap = t('Choose another file for “{name}”', { name: item?.name ?? t('Missing file') });
  return (
    <div className="block-file">
      {onSound ? (
        <button
          role="radio"
          aria-checked={!!sounds}
          className={sounds ? 'tone-row on' : 'tone-row'}
          onClick={onSound}
        >
          {text}
        </button>
      ) : (
        <button className="tone-row" aria-haspopup="dialog" disabled={busy} onClick={onPick}>
          {text}
        </button>
      )}
      {path && (
        <button
          className="icon-button"
          aria-label={swap}
          title={t('Another file from the library')}
          aria-haspopup="dialog"
          disabled={busy}
          onClick={onPick}
        >
          <ArrowLeftRight size={16} />
        </button>
      )}
      {item && <LibraryInfoButton item={item} />}
    </div>
  );
}

/**
 * The amp models of a NAM block: up to eight, all loaded with the preset, and which one sounds.
 * Files belong to the preset; the choice is a value, so each scene can pick another model and
 * switching loads nothing.
 */
function AmpModels({
  link,
  library,
  busy,
  scene,
  own,
  onChange,
  onReset,
  onPickFile,
}: {
  link: LinkSpec;
  library: LibraryItem[];
  busy: boolean;
  scene: number;
  own: boolean;
  onChange: (patch: Partial<LinkSpec>) => void;
  onReset: () => void;
  onPickFile: (slot: string) => void;
}) {
  const loaded = ampModels(link);
  const chosen = Math.round(link.params?.model ?? 1);
  const many = loaded.length > 1;
  const free = Array.from({ length: AMP_MODELS }, (_, i) => i + 1).find((n) => !loaded.includes(n));
  const file = (n: number) => {
    const path = link.files?.[ampSlot(n)];
    return (
      <BlockFile
        key={n}
        item={library.find((i) => isLibraryFile(i, path))}
        path={path}
        no={many ? n : undefined}
        empty={t('Choose an amp model')}
        busy={busy}
        sounds={n === chosen}
        onSound={many ? () => onChange({ params: { ...link.params, model: n } }) : undefined}
        onPick={() => onPickFile(ampSlot(n))}
      />
    );
  };
  return (
    <div className="amp-models">
      {many ? (
        <>
          <div className="amp-models-head">
            <span>
              {scene < 2
                ? t('Sounds in the preset (scene 1)')
                : own
                  ? t('Sounds in scene {n}', { n: scene })
                  : t('Sounds in scene {n}, as in scene 1', { n: scene })}
            </span>
            {own && (
              <button className="button subtle small" onClick={onReset}>
                <RotateCcw size={12} /> {t('As in scene 1')}
              </button>
            )}
          </div>
          <div className="amp-models" role="radiogroup" aria-label={t('Amp model of this scene')}>
            {loaded.map(file)}
          </div>
        </>
      ) : (
        file(loaded[0] ?? 1)
      )}
      {loaded.length > 0 && free && (
        <button
          className="button subtle small amp-model-add"
          disabled={busy}
          onClick={() => onPickFile(ampSlot(free))}
        >
          + {t('Another amp model')}
        </button>
      )}
    </div>
  );
}

/** Tap tempo for a delay: from the second tap on, sets the time to the beat tapped. */
function TapButton({ onTime }: { onTime: (ms: number) => void }) {
  const tapper = useRef(createTapper());
  return (
    <button
      className="button subtle small"
      title={t('Tap the beat at least twice: sets the delay time')}
      onClick={() => {
        const ms = tapper.current();
        if (ms) onTime(ms);
      }}
    >
      <Hand size={13} /> {t('Tap')}
    </button>
  );
}

/** The 99 places for the shown guitar preset: a tap moves it there; a taken place swaps. */
function PlaceMover({
  presets,
  current,
  busy,
  onPlace,
}: {
  presets: Preset[];
  current: Preset;
  busy: boolean;
  onPlace: (to: number) => void;
}) {
  const byPlace = new Map<number, Preset>();
  for (const p of guitarBank(presets)) if (p.number) byPlace.set(p.number, p);
  const mine = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    mine.current?.scrollIntoView({ block: 'center' });
  }, []);
  return (
    <div className="fx-sheet-body fx-mover">
      <small className="muted">{t('Tap the new place. A taken place swaps.')}</small>
      <ol className="fx-bank-list">
        {Array.from({ length: PLACES }, (_, i) => i + 1).map((n) => {
          const p = byPlace.get(n);
          const here = p?.id === current.id;
          return (
            <li key={n}>
              <button
                ref={here ? mine : undefined}
                className={['fx-bank-item', here ? 'current' : '', p ? '' : 'free'].join(' ')}
                aria-current={here ? 'true' : undefined}
                disabled={busy || here}
                onClick={() => onPlace(n)}
              >
                <span className="fx-bank-no">{String(n).padStart(2, '0')}</span>
                <span>{p ? p.name : t('free')}</span>
                {here ? (
                  <small className="fx-mover-note">{t('here now')}</small>
                ) : (
                  p && <small className="fx-mover-note">{t('swap')}</small>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      {!current.number && (
        <small className="muted">{t('“{name}” has no place yet.', { name: current.name })}</small>
      )}
      <small className="muted">
        {t('A MIDI program change calls up the preset on its place (Settings › MIDI).')}
      </small>
    </div>
  );
}
