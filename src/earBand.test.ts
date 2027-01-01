import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlaybackEngine } from './audioEngine';
import { createBand, GUITAR_LEFT, type Song } from './earBand';

beforeEach(() => void vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] }));
afterEach(() => void vi.useRealTimers());

/** An engine that starts `lag` seconds after it was told to. */
function fakeEngine(lag = 0) {
  let from = 0,
    at = 0,
    rate = 1,
    running = false;
  const calls = { play: [] as number[], semitones: 0, volume: -1, gains: [] as number[], stems: 0 };
  const now = () => performance.now() / 1000;
  const engine: PlaybackEngine = {
    duration: 100,
    get time() {
      return running ? from + Math.max(0, now() - at) * rate : from;
    },
    play: async (start) => {
      calls.play.push(start);
      [from, at, running] = [start, now() + lag, true];
    },
    pause: () => void ([from, running] = [engine.time, false]),
    seek: () => {},
    setRate: (next) => void ([from, at, rate] = [engine.time, Math.max(at, now()), next]),
    setSemitones: (value) => void (calls.semitones = value),
    setLoop: () => {},
    setVolume: (value) => void (calls.volume = value),
    setStems: async (source) => void (calls.stems = source?.paths.length ?? 0),
    setStemGains: (gains) => void (calls.gains = gains),
    setStemErrorHandler: () => {},
    setFailureHandler: () => {},
    dispose: () => {},
  };
  return { engine, calls };
}
const song = (engine: PlaybackEngine, part: Partial<Song> = {}): Song => ({
  engine,
  synced: true,
  mediaTime: (score) => score * 1.1 + 2,
  semitones: 0,
  volume: 0.8,
  stems: null,
  ...part,
});
/** A game that starts now at score time `from`. */
const clock = (from: number, speed: number) => {
  const start = performance.now();
  return (now: number) => from + ((now - start) / 1000) * speed;
};

it('keeps the recording with the game at any tempo, although the engine starts late', () => {
  const { engine, calls } = fakeEngine(0.12);
  const band = createBand(() => song(engine));
  const heard = clock(10, 0.6);
  expect(band.start(heard, 10, 20, 0.6, 0)).toBe(true);
  vi.advanceTimersByTime(4000);
  expect(engine.time).toBeCloseTo(heard(performance.now()) * 1.1 + 2, 1);
  expect(Math.abs(engine.time - (heard(performance.now()) * 1.1 + 2))).toBeLessThan(0.02);
  expect(calls.play).toHaveLength(1);
  // The next start allows for it.
  band.stop();
  band.start(clock(10, 0.6), 10, 20, 0.6, 0);
  expect(calls.play[1] - 13).toBeCloseTo(0.12 * 0.66, 2);
  band.stop();
  const stopped = engine.time;
  vi.advanceTimersByTime(1000);
  expect(engine.time).toBe(stopped);
});
it('waits where the recording has not begun yet', () => {
  const { engine, calls } = fakeEngine();
  const band = createBand(() => song(engine, { mediaTime: (score) => score - 1 }));
  band.start(clock(0, 1), 0, 10, 1, 0);
  vi.advanceTimersByTime(900);
  expect(calls.play).toHaveLength(0);
  vi.advanceTimersByTime(200);
  expect(calls.play).toHaveLength(1);
  band.dispose();
});
it('turns the guitar down and sounds like the game', () => {
  const { engine, calls } = fakeEngine();
  const stems = { source: { paths: ['drums', 'guitar'], origin: 0 }, start: 0, end: 50, guitar: 1 };
  const band = createBand(() => song(engine, { stems, semitones: -0.2 }));
  band.start(clock(5, 1), 5, 20, 1, 1);
  expect(calls.semitones).toBeCloseTo(0.8);
  expect(calls.volume).toBe(0);
  expect(calls.gains).toEqual([0.8, 0.8 * GUITAR_LEFT]);
  // Where there are no tracks, the whole recording plays.
  band.start(clock(50, 1), 50, 60, 1, 1);
  expect(calls.volume).toBeGreaterThan(0.3);
  expect(calls.gains).toEqual([0, 0]);
  band.dispose();
  expect(calls.stems).toBe(0);
});
it('leaves it to the clicks without a recording that is matched', () => {
  const { engine } = fakeEngine();
  const heard = clock(0, 1);
  expect(createBand(() => song(engine, { synced: false })).start(heard, 0, 9, 1, 0)).toBe(false);
  expect(createBand(() => ({ ...song(engine), engine: null })).start(heard, 0, 9, 1, 0)).toBe(false);
});
