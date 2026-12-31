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
  pluck(midi: number, at: number, length: number, volume: number): void;
  chord(midis: number[], at: number, length: number): void;
  click(at: number, strong: boolean): void;
  /** Ends everything that sounds or is planned. */
  stop(): void;
  close(): void;
};

const hertz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** A plucked string: noise that runs round a delay line and loses its highs (Karplus-Strong). */
export function pluckedString(
  midi: number,
  rate: number,
  random: () => number = Math.random,
): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.round(rate * 1.8));
  // One averaging step delays by half a sample; the rest of the period is blended in between.
  const period = rate / hertz(midi) - 0.5;
  const whole = Math.floor(period),
    part = period - whole;
  for (let i = 0; i <= whole; i++) samples[i] = random() * 2 - 1;
  for (let round = 0; round < 2; round++)
    for (let i = 1; i <= whole; i++) samples[i] = (samples[i] + samples[i - 1]) / 2;
  const at = (i: number) => (i < 0 ? 0 : samples[i]);
  const delayed = (i: number) => at(i - whole) * (1 - part) + at(i - whole - 1) * part;
  for (let i = whole + 1; i < samples.length; i++) samples[i] = 0.996 * 0.5 * (delayed(i) + delayed(i - 1));
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0) || 1;
  return samples.map((value) => value / peak);
}

export function createEarSound(): EarSound {
  let context: AudioContext | null = null;
  const strings = new Map<number, AudioBuffer>();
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
    pluck(midi, at, length, volume) {
      if (!context) return;
      let buffer = strings.get(midi);
      if (!buffer) {
        const samples = pluckedString(midi, context.sampleRate);
        buffer = context.createBuffer(1, samples.length, context.sampleRate);
        buffer.copyToChannel(samples, 0);
        strings.set(midi, buffer);
      }
      const source = context.createBufferSource(),
        gain = context.createGain();
      source.buffer = buffer;
      const from = Math.max(at, context.currentTime);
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
    click(at, strong) {
      if (!context) return;
      const source = context.createOscillator(),
        gain = context.createGain(),
        from = Math.max(at, context.currentTime);
      source.type = 'square';
      source.frequency.value = strong ? 1500 : 1000;
      gain.gain.setValueAtTime(strong ? 0.09 : 0.05, from);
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
