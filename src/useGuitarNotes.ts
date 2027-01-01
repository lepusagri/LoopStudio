import { useEffect, useRef, useState } from 'react';
import { NoteListener, type HeardNote } from './noteListener';
import { loadTunerPrefs, midiOf, onTunerReading, setNativeTuner } from './tuner';

/** One order to the engine after the other: the next game must not be switched off by the last. */
let orders: Promise<unknown> = Promise.resolve();
function order(send: () => Promise<void>): Promise<void> {
  const done = orders.then(send);
  orders = done.catch(() => {});
  return done;
}

type Heard = {
  /** The pitch and level all the time. */
  watch: (midi: number | null, levels: number[]) => void;
  /** Every note struck or reached. */
  hear: (note: HeardNote) => void;
};

/**
 * The guitar as an input for games: the engine listens to it before the effect chain, as for the
 * tuner. Returns what went wrong, if anything.
 */
export function useGuitarNotes(listening: boolean, guitarInput: number | null, heard: Heard): string {
  const [problem, setProblem] = useState('');
  const current = useRef(heard);
  useEffect(() => {
    current.current = heard;
  });
  useEffect(() => {
    if (!listening) return;
    let live = true;
    let end: (() => void) | null = null;
    const { reference, input } = loadTunerPrefs();
    const listener = new NoteListener(reference);
    order(() => setNativeTuner(input ?? guitarInput ?? 0, false, true)).then(
      () => live && setProblem(''),
      (error: unknown) => live && setProblem(String(error)),
    );
    onTunerReading((reading) => {
      const midi = reading.hz === null ? null : midiOf(reading.hz, reference);
      current.current.watch(midi, reading.levels ?? [reading.levelDb]);
      const note = listener.feed(reading, performance.now());
      if (note) current.current.hear(note);
    })
      .then((stop) => {
        if (live) end = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      live = false;
      end?.();
      order(() => setNativeTuner(null, false)).catch(() => {});
    };
  }, [listening, guitarInput]);
  return problem;
}
