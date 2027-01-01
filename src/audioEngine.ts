// Vendored with a fix for streamed buffers, see vendor/signalsmith-stretch/UPSTREAM.md.
import { debugLog } from './debugLog';
import SignalsmithStretch from '../vendor/signalsmith-stretch/SignalsmithStretch.mjs';
// Served as a file of the app: the strict CSP does not allow the library's default blob: worklet.
import stretchWorkletUrl from '../vendor/signalsmith-stretch/SignalsmithStretch.mjs?url';
import { t } from './i18n';
import { decodeMedia, TooLargeError } from './decodedMedia';
import { STEM_RATE, StemTape, type StemNode, type StemSource } from './stemStream';

/** Longest recording the engine decodes into memory (about 330 MB of samples at 48 kHz stereo). */
export const ENGINE_MAX_SECONDS = 15 * 60;

type StretchNode = AudioWorkletNode & StemNode;
type CreateStretch = ((ctx: BaseAudioContext, options?: AudioWorkletNodeOptions) => Promise<StretchNode>) & {
  moduleUrl?: string;
};

export type EngineLoop = { start: number; end: number } | null;

/**
 * What the player and the track mixer need from an engine: this browser engine, or the native
 * one (`nativeEngine.ts`, system audio or ASIO).
 */
export interface PlaybackEngine {
  readonly duration: number;
  /** Current position in the recording, in seconds. */
  readonly time: number;
  /** How much later than `time` tells the sound is heard (s), if that is known. */
  readonly outputDelay?: number;
  play(from: number): Promise<void>;
  pause(): void;
  seek(time: number): void;
  setRate(rate: number): void;
  setSemitones(semitones: number): void;
  setLoop(loop: EngineLoop): void;
  setVolume(volume: number): void;
  setStems(source: StemSource | null): Promise<void>;
  setStemGains(volumes: number[]): void;
  setStemErrorHandler(handler: ((error: unknown) => void) | null): void;
  /** Called when the engine stops working (e.g. the audio device is gone). */
  setFailureHandler(handler: ((message: string) => void) | null): void;
  dispose(): void;
}

/**
 * Changes go to the worklets this far ahead of the audio clock, so the original and the separated
 * tracks take them at the same sample.
 */
const LEAD = 0.04;
/** When the tracks join while playing, they aim this far ahead, so the original need not jump. */
const JOIN_AHEAD = 0.2;

type Stems = { tape: StemTape; node: StemNode; gains: GainNode[]; source: StemSource };

/**
 * Plays a decoded recording through Signalsmith Stretch: tempo without pitch change,
 * pitch shift in semitones, and a sample-accurate loop between A and B (no gap or click).
 *
 * The separated tracks can play alongside through a second Stretch node (two channels per track,
 * streamed from the Rust side, see `StemTape`). Every change goes to both nodes for the same
 * moment of the audio clock, so tempo, pitch and loop apply to the tracks exactly as to the
 * original and nothing drifts.
 */
