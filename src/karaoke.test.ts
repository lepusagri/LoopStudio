import { describe, expect, it } from 'vitest';
import { karaokeAt, vocalSections } from './karaoke';
import { parseLyrics, timeLyrics } from './lyrics';

const timed = timeLyrics(
  parseLyrics(
    '[00:10.00]one two <00:13.00>\n[00:14.00]three <00:16.00>\n[00:30.00]four <00:32.00>\n[00:33.00]five <00:35.00>',
  ),
);

describe('karaoke full screen', () => {
  it('counts down to the first entry', () => {
    const frame = karaokeAt(timed, 4);
    expect(frame.line).toBeNull();
    expect(frame.next?.text).toBe('one two');
    expect(frame.countdown).toEqual({ seconds: 6, fraction: 0.75 });
  });

  it('shows the sung line with the next one and keeps it through a short breath', () => {
    expect(karaokeAt(timed, 11)).toMatchObject({
      line: { text: 'one two' },
      next: { text: 'three' },
      countdown: null,
    });
    expect(karaokeAt(timed, 13.8)).toMatchObject({ line: { text: 'one two' }, countdown: null });
  });

  it('counts down during a pause after the marked end', () => {
    expect(karaokeAt(timed, 16.3).line?.text).toBe('three');
    const frame = karaokeAt(timed, 27.5);
    expect(frame.line).toBeNull();
    expect(frame.next?.text).toBe('four');
    expect(frame.countdown?.seconds).toBe(3);
    expect(frame.countdown?.fraction).toBeCloseTo(2.5 / 8);
  });

  it('shows nothing after the last line', () => {
    expect(karaokeAt(timed, 60)).toEqual({ line: null, next: null, countdown: null });
  });

  it('joins lines into sung sections for the timeline', () => {
    expect(vocalSections(timed)).toEqual([
      { start: 10, end: 16 },
      { start: 30, end: 35 },
    ]);
  });
});
