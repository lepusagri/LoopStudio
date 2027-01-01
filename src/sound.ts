import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { loadAudioSettings, type AudioSettings } from './nativeAudio';
import type { NativeEngine } from './nativeEngine';
import { t } from './i18n';
import {
  applyScene,
  normalizeScenes,
  presetAt,
  SCENE_COUNT,
  sceneUsed,
  stepBank,
  stepScene,
  type Scene,
} from './presetBank';
import type { Tone } from './tones';
import { createTapper, withDelayTime } from './tapTempo';
import { useIdleEngine } from './useIdleEngine';

/**
 * Effects: presets and the library of amp models and impulse responses (Rust:
 * `native_audio/fx`). Guitar and vocals each have their own chain on their own input; a loop
 * chooses one preset per role, the project has a default for loops without one.
 */
export type Role = 'guitar' | 'vocals';
export const ROLES: Role[] = ['guitar', 'vocals'];
export function roleName(role: Role): string {
  return role === 'guitar' ? t('Guitar') : t('Vocals');
}

/** Names of the built-in plugins, their parameters and files as the native side sends them. */
const NATIVE_TEXTS: Record<string, () => string> = {
  'Noise gate': () => t('Noise gate'),
  'Amp (NAM)': () => t('Amp (NAM)'),
  Cabinet: () => t('Cabinet'),
  EQ: () => t('EQ'),
  Compressor: () => t('Compressor'),
  Reverb: () => t('Reverb'),
  'Wah-wah': () => t('Wah-wah'),
  Position: () => t('Position'),
  Resonance: () => t('Resonance'),
  Sensitivity: () => t('Sensitivity'),
  'Auto-wah': () => t('Auto-wah'),
  'Off at the heel': () => t('Off at the heel'),
  Chorus: () => t('Chorus'),
  Delay: () => t('Delay'),
  Rate: () => t('Rate'),
  Depth: () => t('Depth'),
  Time: () => t('Time'),
  Feedback: () => t('Feedback'),
  Tone: () => t('Tone'),
  Modulation: () => t('Modulation'),
  'Ping-pong': () => t('Ping-pong'),
  Threshold: () => t('Threshold'),
  Release: () => t('Release'),
  Input: () => t('Input'),
  Output: () => t('Output'),
  Size: () => t('Size'),
  'Normalize level': () => t('Normalize level'),
  Level: () => t('Level'),
  Bass: () => t('Bass'),
  Mid: () => t('Mid'),
  Treble: () => t('Treble'),
  Ratio: () => t('Ratio'),
  Attack: () => t('Attack'),
  Makeup: () => t('Makeup'),
  Mix: () => t('Mix'),
  'Room size': () => t('Room size'),
  Damping: () => t('Damping'),
  'Amp model': () => t('Amp model'),
  'Impulse response': () => t('Impulse response'),
  'Pitch (virtual capo)': () => t('Pitch (virtual capo)'),
  Shift: () => t('Shift'),
  'Fine tune': () => t('Fine tune'),
  Chords: () => t('Chords'),
};
/** A name from the native side in the interface language. */
/** Most amp models in one NAM block: one for each scene. */
export const AMP_MODELS = 8;
/** The file slot of amp model `n` (1 to 8): "model", "model2" … "model8". */
export function ampSlot(n: number): string {
  return n === 1 ? 'model' : `model${n}`;
}
/** Whether a file slot holds an amp model (else an impulse response). */
export function isAmpSlot(slot: string): boolean {
  return /^model\d?$/.test(slot);
}
/** Which amp model (1 to 8) a file slot holds; 0 for an impulse response. */
export function ampModelOf(slot: string): number {
  return isAmpSlot(slot) ? Number(slot.slice(5) || 1) : 0;
}
/** Numbers of the amp models a NAM block holds, in order. */
export function ampModels(link: Pick<LinkSpec, 'files'>): number[] {
  const list: number[] = [];
  for (let n = 1; n <= AMP_MODELS; n++) if (link.files?.[ampSlot(n)]) list.push(n);
  return list;
}

