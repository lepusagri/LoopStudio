import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createPlaybackClock, usePlaybackTime, type PlaybackClock } from './playbackClock';

describe('createPlaybackClock', () => {
  it('notifies subscribers only when the time changes', () => {
    const clock = createPlaybackClock(2);
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);
    clock.set(2);
    expect(listener).not.toHaveBeenCalled();
    clock.set(2.5);
    expect(clock.get()).toBe(2.5);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    clock.set(3);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('lets a listener unsubscribe while being notified', () => {
    const clock = createPlaybackClock();
    const second = vi.fn();
    const stop = clock.subscribe(() => stop());
    clock.subscribe(second);
    clock.set(1);
    clock.set(2);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('renders the current time through usePlaybackTime', () => {
    const clock = createPlaybackClock(12.5);
    const Probe = ({ value }: { value: PlaybackClock }) => `${usePlaybackTime(value)}`;
    expect(renderToStaticMarkup(createElement(Probe, { value: clock }))).toBe('12.5');
  });
});
