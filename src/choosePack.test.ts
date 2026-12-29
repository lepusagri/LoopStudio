import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('./platform', async (original) => ({
  ...(await original<typeof import('./platform')>()),
  iosApp: true,
  mobileApp: true,
}));

import { choosePack } from './ExchangePanels';

/** The file input the chooser opens; there is no page in these tests. */
class FakeInput extends EventTarget {
  files: { name: string; size: number; slice: () => Blob }[] = [];
  click() {}
  remove() {}
}
let input: FakeInput;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation((_cmd: string, args: { done: boolean }) =>
    Promise.resolve(args.done ? '/cache/imports/1.media' : null),
  );
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      createElement: () => (input = new FakeInput()),
      body: { appendChild: () => {} },
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Answers the open chooser with a file, as the system does. */
function choose(name: string) {
  input.files = [{ name, size: 4, slice: () => new Blob(['pack']) }];
  input.dispatchEvent(new Event('change'));
}

it('takes an exported setlist on a phone', async () => {
  const copying = vi.fn();
  const pack = choosePack(copying);
  expect(copying).not.toHaveBeenCalled();
  choose('Probe Dezember.lspack');
  expect(await pack).toEqual({ path: '/cache/imports/1.media', name: 'Probe Dezember.lspack', staged: true });
  expect(copying.mock.calls).toEqual([[true], [false]]);
});

it('refuses another file before copying it', async () => {
  const pack = choosePack();
  choose('Song.mp3');
  await expect(pack).rejects.toThrow('.lspack');
  expect(invoke).not.toHaveBeenCalled();
});

it('still takes a file the system hands over late', async () => {
  vi.useFakeTimers();
  const pack = choosePack();
  await vi.advanceTimersByTimeAsync(400);
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(20_000);
  choose('Setlist.LSPACK');
  expect((await pack)?.name).toBe('Setlist.LSPACK');
});
