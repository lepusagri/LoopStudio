import { useLayoutEffect, useState, type RefObject } from 'react';
import { wirePath } from './wirePath';

/** Between the blocks and an input or output above and below them (`.fx-path.stacked`), in px. */
const STACK_GAP = 16;

/** How far down a pedal its jacks sit, as a share of its height (see the bodies in pedalLooks.ts). */
const JACK = 0.65;

/** The line behind the blocks in `container`, measured again whenever they may have moved. */
export function ChainWire({
  container,
  stacked,
}: {
  container: RefObject<HTMLDivElement | null>;
  /** Input and output lie above and below the blocks instead of at their sides. */
  stacked: boolean;
}) {
  const [line, setLine] = useState('');
  // After every render: a block added, removed or moved shows without a change of size.
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => {
      const frame = element.getBoundingClientRect();
      const items = [...element.querySelectorAll('.fx-block, .fx-add')].map((node) => {
        const box = node.getBoundingClientRect();
        return {
          left: box.left - frame.left,
          right: box.right - frame.left,
          top: box.top - frame.top,
          bottom: box.bottom - frame.top,
          jack: node.classList.contains('fx-block') ? box.top - frame.top + box.height * JACK : undefined,
        };
      });
      setLine(wirePath(items, { width: frame.width, height: frame.height, stacked, gap: STACK_GAP }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  });
  return (
    <svg className="fx-wires" aria-hidden="true">
      <path d={line} />
    </svg>
  );
}