export function nativeText(text: string): string {
  return NATIVE_TEXTS[text]?.() ?? text;
}

export type ParamInfo = { id: string; name: string; min: number; max: number; default: number; unit: string };
export type FileSlot = { id: string; name: string; extensions: string[] };
export type BuiltinInfo = {
  kind: string;
  name: string;
  stereo: boolean;
  params: ParamInfo[];
  files: FileSlot[];
};
export type LinkSpec = {
  kind: string;
  bypass?: boolean;
  params?: Record<string, number>;
  /** Library files by slot ("model", "ir"): absolute paths. */
  files?: Record<string, string>;
  /** A plugin installed on the PC (kind "vst3" or "au") instead of a built-in effect. */
  external?: PluginRef;
  /** The plugin's own settings (Base64), changed in its own window. */
  state?: string;
  /** Names the link while it runs, so that its plugin window can be opened. */
  id?: string;
};
/** A VST3 effect on the PC or an Audio Unit on the Mac (Rust: `fx/external`). */
export type PluginRef = { format: string; path: string; classId: string; name: string; vendor: string };
export type FoundPlugin = { plugin: PluginRef; categories: string };
/** One plugin file as last looked at; `error` says why it could not be read. */
export type ScannedFile = { path: string; modified: number; found: FoundPlugin[]; error: string };
export type PluginList = { supported: boolean; files: ScannedFile[]; folders: string[] };
export type ChainSpec = { links: LinkSpec[]; levelDb?: number };
export type Preset = {
  id: string;
  name: string;
  role: Role;
  chain: ChainSpec;
  /** Guitar presets: the place from 1 to 99 that MIDI program changes call up. */
  number?: number;
  /** Scenes 1 to 8 (see presetBank.ts); scene 1 is the preset itself. */
  scenes?: Scene[];
};
export type LibraryKind = 'model' | 'ir';
/** Where the user sorted a file: a pedal, an amp without or with its cabinet, a cabinet. */
export type LibraryCategory = 'pedal' | 'head' | 'rig' | 'cab';
export type LibraryItem = {
  id: string;
  name: string;
  kind: LibraryKind;
  detail: string;
  category: LibraryCategory | null;
  /** Amp models: the tone the user chose, else what was measured (null: cannot be judged). */
  tone?: Tone | null;
  heard?: Tone | null;
  measured?: boolean;
  file: string;
};
/** What an amp model's file says about itself, as written there; much of it may be missing. */
export type FileFacts = {
  name: string | null;
  gear: string | null;
  modeledBy: string | null;
  gearType: string | null;
  toneType: string | null;
  /** YYYY-MM-DD */
  date: string | null;
  trainer: string | null;
  gain: number | null;
  loudness: number | null;
  esr: number | null;
};
/** A file that can go into the library: a chosen one, or one inside a chosen ZIP file. */
export type LibraryCandidate = {
  path: string;
  /** Its place in the ZIP file. */
  entry: number | null;
  name: string;
  kind: LibraryKind;
  category: LibraryCategory | null;
  known: boolean;
  /** Too long for an impulse response. */
  long: boolean;
};
/** Preset ids by role and the guitar preset's scene; a missing role falls back to the project's default. */
export type LoopSound = { guitar?: string; vocals?: string; scene?: number };
/** Device input (0 = input 1) of each role; null: the role has no input. */
export type RoleInputs = Record<Role, number | null>;
export type InputChain = { input: number; chain: ChainSpec };

const PRESETS_CHANGED = 'loopstudio-fx-presets';
const LIBRARY_CHANGED = 'loopstudio-fx-library';
const INPUTS_CHANGED = 'loopstudio-fx-inputs';
const PREVIEW = 'loopstudio-fx-preview';
const INPUTS_KEY = 'loopstudio.fx.inputs';

function emit(name: string, detail?: unknown) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(name, { detail }));
}