export class AudioEngine implements PlaybackEngine {
  private rate = 1;
  private semitones = 0;
  private loop: EngineLoop = null;
  private active = false;
  private stems: Stems | null = null;
  /** Counts restarts; a newer one makes an older one, still waiting for track data, give up. */
  private restarts = 0;
  private stemRequests = 0;
  private onStemError: ((error: unknown) => void) | null = null;
  /**
   * The last scheduled start: input position at an audio-clock time. `time` from the worklet is
   * up to an update interval late, too late to aim the tracks right after a start or jump.
   */
  private anchor: { input: number; output: number } | null = null;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly node: StretchNode,
    private readonly gain: GainNode,
    readonly duration: number,
  ) {}

  static async create(source: Blob | string, signal: AbortSignal): Promise<AudioEngine> {
    let buffer: AudioBuffer;
    try {
      buffer = await decodeMedia(source, signal);
    } catch (error) {
      if (error instanceof TooLargeError)
        throw new Error(t('The file is too large for the audio engine (max. 200 MB).'), { cause: error });
      throw error;
    }
    if (buffer.duration > ENGINE_MAX_SECONDS)
      throw new Error(t('The recording is too long for the audio engine (max. 15 minutes).'));
    // At the rate of the separated tracks, so they need no resampling.
    const ctx = new AudioContext({ sampleRate: STEM_RATE });
    try {
      const node = await createStretch(ctx);
      const left = buffer.getChannelData(0);
      const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
      await node.addBuffers([left, right]);
      await node.setUpdateInterval(0.02);
      const gain = ctx.createGain();
      node.connect(gain).connect(ctx.destination);
      signal.throwIfAborted();
      return new AudioEngine(ctx, node, gain, buffer.duration);
    } catch (error) {
      void ctx.close();
      throw error;
    }
  }

  /** Current position in the recording, in seconds. */
  get time(): number {
    return this.node.inputTime;
  }
  get outputDelay(): number {
    return this.ctx.outputLatency || this.ctx.baseLatency || 0;
  }

  private loopFields() {
    const loop = this.loop;
    return { loopStart: loop?.start ?? 0, loopEnd: loop?.end ?? 0 };
  }
  /** Keeps a start position inside the loop, like the previous loop return did. */
  private inside(time: number) {
    const loop = this.loop;
    return loop && (time >= loop.end || time < loop.start - 0.05) ? loop.start : time;
  }

  /** A change for both nodes at the same moment, a little ahead of the audio clock. */
  private both(change: Record<string, number | boolean>) {
    const output = this.ctx.currentTime + LEAD;
    void this.node.schedule({ output, ...change });
    void this.stems?.node.schedule({ output, ...change });
  }

  /**
   * Starts both nodes at `from`. With tracks this waits for their first piece; meanwhile the
   * original plays on, and the start is aimed so that it need not jump if the piece comes soon.
   */
  private async start(from: number, aimed: boolean): Promise<void> {
    const restart = ++this.restarts;
    const stems = this.stems;
    const asked = this.ctx.currentTime;
    if (stems) {
      try {
        await stems.tape.reset(from, this.loop);
      } catch (error) {
        this.dropStems(error);
        return this.start(from, aimed);
      }
      if (restart !== this.restarts || !this.active) return;
    }
    const output = Math.max(this.ctx.currentTime + LEAD, aimed ? asked + JOIN_AHEAD : 0);
    const common = { active: true, rate: this.rate, semitones: this.semitones };
    void this.node.schedule({ output, ...common, input: from, ...this.loopFields() });
    void stems?.node.schedule({ output, ...common, input: 0, loopStart: 0, loopEnd: 0 });
    this.anchor = { input: from, output };
  }

  async play(from: number): Promise<void> {
    debugLog('web audio play', { from, state: this.ctx.state });
    await this.ctx.resume();
    debugLog('web audio resumed', { state: this.ctx.state, time: this.ctx.currentTime });
    this.active = true;
    await this.start(this.inside(from), false);
  }
  pause(): void {
    this.active = false;
    this.anchor = null;
    this.restarts++;
    this.both({ active: false });
  }
  seek(time: number): void {
    if (this.active) void this.start(this.inside(time), false);
    else void this.node.schedule({ input: time });
  }
  setRate(rate: number): void {
    const output = this.ctx.currentTime + LEAD;
    if (this.anchor) this.anchor = { input: this.positionAt(output), output };
    this.rate = rate;
    this.both({ rate });
  }
  setSemitones(semitones: number): void {
    this.semitones = semitones;
    this.both({ semitones });
  }
  setLoop(loop: EngineLoop): void {
    const same = loop?.start === this.loop?.start && loop?.end === this.loop?.end;
    this.loop = loop;
    void this.node.schedule(this.loopFields());
    // The tracks' tape already holds the passes of the old loop: write it anew from here on.
    if (!same && this.stems && this.active) void this.start(this.inside(this.ahead()), true);
  }
  setVolume(volume: number): void {
    this.gain.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01);
  }

  /** Where the original will be when tracks that join now can start. */
  private ahead(): number {
    return this.positionAt(this.ctx.currentTime + JOIN_AHEAD);
  }
  /** Where the original will be at audio-clock time `at`, following the last start. */
  private positionAt(at: number): number {
    const anchor = this.anchor;
    if (!anchor || !this.active) return this.time;
    let position = anchor.input + Math.max(0, at - anchor.output) * this.rate;
    const loop = this.loop;
    if (loop && loop.end > loop.start && position >= loop.end)
      position = loop.start + ((position - loop.start) % (loop.end - loop.start));
    return position;
  }

  /** Whether `source` is the set of tracks playing now. */
  hasStems(source: StemSource | null): boolean {
    const current = this.stems?.source ?? null;
    if (!current || !source) return current === source;
    return current.origin === source.origin && current.paths.join('\n') === source.paths.join('\n');
  }

  /**
   * Plays the separated tracks alongside the original (null: stops them). Rejects when the
   * tracks cannot be streamed; the caller then plays them another way.
   */
  async setStems(source: StemSource | null): Promise<void> {
    if (this.hasStems(source)) return;
    const request = ++this.stemRequests;
    this.dropStems();
    if (!source || !source.paths.length) return;
    const channels = source.paths.length * 2;
    const node = await createStretch(this.ctx, {
      // With no input at all the worklet never runs in a live context; it stays unconnected.
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [channels],
    });
    await node.setUpdateInterval(0.05);
    if (request !== this.stemRequests || this.ctx.state === 'closed') {
      node.disconnect();
      return;
    }
    const splitter = this.ctx.createChannelSplitter(channels);
    node.connect(splitter);
    const gains = source.paths.map((_, index) => {
      const merger = this.ctx.createChannelMerger(2);
      splitter.connect(merger, index * 2, 0);
      splitter.connect(merger, index * 2 + 1, 1);
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      merger.connect(gain).connect(this.ctx.destination);
      return gain;
    });
    const tape = new StemTape(node, source);
    this.stems = { tape, node, gains, source };
    tape.start((error) => {
      if (this.stems?.tape === tape) this.dropStems(error);
    });
    if (this.active) await this.start(this.inside(this.ahead()), true);
  }
  /** The browser engine has no device to lose. */
  setFailureHandler(): void {}
  /** Called when the separated tracks stopped because their data could not be read. */
  setStemErrorHandler(handler: ((error: unknown) => void) | null): void {
    this.onStemError = handler;
  }
  /** Volume of each track (0 = silent), in the order of the paths. */
  setStemGains(volumes: number[]): void {
    this.stems?.gains.forEach((gain, index) => {
      const volume = volumes[index] ?? 0;
      if (Math.abs(gain.gain.value - volume) > 1e-4)
        gain.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01);
    });
  }
  private dropStems(error?: unknown): void {
    const stems = this.stems;
    if (!stems) return;
    if (error !== undefined) {
      console.error(error);
      this.onStemError?.(error);
    }
    this.stems = null;
    stems.tape.stop();
    void stems.node.schedule({ active: false });
    stems.node.disconnect();
    void stems.node.dropBuffers();
  }

  dispose(): void {
    this.active = false;
    this.stemRequests++;
    this.dropStems();
    void this.node.schedule({ active: false });
    this.node.disconnect();
    void this.ctx.close();
  }
}

async function createStretch<T extends StretchNode = StretchNode>(
  ctx: AudioContext,
  options?: AudioWorkletNodeOptions,
): Promise<T> {
  const create = SignalsmithStretch as unknown as CreateStretch;
  create.moduleUrl = stretchWorkletUrl;
  // The worklet can fail silently (e.g. blocked by the CSP); do not wait forever.
  return (await Promise.race([
    create(ctx, options),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(t('The audio engine could not be started.'))), 15000),
    ),
  ])) as T;
}
