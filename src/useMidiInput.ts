import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createMidiDecoder, listenToMidi, type MidiStatus, type MidiTrigger } from './midiControl';

/** Connects to all MIDI inputs while enabled and reports each press of a control. */
export function useMidiInput(enabled: boolean, onTrigger: (trigger: MidiTrigger) => void) {
  const handler = useRef(onTrigger);
  useLayoutEffect(() => {
    handler.current = onTrigger;
  });
  const [state, setState] = useState<{ status: MidiStatus; devices: string[] }>({
    status: 'connecting',
    devices: [],
  });
  useEffect(() => {
    if (!enabled) return;
    let alive = true,
      stop: (() => void) | undefined;
    const decode = createMidiDecoder();
    listenToMidi(
      (data) => {
        const trigger = decode(data);
        if (trigger) handler.current(trigger);
      },
      (devices) => {
        if (alive) setState({ status: 'ready', devices });
      },
    )
      .then((close) => {
        if (alive) stop = close;
        else close();
      })
      .catch((error) => {
        if (alive)
          setState({ status: String(error).includes('unsupported') ? 'unsupported' : 'denied', devices: [] });
      });
    return () => {
      alive = false;
      stop?.();
    };
  }, [enabled]);
  return enabled ? state : { status: 'off' as MidiStatus, devices: [] };
}
