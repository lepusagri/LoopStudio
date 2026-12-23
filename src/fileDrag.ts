import { useEffect, useState, useSyncExternalStore } from 'react';
import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { mobileApp } from './platform';

/**
 * Files dragged into the window from the Explorer or Finder. The desktop app gets them from
 * Tauri (`dragDropEnabled`) and not from the web view: only so are their names known while they
 * are still being dragged, and their paths on dropping, without copying them first.
 */

/** Dragging files in works in the desktop app only, not on phones, tablets or in a browser. */
export const canDropFiles = isTauri() && !mobileApp;

export type DroppedFile = { path: string; name: string };

/** Where files can be dropped; `accept` holds the endings without the dot. */
type Target = { accept: string[]; disabled: boolean; drop: (files: DroppedFile[]) => void };

type Drag = { names: string[]; over: Element | null };

const targets = new Map<Element, Target>();
const listeners = new Set<() => void>();
let drag: Drag | null = null;
let windowDrop: ((files: DroppedFile[]) => void) | null = null;
let started = false;

function setDrag(next: Drag | null) {
  if (next === drag || (next && drag && next.names === drag.names && next.over === drag.over)) return;
  drag = next;
  listeners.forEach((listener) => listener());
}

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

export const fitsEnding = (name: string, accept: string[]) =>
  accept.some((ending) => name.toLowerCase().endsWith(`.${ending}`));

/** Splits dropped files into those with one of the endings in `accept` and the others. */
export function sortDropped<F extends { name: string }>(files: F[], accept: string[]) {
  return {
    fitting: files.filter((file) => fitsEnding(file.name, accept)),
    others: files.filter((file) => !fitsEnding(file.name, accept)),
  };
}

/**
 * The position in CSS pixels. Tauri calls it physical everywhere, but only Windows reports
 * device pixels; macOS and Linux report the logical ones already.
 */
export function cssPoint(position: { x: number; y: number }, userAgent: string, ratio: number) {
  const scale = /\bWindows\b/.test(userAgent) ? ratio : 1;
  return { x: position.x / scale, y: position.y / scale };
}

function targetAt(position: { x: number; y: number }): Element | null {
  const { x, y } = cssPoint(position, navigator.userAgent, window.devicePixelRatio || 1);
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) if (targets.has(el)) return el;
  return null;
}

/** A target on the page (not in a hidden area) takes one of these files. */
function targetFits(names: string[]) {
  return [...targets].some(
    ([el, target]) =>
      !target.disabled &&
      el.getClientRects().length > 0 &&
      names.some((name) => fitsEnding(name, target.accept)),
  );
}

function start() {
  if (started || !canDropFiles) return;
  started = true;
  void getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter') {
        if (payload.paths.length)
          setDrag({ names: payload.paths.map(fileName), over: targetAt(payload.position) });
      } else if (payload.type === 'over') {
        if (drag) setDrag({ names: drag.names, over: targetAt(payload.position) });
      } else if (payload.type === 'leave') setDrag(null);
      else {
        const over = targetAt(payload.position);
        const files = payload.paths.map((path) => ({ path, name: fileName(path) }));
        setDrag(null);
        if (!files.length) return;
        const target = over && targets.get(over);
        if (target) {
          if (!target.disabled) target.drop(files);
        }
        // Beside a marked place that takes the file nothing happens: a near miss must not
        // open the file as something else.
        else if (!targetFits(files.map((file) => file.name))) windowDrop?.(files);
      }
    })
    .catch((error: unknown) => {
      started = false;
      console.warn('Drag and drop is not available', error);
    });
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const current = () => drag;

/** Marks an element as a place to drop files on. */
export function useDropTarget(target: Target) {
  const [element, ref] = useState<HTMLDivElement | null>(null);
  // After every render, so that `drop` always sees the latest state.
  useEffect(() => {
    if (!element) return;
    targets.set(element, target);
    return () => {
      targets.delete(element);
    };
  });
  const now = useSyncExternalStore(subscribe, current);
  return { ref, now, over: !!element && now?.over === element };
}

/**
 * Files dropped anywhere in the window outside a marked place. True while files with one of the
 * endings are dragged and no marked place on the page takes them.
 */
export function useWindowDrop(
  accept: string[],
  enabled: boolean,
  onFiles: (files: DroppedFile[]) => void,
): boolean {
  useEffect(() => {
    if (!enabled) return;
    windowDrop = onFiles;
    return () => {
      if (windowDrop === onFiles) windowDrop = null;
    };
  }, [enabled, onFiles]);
  const now = useSyncExternalStore(subscribe, current);
  return enabled && !!now && now.names.some((name) => fitsEnding(name, accept)) && !targetFits(now.names);
}

/** Reads a dropped file. Tauri lets the page read exactly the files that were dropped. */
export async function readDropped({ path, name }: DroppedFile): Promise<File> {
  const answer = await fetch(convertFileSrc(path));
  if (!answer.ok) throw new Error(`${name}: ${answer.status}`);
  return new File([await answer.blob()], name);
}
