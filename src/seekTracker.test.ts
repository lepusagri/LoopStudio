import { describe, expect, it } from 'vitest';
import { SeekTracker } from './seekTracker';

describe('SeekTracker', () => {
  it('sends no second sync seek while a slow one is still running (iOS)', () => {
    const seeks = new SeekTracker();
    expect(seeks.canSync(false, 0)).toBe(true);
    seeks.startSync(0);
    // Next frames: the element is still seeking, or has stopped but not yet reported back.
    expect(seeks.canSync(true, 16)).toBe(false);
    expect(seeks.canSync(false, 32)).toBe(false);
    // Its own seeked: the engine does not jump back to the picture.
    expect(seeks.finished()).toBe(false);
    expect(seeks.canSync(false, 48)).toBe(true);
  });

  it('never takes a sync seek for the user, even when two overlap', () => {
    const seeks = new SeekTracker();
    seeks.startSync(0);
    seeks.startSync(1); // e.g. after a stale first one
    expect(seeks.finished()).toBe(false);
    expect(seeks.finished()).toBe(false);
  });

  it("lets the user's seek win over a running sync seek", () => {
    const seeks = new SeekTracker();
    seeks.startSync(0);
    seeks.startUser();
    expect(seeks.canSync(false, 10)).toBe(false);
    // The newer seek cancels the sync seek: one seeked, and the engine follows.
    expect(seeks.finished()).toBe(true);
    expect(seeks.canSync(false, 20)).toBe(true);
    expect(seeks.finished()).toBe(true);
  });

  it('follows seeks it was not told about', () => {
    expect(new SeekTracker().finished()).toBe(true);
  });

  it('stops waiting for a sync seek that never reports back', () => {
    const seeks = new SeekTracker();
    seeks.startSync(0);
    expect(seeks.canSync(false, SeekTracker.STALE_MS - 1)).toBe(false);
    expect(seeks.canSync(false, SeekTracker.STALE_MS)).toBe(true);
    expect(seeks.finished()).toBe(true);
  });
});