let builtins: Promise<BuiltinInfo[]> | null = null;
export function loadBuiltins(): Promise<BuiltinInfo[]> {
  if (!isTauri()) return Promise.resolve([]);
  builtins ??= invoke<BuiltinInfo[]>('native_fx_builtins').catch(() => {
    builtins = null;
    return [];
  });
  return builtins;
}
export async function loadPresets(): Promise<Preset[]> {
  if (!isTauri()) return [];
  const presets = await invoke<Preset[]>('fx_presets');
  return presets.map((preset) => ({ ...preset, scenes: normalizeScenes(preset.scenes) }));
}
export async function savePreset(preset: Preset): Promise<Preset> {
  const saved = await invoke<Preset>('fx_preset_save', { preset });
  emit(PRESETS_CHANGED);
  return saved;
}
/**
 * How the chains sound, measured: "clean", "edge", "crunch" or "highgain" by how much they
 * distort; null where nothing can be said (no amp model that is on, a plugin, a missing file).
 */
export async function measureTones(chains: ChainSpec[]): Promise<(Tone | null)[]> {
  if (!isTauri() || !chains.length) return chains.map(() => null);
  return invoke<(Tone | null)[]>('fx_tones', { chains });
}
export async function deletePreset(id: string): Promise<void> {
  await invoke('fx_preset_delete', { id });
  emit(PRESETS_CHANGED);
}
export async function loadLibrary(): Promise<LibraryItem[]> {
  return isTauri() ? invoke<LibraryItem[]>('fx_library') : [];
}
/**
 * Whether a file named in a chain is this library file. Compared by file name (`<id>.nam`,
 * `<id>.wav`): on iOS the app's folder moves between installs, so saved paths go stale.
 */
export function isLibraryFile(item: LibraryItem, path: string | undefined): boolean {
  if (!path) return false;
  const name = (file: string) => file.split(/[\\/]/).pop();
  return item.file === path || name(item.file) === name(path);
}

/** What the library's amp models say about themselves, by id. */
export async function loadFileFacts(): Promise<Record<string, FileFacts>> {
  return isTauri() ? invoke('fx_library_facts') : {};
}

/** What the chosen files, ZIP files too, hold for the library; nothing is imported yet. */
export async function scanForLibrary(
  files: { path: string; name?: string }[],
): Promise<{ files: LibraryCandidate[]; failed: string[] }> {
  return invoke('fx_library_scan', { files });
}
/** Imports files of a scan, each into its category; answers with those that could not be used. */
export async function addToLibrary(files: LibraryCandidate[]): Promise<string[]> {
  const failed = await invoke<string[]>('fx_library_add', { files });
  emit(LIBRARY_CHANGED);
  return failed;
}
export async function sortInLibrary(id: string, category: LibraryCategory): Promise<void> {
  await invoke('fx_library_sort', { id, category });
  emit(LIBRARY_CHANGED);
}
/** Says how an amp model sounds; null: as measured. */
export async function tellLibraryTone(id: string, tone: Tone | null): Promise<void> {
  await invoke('fx_library_tell', { id, tone });
  emit(LIBRARY_CHANGED);
}
/** Measures an amp model of the library and keeps what it sounds like. */
export async function hearLibraryFile(id: string): Promise<void> {
  await invoke('fx_library_hear', { id });
  emit(LIBRARY_CHANGED);
}
export async function removeFromLibrary(id: string): Promise<void> {
  await invoke('fx_library_remove', { id });
  emit(LIBRARY_CHANGED);
}

/** Presets and library changed outside the Sound page (an import): everything reloads them. */
export function soundChangedElsewhere() {
  emit(PRESETS_CHANGED);
  emit(LIBRARY_CHANGED);
}

/** While the Sound page is open, its unsaved chain for `role` is heard instead of the preset. */
export function previewChain(role: Role, chain: ChainSpec | null) {
  emit(PREVIEW, { role, chain });
}

