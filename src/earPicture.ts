import type { EarGameState } from './earGameState';
import type { SignalFrame, Take } from './earTake';

/** Seconds of the last sound shown while searching. */
const RECENT = 5;

/** What the flight shows right now; `take` is the pass looked at. */
export function pictureOf(game: EarGameState, take: Take | null): SignalFrame {
  const clock = performance.now();
  if (game.options.mode === 'calm')
    return { take: game.recent, from: clock / 1000 - RECENT, to: clock / 1000, now: null };
  const { notes } = game,
    last = notes[notes.length - 1];
  const speed = take?.speed ?? game.options.tempo / 100;
  const from = notes[0].time - 0.5 * speed,
    to = last.time + last.duration + 0.3 * speed;
  const blank = { ...game.recent, notes, speed, window: 0, levels: [], pitch: [], strokes: [] };
  // While listening the ship flies the way that is heard, whatever pass was looked at before.
  const heard = game.pass || game.measuring ? null : game.heardAt(clock);
  if (heard !== null) return { take: blank, from, to, now: heard, listening: true };
  return {
    take: take ?? blank,
    from,
    to,
    now: take && take === game.pass?.take ? game.timeAt(clock - game.lag) : null,
  };
}
