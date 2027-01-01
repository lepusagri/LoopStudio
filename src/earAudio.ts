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
  /**
   * `glide`: how the pitch moves, as seconds from the start and semitones. `legato`: hammered on or
   * pulled off, without the pick.
   */
  pluck(
    midi: number,
    at: number,
    length: number,
    volume: number,
    glide?: [number, number][],
    legato?: boolean,
  ): void;
  setTone(tone: Tone): void;
  /** Works out the strings of these pitches beforehand, so that nothing comes late. */
  prepare(midis: number[]): void;
  chord(midis: number[], at: number, length: number): void;
  /** `soft`: between the beats. */
  click(at: number, strong: boolean, soft?: boolean): void;
  /** Ends everything that sounds or is planned. */
  stop(): void;
  close(): void;
};

const hertz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** How the guitar sounds: through a driven amp, or clean. */
export type Tone = 'lead' | 'clean';

/** Seconds a string is worked out for. */
const RING = 4;
/** Where the pick strikes and where the pickup listens, as a share of the string. */
const PICK = 0.14,
  PICKUP = 0.21;

/**
 * A plucked electric guitar string: the kink the pick leaves runs round a delay line and loses its
 * highs (Karplus-Strong), heard through a magnetic pickup. A string swings in two planes that fade
 * and beat a little against each other, hence two lines. They hold whole samples only; played at
 * `speed` the string is in tune.
 */
export function pluckedString(
  midi: number,
  rate: number,
  random: () => number = Math.random,
): { samples: Float32Array<ArrayBuffer>; speed: number } {
  const size = Math.round(rate * RING),
    pitch = hertz(midi),
    period = rate / pitch;
  // High notes run round more often: with less damping each time they still ring long enough to
  // hear a bend arrive.
  const damping = Math.max(0.08, Math.min(0.5, 80 / pitch));
  const whole = Math.max(3, Math.round(period - damping));
  const pluck = new Float32Array(whole + 1);
  const edge = Math.max(1, Math.round(whole * PICK));
  for (let i = 0; i <= whole; i++) pluck[i] = (i < edge ? 1 - PICK : -PICK) + (random() * 2 - 1) * 0.07;
  // The pick's rounded tip.
  for (let round = 0; round < 2; round++)
    for (let i = whole; i > 0; i--) pluck[i] = (pluck[i] + pluck[i - 1]) / 2;
  const sum = new Float32Array(size);
  const apart = Math.min(0.06, period * 0.0003);
  for (const [side, part, seconds] of [
    [-1, 0.62, 7],
    [1, 0.38, 3.5],
  ]) {
    const line = new Float32Array(size),
      lost = damping + side * apart,
      keep = 10 ** (-3 / (seconds * pitch));
    line.set(pluck);
    for (let i = whole + 1; i < size; i++)
      line[i] = keep * ((1 - lost) * line[i - whole] + lost * line[i - whole - 1]);
    for (let i = 0; i < size; i++) sum[i] += part * line[i];
  }
  // The pickup hears a wave twice, on its way there and back.
  const back = Math.max(1, Math.round(period * PICKUP)),
    samples = new Float32Array(size);
  for (let i = 0; i < size; i++) samples[i] = sum[i] - (i >= back ? 0.85 * sum[i - back] : 0);
  // The scratch of the pick.
  const scratch = Math.round(rate * 0.006);
  let before = 0;
  for (let i = 0; i < scratch; i++) {
    const value = random() * 2 - 1;
    samples[i] += (value - before) * 0.16 * (1 - i / scratch) ** 2;
    before = value;
  }
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0) || 1;
  return { samples: samples.map((value) => value / peak), speed: (pitch * (whole + damping)) / rate };
}

/** An amp: what comes in is driven, a speaker takes the fizz away, a small room answers. */
function amplifier(context: BaseAudioContext, drive: number, level: number, bass: number): GainNode {
  const filter = (type: BiquadFilterType, frequency: number, q: number, gain = 0) => {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.gain.value = gain;
    return node;
  };
  const into = context.createGain(),
    out = context.createGain(),
    valve = context.createWaveShaper();
  // A valve bends one half of the wave a little more than the other.
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 1024 - 1) * drive;
    curve[i] = Math.tanh(x + 0.22) - Math.tanh(0.22);
  }
  valve.curve = curve;
  valve.oversample = '4x';
  out.gain.value = level;
  const chain: AudioNode[] = [
    into,
    // The pickup's own resonance, and less bass before the drive: it would only get muddy.
    filter('peaking', 3200, 1.1, 5),
    filter('highpass', bass, 0.7),
    filter('peaking', 750, 0.8, 4),
    valve,
    // A twelve-inch speaker in its box.
    filter('highpass', 85, 0.8),
    filter('peaking', 420, 0.9, -3),
    filter('peaking', 2400, 1, 4),
    filter('lowpass', 4600, 0.8),
    filter('lowpass', 5200, 0.6),
    out,
  ];
  chain.reduce((a, b) => a.connect(b));
  out.connect(context.destination);
  const hall = context.createConvolver(),
    wet = context.createGain(),
    answer = context.createBuffer(2, Math.round(context.sampleRate * 1.1), context.sampleRate);
  for (let side = 0; side < 2; side++) {
    const data = answer.getChannelData(side);
    let soft = 0;
    for (let i = 0; i < data.length; i++) {
      const time = i / context.sampleRate;
      // Duller and quieter the longer it lasts.
      soft += (Math.random() * 2 - 1 - soft) * (0.5 * Math.exp(-time * 2.5) + 0.06);
      data[i] = time < 0.012 ? 0 : soft * Math.exp(-time * 5.5);
    }
  }
  hall.buffer = answer;
  wet.gain.value = 0.5;
  out.connect(hall).connect(wet).connect(context.destination);
  return into;
}

