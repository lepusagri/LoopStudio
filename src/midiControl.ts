import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { noteName } from './music';
import { androidPreview } from './platform';

/**
 * Control from MIDI devices (foot switches, pads, keyboards). A binding maps one control to one
 * action; actions are the same as the keyboard shortcuts in the practice room.
 */
export type MidiAction =
  | 'playPause'
  | 'markA'
  | 'markB'
  | 'toggleLoop'
  | 'loopStart'
  | 'songStart'
  | 'seekBack'
  | 'seekForward'
  | 'previousLoop'
  | 'nextLoop'
  | 'slower'
  | 'faster'
  | 'practiceView'
  | 'tuner'
  | 'lyricsMark'
  | 'previousSong'
  | 'nextSong'
  | 'previousPreset'
  | 'nextPreset'
  | 'previousScene'
  | 'nextScene'
  | 'guitarEffects'
  | 'tapDelay';

/** Labels are English source texts for t(). */
export const MIDI_ACTIONS: { id: MidiAction; label: string }[] = [
  { id: 'playPause', label: 'Play / pause' },
  { id: 'markA', label: 'Set loop start (A)' },
  { id: 'markB', label: 'Set loop end (B)' },
  { id: 'toggleLoop', label: 'Loop on / off' },
  { id: 'loopStart', label: 'Back to loop start' },
  { id: 'songStart', label: 'Back to song start' },
  { id: 'seekBack', label: 'Back 5 seconds' },
  { id: 'seekForward', label: 'Forward 5 seconds' },
  { id: 'previousLoop', label: 'Previous saved loop' },
  { id: 'nextLoop', label: 'Next saved loop' },
  { id: 'slower', label: 'Slower (−5 %)' },
  { id: 'faster', label: 'Faster (+5 %)' },
  { id: 'practiceView', label: 'Practice view on / off' },
  { id: 'tuner', label: 'Tuner on / off' },
  { id: 'lyricsMark', label: 'Set lyrics sync marker' },
  { id: 'previousSong', label: 'Previous song of the setlist' },
  { id: 'nextSong', label: 'Next song of the setlist' },
  { id: 'nextPreset', label: 'Next guitar preset' },
  { id: 'previousPreset', label: 'Previous guitar preset' },
  { id: 'nextScene', label: 'Next scene' },
  { id: 'previousScene', label: 'Previous scene' },
  { id: 'guitarEffects', label: 'Guitar effects on / off' },
  { id: 'tapDelay', label: 'Tap tempo (delay)' },
];

/** A note, a controller (CC) or a program change, on a channel from 1 to 16. */
export type MidiTrigger = { kind: 'note' | 'cc' | 'program'; channel: number; number: number };
export type MidiBindings = Partial<Record<MidiAction, MidiTrigger>>;
/**
 * Guitar presets and scenes by MIDI: a program change calls up the preset on that place, one
 * controller's value the scene (0 = scene 1).
 */
export type MidiSoundPrefs = {
  presets: boolean;
  /** 1 to 16; 0: any channel. */
  channel: number;
  /** Program 1 (byte 0), as most devices show it, is preset 1; else the byte is the place. */
  firstIsOne: boolean;
  scenes: boolean;
  sceneCc: number;
  /** A preset or scene called up holds over loop changes, until the song changes. */
  keepAcrossLoops: boolean;
};
/** The controller an expression pedal sends, and its values at both ends (either way round). */
export type ExpressionPedal = { channel: number; controller: number; heel: number; toe: number };
export type MidiPrefs = {
  enabled: boolean;
  bindings: MidiBindings;
  sound: MidiSoundPrefs;
  /** The pedal that moves the wah. */
  expression: ExpressionPedal | null;
  /** Plays the piece in the ear games; there it does nothing else, outside them it keeps its job. */
  listen: MidiTrigger | null;
};

export const defaultSoundPrefs = (): MidiSoundPrefs => ({
  presets: false,
  channel: 1,
  firstIsOne: true,
  scenes: false,
  sceneCc: 34,
  keepAcrossLoops: false,
});
export const defaultMidiPrefs = (): MidiPrefs => ({
  enabled: false,
  bindings: {},
  sound: defaultSoundPrefs(),
  expression: null,
  listen: null,
});

/** Scenes a controller can call up (values 0 to 7). */
const SCENES = 8;

/**
 * What a raw message calls up of the guitar's sound: a preset place or a scene; null for
 * anything else. A control assigned to an action stays with the action.
 */
