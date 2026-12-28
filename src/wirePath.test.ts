import { expect, it } from 'vitest';
import { wirePath, wireRows } from './wirePath';

const item = (left: number, top: number, width = 120, height = 112) => ({
  left,
  right: left + width,
  top,
  bottom: top + height,
});
const box = { width: 300, height: 244, stacked: false, gap: 16 };

it('starts a new row where the blocks wrap', () => {
  // "+" is lower than its block but in the same row.
  const rows = wireRows([item(20, 0), item(160, 0), item(20, 132), item(160, 166, 44, 44)]);
  expect(rows.map((row) => row.length)).toEqual([2, 2]);
});

it('draws one straight line through one row', () => {
  expect(wirePath([item(20, 0), item(160, 0)], box)).toBe('M 0 56 L 300 56');
});

it('meets the pedals at their jacks', () => {
  expect(wirePath([{ ...item(20, 0), jack: 70 }], box)).toBe('M 0 70 L 300 70');
});

it('goes on to the next row between the rows, in one piece', () => {
  const path = wirePath([item(20, 0), item(160, 0), item(20, 132)], box);
  expect(path.match(/M/g)).toHaveLength(1);
  expect(path).toContain('Q 290 56');
  expect(path).toContain('Q 290 122');
  expect(path).toContain('Q 10 122');
  expect(path).toContain('Q 10 188');
  expect(path.endsWith('L 300 188')).toBe(true);
});

it('comes from above and leaves below where input and output are stacked', () => {
  const path = wirePath([item(20, 0)], { ...box, height: 112, stacked: true });
  expect(path.startsWith('M 10 -16')).toBe(true);
  expect(path.endsWith('L 150 128')).toBe(true);
});

it('draws nothing without blocks', () => {
  expect(wirePath([], box)).toBe('');
});
