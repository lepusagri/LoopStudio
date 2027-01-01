import { debugLog } from './debugLog';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { EngineLoop, PlaybackEngine } from './audioEngine';
import type { StemSource } from './stemStream';
import type { ChainSpec, InputChain } from './sound';
import { ensureMicrophone } from './microphone';
import { loadAudioSettings } from './nativeAudio';
import { attachUsbAudio, usbAudioAvailable } from './usbAudio';
import { t } from './i18n';

type Opened = { id: number; duration: number; sampleRate: number; bufferSize: number | null; device: string };
type TimeEvent = {
  time: number;
  playing: boolean;
  latency: number;
  countIn?: number;
  takeAudible?: boolean;
};
/** What a recording records: the inputs (with their names) and the sample rate. */
export type Recording = { inputs: { input: number; name: string }[]; sampleRate: number; device: string };

/**
 * The native audio engine (Rust, `src-tauri/src/native_audio`): the same work as the browser
 * engine on the system's audio API or ASIO. The interface sends commands; the engine reports the
 * song position about 30 times a second, and `time` carries it on between reports.
 */
/** A page loaded anew: the engine of the page before would go on and hold the device. */
export function closeLeftEngine(): void {
  void invoke('native_engine_close', { id: null }).catch(() => {});
}

let orders: Promise<unknown> = Promise.resolve();
/**
 * What opens or closes the guitar's input, one after the other: two orders at once would open the
 * device twice, and the later one could be overtaken.
 */
export function inputOrder(send: () => Promise<void>): Promise<void> {
  const done = orders.then(send);
  orders = done.catch(() => {});
  return done;
}

export class NativeEngine implements PlaybackEngine {
  private position = 0;
  /** When the last time report was logged (debug log). */
  private logged = 0;
  private at = performance.now();
  private running = false;
  private rate = 1;
  private stems = '';
  private gains = '';
  /** The last switch of the tracks still under way, and the volumes to send once it is done. */
  private stemsPending: Promise<void> | null = null;
  private waitingGains: number[] | null = null;
  private onStemError: ((error: unknown) => void) | null = null;
  private onFailure: ((message: string) => void) | null = null;
  private unlisten: UnlistenFn[] = [];
  private closed = false;
  private take = '';
  private takeGains = '';
  private fx = '';
  private prepared = '';
  /** The device's output latency last reported with a plausible value (s). */
  private latency = 0;
  private monitor = '';
  private onMonitorError: ((message: string) => void) | null = null;
  /** Clicks left in a running count-in (0: none). */
  countInLeft = 0;
  /** Whether the chosen take can be heard (at the tempo and pitch it was played at). */
  takeAudible = false;
  /** Called when a count-in ends and the engine starts playing by itself. */
  onCountInDone: (() => void) | null = null;

  private constructor(private readonly opened: Opened) {}

  get duration(): number {
    return this.opened.duration;
  }
  /** Whether the engine reports itself playing (also after a count-in it started by itself). */
  get isRunning(): boolean {
    return this.running;
  }
  /** The device and its settings, as opened. */
  get info(): Opened {
    return this.opened;
  }