export function soundMessage(
  prefs: MidiPrefs,
  data: ArrayLike<number>,
): { preset: number } | { scene: number } | null {
  const sound = prefs.sound;
  if (data.length < 2) return null;
  const status = data[0] & 0xf0,
    channel = (data[0] & 0x0f) + 1,
    number = data[1] & 0x7f;
  if (sound.channel && channel !== sound.channel) return null;
  if (status === 0xc0 && sound.presets) {
    if (actionFor(prefs.bindings, { kind: 'program', channel, number })) return null;
    const place = sound.firstIsOne ? number + 1 : number;
    return place >= 1 && place <= 99 ? { preset: place } : null;
  }
  if (status === 0xb0 && sound.scenes && number === sound.sceneCc && data.length > 2) {
    if (actionFor(prefs.bindings, { kind: 'cc', channel, number })) return null;
    const value = data[2] & 0x7f;
    return value < SCENES ? { scene: value + 1 } : null;
  }
  return null;
}

/** Preset places that program changes cannot call up because an action has the program. */
export function programConflicts(prefs: MidiPrefs): { place: number; action: MidiAction }[] {
  const sound = prefs.sound;
  const list: { place: number; action: MidiAction }[] = [];
  for (const { id } of MIDI_ACTIONS) {
    const trigger = prefs.bindings[id];
    if (trigger?.kind !== 'program' || (sound.channel && trigger.channel !== sound.channel)) continue;
    const place = sound.firstIsOne ? trigger.number + 1 : trigger.number;
    if (place >= 1 && place <= 99) list.push({ place, action: id });
  }
  return list;
}

/** A controller that sends no new value for this long counts as released. */
const CC_RELEASE_MS = 300;

/**
 * Turns raw MIDI messages into presses. Notes count on note-on, program changes always.
 * Controllers count when they go from 0 to any other value (foot switches send 127 or 1 on press
 * and 0 on release); a button that never sends 0 counts again after a short pause.
 */
export function createMidiDecoder(now: () => number = () => Date.now()) {
  const held = new Map<string, { down: boolean; at: number }>();
  return (data: ArrayLike<number>): MidiTrigger | null => {
    if (data.length < 2) return null;
    const status = data[0] & 0xf0,
      channel = (data[0] & 0x0f) + 1,
      number = data[1] & 0x7f,
      value = data.length > 2 ? data[2] & 0x7f : 0;
    if (status === 0x90 && value > 0) return { kind: 'note', channel, number };
    if (status === 0xc0) return { kind: 'program', channel, number };
    if (status === 0xb0) {
      const key = `${channel}:${number}`,
        time = now(),
        down = value > 0,
        was = held.get(key);
      held.set(key, { down, at: time });
      const released = !was || !was.down || time - was.at > CC_RELEASE_MS;
      return down && released ? { kind: 'cc', channel, number } : null;
    }
    return null;
  };
}

export function sameTrigger(x: MidiTrigger | undefined, y: MidiTrigger | undefined) {
  return !!x && !!y && x.kind === y.kind && x.channel === y.channel && x.number === y.number;
}

/** Whether a raw message comes from this control, pressed or released. */
export function comesFrom(trigger: MidiTrigger | null, data: ArrayLike<number>): boolean {
  if (!trigger || data.length < 2) return false;
  const kinds = { note: [0x90, 0x80], cc: [0xb0], program: [0xc0] }[trigger.kind];
  return (
    kinds.includes(data[0] & 0xf0) &&
    (data[0] & 0x0f) + 1 === trigger.channel &&
    (data[1] & 0x7f) === trigger.number
  );
}
/** What a control may do while a game lies over the practice room: only the guitar's sound. */
export const SOUND_ACTIONS: MidiAction[] = [
  'nextPreset',
  'previousPreset',
  'nextScene',
  'previousScene',
  'guitarEffects',
  'tapDelay',
];

export function actionFor(bindings: MidiBindings, trigger: MidiTrigger): MidiAction | null {
  for (const { id } of MIDI_ACTIONS) if (sameTrigger(bindings[id], trigger)) return id;
  return null;
}

/** Assigns a control to an action; a control can only trigger one action. */
export function bind(bindings: MidiBindings, action: MidiAction, trigger: MidiTrigger): MidiBindings {
  const next: MidiBindings = {};
  for (const { id } of MIDI_ACTIONS) {
    const current = bindings[id];
    if (id !== action && current && !sameTrigger(current, trigger)) next[id] = current;
  }
  next[action] = trigger;
  return next;
}

export function unbind(bindings: MidiBindings, action: MidiAction): MidiBindings {
  const next = { ...bindings };
  delete next[action];
  return next;
}

/** Short label such as “Note C4 · ch 1”, “CC 64 · ch 1” or “PC 3 · ch 10”. */
export function describeTrigger(trigger: MidiTrigger): string {
  const what =
    trigger.kind === 'note'
      ? `${noteName(trigger.number, true)}`
      : trigger.kind === 'cc'
        ? `CC ${trigger.number}`
        : `PC ${trigger.number + 1}`;
  return `${what} · ${trigger.channel}`;
}

const KEY = 'loopstudio.midi.v1';

