import { describe, expect, it } from 'vitest';
import {
  frequencyOf,
  midiOf,
  normalizeTunerPrefs,
  octaveOf,
  pitchClass,
  targetFor,
  tuningById,
} from './tuner';
import { capoHint, pitchSummary, shiftLabel } from './sound';

describe('tuner', () => {
  it('converts between hertz and notes', () => {
    expect(frequencyOf(69)).toBeCloseTo(440);
    expect(frequencyOf(45)).toBeCloseTo(110);
    expect(midiOf(82.407)).toBeCloseTo(40, 3);
    expect(midiOf(432, 432)).toBeCloseTo(69);
    expect(pitchClass(39)).toBe('D♯');
    expect(pitchClass(39, true)).toBe('E♭');
    expect(octaveOf(40)).toBe(2);
    expect(octaveOf(23)).toBe(0);
  });

  it('aims at the nearest string of the tuning, even when it is far off', () => {
    const standard = tuningById('standard');
    // The low E a semitone flat: still the low E string, 100 cents flat.
    const low = targetFor(frequencyOf(39), standard);
    expect(low.string).toBe(0);
    expect(low.cents).toBeCloseTo(-100);
    const a = targetFor(frequencyOf(45 + 0.18), standard);
    expect(a.string).toBe(1);
    expect(a.cents).toBeCloseTo(18);
    // Far from every string: the nearest note.
    const high = targetFor(frequencyOf(76.3), standard);
    expect(high.string).toBeNull();
    expect(high.midi).toBe(76);
    expect(high.cents).toBeCloseTo(30);
  });

  it('follows the reference pitch and a chosen string', () => {
    const standard = tuningById('standard');
    const target = targetFor(frequencyOf(45, 442), standard, 442);
    expect(target.cents).toBeCloseTo(0);
    const chosen = targetFor(frequencyOf(45), standard, 440, 0);
    expect(chosen.midi).toBe(40);
    expect(chosen.cents).toBeCloseTo(500);
  });

  it('normalizes stored preferences', () => {
    expect(normalizeTunerPrefs(null)).toEqual({
      tuning: 'standard',
      reference: 440,
      mute: true,
      input: null,
    });
    expect(normalizeTunerPrefs({ tuning: 'eFlat', reference: 500, mute: false, input: 1 })).toEqual({
      tuning: 'eFlat',
      reference: 450,
      mute: false,
      input: 1,
    });
    expect(normalizeTunerPrefs({ tuning: 'nope', input: 99 }).tuning).toBe('standard');
  });
});

describe('pitch block labels', () => {
  it('shows the shift and what it sounds like', () => {
    expect(shiftLabel(-1)).toBe('−1 st');
    expect(shiftLabel(2.4)).toBe('+2 st');
    expect(shiftLabel(0)).toBe('±0 st');
    expect(capoHint(-1)).toBe('E♭ standard');
    expect(capoHint(3)).toBe('Like a capo at fret 3');
    expect(capoHint(-7)).toBe('7 semitones down');
    expect(capoHint(-12)).toBe('An octave down');
    expect(pitchSummary({ semitones: -2, mode: 0 })).toBe('−2 st · Single notes');
    expect(pitchSummary(undefined)).toBe('±0 st · Chords');
  });
});