/** Validates a stored loop or project sound; undefined when it names nothing. */
export function normalizeLoopSound(value: unknown): LoopSound | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const sound: LoopSound = {};
  for (const role of ROLES) {
    const id = v[role];
    if (typeof id === 'string' && id && id.length <= 100) sound[role] = id;
  }
  const scene = v.scene;
  if (typeof scene === 'number' && Number.isInteger(scene) && scene > 1 && scene <= SCENE_COUNT)
    sound.scene = scene;
  return sound.guitar || sound.vocals || sound.scene ? sound : undefined;
}

/** The presets that hold for a loop: its own, else the project's. */
export function soundFor(loop: LoopSound | undefined, project: LoopSound | undefined): LoopSound {
  const sound: LoopSound = {};
  for (const role of ROLES) {
    const id = loop?.[role] ?? project?.[role];
    if (id) sound[role] = id;
  }
  // A loop with its own guitar preset does not take the scene of the project's.
  const scene = loop?.scene ?? (loop?.guitar ? undefined : project?.scene);
  if (scene) sound.scene = scene;
  return sound;
}

/** `sound` with `role` set to `id` (none: removed); undefined when nothing is left. */
export function withRole(sound: LoopSound | undefined, role: Role, id: string | null): LoopSound | undefined {
  // Another guitar preset starts at its scene 1.
  const scene = role === 'guitar' ? undefined : sound?.scene;
  return normalizeLoopSound({ ...sound, [role]: id ?? undefined, scene });
}

/** `sound` with the guitar preset's scene `n` (1: the preset itself). */
export function withScene(sound: LoopSound | undefined, n: number): LoopSound | undefined {
  return normalizeLoopSound({ ...sound, scene: n > 1 ? n : undefined });
}

/**
 * The chains the engine gets: one per role that has an input, a chain and is not bypassed.
 * `tapMs`: a delay time tapped by MIDI, for the guitar's delays.
 */
export function engineChains(
  presets: Preset[],
  chosen: LoopSound,
  inputs: RoleInputs,
  bypass: Partial<Record<Role, boolean>>,
  preview: Partial<Record<Role, ChainSpec | null>>,
  tapMs?: number,
): InputChain[] {
  const chains: InputChain[] = [];
  for (const role of ROLES) {
    const input = inputs[role];
    if (input === null || bypass[role] || chains.some((c) => c.input === input)) continue;
    const preset = presets.find((p) => p.id === chosen[role] && p.role === role);
    const scene = role === 'guitar' ? chosen.scene : undefined;
    let chain = preview[role] ?? (preset && applyScene(preset.chain, preset.scenes, scene));
    if (chain && role === 'guitar' && tapMs) chain = withDelayTime(chain, tapMs);
    if (chain && chain.links.some((link) => !link.bypass)) chains.push({ input, chain });
  }
  return chains;
}

/**
 * The chains worth keeping ready in the engine: those heard now first, then those of the other
 * loops (bypass aside, so that switching a role back on is quick too), each once.
 */
export function chainsToPrepare(presets: Preset[], sounds: LoopSound[], inputs: RoleInputs): ChainSpec[] {
  const list: ChainSpec[] = [];
  const keys = new Set<string>();
  for (const sound of sounds) {
    for (const { chain } of engineChains(presets, sound, inputs, {}, {})) {
      const key = JSON.stringify(chain);
      if (keys.has(key)) continue;
      keys.add(key);
      list.push(chain);
    }
  }
  return list;
}

/** The same when nothing was on: else the failed input would be tried over and over. */
const allOff = (old: Partial<Record<Role, boolean>>) => (ROLES.some((role) => old[role]) ? {} : old);
/** The inputs to hear live: those of the roles switched on, each once. */
export function monitorInputs(monitor: Partial<Record<Role, boolean>>, inputs: RoleInputs): number[] {
  const list: number[] = [];
  for (const role of ROLES) {
    const input = inputs[role];
    if (monitor[role] && input !== null && !list.includes(input)) list.push(input);
  }
  return list;
}

/** "Gate › Amp › Cabinet" for the links that are on. */
export function chainSummary(chain: ChainSpec | undefined, infos: BuiltinInfo[]): string {
  if (!chain) return '';
  return chain.links
    .filter((link) => !link.bypass)
    .map((link) => linkName(link, infos))
    .join(' › ');
}

