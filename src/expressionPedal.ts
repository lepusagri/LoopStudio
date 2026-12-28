import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ExpressionPedal, MidiPrefs } from './midiControl';

/**
 * The expression pedal that moves the wah. Its messages go to the effect in Rust directly (`midi.rs`);
 * here it is only learned, and the wah on the screen shown where the foot has it.
 */

/** The value of the pedal's controller in a raw message; null for any other message. */
export function pedalValue(pedal: ExpressionPedal | null, data: ArrayLike<number>): number | null {
  if (!pedal || data.length < 3 || (data[0] & 0xf0) !== 0xb0) return null;
  if ((data[0] & 0x0f) + 1 !== pedal.channel || (data[1] & 0x7f) !== pedal.controller) return null;
  return data[2] & 0x7f;
}

/** Where that value puts the pedal: 0 heel to 1 toe. */
export function pedalPlace(pedal: ExpressionPedal, value: number): number {
  return Math.min(1, Math.max(0, (value - pedal.heel) / (pedal.toe - pedal.heel)));
}

/** A pedal's way must be at least this long, in this many different values (a switch has two). */
const MIN_RANGE = 40;
const MIN_VALUES = 8;
/** This close to an end, as a share of the way, counts as there. */
const NEAR = 0.12;

/** What the learner makes of the movement so far: on the way, forward and back once, or nothing. */
export type PedalProgress = { toe: boolean; pedal: ExpressionPedal | null };

/**
 * Finds the pedal from one movement: from the heel to the toe and back. The controller that ran
 * a long way in many steps and came back is the pedal; where it came back to is the heel.
 */
export function createPedalLearner() {
  const seen = new Map<string, { channel: number; controller: number; values: number[] }>();
  return (data: ArrayLike<number>): PedalProgress => {
    const none = { toe: false, pedal: null };
    if (data.length < 3 || (data[0] & 0xf0) !== 0xb0) return none;
    const channel = (data[0] & 0x0f) + 1,
      controller = data[1] & 0x7f,
      key = `${channel}:${controller}`;
    const entry = seen.get(key) ?? { channel, controller, values: [] };
    seen.set(key, entry);
    entry.values.push(data[2] & 0x7f);
    const { values } = entry;
    const low = Math.min(...values),
      high = Math.max(...values),
      near = (high - low) * NEAR;
    if (high - low < MIN_RANGE || new Set(values).size < MIN_VALUES) return none;
    // The ends the pedal was at, in order.
    const ends: ('low' | 'high')[] = [];
    for (const v of values) {
      const end = v <= low + near ? 'low' : v >= high - near ? 'high' : null;
      if (end && end !== ends[ends.length - 1]) ends.push(end);
    }
    const last = values[values.length - 1];
    const back = last <= low + near ? 'low' : last >= high - near ? 'high' : null;
    if (ends.length < 3 || !back) return { toe: ends.length >= 2, pedal: null };
    // The very ends are not reached every time: a little less counts as there.
    const spare = Math.ceil((high - low) * 0.02);
    const [from, to] = [low + spare, high - spare];
    return {
      toe: true,
      pedal: { channel, controller, heel: back === 'low' ? from : to, toe: back === 'low' ? to : from },
    };
  };
}

/** Where the pedal stands (0 to 1); null: not moved, or the screen moved the wah after it. */
let place: number | null = null;
const watchers = new Set<() => void>();
function setPlace(next: number | null) {
  if (next === place) return;
  place = next;
  watchers.forEach((watcher) => watcher());
}
/** The wah was moved on the screen: that counts until the pedal moves again. */
export function forgetPedalPlace() {
  setPlace(null);
}
export function usePedalPlace(): number | null {
  return useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => place,
    () => null,
  );
}

/** Rest at the heel after which the pedal counts as learned, in ms. */
const REST_MS = 600;

export type ExpressionState = {
  pedal: ExpressionPedal | null;
  /** While learning: whether the toe was reached; null: not learning. */
  learning: { toe: boolean } | null;
  onLearn: (on: boolean) => void;
  onReverse: () => void;
  onRemove: () => void;
};

/** Learns the pedal, tells Rust which one it is, and follows its messages for the screen. */
export function useExpressionPedal(prefs: MidiPrefs, onPrefs: (prefs: MidiPrefs) => void) {
  const pedal = prefs.expression;
  const [learning, setLearning] = useState<{ toe: boolean } | null>(null);
  const learner = useRef<ReturnType<typeof createPedalLearner> | null>(null);
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** What was found, until the pedal has rested. */
  const candidate = useRef<ExpressionPedal | null>(null);
  const latest = useRef({ prefs, onPrefs });
  useLayoutEffect(() => {
    latest.current = { prefs, onPrefs };
  });
  useEffect(() => () => clearTimeout(rest.current), []);
  const active = prefs.enabled ? pedal : null;
  useEffect(() => {
    if (isTauri()) void invoke('midi_expression_source', { source: active }).catch(() => undefined);
    return () => forgetPedalPlace();
  }, [active]);
  const keep = (expression: ExpressionPedal | null) =>
    latest.current.onPrefs({ ...latest.current.prefs, expression });
  const onLearn = (on: boolean) => {
    clearTimeout(rest.current);
    candidate.current = null;
    learner.current = on ? createPedalLearner() : null;
    setLearning(on ? { toe: false } : null);
    // Without MIDI switched on no pedal would ever be heard.
    if (on && !prefs.enabled) onPrefs({ ...prefs, enabled: true });
  };
  /**
   * Takes a raw message; true when it is the pedal's (or it is being learned), so that it calls
   * up nothing else. `web`: it came through Web MIDI, past Rust, and has to be handed there.
   */
  const onMessage = (data: Uint8Array, web: boolean): boolean => {
    if (learner.current) {
      if ((data[0] & 0xf0) !== 0xb0) return true;
      const found = learner.current(data);
      if (found.toe) setLearning((old) => (old && !old.toe ? { toe: true } : old));
      if (!found.pedal) clearTimeout(rest.current);
      // A pedal that trembles at the heel is at rest too: the wait goes on.
      if (!found.pedal || !candidate.current) {
        candidate.current = found.pedal;
        if (found.pedal)
          rest.current = setTimeout(() => {
            learner.current = null;
            setLearning(null);
            keep(candidate.current);
          }, REST_MS);
      } else candidate.current = found.pedal;
      return true;
    }
    const value = pedalValue(active, data);
    if (!active || value === null) return false;
    setPlace(pedalPlace(active, value));
    if (web && isTauri())
      void invoke('midi_expression_message', { data: Array.from(data) }).catch(() => undefined);
    return true;
  };
  const state: ExpressionState = {
    pedal,
    learning,
    onLearn,
    onReverse: () => pedal && keep({ ...pedal, heel: pedal.toe, toe: pedal.heel }),
    onRemove: () => keep(null),
  };
  return { state, onMessage };
}
