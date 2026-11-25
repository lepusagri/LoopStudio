/** Colours that tell saved loops apart in the loop list and on the waveform. */
export const LOOP_COLORS = [
  '#baf285',
  '#f2b880',
  '#8cc8f2',
  '#e7a3d6',
  '#f2e27a',
  '#9fe0c8',
  '#c3a6f2',
  '#f29a8c',
];

export function loopColor(index: number): string {
  return LOOP_COLORS[((index % LOOP_COLORS.length) + LOOP_COLORS.length) % LOOP_COLORS.length];
}
