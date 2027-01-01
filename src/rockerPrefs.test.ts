import { expect, it, vi } from 'vitest';
import { loadRockerPrefs, saveRockerPrefs } from './rockerPrefs';

it('the rocker goes on after a mistake, also where tumbling back was saved before; a new choice stays', () => {
  const kept = new Map([['loopstudio.rocker', JSON.stringify({ mode: 'beat', back: 'piece', tempo: 80 })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  expect(loadRockerPrefs()).toMatchObject({
    mode: 'beat',
    back: 'none',
    tempo: 80,
    board: true,
    follow: true,
  });
  saveRockerPrefs({ ...loadRockerPrefs(), back: 'piece', follow: false });
  expect(loadRockerPrefs()).toMatchObject({ back: 'piece', board: true, follow: false });
  vi.unstubAllGlobals();
});
