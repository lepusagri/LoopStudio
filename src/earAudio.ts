/**
 * The sounds of learning a solo by ear: a guitar, quiet chords and a click. Everything is
 * played here, so that it also sounds in a browser joined over the network. The guitar is a real one:
 * see guitar/README.md.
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
   * pulled off, without the pick. `palm`: damped by the palm.
   */
  pluck(
    midi: number,
    at: number,
    length: number,
    volume: number,
    glide?: [number, number][],
    legato?: boolean,
    palm?: boolean,
  ): void;
  /** A string struck while it is damped: a short, dull stroke. */
  thud(midi: number, at: number, volume: number): void;
  /** A string that sounds until it is let go and can be bent meanwhile; null without sound. */
  hold(midi: number, volume: number): Held | null;
  setTone(tone: Tone): void;
  /** Until the guitar and the device are ready; null once they are, or cannot be had. */
  loading(): Promise<void> | null;
  chord(midis: number[], at: number, length: number): void;
  /** `soft`: between the beats. */
  click(at: number, strong: boolean, soft?: boolean): void;
  /** Ends everything that sounds or is planned. */
  stop(): void;
  close(): void;
};

/** A string under a finger. */
export type Held = { bend(semitones: number): void; end(): void };
/** How the guitar sounds: three recordings of the same one. */
export type Tone = 'lead' | 'crunch' | 'clean';

/** `<tone>/<pitch>-<take>.mp3`: each pitch was struck twice, since no two strokes are alike. */
const FILES = import.meta.glob<string>('./guitar/*/*.mp3', { query: '?url', import: 'default', eager: true });

/** So long a device may take until it sounds (ms). */
const WAKE = 700;
/** Sounds are made this long before they are due (s): a whole song at once would be too many. */
const AHEAD = 3;

type Recording = { midi: number; take: number; buffer: AudioBuffer; stroke: number };

/** When the pick strikes: some decoders leave a little silence before a recording. */
export function strokeOf(samples: Float32Array, rate: number): number {
  const loudest = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const first = samples.findIndex((value) => Math.abs(value) > loudest * 0.08);
  return Math.max(0, first / rate - 0.002);
}

/** The recording to play a pitch from: the nearest pitch, and its takes in turn. */
export function recordingFor<R extends { midi: number; take: number }>(
  recordings: R[],
  midi: number,
  turn: number,
): R | undefined {
  const apart = (one: R) => Math.abs(one.midi - midi);
  const least = Math.min(...recordings.map(apart));
  const near = recordings.filter((one) => apart(one) === least);
  return near[turn % near.length];
}

async function loadGuitar(tone: Tone): Promise<Recording[]> {
  const decoder = new OfflineAudioContext(1, 1, 44100);
  const files = Object.entries(FILES).filter(([path]) => path.includes(`/${tone}/`));
  return Promise.all(
    files.map(async ([path, url]) => {
      const [, midi, take] = path.match(/(\d+)-(\d+)\.mp3$/)!;
      const answer = await fetch(url);
      if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
      const buffer = await decoder.decodeAudioData(await answer.arrayBuffer());
      const stroke = strokeOf(buffer.getChannelData(0), buffer.sampleRate);
      return { midi: +midi, take: +take, buffer, stroke };
    }),
  );
}

/** Where a guitar stands in a small room. `fizz`: where its highs are cut, if at all. */
function room(context: BaseAudioContext, level: number, wetness: number, fizz?: number): GainNode {
  const into = context.createGain(),
    hall = context.createConvolver(),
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
  into.gain.value = level;
  let out: AudioNode = into;
  if (fizz) {
    const cut = context.createBiquadFilter();
    cut.type = 'lowpass';
    cut.frequency.value = fizz;
    cut.Q.value = 0.6;
    out = into.connect(cut);
  }
  out.connect(context.destination);
  hall.buffer = answer;
  wet.gain.value = wetness;
  out.connect(hall).connect(wet).connect(context.destination);
  return into;
}

