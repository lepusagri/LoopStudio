import { afterEach, expect, it, vi } from 'vitest';
import { readWaveform } from './waveform';
afterEach(() => vi.unstubAllGlobals());

function stubDecoder(decodeAudioData: (data: ArrayBuffer) => Promise<unknown>) {
  vi.stubGlobal('OfflineAudioContext', function () {
    return { decodeAudioData };
  });
}

it.each(['blob', 'native'])('decodes %s video input once for the waveform', async (kind) => {
  const data = new Uint8Array([1, 2, 3, 4]),
    file = new Blob([data], { type: 'video/mp4' });
  const decodeAudioData = vi.fn(async (_data: ArrayBuffer) => ({
    getChannelData: () => new Float32Array([0, 0.2, 0.8, -0.4]),
  }));
  stubDecoder(decodeAudioData);
  const fetch = vi.fn(async () => new Response(file));
  vi.stubGlobal('fetch', fetch);
  const source = kind === 'blob' ? file : `http://asset.localhost/movie-${kind}.mp4`;
  const peaks = await readWaveform(source, new AbortController().signal);
  expect(peaks).toHaveLength(600);
  expect(Math.max(...peaks)).toBe(1);
  expect(new Uint8Array(decodeAudioData.mock.calls[0][0] as ArrayBuffer)).toEqual(data);
  expect(fetch).toHaveBeenCalledTimes(kind === 'native' ? 1 : 0);
  // The audio engine asking right after gets the same decoded samples.
  await readWaveform(source, new AbortController().signal);
  expect(decodeAudioData).toHaveBeenCalledOnce();
});

it('refuses a large file before reading it', async () => {
  stubDecoder(vi.fn());
  const cancel = vi.fn(async () => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      headers: new Headers({ 'content-length': String(300 * 1024 * 1024) }),
      body: { cancel },
      arrayBuffer: vi.fn(),
    })),
  );
  await expect(readWaveform('http://asset.localhost/long.mp4', new AbortController().signal)).rejects.toThrow(
    'Waveform is available for files up to 200 MB.',
  );
  expect(cancel).toHaveBeenCalledOnce();
});

it('discards a slow decoder after switching the recording', async () => {
  let started!: () => void, complete!: (buffer: unknown) => void;
  const began = new Promise<void>((r) => {
      started = r;
    }),
    decoded = new Promise((r) => {
      complete = r;
    });
  stubDecoder(() => {
    started();
    return decoded;
  });
  const controller = new AbortController(),
    wave = readWaveform(new Blob(['video']), controller.signal);
  await began;
  controller.abort();
  complete({ getChannelData: () => new Float32Array([1]) });
  await expect(wave).rejects.toMatchObject({ name: 'AbortError' });
});
