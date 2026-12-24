import { invoke } from '@tauri-apps/api/core';

/** The rate of the separated tracks; the engine's audio context runs at it (see `stem_audio.rs`). */
export const STEM_RATE = 44100;
/** Frames per request to the Rust side. */
const PIECE = 2 * STEM_RATE;
/** The first piece after a jump is short, so the tracks start quickly. */
const FIRST_PIECE = STEM_RATE / 2;
/** Seconds of tape kept ready ahead of the playhead, and behind it. */
const AHEAD = 10;
const BEHIND = 1;
/** After a start the node reports the old place for a moment (ms). */
const SETTLE = 350;
/** At the loop end the tape fades into the frames before A, so the jump back makes no click. */
const FADE = Math.round(STEM_RATE / 100);

/** The parts of a Signalsmith Stretch node the tracks use. */
export type StemNode = AudioNode & {
  inputTime: number;
  schedule(change: Record<string, number | boolean>): Promise<void>;
  /** With `transfer`, the buffers move to the worklet instead of being copied. */
  addBuffers(channels: Float32Array[], transfer?: Transferable[]): Promise<number>;
  dropBuffers(toSeconds?: number): Promise<{ start: number; end: number } | number>;
  setUpdateInterval(seconds: number, callback?: (time: number) => void): Promise<void>;
};

export type StemSource = {
  /** Track files, all at `STEM_RATE`. */
  paths: string[];
  /** Song time (s) of the first frame of the files. */
  origin: number;
};
export type SongLoop = { start: number; end: number } | null;
type FrameLoop = { start: number; end: number } | null;

/** Reads `frames` frames of every track from file frame `start`; planar stereo, see `stem_audio`. */
export type StemReader = (paths: string[], start: number, frames: number) => Promise<Float32Array>;

export const readStems: StemReader = async (paths, start, frames) =>
  new Float32Array(await invoke<ArrayBuffer>('stem_audio', { paths, start, frames }));

/**
 * The separated tracks as a tape for one Signalsmith Stretch node with two channels per track.
 * The tape holds the tracks in the order they will sound: a loop is written out pass after pass,
 * so the node plays straight on and stays sample-exact with the original, which loops by itself.
 * Only some seconds around the playhead are in memory.
 */
export class StemTape {
  /** Next file frame to append, and the loop in file frames. */
  private next = 0;
  private loop: FrameLoop = null;
  /** End of the appended tape, in node input seconds. */
  private end = 0;
  private generation = 0;
  private filling: Promise<void> | null = null;
  /** A start is still writing its first piece; when the last one was done (ms). */
  private resetting = false;
  private resetAt = -Infinity;
  private timer: ReturnType<typeof setInterval> | null = null;
  private failed: ((error: unknown) => void) | null = null;

  constructor(
    private readonly node: StemNode,
    private readonly source: StemSource,
    private readonly read: StemReader = readStems,
  ) {}

  get channels(): number {
    return this.source.paths.length * 2;
  }

  /** File frame of a song time. */
  frameOf(time: number): number {
    return Math.round((time - this.source.origin) * STEM_RATE);
  }

  /** Starts the tape at song time `time`; resolves once the first piece is in the node. */
  async reset(time: number, loop: SongLoop): Promise<void> {
    const generation = ++this.generation;
    this.next = this.frameOf(time);
    const frames = loop && { start: this.frameOf(loop.start), end: this.frameOf(loop.end) };
    this.loop = frames && frames.end - frames.start >= STEM_RATE / 20 ? frames : null;
    if (this.loop && (this.next < this.loop.start || this.next >= this.loop.end)) this.next = this.loop.start;
    // Nothing else may write to the tape meanwhile: the piece would be there twice.
    this.resetting = true;
    try {
      await this.node.dropBuffers();
      if (generation !== this.generation) return;
      this.end = 0;
      await this.append(generation, FIRST_PIECE);
    } finally {
      if (generation === this.generation) {
        this.resetting = false;
        this.resetAt = performance.now();
      }
    }
  }

  /** Keeps the tape filled while the node plays. */
  start(onError: (error: unknown) => void): void {
    this.failed = onError;
    if (this.timer) return;
    this.timer = setInterval(() => void this.fill(), 200);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.generation++;
  }

  private async fill(): Promise<void> {
    if (this.filling || this.resetting) return;
    const generation = this.generation;
    // The new tape starts at 0. Going by the old place would drop it unheard.
    const playing = performance.now() - this.resetAt < SETTLE ? 0 : this.node.inputTime;
    if (this.end - playing >= AHEAD) return;
    this.filling = (async () => {
      try {
        await this.append(generation, PIECE);
        if (generation === this.generation && playing > BEHIND) await this.node.dropBuffers(playing - BEHIND);
      } catch (error) {
        if (generation === this.generation) this.failed?.(error);
      } finally {
        this.filling = null;
      }
    })();
    await this.filling;
  }

  private async append(generation: number, frames: number): Promise<void> {
    const start = this.next;
    const loop = this.loop;
    const count = loop ? Math.min(frames, loop.end - start) : frames;
    const data = await this.read(this.source.paths, start, count);
    if (generation !== this.generation) return;
    if (loop && start + count === loop.end) {
      const fade = Math.min(FADE, count);
      const lead = await this.read(this.source.paths, loop.start - fade, fade);
      if (generation !== this.generation) return;
      crossfade(data, count, lead, fade, this.channels);
    }
    const channels: Float32Array[] = [];
    for (let channel = 0; channel < this.channels; channel++)
      channels.push(data.slice(channel * count, (channel + 1) * count));
    const end = await this.node.addBuffers(
      channels,
      channels.map((channel) => channel.buffer),
    );
    if (generation !== this.generation) return;
    this.end = end;
    this.next = start + count;
    if (loop && this.next >= loop.end) this.next = loop.start;
  }
}

/**
 * Fades the last `fade` frames of every channel of `tail` (planar, `count` frames each) into
 * `lead` (planar, `fade` frames each), with equal power.
 */
export function crossfade(
  tail: Float32Array,
  count: number,
  lead: Float32Array,
  fade: number,
  channels: number,
) {
  for (let channel = 0; channel < channels; channel++)
    for (let i = 0; i < fade; i++) {
      const w = ((i + 0.5) / fade) * (Math.PI / 2);
      const at = channel * count + count - fade + i;
      tail[at] = tail[at] * Math.cos(w) + lead[channel * fade + i] * Math.sin(w);
    }
}
