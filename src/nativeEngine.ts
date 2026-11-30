import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { EngineLoop, PlaybackEngine } from './audioEngine';
import type { StemSource } from './stemStream';
import { t } from './i18n';

type Opened = { id: number; duration: number; sampleRate: number; bufferSize: number | null; device: string };
type TimeEvent = { time: number; playing: boolean; latency: number };

/**
 * The native audio engine (Rust, `src-tauri/src/native_audio`): the same work as the browser
 * engine on the system's audio API or ASIO. The interface sends commands; the engine reports the
 * song position about 30 times a second, and `time` carries it on between reports.
 */
export class NativeEngine implements PlaybackEngine {
  private position = 0;
  private at = performance.now();
  private running = false;
  private rate = 1;
  private stems = '';
  private gains = '';
  private onStemError: ((error: unknown) => void) | null = null;
  private onFailure: ((message: string) => void) | null = null;
  private unlisten: UnlistenFn[] = [];
  private closed = false;

  private constructor(private readonly opened: Opened) {}

  get duration(): number {
    return this.opened.duration;
  }
  /** The device and its settings, as opened. */
  get info(): Opened {
    return this.opened;
  }

  static async create(path: string, signal: AbortSignal): Promise<NativeEngine> {
    const opened = await invoke<Opened>('native_engine_open', { path });
    const engine = new NativeEngine(opened);
    if (signal.aborted) {
      engine.dispose();
      throw new DOMException(t('Cancelled'), 'AbortError');
    }
    engine.unlisten.push(
      await listen<TimeEvent>('native-audio-time', (event) => {
        // The device's own latency: what is reported as written is heard this much later.
        engine.position = Math.max(0, event.payload.time - event.payload.latency * engine.rate);
        engine.at = performance.now();
        engine.running = event.payload.playing;
      }),
      await listen<{ message: string }>('native-audio-error', (event) => {
        engine.onFailure?.(event.payload.message);
      }),
      await listen('native-audio-stems-error', () => {
        engine.onStemError?.(new Error(t('A separated track could not be read.')));
      }),
    );
    return engine;
  }

  get time(): number {
    return this.running ? this.position + ((performance.now() - this.at) / 1000) * this.rate : this.position;
  }

  private send(command: Record<string, unknown>) {
    if (this.closed) return;
    void invoke('native_engine_command', { command }).catch((error: unknown) => {
      if (!this.closed) this.onFailure?.(String(error));
    });
  }

  async play(from: number): Promise<void> {
    this.position = from;
    this.at = performance.now();
    this.running = true;
    this.send({ type: 'play', from });
  }
  pause(): void {
    this.running = false;
    this.send({ type: 'pause' });
  }
  seek(time: number): void {
    this.position = time;
    this.at = performance.now();
    this.send({ type: 'seek', time });
  }
  setRate(rate: number): void {
    this.position = this.time;
    this.at = performance.now();
    this.rate = rate;
    this.send({ type: 'rate', rate });
  }
  setSemitones(semitones: number): void {
    this.send({ type: 'semitones', semitones });
  }
  setLoop(loop: EngineLoop): void {
    this.send({ type: 'loop', start: loop?.start ?? null, end: loop?.end ?? null });
  }
  setVolume(volume: number): void {
    this.send({ type: 'volume', volume });
  }
  async setStems(source: StemSource | null): Promise<void> {
    const key = source ? JSON.stringify(source) : '';
    if (key === this.stems || this.closed) return;
    this.stems = key;
    this.gains = '';
    await invoke('native_engine_stems', { paths: source?.paths ?? null, origin: source?.origin ?? 0 });
  }
  setStemGains(volumes: number[]): void {
    const key = volumes.map((volume) => volume.toFixed(3)).join(',');
    if (key === this.gains) return;
    this.gains = key;
    this.send({ type: 'stemGains', gains: volumes });
  }
  setStemErrorHandler(handler: ((error: unknown) => void) | null): void {
    this.onStemError = handler;
  }
  setFailureHandler(handler: ((message: string) => void) | null): void {
    this.onFailure = handler;
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const stop of this.unlisten) stop();
    void invoke('native_engine_close', { id: this.opened.id }).catch(() => {});
  }
}