/** `shift`: how much higher than asked everything with a pitch sounds right now (semitones). */
export function createEarSound(shift: () => number = () => 0): EarSound {
  let context: AudioContext | null = null;
  let tone: Tone = 'lead';
  let rooms: Record<Tone | 'chords', GainNode> | null = null;
  let turn = 0;
  /** Waiting for the device to wake up still makes sense. */
  let patient = true;
  const guitars = new Map<Tone, Recording[]>();
  const coming = new Map<Tone, Promise<void>>();
  const load = (wanted: Tone) => {
    if (guitars.has(wanted) || coming.has(wanted)) return;
    const done = loadGuitar(wanted)
      .catch((error) => {
        console.warn('The guitar could not be loaded', error);
        return [];
      })
      .then((recordings) => {
        guitars.set(wanted, recordings);
        coming.delete(wanted);
      });
    coming.set(wanted, done);
  };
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
  const stringOf = (asked: number, wanted: Tone) => {
    const midi = asked + shift();
    const recording = recordingFor(guitars.get(wanted) ?? [], midi, turn++);
    if (!recording) return null;
    const source = context!.createBufferSource(),
      speed = 2 ** ((midi - recording.midi) / 12);
    source.buffer = recording.buffer;
    source.playbackRate.value = speed;
    return { source, speed, stroke: recording.stroke };
  };
  const sound: EarSound = {
    resume() {
      try {
        context ??= new AudioContext({ latencyHint: 'interactive' });
        rooms ??= {
          lead: room(context, 2.9, 0.4, 7000),
          crunch: room(context, 2.7, 0.25),
          clean: room(context, 2.3, 0.25),
          chords: room(context, 1.5, 0.25),
        };
        if (context.state !== 'running') void context.resume().catch(() => {});
      } catch {
        // Without sound the game still shows when each note comes.
      }
    },
    now: () => context?.currentTime ?? 0,
    latency: () => context?.outputLatency || context?.baseLatency || 0,
    loading() {
      const waiting = [...coming.values()];
      // A sound begins late where the device has to wake up first; but not every one lets itself be woken.
      if (context?.state === 'running') patient = true;
      else if (context && patient)
        waiting.push(
          Promise.race([
            context.resume().catch(() => {}),
            new Promise<void>((done) => setTimeout(done, WAKE)),
          ]).then(() => void (patient = false)),
        );
      return waiting.length ? Promise.all(waiting).then(() => {}) : null;
    },
    setTone(next) {
      tone = next;
      load(tone);
      // The chords are always played clean.
      load('clean');
    },
    pluck(midi, at, length, volume, glide, legato, palm) {
      if (!context || !rooms) return;
      const string = stringOf(midi, tone);
      if (!string) return;
      const { source, speed, stroke } = string,
        gain = context.createGain();
      const from = Math.max(at, context.currentTime);
      glide?.forEach(([seconds, semitones], i) => {
        const rate = speed * 2 ** (semitones / 12),
          { playbackRate } = source;
        if (!i) playbackRate.setValueAtTime(rate, from);
        playbackRate.linearRampToValueAtTime(rate, from + Math.max(0, seconds));
      });
      // A hammered note has no pick: it starts a moment into the string, softer.
      const loud = legato ? volume * 0.75 : palm ? volume * 1.25 : volume;
      gain.gain.setValueAtTime(legato ? 0 : loud, from);
      if (legato) gain.gain.linearRampToValueAtTime(loud, from + 0.012);
      // The finger stops the string where the next note comes.
      let into: AudioNode = rooms[tone];
      if (palm) {
        const dull = context.createBiquadFilter();
        dull.type = 'lowpass';
        dull.frequency.value = 1400;
        dull.connect(into);
        into = dull;
        gain.gain.setTargetAtTime(0, from + 0.035, 0.055);
        length = Math.min(length, 0.3);
      } else {
        gain.gain.setValueAtTime(loud, from + Math.max(0.02, length * 0.96));
        gain.gain.linearRampToValueAtTime(0, from + Math.max(0.02, length * 0.96) + 0.07);
      }
      play(source, gain, from, from + length + 0.15, into, stroke + (legato ? 0.06 : 0));
    },
    thud(midi, at, volume) {
      const string = context && rooms ? stringOf(midi, tone) : null;
      if (!context || !rooms || !string) return;
      const { source, stroke } = string,
        gain = context.createGain(),
        dull = context.createBiquadFilter(),
        from = Math.max(at, context.currentTime);
      dull.type = 'lowpass';
      dull.frequency.value = 1100;
      dull.connect(rooms[tone]);
      gain.gain.setValueAtTime(volume * 1.5, from);
      // Gone before its pitch can be told.
      gain.gain.setTargetAtTime(0, from + 0.012, 0.016);
      play(source, gain, from, from + 0.12, dull, stroke);
    },
    hold(midi, volume) {
      const string = context && rooms ? stringOf(midi, tone) : null;
      if (!context || !rooms || !string) return null;
      const here = context,
        { source, speed, stroke } = string,
        gain = here.createGain(),
        from = here.currentTime;
      gain.gain.value = volume;
      play(source, gain, from, from + 4, rooms[tone], stroke);
      return {
        bend(semitones) {
          source.playbackRate.setTargetAtTime(speed * 2 ** (semitones / 12), here.currentTime, 0.012);
        },
        end() {
          gain.gain.setTargetAtTime(0, here.currentTime + 0.25, 0.08);
        },
      };
    },
    chord(midis, at, length) {
      if (!context || !rooms || length <= 0) return;
      // A second guitar strums them, from the low strings up.
      midis.forEach((midi, i) => {
        const string = stringOf(midi, 'clean');
        if (!string) return;
        const { source, stroke } = string,
          gain = context!.createGain(),
          from = at + Math.min(0.022 * i, length / 4);
        gain.gain.setValueAtTime(0.55 / Math.max(3, midis.length), from);
        gain.gain.setValueAtTime(0.55 / Math.max(3, midis.length), at + length * 0.94);
        gain.gain.linearRampToValueAtTime(0, at + length);
        play(source, gain, from, at + length, rooms!.chords, stroke);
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
      rooms = null;
    },
  };
  const planned = new Set<ReturnType<typeof setTimeout>>();
  const soon = (at: number, run: () => void) => {
    const wait = context ? at - context.currentTime - AHEAD : 0;
    if (wait <= 0) return run();
    const timer = setTimeout(() => {
      planned.delete(timer);
      soon(at, run);
    }, wait * 1000);
    planned.add(timer);
  };
  const forget = () => {
    for (const timer of planned) clearTimeout(timer);
    planned.clear();
  };
  return {
    ...sound,
    pluck: (midi, at, ...how) => soon(at, () => sound.pluck(midi, at, ...how)),
    thud: (midi, at, volume) => soon(at, () => sound.thud(midi, at, volume)),
    chord: (midis, at, length) => soon(at, () => sound.chord(midis, at, length)),
    click: (at, strong, soft) => soon(at, () => sound.click(at, strong, soft)),
    stop() {
      forget();
      sound.stop();
    },
    close() {
      forget();
      sound.close();
    },
  };
}
