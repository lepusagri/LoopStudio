import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createMidiDecoder,
  formatMidiBytes,
  listenToMidi,
  type MidiStatus,
  type MidiTrigger,
} from './midiControl';

export type MidiInputState = {
  status: MidiStatus;
  devices: string[];
  /** “system” (through Rust) or “web” (Web MIDI of the web view). */
  backend?: 'system' | 'web';
  /** Why the preferred way failed, for the settings page. */
  error?: string;
  /** Last raw message, for checking what a device sends. */
  raw?: string;
};

/**
 * Connects to all MIDI inputs while enabled and reports each press of a control, and every
 * message as it came (`onMessage`, e.g. for a controller's value).
 */
export function useMidiInput(
  enabled: boolean,
  onTrigger: (trigger: MidiTrigger) => void,
  onMessage?: (data: Uint8Array) => void,
): MidiInputState {
  const handler = useRef(onTrigger);
  const messages = useRef(onMessage);
  useLayoutEffect(() => {
    handler.current = onTrigger;
    messages.current = onMessage;
  });
  const [state, setState] = useState<MidiInputState>({ status: 'connecting', devices: [] });
  useEffect(() => {
    if (!enabled) return;
    let alive = true,
      stop: (() => void) | undefined,
      lastRaw = 0;
    const decode = createMidiDecoder();
    listenToMidi(
      (data) => {
        // Clock and active sensing are not shown; other messages at most ten times a second.
        const now = Date.now();
        if (alive && data.length && data[0] < 0xf0 && now - lastRaw > 100) {
          lastRaw = now;
          setState((old) => ({ ...old, raw: formatMidiBytes(data) }));
        }
        messages.current?.(data);
        const trigger = decode(data);
        if (trigger) handler.current(trigger);
      },
      (devices) => {
        if (alive) setState((old) => ({ ...old, status: 'ready', devices }));
      },
    )
      .then((connection) => {
        if (!alive) return connection.stop();
        stop = connection.stop;
        setState((old) => ({ ...old, backend: connection.backend, error: connection.note }));
      })
      .catch((error) => {
        if (alive)
          setState({
            status: String(error).includes('unsupported') ? 'unsupported' : 'denied',
            devices: [],
            error: String(error),
          });
      });
    return () => {
      alive = false;
      stop?.();
    };
  }, [enabled]);
  return enabled ? state : { status: 'off', devices: [] };
}
