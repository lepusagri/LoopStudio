import SignalsmithStretch from 'signalsmith-stretch';
// Served as a file of the app: the strict CSP does not allow the library's default blob: worklet.
import stretchWorkletUrl from 'signalsmith-stretch?url';
import { t } from './i18n';

/** Longest recording the engine decodes into memory (about 330 MB of samples at 48 kHz stereo). */
export const ENGINE_MAX_SECONDS = 15 * 60;
const ENGINE_MAX_BYTES = 200 * 1024 * 1024;

type StretchNode = AudioWorkletNode & {
  inputTime: number;
  schedule(change: Record<string, number | boolean>): Promise<void>;
  addBuffers(channels: Float32Array[]): Promise<number>;
  setUpdateInterval(seconds: number, callback?: (time: number) => void): Promise<void>;
};
type CreateStretch = ((ctx: BaseAudioContext, options?: AudioWorkletNodeOptions) => Promise<StretchNode>) & {
  moduleUrl?: string;
};

export type EngineLoop = { start: number; end: number } | null;

/**
 * Plays a decoded recording through Signalsmith Stretch: tempo without pitch change,
 * pitch shift in semitones, and a sample-accurate loop between A and B (no gap or click).
 */
export class AudioEngine {
  private rate = 1;
  private semitones = 0;
  private loop: EngineLoop = null;
  private active = false;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly node: StretchNode,
    private readonly gain: GainNode,
    readonly duration: number,
  ) {}

  static async create(source: Blob | string, signal: AbortSignal): Promise<AudioEngine> {
    const data =
      typeof source === 'string'
        ? await (await fetch(source, { signal })).arrayBuffer()
        : await source.arrayBuffer();
    if (data.byteLength > ENGINE_MAX_BYTES)
      throw new Error(t('The file is too large for the audio engine (max. 200 MB).'));
    signal.throwIfAborted();
    const ctx = new AudioContext();
    try {
      const buffer = await ctx.decodeAudioData(data);
      if (buffer.duration > ENGINE_MAX_SECONDS)
        throw new Error(t('The recording is too long for the audio engine (max. 15 minutes).'));
      signal.throwIfAborted();
      const create = SignalsmithStretch as unknown as CreateStretch;
      create.moduleUrl = stretchWorkletUrl;
      // The worklet can fail silently (e.g. blocked by the CSP); do not wait forever.
      const node = await Promise.race([
        create(ctx),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(t('The audio engine could not be started.'))), 15000),
        ),
      ]);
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

  private loopFields() {
    const loop = this.loop;
    return { loopStart: loop?.start ?? 0, loopEnd: loop?.end ?? 0 };
  }
  /** Keeps a start position inside the loop, like the previous loop return did. */
  private inside(time: number) {
    const loop = this.loop;
    return loop && (time >= loop.end || time < loop.start - 0.05) ? loop.start : time;
  }

  async play(from: number): Promise<void> {
    await this.ctx.resume();
    this.active = true;
    await this.node.schedule({
      active: true,
      input: this.inside(from),
      rate: this.rate,
      semitones: this.semitones,
      ...this.loopFields(),
    });
  }
  pause(): void {
    this.active = false;
    void this.node.schedule({ active: false });
  }
  seek(time: number): void {
    void this.node.schedule({ input: this.active ? this.inside(time) : time });
  }
  setRate(rate: number): void {
    this.rate = rate;
    void this.node.schedule({ rate });
  }
  setSemitones(semitones: number): void {
    this.semitones = semitones;
    void this.node.schedule({ semitones });
  }
  setLoop(loop: EngineLoop): void {
    this.loop = loop;
    void this.node.schedule(this.loopFields());
  }
  setVolume(volume: number): void {
    this.gain.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01);
  }
  dispose(): void {
    this.active = false;
    void this.node.schedule({ active: false });
    this.node.disconnect();
    void this.ctx.close();
  }
}
