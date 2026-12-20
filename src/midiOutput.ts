import { invoke, isTauri } from '@tauri-apps/api/core';
import { androidPreview, webClient } from './platform';
import { DEFAULT_SCENE_LEAD_MS } from './sceneMarks';

/**
 * MIDI output on this device: which port each output name of the projects (“FM3”, “E-Drum”)
 * goes to, how early to send, and how playback behaves. Kept per device, not in the project, so
 * one project works on the PC and on the tablet.
 */
export type MidiOutPrefs = {
  enabled: boolean;
  /** Output name → port name; a name without a port is not sent. */
  ports: Record<string, string>;
  /** Output name → milliseconds to send early (the device needs time to switch). */
  lead: Record<string, number>;
  /** After a jump, send the program and controller values in effect at the new place. */
  chase: boolean;
  /** Send also while another device leads a band session. */
  asBandMember: boolean;
  /** Milliseconds the guitar sound changes before a scene mark (the switch takes a moment). */
  sceneLead: number;
};

export const defaultMidiOutPrefs = (): MidiOutPrefs => ({
  enabled: true,
  ports: {},
  lead: {},
  chase: true,
  asBandMember: true,
  sceneLead: DEFAULT_SCENE_LEAD_MS,
});

const KEY = 'loopstudio.midiOut.v1';
export const MAX_LEAD_MS = 500;

export function normalizeMidiOutPrefs(value: unknown): MidiOutPrefs {
  const raw = (value ?? {}) as Partial<MidiOutPrefs>;
  const ports: Record<string, string> = {},
    lead: Record<string, number> = {};
  for (const [name, port] of Object.entries(raw.ports ?? {}))
    if (typeof port === 'string' && name.length <= 80) ports[name] = port.slice(0, 512);
  for (const [name, ms] of Object.entries(raw.lead ?? {}))
    if (typeof ms === 'number' && Number.isFinite(ms) && name.length <= 80)
      lead[name] = Math.round(Math.min(MAX_LEAD_MS, Math.max(0, ms)));
  return {
    enabled: raw.enabled !== false,
    ports,
    lead,
    chase: raw.chase !== false,
    asBandMember: raw.asBandMember !== false,
    sceneLead:
      typeof raw.sceneLead === 'number' && Number.isFinite(raw.sceneLead)
        ? Math.round(Math.min(MAX_LEAD_MS, Math.max(0, raw.sceneLead)))
        : DEFAULT_SCENE_LEAD_MS,
  };
}

export function loadMidiOutPrefs(): MidiOutPrefs {
  try {
    return normalizeMidiOutPrefs(JSON.parse(localStorage.getItem(KEY) || '{}'));
  } catch {
    return defaultMidiOutPrefs();
  }
}

export function saveMidiOutPrefs(prefs: MidiOutPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Without storage the choice lasts for this session.
  }
}

/** Whether this version of the app can send MIDI at all (not the browser client, not Android yet). */
export const midiOutputPossible = !webClient && !androidPreview;

let webAccess: Promise<MIDIAccess> | null = null;
function web(): Promise<MIDIAccess> {
  if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator))
    return Promise.reject(new Error('unsupported'));
  webAccess ??= Promise.race([
    navigator.requestMIDIAccess({ sysex: false }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Web MIDI: no answer')), 8000)),
  ]).catch((error) => {
    webAccess = null;
    throw error;
  });
  return webAccess;
}
const systemMidi = () => isTauri() && !androidPreview;

/** Names of the MIDI outputs of this device. */
export async function listMidiOutputs(): Promise<string[]> {
  if (systemMidi()) return invoke<string[]>('midi_outputs');
  const access = await web();
  const names: string[] = [];
  access.outputs.forEach((output) => {
    if (output.state === 'connected') names.push(output.name || output.manufacturer || 'MIDI');
  });
  return names;
}

/** Sends complete messages to one port, in order. */
export async function sendMidi(port: string, messages: number[][]): Promise<void> {
  if (!port || !messages.length) return;
  if (systemMidi()) return invoke('midi_send', { port, messages });
  const access = await web();
  let target: MIDIOutput | null = null;
  access.outputs.forEach((output) => {
    if (!target && (output.name || output.manufacturer || 'MIDI') === port) target = output;
  });
  if (!target) throw new Error(`MIDI output not found: ${port}`);
  for (const message of messages) (target as MIDIOutput).send(message);
}

/** Saves an exported MIDI file: a save dialog in the app, a download in a browser. */
export async function saveMidiFile(bytes: Uint8Array, name: string): Promise<boolean> {
  const fileName = `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'MIDI'}.mid`;
  if (isTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({
      defaultPath: fileName,
      filters: [{ name: 'MIDI', extensions: ['mid', 'midi'] }],
    });
    if (!path) return false;
    await invoke('midi_export_file', { path, data: Array.from(bytes) });
    return true;
  }
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'audio/midi' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
