import type { LoopRhythm } from './music';

export type CountInSettings = { enabled: boolean; bars: number };
export const defaultCountIn: CountInSettings = { enabled: false, bars: 1 };

export type CountInPlan = {
  /** Click times in seconds from now; the first click of each bar is accented. */
  clicks: { time: number; accent: boolean }[];
  /** When to start the recording at A, in seconds from now. */
  playAt: number;
};

/**
 * Count-in for a loop: `bars` bars of clicks in the loop's meter and tempo, scaled to the
 * playback speed, so that the first beat inside the loop (A + firstBeat) follows the last
 * click exactly one beat later. Returns null without a known tempo.
 */
export function countInPlan(rhythm: LoopRhythm | undefined, bars: number, speed: number): CountInPlan | null {
  if (!rhythm?.bpm || rhythm.bpm <= 0 || speed <= 0) return null;
  const beatsPerBar = Math.max(1, Math.round(rhythm.beatsPerBar));
  // BPM counts quarter notes; one beat of the meter (e.g. an eighth in 6/8) lasts 240 / (bpm * unit) s.
  const beat = 240 / (rhythm.bpm * rhythm.beatUnit) / speed;
  const count = beatsPerBar * Math.max(1, Math.round(bars));
  const firstBeat = Math.max(0, rhythm.firstBeat ?? 0) / speed;
  // Shift everything later if the first beat lies further into the loop than the count-in lasts.
  const lead = Math.max(0, firstBeat - count * beat);
  const clicks = Array.from({ length: count }, (_, i) => ({
    time: lead + i * beat,
    accent: i % beatsPerBar === 0,
  }));
  return { clicks, playAt: lead + count * beat - firstBeat };
}

/** Plays the clicks and resolves when the recording should start; resolves false if cancelled. */
export async function playCountIn(plan: CountInPlan, signal: AbortSignal): Promise<boolean> {
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    const start = ctx.currentTime + 0.05;
    for (const click of plan.clicks) {
      const osc = ctx.createOscillator(),
        gain = ctx.createGain(),
        at = start + click.time;
      osc.frequency.value = click.accent ? 1500 : 1000;
      gain.gain.setValueAtTime(click.accent ? 0.2 : 0.12, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.06);
    }
    return await new Promise<boolean>((resolve) => {
      if (signal.aborted) return resolve(false);
      const timer = setTimeout(() => resolve(true), (start - ctx.currentTime + plan.playAt) * 1000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
  } finally {
    // Let the last click ring out before closing.
    setTimeout(() => void ctx.close(), 200);
  }
}
