import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve()), isTauri: () => false }));

const { stepSpeed } = await import('./PracticeControls');

describe('stepSpeed', () => {
  it('moves in 5 % steps', () => {
    expect(stepSpeed(1, -1)).toBe(0.95);
    expect(stepSpeed(0.75, 1)).toBe(0.8);
  });
  it('snaps in-between tempos to the grid in the chosen direction', () => {
    expect(stepSpeed(0.73, -1)).toBe(0.7);
    expect(stepSpeed(0.73, 1)).toBe(0.75);
    expect(stepSpeed(0.72, 1)).toBe(0.75);
  });
  it('stays within the player range', () => {
    expect(stepSpeed(0.25, -1)).toBe(0.25);
    expect(stepSpeed(2, 1)).toBe(2);
  });
});
