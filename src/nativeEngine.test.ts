import { afterEach, describe, expect, it, vi } from 'vitest';

const calls: [string, unknown][] = [];
const handlers = new Map<string, (event: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: vi.fn(async (command: string, args: unknown) => {
    calls.push([command, args]);
    if (command === 'native_engine_open')
      return { id: 7, duration: 180, sampleRate: 48000, bufferSize: 128, device: 'Scarlett Solo' };
    return undefined;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  }),
}));

const { NativeEngine } = await import('./nativeEngine');

afterEach(() => {
  calls.length = 0;
  vi.useRealTimers();
});

describe('native engine', () => {
  it('opens without a song, for the Sound page to hear the inputs', async () => {
    const engine = await NativeEngine.create(null, new AbortController().signal);
    await engine.setFx([{ input: 0, chain: { links: [{ kind: 'gate' }] } }]);
    engine.dispose();
    expect(calls.filter(([command]) => command.startsWith('native_'))).toEqual([
      ['native_engine_open', { path: null }],
      ['native_engine_fx', { chains: [{ input: 0, chain: { links: [{ kind: 'gate' }] } }] }],
      ['native_engine_close', { id: 7 }],
    ]);
  });
  it('sends the browser engine methods as commands', async () => {
    const engine = await NativeEngine.create('C:/song/media/song.mp3', new AbortController().signal);
    expect(engine.duration).toBe(180);
    await engine.play(12);
    engine.setRate(0.8);
    engine.setLoop({ start: 10, end: 20 });
    engine.setLoop(null);
    engine.setStemGains([1, 0]);
    engine.setStemGains([1, 0]);
    await engine.setStems({ paths: ['a.ogg', 'b.ogg'], origin: 5 });
    engine.dispose();
    expect(calls.filter(([command]) => command.startsWith('native_'))).toEqual([
      ['native_engine_open', { path: 'C:/song/media/song.mp3' }],
      ['native_engine_command', { command: { type: 'play', from: 12 } }],
      ['native_engine_command', { command: { type: 'rate', rate: 0.8 } }],
      ['native_engine_command', { command: { type: 'loop', start: 10, end: 20 } }],
      ['native_engine_command', { command: { type: 'loop', start: null, end: null } }],
      // The same gains twice are sent once.
      ['native_engine_command', { command: { type: 'stemGains', gains: [1, 0] } }],
      ['native_engine_stems', { paths: ['a.ogg', 'b.ogg'], origin: 5 }],
      ['native_engine_close', { id: 7 }],
    ]);
  });

  it('sends the volumes of new tracks only once the engine has the tracks', async () => {
    const engine = await NativeEngine.create('song.mp3', new AbortController().signal);
    // As the engine does: new tracks start silent, volumes without tracks are dropped. The
    // switch arrives after commands sent later.
    let heard: number[] | null = null;
    const { invoke } = await import('@tauri-apps/api/core');
    const usual = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((async (command: string, args: never) => {
      if (command === 'native_engine_stems') {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const { paths } = args as { paths: string[] | null };
        heard = paths && paths.map(() => 0);
      } else if (command === 'native_engine_command') {
        const { type, gains } = (args as { command: { type: string; gains: number[] } }).command;
        if (type === 'stemGains' && heard) heard = gains;
      }
    }) as never);
    try {
      const source = { paths: ['a.ogg', 'b.ogg'], origin: 0 };
      const first = engine.setStems(source);
      engine.setStemGains([1, 1]);
      engine.setStemGains([1, 0.5]);
      await first;
      expect(heard).toEqual([1, 0.5]);
      // Quickly back to the original and to the tracks again.
      void engine.setStems(null);
      engine.setStemGains([1, 0.5]);
      const last = engine.setStems(source);
      engine.setStemGains([1, 0.5]);
      await last;
      expect(heard).toEqual([1, 0.5]);
    } finally {
      vi.mocked(invoke).mockImplementation(usual);
    }
  });

  it('carries the reported position on between reports, minus the device latency', async () => {
    const engine = await NativeEngine.create('song.mp3', new AbortController().signal);
    engine.setRate(0.5);
    vi.useFakeTimers({ toFake: ['performance'] });
    handlers.get('native-audio-time')!({ payload: { time: 30, playing: true, latency: 0.01 } });
    vi.advanceTimersByTime(200);
    expect(engine.time).toBeCloseTo(30 - 0.005 + 0.1, 3);
    handlers.get('native-audio-time')!({ payload: { time: 31, playing: false, latency: 0.01 } });
    vi.advanceTimersByTime(200);
    expect(engine.time).toBeCloseTo(31 - 0.005, 3);
  });

  it('reports a lost device', async () => {
    const engine = await NativeEngine.create('song.mp3', new AbortController().signal);
    const failed = vi.fn();
    engine.setFailureHandler(failed);
    handlers.get('native-audio-error')!({ payload: { message: 'device gone' } });
    expect(failed).toHaveBeenCalledWith('device gone');
  });
});