function validTrigger(value: unknown): value is MidiTrigger {
  const v = value as MidiTrigger;
  return (
    !!v &&
    ['note', 'cc', 'program'].includes(v.kind) &&
    Number.isInteger(v.channel) &&
    v.channel >= 1 &&
    v.channel <= 16 &&
    Number.isInteger(v.number) &&
    v.number >= 0 &&
    v.number <= 127
  );
}

function normalizeExpression(value: unknown): ExpressionPedal | null {
  const v = value as ExpressionPedal | null | undefined;
  if (!v || typeof v !== 'object') return null;
  const { channel, controller, heel, toe } = v;
  const byte = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 127;
  const valid = Number.isInteger(channel) && channel >= 1 && channel <= 16;
  return valid && [controller, heel, toe].every(byte) && heel !== toe
    ? { channel, controller, heel, toe }
    : null;
}

export function normalizeMidiPrefs(value: unknown): MidiPrefs {
  const raw = (value ?? {}) as Partial<MidiPrefs>;
  const bindings: MidiBindings = {};
  for (const { id } of MIDI_ACTIONS) {
    const trigger = raw.bindings?.[id];
    if (validTrigger(trigger))
      bindings[id] = { kind: trigger.kind, channel: trigger.channel, number: trigger.number };
  }
  const sound = { ...defaultSoundPrefs(), ...(raw.sound ?? {}) };
  const int = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
  return {
    enabled: raw.enabled === true,
    bindings,
    sound: {
      presets: sound.presets === true,
      channel: int(sound.channel, 0, 16, 1),
      firstIsOne: sound.firstIsOne !== false,
      scenes: sound.scenes === true,
      sceneCc: int(sound.sceneCc, 0, 127, 34),
      keepAcrossLoops: sound.keepAcrossLoops === true,
    },
    expression: normalizeExpression(raw.expression),
    listen: validTrigger(raw.listen)
      ? { kind: raw.listen.kind, channel: raw.listen.channel, number: raw.listen.number }
      : null,
  };
}

export function loadMidiPrefs(): MidiPrefs {
  try {
    return normalizeMidiPrefs(JSON.parse(localStorage.getItem(KEY) || '{}'));
  } catch {
    return defaultMidiPrefs();
  }
}

export function saveMidiPrefs(prefs: MidiPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Without storage the bindings last for this session.
  }
}

export type MidiStatus = 'off' | 'connecting' | 'ready' | 'unsupported' | 'denied';

type Listener = (data: Uint8Array) => void;
type DevicesListener = (names: string[]) => void;

/**
 * Listens to every MIDI input, also devices plugged in later. The desktop and iOS apps use the
 * operating system's MIDI through Rust (iOS's web view has no Web MIDI); elsewhere, or if that fails,
 * the web view's Web MIDI. Returns a function that stops listening.
 */
export type MidiConnection = { stop: () => void; backend: 'system' | 'web'; note?: string };

export async function listenToMidi(onMessage: Listener, onDevices: DevicesListener): Promise<MidiConnection> {
  let note: string | undefined;
  if (isTauri() && !androidPreview) {
    try {
      return { stop: await listenNative(onMessage, onDevices), backend: 'system' };
    } catch (error) {
      // Fall back to Web MIDI below; keep the reason for the settings page.
      note = String(error);
    }
  }
  try {
    return { stop: await listenWeb(onMessage, onDevices), backend: 'web', note };
  } catch (error) {
    throw new Error(note ? `${String(error)} · ${note}` : String(error), { cause: error });
  }
}

/** Raw bytes as hex, e.g. “B0 40 7F”. */
export function formatMidiBytes(data: ArrayLike<number>): string {
  return Array.from(data, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

async function listenNative(onMessage: Listener, onDevices: DevicesListener): Promise<() => void> {
  const stopMessages = await listen<number[]>('midi-message', (e) => onMessage(Uint8Array.from(e.payload)));
  const stopDevices = await listen<string[]>('midi-devices', (e) => onDevices(e.payload));
  try {
    await invoke('midi_start');
  } catch (error) {
    stopMessages();
    stopDevices();
    throw error;
  }
  return () => {
    stopMessages();
    stopDevices();
    void invoke('midi_stop').catch(() => {});
  };
}

async function listenWeb(onMessage: Listener, onDevices: DevicesListener): Promise<() => void> {
  if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator)) throw new Error('unsupported');
  // An embedded web view may never answer the permission request.
  const access = await Promise.race([
    navigator.requestMIDIAccess({ sysex: false }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Web MIDI: no answer')), 8000)),
  ]);
  const handler = (event: MIDIMessageEvent) => {
    if (event.data) onMessage(event.data);
  };
  const attach = () => {
    const names: string[] = [];
    access.inputs.forEach((input) => {
      input.onmidimessage = handler;
      if (input.state === 'connected') names.push(input.name || input.manufacturer || 'MIDI');
    });
    onDevices(names);
  };
  attach();
  access.onstatechange = attach;
  return () => {
    access.onstatechange = null;
    access.inputs.forEach((input) => {
      input.onmidimessage = null;
    });
  };
}
