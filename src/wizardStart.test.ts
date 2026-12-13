import { describe, expect, it } from 'vitest';
import { clearStarts, requestStart, takeStart } from './wizardStart';

describe('wizard start requests', () => {
  it('is taken once', () => {
    requestStart('lyrics');
    expect(takeStart('score')).toBe(false);
    expect(takeStart('lyrics')).toBe(true);
    expect(takeStart('lyrics')).toBe(false);
  });

  it('is forgotten when another project opens', () => {
    requestStart('lyrics');
    requestStart('score');
    clearStarts();
    expect(takeStart('lyrics')).toBe(false);
    expect(takeStart('score')).toBe(false);
  });
});
