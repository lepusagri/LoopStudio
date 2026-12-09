import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { loadAudioSettings, type AudioSettings } from './nativeAudio';
import type { NativeEngine } from './nativeEngine';
import { t } from './i18n';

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
};
export type ChainSpec = { links: LinkSpec[]; levelDb?: number };
export type Preset = { id: string; name: string; role: Role; chain: ChainSpec };
export type LibraryKind = 'model' | 'ir';
export type LibraryItem = { id: string; name: string; kind: LibraryKind; detail: string; file: string };
/** Preset ids by role; a missing role falls back to the project's default. */
export type LoopSound = { guitar?: string; vocals?: string };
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
  return isTauri() ? invoke<Preset[]>('fx_presets') : [];
}
export async function savePreset(preset: Preset): Promise<Preset> {
  const saved = await invoke<Preset>('fx_preset_save', { preset });
  emit(PRESETS_CHANGED);
  return saved;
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

export async function importToLibrary(path: string, kind: LibraryKind, name?: string): Promise<LibraryItem> {
  const item = await invoke<LibraryItem>('fx_library_import', { path, kind, name: name ?? null });
  emit(LIBRARY_CHANGED);
  return item;
}
export async function removeFromLibrary(id: string): Promise<void> {
  await invoke('fx_library_remove', { id });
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
  return sound.guitar || sound.vocals ? sound : undefined;
}

/** The presets that hold for a loop: its own, else the project's. */
export function soundFor(loop: LoopSound | undefined, project: LoopSound | undefined): LoopSound {
  const sound: LoopSound = {};
  for (const role of ROLES) {
    const id = loop?.[role] ?? project?.[role];
    if (id) sound[role] = id;
  }
  return sound;
}

/** `sound` with `role` set to `id` (none: removed); undefined when nothing is left. */
export function withRole(sound: LoopSound | undefined, role: Role, id: string | null): LoopSound | undefined {
  return normalizeLoopSound({ ...sound, [role]: id ?? undefined });
}

/** The chains the engine gets: one per role that has an input, a chain and is not bypassed. */
export function engineChains(
  presets: Preset[],
  chosen: LoopSound,
  inputs: RoleInputs,
  bypass: Partial<Record<Role, boolean>>,
  preview: Partial<Record<Role, ChainSpec | null>>,
): InputChain[] {
  const chains: InputChain[] = [];
  for (const role of ROLES) {
    const input = inputs[role];
    if (input === null || bypass[role] || chains.some((c) => c.input === input)) continue;
    const chain = preview[role] ?? presets.find((p) => p.id === chosen[role] && p.role === role)?.chain;
    if (chain && chain.links.some((link) => !link.bypass)) chains.push({ input, chain });
  }
  return chains;
}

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
    .map((link) => nativeText(infos.find((info) => info.kind === link.kind)?.name ?? link.kind))
    .join(' › ');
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
  engine,
  loopSound,
  projectSound,
  onError,
}: {
  engine: NativeEngine | null;
  loopSound: LoopSound | undefined;
  projectSound: LoopSound | undefined;
  onError: (message: string) => void;
}) {
  const fx = useFx();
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
  const chosen = useMemo(() => soundFor(loopSound, projectSound), [loopSound, projectSound]);
  const chains = useMemo(
    () => engineChains(fx.presets, chosen, fx.inputs, bypass, preview),
    [fx.presets, chosen, fx.inputs, bypass, preview],
  );
  useEffect(() => {
    if (!engine) return;
    engine.setFx(chains).catch((error: unknown) => onError(String(error)));
  }, [engine, chains, onError]);
  const toggleBypass = useCallback((role: Role) => setBypass((old) => ({ ...old, [role]: !old[role] })), []);
  // Monitoring starts off with every song: hearing yourself is switched on deliberately.
  const [monitor, setMonitor] = useState<Partial<Record<Role, boolean>>>({});
  const monitored = useMemo(() => monitorInputs(monitor, fx.inputs), [monitor, fx.inputs]);
  useEffect(() => {
    if (!engine) return;
    engine.setMonitorErrorHandler((message) => {
      setMonitor({});
      onError(message);
    });
    engine.setMonitor(monitored).catch((error: unknown) => {
      setMonitor({});
      onError(String(error));
    });
  }, [engine, monitored, onError]);
  const toggleMonitor = useCallback(
    (role: Role) => setMonitor((old) => ({ ...old, [role]: !old[role] })),
    [],
  );
  return { ...fx, chosen, bypass, toggleBypass, monitor, toggleMonitor, monitoring: monitored.length > 0 };
}
export type SoundState = ReturnType<typeof useSound>;