/** A link's name: the plugin's, or the built-in effect's in the interface language. */
export function linkName(link: LinkSpec, infos: BuiltinInfo[]): string {
  if (link.external) return link.external.name;
  return nativeText(infos.find((info) => info.kind === link.kind)?.name ?? link.kind);
}

/** The pitch block's shift in semitones, as shown: "−1 st". */
export function shiftLabel(semitones: number): string {
  const n = Math.round(semitones);
  return `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)} st`;
}
/** What a guitar in standard tuning sounds like with the pitch block at `semitones`. */
export function capoHint(semitones: number): string {
  const n = Math.round(semitones);
  if (n === 0) return t('No shift');
  if (n === 12) return t('An octave up');
  if (n === -12) return t('An octave down');
  if (n > 0) return t('Like a capo at fret {n}', { n });
  const tunings: Record<number, string> = {
    [-1]: t('E♭ standard'),
    [-2]: t('D standard'),
    [-3]: t('C♯ standard'),
    [-4]: t('C standard'),
    [-5]: t('B standard'),
  };
  return tunings[n] ?? t('{n} semitones down', { n: -n });
}
/** The pitch block in the signal path: "−1 st · chords". */
export function pitchSummary(params: Record<string, number> | undefined): string {
  const mode = (params?.mode ?? 1) >= 0.5 ? t('Chords') : t('Single notes');
  return `${shiftLabel(params?.semitones ?? 0)} · ${mode}`;
}

const PLUGIN_FOLDERS_KEY = 'loopstudio.fx.pluginFolders';
/** Folders to look in besides the usual VST3 folders. */
export function pluginFolders(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PLUGIN_FOLDERS_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return [];
  }
}
export function setPluginFolders(folders: string[]) {
  try {
    localStorage.setItem(PLUGIN_FOLDERS_KEY, JSON.stringify(folders));
  } catch {
    // Without storage the folder is only searched this time.
  }
}
const NO_PLUGINS: PluginList = { supported: false, files: [], folders: [] };
/** The plugins found when last looked for (without looking again). */
export async function loadPlugins(): Promise<PluginList> {
  if (!isTauri()) return NO_PLUGINS;
  return invoke<PluginList>('fx_plugins').catch(() => NO_PLUGINS);
}
/** Looks for plugins; `again` opens unchanged files again too. Each file in a process of its own. */
export function scanPlugins(again = false): Promise<PluginList> {
  return invoke<PluginList>('fx_plugins_scan', { folders: pluginFolders(), again });
}
/** Every effect found, by name. */
export function foundPlugins(list: PluginList): FoundPlugin[] {
  return list.files.flatMap((file) => file.found).sort((a, b) => a.plugin.name.localeCompare(b.plugin.name));
}
/** The plugin's kind for the list ("Reverb"), from its own categories ("Fx|Reverb"). */
export function pluginKind(categories: string): string {
  const parts = categories.split('|').filter((c) => c && c !== 'Fx');
  return parts[0] ?? t('Effect');
}
/** Whether `plugin` was found on this PC (by its class; the path may differ between PCs). */
export function pluginInstalled(list: PluginList, plugin: PluginRef): boolean {
  return list.files.some((file) => file.found.some((f) => f.plugin.classId === plugin.classId));
}
/** The plugin's format for display ("VST3", "AU"). */
export function pluginFormat(plugin: PluginRef): string {
  return plugin.format === 'au' ? 'AU' : 'VST3';
}
/** A new link for a plugin from the PC. */
export function newPluginLink(plugin: PluginRef): LinkSpec {
  return { kind: plugin.format === 'au' ? 'au' : 'vst3', external: plugin, id: crypto.randomUUID() };
}
/** What was changed in a plugin's window: its new state and the values turned there. */
export type PluginWindowResult = {
  state: string;
  edits: { id: number; value: number; before: number }[];
};
/**
 * Opens the plugin's own window, showing `params` (the values the shown scene sets); answers
 * when it closes, with what was changed there.
 */
