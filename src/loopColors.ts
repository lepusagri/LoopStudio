/** Colours that tell saved loops apart in the loop list and on the waveform. */
export const LOOP_COLORS = [
  '#4cc9f0',
  '#f5a524',
  '#b388ff',
  '#5ee6a8',
  '#ff8a65',
  '#f472b6',
  '#ffd166',
  '#7dd3fc',
];

export function loopColor(index: number): string {
  return LOOP_COLORS[((index % LOOP_COLORS.length) + LOOP_COLORS.length) % LOOP_COLORS.length];
}
