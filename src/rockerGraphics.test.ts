import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shortCard } from './rockerGraphics';
import { createLadder } from './rockerHd/ladder';
import { knobsOn } from './rockerHd/things';
import { LEAST_AMP } from './rockerModels';

describe('shortCard', () => {
  it('leaves the name of the graphics card', () => {
    expect(
      shortCard(
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 (0x00002206) Direct3D11 vs_5_0 ps_5_0, D3D11-31.0.15.3623)',
      ),
    ).toBe('NVIDIA GeForce RTX 3080');
    expect(shortCard('ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(
      'Intel(R) UHD Graphics 770',
    );
    expect(shortCard('Apple GPU')).toBe('Apple GPU');
  });
});

it('puts a knob even on the narrowest amplifier, else the high graphics do not start', () => {
  expect(knobsOn(0.7)).toBe(1);
  expect(knobsOn(LEAST_AMP)).toBeGreaterThan(0);
  expect(knobsOn(9)).toBe(7);
});

describe('createLadder', () => {
  let focus = true;
  beforeEach(() => {
    focus = true;
    vi.stubGlobal('document', { hidden: false, hasFocus: () => focus });
  });
  afterEach(() => vi.unstubAllGlobals());
  /** Runs for so many seconds; `gap` says how long a picture takes on a rung (s). */
  function run(seconds: number, gap: (step: number, picture: number) => number) {
    let step = 0;
    const steps: number[] = [],
      slow = vi.fn();
    const ladder = createLadder({ onStep: (to) => steps.push((step = to)), onSlow: slow }, () => {});
    for (let time = 0, i = 0; time < seconds; i++) ladder.watch((time += gap(step, i)));
    return { steps, slow };
  }

  it('stays fine at 60 pictures a second, whatever hitches there are', () => {
    const { steps, slow } = run(60, (_, i) => (i % 12 ? 1 / 60 : 0.6));
    expect(steps).toEqual([]);
    expect(slow).not.toHaveBeenCalled();
  });
  it('does not judge while another window has the focus', () => {
    focus = false;
    const { steps, slow } = run(300, () => 1.01);
    expect(steps).toEqual([]);
    expect(slow).not.toHaveBeenCalled();
  });
  it('gets coarser until it is fast enough', () => {
    const { steps, slow } = run(60, (step) => [0.05, 0.035, 0.018, 0.01][step]);
    expect(steps).toEqual([1, 2]);
    expect(slow).not.toHaveBeenCalled();
  });
  it('gives up where even the coarsest picture is slow', () => {
    const { steps, slow } = run(120, () => 0.1);
    expect(steps).toEqual([1, 2, 3]);
    expect(slow).toHaveBeenCalledWith(10);
  });
  it('goes back to the fine picture on a screen with 30 pictures a second', () => {
    const { steps, slow } = run(120, () => 1 / 30);
    expect(steps).toEqual([1, 2, 3, 0]);
    expect(slow).not.toHaveBeenCalled();
  });
});
