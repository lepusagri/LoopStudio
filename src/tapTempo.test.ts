import { describe, expect, it } from 'vitest';
import { createTapper, withDelayTime } from './tapTempo';
import type { ChainSpec } from './sound';

describe('tap tempo', () => {
  it('needs two taps and averages the last ones', () => {
    let now = 0;
    const tap = createTapper(() => now);
    expect(tap()).toBeNull();
    now = 500;
    expect(tap()).toBe(500);
    now = 1100;
    expect(tap()).toBe(550);
  });

  it('starts over after a long pause and stays within the delay times', () => {
    let now = 0;
    const tap = createTapper(() => now);
    tap();
    now = 400;
    tap();
    now = 5000;
    expect(tap()).toBeNull();
    now = 5005;
    expect(tap()).toBe(20);
  });

  it('sets every delay of a chain and leaves the rest', () => {
    const chain: ChainSpec = {
      links: [{ kind: 'nam' }, { kind: 'delay', params: { time: 400, mix: 30 } }],
    };
    const tapped = withDelayTime(chain, 375);
    expect(tapped.links[1].params).toEqual({ time: 375, mix: 30 });
    expect(tapped.links[0]).toBe(chain.links[0]);
    const dry: ChainSpec = { links: [{ kind: 'eq' }] };
    expect(withDelayTime(dry, 375)).toBe(dry);
  });
});