  /** Opens the song at `path`; null: no song, only the inputs (heard live through their chains). */
  static async create(path: string | null, signal: AbortSignal): Promise<NativeEngine> {
    // USB direct: the engine plays through the app's own driver on the interface opened here.
    if (usbAudioAvailable() && (await loadAudioSettings()).mode === 'usb') await attachUsbAudio();
    debugLog('native open', { path: path?.slice(-60) ?? null });
    const opened = await invoke<Opened>('native_engine_open', { path });
    debugLog('native opened', { ...opened });
    const engine = new NativeEngine(opened);
    if (signal.aborted) {
      engine.dispose();
      throw new DOMException(t('Cancelled'), 'AbortError');
    }
    engine.unlisten.push(
      await listen<TimeEvent>('native-audio-time', (event) => {
        const now = performance.now();
        if (now - engine.logged > 1000) {
          engine.logged = now;
          debugLog('native time', { ...event.payload });
        }
        // The device's own latency: what is reported as written is heard this much later. A
        // value that makes no sense (a broken device time stamp) keeps the last good one, or the
        // position would stand still while the song plays.
        const latency = event.payload.latency;
        if (Number.isFinite(latency) && latency >= 0 && latency < 0.5) engine.latency = latency;
        engine.position = Math.max(0, event.payload.time - engine.latency * engine.rate);
        engine.at = performance.now();
        engine.running = event.payload.playing;
        const left = event.payload.countIn ?? 0;
        if (engine.countInLeft > 0 && left === 0 && event.payload.playing) engine.onCountInDone?.();
        engine.countInLeft = left;
        engine.takeAudible = !!event.payload.takeAudible;
      }),
      await listen<{ message: string }>('native-audio-error', (event) => {
        debugLog('native error', { message: event.payload.message });
        engine.onFailure?.(event.payload.message);
      }),
      await listen<{ message: string }>('native-monitor-error', (event) => {
        engine.monitor = '';
        engine.onMonitorError?.(event.payload.message);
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
    debugLog('native command', command);
    void invoke('native_engine_command', { command }).catch((error: unknown) => {
      debugLog('native command failed', { error: String(error) });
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
  /**
   * Commands may reach the engine in another order than sent, and the engine starts new tracks
   * silent. So switches go one after the other, and volumes wait for the switch before them:
   * volumes that arrived first would be lost and the tracks stay silent.
   */
  async setStems(source: StemSource | null): Promise<void> {
    const key = source ? JSON.stringify(source) : '';
    if (key === this.stems || this.closed) return;
    this.stems = key;
    this.gains = '';
    this.waitingGains = null;
    const change = this.switchStems(this.stemsPending, key, source);
    this.stemsPending = change;
    try {
      await change;
    } finally {
      if (this.stemsPending === change) {
        this.stemsPending = null;
        const gains = this.waitingGains;
        this.waitingGains = null;
        if (gains) this.setStemGains(gains);
      }
    }
  }
  private async switchStems(earlier: Promise<void> | null, key: string, source: StemSource | null) {
    if (earlier) {
      await earlier.catch(() => undefined);
      // Meanwhile something else is wanted, or the engine is gone.
      if (this.closed || this.stems !== key) return;
    }
    await invoke('native_engine_stems', { paths: source?.paths ?? null, origin: source?.origin ?? 0 });
  }
  setStemGains(volumes: number[]): void {
    if (this.stemsPending) {
      this.waitingGains = volumes;
      return;
    }
    const key = volumes.map((volume) => volume.toFixed(3)).join(',');
    if (key === this.gains) return;
    this.gains = key;
    this.send({ type: 'stemGains', gains: volumes });
  }
  /**
   * Clicks (seconds from now, accented) and then plays from `from` at `playAt` seconds, all on
   * the device: the clicks and the start keep time with each other.
   */
  countIn(from: number, clicks: { time: number; accent: boolean }[], playAt: number): void {
    this.position = from;
    this.at = performance.now();
    this.running = false;
    this.countInLeft = clicks.length;
    this.send({ type: 'countIn', from, clicks: clicks.map((c) => [c.time, c.accent]), playAt });
  }
  /** Hears take `id` of the project along (null: none). */
  async setTake(project: string | null, id: string | null): Promise<void> {
    const key = project && id ? `${project}\n${id}` : '';
    if (key === this.take || this.closed) return;
    this.take = key;
    this.takeGains = '';
    await invoke('native_engine_take', { project: key ? project : null, id: key ? id : null });
  }
  setTakeGains(gains: number[]): void {
    const key = gains.map((gain) => gain.toFixed(3)).join(',');
    if (key === this.takeGains) return;
    this.takeGains = key;
    this.send({ type: 'takeGains', gains });
  }
  /** Effect chains by input: a take's tracks run through the chain of their input. */
  async setFx(chains: InputChain[]): Promise<void> {
    const key = JSON.stringify(chains);
    if (key === this.fx || this.closed) return;
    this.fx = key;
    try {
      await invoke('native_engine_fx', { chains });
    } catch (error) {
      // Tried again with the next change.
      this.fx = '';
      throw error;
    }
  }
  /**
   * Keeps chains ready that may be switched to soon (the presets of the song's loops, the
   * current ones first), so that switching to one loads nothing.
   */
  async prepareFx(chains: ChainSpec[]): Promise<void> {
    const key = JSON.stringify(chains);
    if (key === this.prepared || this.closed) return;
    this.prepared = key;
    try {
      await invoke('native_fx_prepare', { chains });
    } catch (error) {
      this.prepared = '';
      throw error;
    }
  }
  /** Hears these inputs (0 = input 1) live through their chains; empty: monitoring off. */
  async setMonitor(inputs: number[]): Promise<void> {
    const key = inputs.join(',');
    if (key === this.monitor || this.closed) return;
    if (inputs.length) await ensureMicrophone();
    this.monitor = key;
    try {
      await inputOrder(() => invoke('native_monitor', { inputs }));
    } catch (error) {
      this.monitor = '';
      throw error;
    }
  }
  /** Silences the recording and the tracks, to hear the take alone. */
  setSongMuted(muted: boolean): void {
    this.send({ type: 'songMuted', muted });
  }
  async startRecording(project: string): Promise<Recording> {
    await ensureMicrophone();
    return invoke<Recording>('native_record_start', { project });
  }
  async stopRecording(): Promise<void> {
    await invoke('native_record_stop');
  }
  setStemErrorHandler(handler: ((error: unknown) => void) | null): void {
    this.onStemError = handler;
  }
  /** Called when monitoring stops on its own (a lost input device). */
  setMonitorErrorHandler(handler: ((message: string) => void) | null): void {
    this.onMonitorError = handler;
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
