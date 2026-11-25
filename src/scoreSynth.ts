import { WorkletSynthesizer } from 'spessasynth_lib';
// Served as an app file: the strict CSP does not allow loading worklets from elsewhere.
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url';

/** Sounds the score player offers per track (General MIDI programs); labels shown through t(). */
export const SOUNDS = [
  { id: 'piano', label: 'Grand piano', program: 0 },
  { id: 'clean', label: 'Electric guitar clean', program: 27 },
  { id: 'overdrive', label: 'Electric guitar overdrive', program: 29 },
  { id: 'distortion', label: 'Electric guitar distortion', program: 30 },
  { id: 'steel', label: 'Steel-string guitar', program: 25 },
  { id: 'nylon', label: 'Nylon-string guitar', program: 24 },
  { id: 'bass', label: 'Electric bass', program: 33 },
] as const;
export type SoundId = (typeof SOUNDS)[number]['id'];

/** Sound for a track by its name: guitars clean, bass as bass, everything else piano. */
export function defaultSound(trackName: string): SoundId {
  const name = trackName.toLowerCase();
  if (/bass/.test(name)) return 'bass';
  if (/dist|lead|rhythm|e-git|electric/.test(name) && /git|guit|lead|rhythm/.test(name)) return 'clean';
  if (/nylon|klassik|classical|konzertgit/.test(name)) return 'nylon';
  if (/akust|acoust|western|steel/.test(name)) return 'steel';
  if (/git|guit/.test(name)) return 'clean';
  return 'piano';
}

/** MIDI channel for the n-th track; channel 10 (index 9) is reserved for drums in General MIDI. */
export function channelForIndex(index: number): number {
  const channel = index % 15;
  return channel >= 9 ? channel + 1 : channel;
}

/** Sampler for the score player: SoundFont2/SF3 via spessasynth (AudioWorklet). */
export class ScoreSynth {
  private constructor(
    private readonly synth: WorkletSynthesizer,
    private readonly output: GainNode,
  ) {}

  static async create(ctx: AudioContext, soundBank: ArrayBuffer): Promise<ScoreSynth> {
    await ctx.audioWorklet.addModule(processorUrl);
    const synth = new WorkletSynthesizer(ctx);
    await synth.soundBankManager.addSoundBank(soundBank, 'main');
    await synth.isReady;
    const output = ctx.createGain();
    synth.connect(output);
    output.connect(ctx.destination);
    return new ScoreSynth(synth, output);
  }

  setSound(channel: number, sound: SoundId): void {
    const program = SOUNDS.find((s) => s.id === sound)?.program ?? 0;
    this.synth.programChange(channel, program);
  }
  noteOn(channel: number, midi: number, velocity: number): void {
    this.synth.noteOn(channel, midi, Math.max(1, Math.min(127, Math.round(velocity * 127))));
  }
  noteOff(channel: number, midi: number): void {
    this.synth.noteOff(channel, midi);
  }
  stopAll(): void {
    this.synth.stopAll(true);
  }
  setVolume(volume: number): void {
    this.output.gain.setTargetAtTime(volume, this.output.context.currentTime, 0.02);
  }
  dispose(): void {
    this.stopAll();
    this.output.disconnect();
    this.synth.disconnect(this.output);
    this.synth.destroy();
  }
}
