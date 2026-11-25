import { describe, expect, it } from 'vitest';
import { channelForIndex, defaultSound } from './scoreSynth';

describe('score sounds', () => {
  it('picks a sound from the track name', () => {
    expect(defaultSound('Gitarre')).toBe('clean');
    expect(defaultSound('Lead Guitar')).toBe('clean');
    expect(defaultSound('Bass')).toBe('bass');
    expect(defaultSound('Akustikgitarre')).toBe('steel');
    expect(defaultSound('Classical Guitar (nylon)')).toBe('nylon');
    expect(defaultSound('Piano')).toBe('piano');
    expect(defaultSound('Rest')).toBe('piano');
  });

  it('never uses the General MIDI drum channel', () => {
    const channels = Array.from({ length: 20 }, (_, i) => channelForIndex(i));
    expect(channels).not.toContain(9);
    expect(channels.slice(0, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 10]);
    expect(Math.max(...channels)).toBe(15);
  });
});
