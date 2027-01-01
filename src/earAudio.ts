/**
 * The sounds of learning a solo by ear: a plucked string, quiet chords and a click. Everything is
 * worked out here, so that it also plays in a browser joined over the network.
 */
export type EarSound = {
  /** To be called from a tap, else the browser stays silent. */
  resume(): void;
  /** Clock of the sounds, in seconds. */
  now(): number;
  /** How long a sound takes until it is heard, as far as the device tells. */
  latency(): number;
  /** `glide`: how the pitch moves, as seconds from the start and semitones. */
  pluck(midi: number, at: number, length: number, volume: number, glide?: [number, number][]): void;
  chord(midis: number[], at: number, length: number): void;
  /** `soft`: between the beats. */
  click(at: number, strong: boolean, soft?: boolean): void;
  /** Ends everything that sounds or is planned. */
  stop(): void;
  close(): void;
};

const hertz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/**
 * A plucked string: noise that runs round a delay line and loses its highs (Karplus-Strong). The
 * line holds whole samples only; played at `speed` it is in tune.
 */
export function pluckedString(
  midi: number,
  rate: number,
  random: () => number = Math.random,
): { samples: Float32Array<ArrayBuffer>; speed: number } {
  const samples = new Float32Array(Math.round(rate * 3)),
    pitch = hertz(midi);
  // High notes run round more often: with less damping each time they still ring long enough to
  // hear a bend arrive.
  const damping = Math.max(0.06, Math.min(0.5, 80 / pitch));
  const whole = Math.max(2, Math.round(rate / pitch - damping));
  for (let i = 0; i <= whole; i++) samples[i] = random() * 2 - 1;
  for (let round = 0; round < 2; round++)
    for (let i = 1; i <= whole; i++) samples[i] = (samples[i] + samples[i - 1]) / 2;
  const keep = Math.max(0.996, 10 ** (-3 / (6 * pitch)));
  for (let i = whole + 1; i < samples.length; i++)
    samples[i] = keep * ((1 - damping) * samples[i - whole] + damping * samples[i - whole - 1]);
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0) || 1;
  return { samples: samples.map((value) => value / peak), speed: (pitch * (whole + damping)) / rate };
}

export function createEarSound(): EarSound {
  let context: AudioContext | null = null;
  const strings = new Map<number, { buffer: AudioBuffer; speed: number }>();
  const live = new Set<AudioScheduledSourceNode>();
  const play = (source: AudioScheduledSourceNode, gain: GainNode, from: number, to: number) => {
    source.connect(gain).connect(context!.destination);
    source.start(from);
    source.stop(to);
    live.add(source);
    source.onended = () => {
      live.delete(source);
      gain.disconnect();
    };
  };
  return {
    resume() {
      try {
        context ??= new AudioContext({ latencyHint: 'interactive' });
        if (context.state !== 'running') void context.resume().catch(() => {});
      } catch {
        // Without sound the game still shows when each note comes.
      }
    },
    now: () => context?.currentTime ?? 0,
    latency: () => context?.outputLatency || context?.baseLatency || 0,
    pluck(midi, at, length, volume, glide) {
      if (!context) return;
      let string = strings.get(midi);
      if (!string) {
        const { samples, speed } = pluckedString(midi, context.sampleRate);
        const buffer = context.createBuffer(1, samples.length, context.sampleRate);
        buffer.copyToChannel(samples, 0);
        string = { buffer, speed };
        strings.set(midi, string);
      }
      const source = context.createBufferSource(),
        gain = context.createGain();
      source.buffer = string.buffer;
      const { speed } = string;
      source.playbackRate.value = speed;
      const from = Math.max(at, context.currentTime);
      glide?.forEach(([seconds, semitones], i) => {
        const rate = speed * 2 ** (semitones / 12),
          { playbackRate } = source;
        if (!i) playbackRate.setValueAtTime(rate, from);
        playbackRate.linearRampToValueAtTime(rate, from + Math.max(0, seconds));
      });
      gain.gain.setValueAtTime(volume, from);
      gain.gain.setValueAtTime(volume, from + length * 0.85);
      gain.gain.linearRampToValueAtTime(0, from + length + 0.12);
      play(source, gain, from, from + length + 0.15);
    },
    chord(midis, at, length) {
      if (!context || length <= 0) return;
      for (const midi of midis) {
        const source = context.createOscillator(),
          gain = context.createGain();
        source.type = 'triangle';
        source.frequency.value = hertz(midi);
        const attack = Math.min(0.03, length / 2);
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.13 / Math.max(3, midis.length), at + attack);
        gain.gain.linearRampToValueAtTime(0, at + length);
        play(source, gain, at, at + length);
      }
    },
    click(at, strong, soft) {
      if (!context) return;
      const source = context.createOscillator(),
        gain = context.createGain(),
        from = Math.max(at, context.currentTime);
      source.type = 'square';
      source.frequency.value = strong ? 1500 : soft ? 800 : 1000;
      gain.gain.setValueAtTime(strong ? 0.09 : soft ? 0.02 : 0.05, from);
      gain.gain.exponentialRampToValueAtTime(0.001, from + 0.05);
      play(source, gain, from, from + 0.06);
    },
    stop() {
      for (const source of live) {
        try {
          source.stop();
        } catch {
          // Already over.
        }
      }
      live.clear();
    },
    close() {
      void context?.close().catch(() => {});
      context = null;
    },
  };
}
