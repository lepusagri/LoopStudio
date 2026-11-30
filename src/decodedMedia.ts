import { t } from './i18n';
import { STEM_RATE } from './stemStream';

/** Largest file that is decoded into memory (waveform and audio engine). */
export const DECODE_MAX_BYTES = 200 * 1024 * 1024;
/** A decoded recording stays shared this long, for the waveform and the audio engine. */
const SHARE_MS = 10_000;

type Entry = { source: Blob | string; decoded: Promise<AudioBuffer> };
let shared: Entry | null = null;
let release: ReturnType<typeof setTimeout> | null = null;

/** Thrown for files above `DECODE_MAX_BYTES`, before anything is read. */
export class TooLargeError extends Error {}

async function bytesOf(source: Blob | string): Promise<ArrayBuffer> {
  if (typeof source !== 'string') {
    if (source.size > DECODE_MAX_BYTES) throw new TooLargeError();
    return source.arrayBuffer();
  }
  const response = await fetch(source);
  if (!response.ok) throw new Error(t('The recording could not be read for the waveform.'));
  // Check the size before reading: a long video would otherwise be loaded whole first.
  if (Number(response.headers.get('content-length')) > DECODE_MAX_BYTES) {
    void response.body?.cancel();
    throw new TooLargeError();
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > DECODE_MAX_BYTES) throw new TooLargeError();
  return bytes;
}

async function decode(source: Blob | string): Promise<AudioBuffer> {
  const bytes = await bytesOf(source);
  // At the rate of the audio engine, so it can use the samples as they are.
  const context = new OfflineAudioContext(2, 1, STEM_RATE);
  return context.decodeAudioData(bytes);
}

/**
 * The recording decoded once for the waveform and the audio engine together; before, each read
 * and decoded the whole file itself. The decoded samples are released again shortly after, so
 * the shared copy does not stay in memory beside the engine's own.
 */
export async function decodeMedia(source: Blob | string, signal: AbortSignal): Promise<AudioBuffer> {
  signal.throwIfAborted();
  let entry = shared;
  if (entry?.source !== source) {
    const created: Entry = { source, decoded: decode(source) };
    entry = shared = created;
    if (release) clearTimeout(release);
    release = setTimeout(() => {
      if (shared === created) shared = null;
    }, SHARE_MS);
    created.decoded.catch(() => {
      if (shared === created) shared = null;
    });
  }
  const buffer = await entry.decoded;
  signal.throwIfAborted();
  return buffer;
}