export function openPluginWindow(
  link: LinkSpec,
  params?: Record<string, number>,
): Promise<PluginWindowResult | null> {
  return invoke<PluginWindowResult | null>('fx_plugin_window', {
    id: link.id ?? '',
    plugin: link.external,
    state: link.state ?? null,
    params: params ?? null,
  });
}

/** The settings of a running plugin as they are now (Base64); null when it is not running. */
export function pluginState(id: string): Promise<string | null> {
  return invoke<string | null>('fx_plugin_state', { id });
}

/** A new link of `info` with its defaults. */
export function newLink(info: BuiltinInfo): LinkSpec {
  return { kind: info.kind, params: Object.fromEntries(info.params.map((p) => [p.id, p.default])) };
}

/** The inputs chosen for the roles; without a choice the first two recorded inputs. */
export function roleInputs(settings: Pick<AudioSettings, 'inputs'>, stored: unknown): RoleInputs {
  const choice = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<Role, unknown>>;
  const pick = (role: Role, fallback: number | undefined): number | null => {
    const value = choice[role];
    if (value === null) return null;
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 64) return value;
    return fallback ?? null;
  };
  return { guitar: pick('guitar', settings.inputs[0]), vocals: pick('vocals', settings.inputs[1]) };
}
function storedInputs(): unknown {
  try {
    return JSON.parse(localStorage.getItem(INPUTS_KEY) ?? 'null');
  } catch {
    return null;
  }
}
export function saveRoleInputs(inputs: RoleInputs) {
  try {
    localStorage.setItem(INPUTS_KEY, JSON.stringify(inputs));
  } catch {
    // Without storage the choice lasts for this session.
  }
  emit(INPUTS_CHANGED);
}

/** Tells the app that the audio settings were saved (they hold the inputs, mono, the cabinet). */
export const audioSettingsSaved = () => emit(INPUTS_CHANGED);

/** Presets, built-in plugins, the library and the role inputs, kept current across the app. */
export function useFx() {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [infos, setInfos] = useState<BuiltinInfo[]>([]);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [settings, setSettings] = useState<AudioSettings | null>(null);
  const [stored, setStored] = useState<unknown>(storedInputs);
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    const presetsNow = () =>
      void loadPresets().then(
        (p) => alive && setPresets(p),
        () => {},
      );
    const libraryNow = () =>
      void loadLibrary().then(
        (l) => alive && setLibrary(l),
        () => {},
      );
    const inputsNow = () => {
      setStored(storedInputs());
      void loadAudioSettings().then(
        (s) => alive && setSettings(s),
        () => {},
      );
    };
    presetsNow();
    libraryNow();
    inputsNow();
    void loadBuiltins().then((b) => alive && setInfos(b));
    window.addEventListener(PRESETS_CHANGED, presetsNow);
    window.addEventListener(LIBRARY_CHANGED, libraryNow);
    window.addEventListener(INPUTS_CHANGED, inputsNow);
    // Audio settings changed elsewhere in the app are picked up when the window gets focus.
    window.addEventListener('focus', inputsNow);
    return () => {
      alive = false;
      window.removeEventListener(PRESETS_CHANGED, presetsNow);
      window.removeEventListener(LIBRARY_CHANGED, libraryNow);
      window.removeEventListener(INPUTS_CHANGED, inputsNow);
      window.removeEventListener('focus', inputsNow);
    };
  }, []);
  const inputs = useMemo(() => roleInputs(settings ?? { inputs: [0] }, stored), [settings, stored]);
  return { presets, infos, library, settings, inputs };
}

/**
 * The sound of the practice room: which presets hold now, bypass per role, and the chains sent
 * to the native engine (takes run through the chain of their input).
 */
