import { useLayoutEffect, type RefObject } from 'react';

/** Room between two chords, as a share of the chord size. */
const GAP = 0.35;

/**
 * Places the chords of one row (`[data-chord-row]`, its children carrying `data-at`, the share of
 * the row where the chord starts): each as close to its place as the chord before leaves room for,
 * and if they still do not fit, the row's text smaller until they do. With `data-chord-row="spill"`
 * the chords may run on past the row up to the edge of the scrolling area around it (a short line
 * of lyrics with a chord near its end).
 */
export function fitChordRow(row: HTMLElement) {
  row.style.fontSize = '';
  const chords = [...row.children].filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.at !== undefined,
  );
  const width = row.clientWidth;
  if (!chords.length || !width) return;
  let room = width;
  const area = row.dataset.chordRow === 'spill' ? row.closest('main') : null;
  if (area) {
    const right = area.getBoundingClientRect().right - parseFloat(getComputedStyle(area).paddingRight);
    room = Math.max(width, right - row.getBoundingClientRect().left);
  }
  for (let pass = 0; pass < 3; pass++) {
    const size = parseFloat(getComputedStyle(row).fontSize) || 16;
    const gap = GAP * size;
    const widths = chords.map((chord) => chord.offsetWidth);
    // Each chord at its place or right after the one before; then, from the end, pulled back so
    // that the last one still fits.
    const lefts: number[] = [];
    chords.forEach((chord, i) => {
      const wanted = Number(chord.dataset.at) * width;
      lefts.push(i === 0 ? wanted : Math.max(wanted, lefts[i - 1] + widths[i - 1] + gap));
    });
    for (let i = chords.length - 1; i >= 0; i--) {
      const limit = i === chords.length - 1 ? room - widths[i] : lefts[i + 1] - gap - widths[i];
      lefts[i] = Math.min(lefts[i], limit);
    }
    if (lefts[0] >= -0.5 || pass === 2) {
      chords.forEach((chord, i) => (chord.style.left = `${Math.max(0, lefts[i])}px`));
      return;
    }
    // Everything scales with the text, so shrinking by the overshoot fits on the next pass.
    const needed = widths.reduce((sum, w) => sum + w, 0) + gap * (chords.length - 1);
    row.style.fontSize = `${Math.max(8, size * (room / needed) * 0.98)}px`;
  }
}

/** Keeps every chord row under `root` fitted: after each change of `deps` and on resizing. */
export function useChordFit(root: RefObject<HTMLElement | null>, deps: unknown[]) {
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const rows = [...element.querySelectorAll<HTMLElement>('[data-chord-row]')];
    const fit = () => rows.forEach(fitChordRow);
    fit();
    // A row changes size with the window, the number of bars to a row and the text size.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(element);
    rows.forEach((row) => observer.observe(row));
    let live = true;
    void document.fonts?.ready.then(() => live && fit());
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
    // The caller names what changes the layout of the chords.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
