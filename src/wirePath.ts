/**
 * The line that joins the effect chain's blocks from input to output. Where the blocks wrap, it
 * goes on through the gap between two rows, so that it reads as one chain in one order.
 */
export type WireItem = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Where the line meets the item, if not in its middle. */
  jack?: number;
};

/** How far beside the blocks the line turns to the next row. */
const TURN = 10;
const RADIUS = 6;

type Point = [x: number, y: number];

/** A line through `points` (each step straight across or down) with rounded corners. */
function rounded(points: Point[]): string {
  const parts = [`M ${points[0].join(' ')}`];
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    const next = points[i + 1];
    if (!next) {
      parts.push(`L ${x} ${y}`);
      break;
    }
    const [px, py] = points[i - 1];
    const before = Math.hypot(x - px, y - py);
    const after = Math.hypot(next[0] - x, next[1] - y);
    const r = Math.min(RADIUS, before / 2, after / 2);
    if (r <= 0) continue;
    const from = [x - ((x - px) / before) * r, y - ((y - py) / before) * r];
    const to = [x + ((next[0] - x) / after) * r, y + ((next[1] - y) / after) * r];
    parts.push(`L ${from.join(' ')} Q ${x} ${y} ${to.join(' ')}`);
  }
  return parts.join(' ');
}

/** The items in rows: a new row begins where an item stands further left than the one before. */
export function wireRows(items: WireItem[]): WireItem[][] {
  const rows: WireItem[][] = [];
  for (const item of items) {
    const row = rows[rows.length - 1];
    if (row && item.left >= row[row.length - 1].right) row.push(item);
    else rows.push([item]);
  }
  return rows;
}

/**
 * The SVG path through `items` in a box `width` × `height`. The input stands to the left and the
 * output to the right of the box; `stacked`: above and below it, `gap` away.
 */
export function wirePath(
  items: WireItem[],
  { width, height, stacked, gap }: { width: number; height: number; stacked: boolean; gap: number },
): string {
  const rows = wireRows(items).map((row) => ({
    right: row[row.length - 1].right,
    top: Math.min(...row.map((item) => item.top)),
    bottom: Math.max(...row.map((item) => item.bottom)),
    middle: row[0].jack ?? (row[0].top + row[0].bottom) / 2,
  }));
  if (!rows.length) return '';
  const last = rows[rows.length - 1];
  const points: Point[] = stacked
    ? [
        [TURN, -gap],
        [TURN, rows[0].middle],
      ]
    : [[0, rows[0].middle]];
  rows.slice(1).forEach((row, i) => {
    const above = rows[i];
    const between = (above.bottom + row.top) / 2;
    points.push(
      [above.right + TURN, above.middle],
      [above.right + TURN, between],
      [TURN, between],
      [TURN, row.middle],
    );
  });
  if (stacked) points.push([last.right + TURN, last.middle], [last.right + TURN, height + gap]);
  else points.push([width, last.middle]);
  return rounded(points);
}