export function useSound({
  engine: songEngine,
  idleEngine = false,
  loopSound,
  loopSounds,
  projectSound,
  songKey,
  loopKey,
  keepAcrossLoops,
  hearGuitar = false,
  onError,
}: {
  /** The open song's native engine. */
  engine: NativeEngine | null;
  /** Without a song's engine: whether monitoring may open an engine of its own (no song). */
  idleEngine?: boolean;
  loopSound: LoopSound | undefined;
  /** The sounds of all the song's loops, to have their chains ready. */
  loopSounds: (LoopSound | undefined)[];
  projectSound: LoopSound | undefined;
  /** The open song and the selected loop: a preset or scene called up by MIDI holds until they change. */
  songKey: string | undefined;
  loopKey: string | undefined;
  /** A preset or scene called up by MIDI holds over loop changes, until the song changes. */
  keepAcrossLoops: boolean;
  /** A game wants the guitar heard, whatever the switch says; afterwards the switch counts again. */
  hearGuitar?: boolean;
  onError: (message: string) => void;
}) {
  const fx = useFx();
  // Monitoring starts off with every song: hearing yourself is switched on deliberately.
  const [monitor, setMonitor] = useState<Partial<Record<Role, boolean>>>({});
  const monitorWanted = ROLES.some((role) => monitor[role]);
  const idle = useIdleEngine(!songEngine && idleEngine && monitorWanted, onError);
  const engine = songEngine ?? idle;
  const [bypass, setBypass] = useState<Partial<Record<Role, boolean>>>({});
  const [preview, setPreview] = useState<Partial<Record<Role, ChainSpec | null>>>({});
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ role: Role; chain: ChainSpec | null }>).detail;
      setPreview((old) => ({ ...old, [detail.role]: detail.chain }));
    };
    window.addEventListener(PREVIEW, listener);
    return () => window.removeEventListener(PREVIEW, listener);
  }, []);
  const fromLoop = useMemo(() => soundFor(loopSound, projectSound), [loopSound, projectSound]);
  // What MIDI called up, for the song (and loop) it was called up in.
  const pickKey = keepAcrossLoops ? `${songKey}` : `${songKey}|${loopKey}`;
  /** Counts calls: of a MIDI pick and a scene mark, the later one counts. */
  const order = useRef(0);
  const [pick, setPickState] = useState<{ key: string; preset?: string; scene?: number; at?: number }>({
    key: '',
  });
  const setPick = useCallback(
    (next: { key: string; preset?: string; scene?: number }) =>
      setPickState({ ...next, at: ++order.current }),
    [],
  );
  const picked = pick.key === pickKey && (!!pick.preset || !!pick.scene);
  // The scene mark in effect while the song plays; it holds until the loop changes.
  const markKey = `${songKey}|${loopKey}`;
  const [mark, setMarkState] = useState<{ key: string; preset?: string; scene: number; at: number }>({
    key: '',
    scene: 1,
    at: 0,
  });
  const marked = mark.key === markKey && (!picked || mark.at > (pick.at ?? 0));
  const applyMark = useCallback(
    (next: { preset?: string; scene: number } | null) =>
      setMarkState(
        next
          ? { key: markKey, preset: next.preset, scene: next.scene, at: ++order.current }
          : { key: '', scene: 1, at: 0 },
      ),
    [markKey],
  );
  const chosen = useMemo((): LoopSound => {
    if (marked) {
      const known = !!mark.preset && fx.presets.some((p) => p.id === mark.preset && p.role === 'guitar');
      const guitar = known ? mark.preset : fromLoop.guitar;
      return { ...fromLoop, guitar, scene: mark.scene > 1 ? mark.scene : undefined };
    }
    if (!picked) return fromLoop;
    const guitar = pick.preset ?? fromLoop.guitar;
    const scene = pick.scene ?? (pick.preset ? undefined : fromLoop.scene);
    return { ...fromLoop, guitar, scene: scene && scene > 1 ? scene : undefined };
  }, [marked, mark, fx.presets, picked, pick, fromLoop]);
  const guitarPreset = fx.presets.find((p) => p.id === chosen.guitar && p.role === 'guitar');
  /** MIDI: the guitar preset on place `number`; false when the place is empty. */
  const pickNumber = useCallback(
    (number: number) => {
      const preset = presetAt(fx.presets, number);
      if (preset) setPick({ key: pickKey, preset: preset.id });
      return !!preset;
    },
    [fx.presets, pickKey, setPick],
  );
  const pickScene = useCallback(
    (n: number) => {
      if (!guitarPreset || !sceneUsed(guitarPreset.scenes, n)) return false;
      // The preset stays as it is (called up by MIDI or by a scene mark).
      setPick({
        key: pickKey,
        preset: chosen.guitar !== fromLoop.guitar ? chosen.guitar : undefined,
        scene: n,
      });
      return true;
    },
    [guitarPreset, pickKey, setPick, chosen.guitar, fromLoop.guitar],
  );
  const stepGuitarPreset = useCallback(
    (by: 1 | -1) => {
      const next = stepBank(fx.presets, chosen.guitar, by);
      if (next) setPick({ key: pickKey, preset: next.id });
    },
    [fx.presets, chosen.guitar, pickKey, setPick],
  );
  const stepGuitarScene = useCallback(
    (by: 1 | -1) => {
      if (guitarPreset) pickScene(stepScene(guitarPreset, chosen.scene, by));
    },
    [guitarPreset, chosen.scene, pickScene],
  );
  const clearPick = useCallback(() => setPick({ key: '' }), [setPick]);
  // A delay time tapped by MIDI holds for the song.
  const [tapped, setTapped] = useState<{ key: string; ms: number }>({ key: '', ms: 0 });
  const tapper = useRef(createTapper());
  const tapDelay = useCallback(() => {
    const ms = tapper.current();
    if (ms) setTapped({ key: `${songKey}`, ms });
  }, [songKey]);
  const tapMs = tapped.key === `${songKey}` ? tapped.ms : undefined;
  const chains = useMemo(
    () => engineChains(fx.presets, chosen, fx.inputs, bypass, preview, tapMs),
    [fx.presets, chosen, fx.inputs, bypass, preview, tapMs],
  );
  useEffect(() => {
    if (!engine) return;
    engine.setFx(chains).catch((error: unknown) => onError(String(error)));
  }, [engine, chains, onError]);
  const ready = useMemo(
    () =>
      chainsToPrepare(
        fx.presets,
        [chosen, ...loopSounds.map((sound) => soundFor(sound, projectSound))],
        fx.inputs,
      ),
    [fx.presets, chosen, loopSounds, projectSound, fx.inputs],
  );
  useEffect(() => {
    // Only quicker switching: a chain that fails here is reported when it is switched to.
    engine?.prepareFx(ready).catch(() => undefined);
  }, [engine, ready]);
  const toggleBypass = useCallback((role: Role) => setBypass((old) => ({ ...old, [role]: !old[role] })), []);
  const monitored = useMemo(
    () => monitorInputs(hearGuitar ? { ...monitor, guitar: true } : monitor, fx.inputs),
    [monitor, hearGuitar, fx.inputs],
  );
  useEffect(() => {
    if (!engine) return;
    engine.setMonitorErrorHandler((message) => {
      setMonitor(allOff);
      onError(message);
    });
    engine.setMonitor(monitored).catch((error: unknown) => {
      setMonitor(allOff);
      onError(String(error));
    });
  }, [engine, monitored, onError]);
  const toggleMonitor = useCallback(
    (role: Role) => setMonitor((old) => ({ ...old, [role]: !old[role] })),
    [],
  );
  return {
    ...fx,
    chosen,
    /** Whether the guitar's preset or scene was called up by MIDI, not chosen by the loop. */
    picked,
    pickNumber,
    pickScene,
    stepPreset: stepGuitarPreset,
    stepScene: stepGuitarScene,
    clearPick,
    /** A scene mark came into effect (null: none, the loop's sound holds). */
    applyMark,
    /** MIDI tap tempo: sets the guitar's delays to the time tapped, for this song. */
    tapDelay,
    tapMs,
    bypass,
    toggleBypass,
    monitor,
    toggleMonitor,
    monitoring: monitored.length > 0,
  };
}
export type SoundState = ReturnType<typeof useSound>;