export function createEarSound(): EarSound {
  let context: AudioContext | null = null;
  let tone: Tone = 'lead';
  let amps: { lead: GainNode; clean: GainNode; chords: GainNode } | null = null;
  const strings = new Map<number, { buffer: AudioBuffer; speed: number }>();
  const live = new Set<AudioScheduledSourceNode>();
  const play = (
    source: AudioScheduledSourceNode,
    gain: GainNode,
    from: number,
    to: number,
    into: AudioNode = context!.destination,
    skip = 0,
  ) => {
    source.connect(gain).connect(into);
    if (source instanceof AudioBufferSourceNode) source.start(from, skip);
    else source.start(from);
    source.stop(to);
    live.add(source);
    source.onended = () => {
      live.delete(source);
      gain.disconnect();
    };
  };
  const made = (midi: number) => {
    let string = strings.get(midi);
    if (!string) {
      const { samples, speed } = pluckedString(midi, context!.sampleRate);
      const buffer = context!.createBuffer(1, samples.length, context!.sampleRate);
      buffer.copyToChannel(samples, 0);
      string = { buffer, speed };
      strings.set(midi, string);
    }
    return string;
  };
  const stringOf = (midi: number) => {
    const string = made(midi);
    const source = context!.createBufferSource();
    source.buffer = string.buffer;
    source.playbackRate.value = string.speed;
    return { source, speed: string.speed };
  };
  return {
    resume() {
      try {
        context ??= new AudioContext({ latencyHint: 'interactive' });
        amps ??= {
          lead: amplifier(context, 16, 0.2, 130),
          clean: amplifier(context, 1.1, 0.5, 80),
          chords: amplifier(context, 0.9, 0.4, 80),
        };
        if (context.state !== 'running') void context.resume().catch(() => {});
      } catch {
        // Without sound the game still shows when each note comes.
      }
    },
    now: () => context?.currentTime ?? 0,
    latency: () => context?.outputLatency || context?.baseLatency || 0,
    prepare(midis) {
      if (context) midis.forEach(made);
    },
    setTone(next) {
      tone = next;
    },
    pluck(midi, at, length, volume, glide, legato) {
      if (!context || !amps) return;
      const { source, speed } = stringOf(midi),
        gain = context.createGain();
      const from = Math.max(at, context.currentTime);
      glide?.forEach(([seconds, semitones], i) => {
        const rate = speed * 2 ** (semitones / 12),
          { playbackRate } = source;
        if (!i) playbackRate.setValueAtTime(rate, from);
        playbackRate.linearRampToValueAtTime(rate, from + Math.max(0, seconds));
      });
      // A hammered note has no pick: it starts a moment into the string, softer.
      const loud = legato ? volume * 0.75 : volume;
      gain.gain.setValueAtTime(legato ? 0 : loud, from);
      if (legato) gain.gain.linearRampToValueAtTime(loud, from + 0.012);
      // The finger stops the string where the next note comes.
      gain.gain.setValueAtTime(loud, from + Math.max(0.02, length * 0.96));
      gain.gain.linearRampToValueAtTime(0, from + Math.max(0.02, length * 0.96) + 0.07);
      play(source, gain, from, from + length + 0.15, amps[tone], legato ? 0.05 : 0);
    },
    chord(midis, at, length) {
      if (!context || !amps || length <= 0) return;
      // A second guitar strums them, from the low strings up.
      midis.forEach((midi, i) => {
        const { source } = stringOf(midi),
          gain = context!.createGain(),
          from = at + Math.min(0.022 * i, length / 4);
        gain.gain.setValueAtTime(0.55 / Math.max(3, midis.length), from);
        gain.gain.setValueAtTime(0.55 / Math.max(3, midis.length), at + length * 0.94);
        gain.gain.linearRampToValueAtTime(0, at + length);
        play(source, gain, from, at + length, amps!.chords);
      });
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
      amps = null;
    },
  };
}
