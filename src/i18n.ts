import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { de } from './i18n.de';

/**
 * User interface language. Source texts are English; German comes from `i18n.de.ts`.
 * `t()` reads the current language at call time, so the app root re-renders on a change
 * (see `useLanguage`) and every component picks up the new texts.
 */
export type Language = 'en' | 'de';
export const LANGUAGES: { id: Language; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'de', label: 'Deutsch' },
];
const KEY = 'loopstudio.language';
const listeners = new Set<() => void>();

function stored(): Language {
  try {
    return localStorage.getItem(KEY) === 'de' ? 'de' : 'en';
  } catch {
    return 'en';
  }
}

let current: Language = stored();

/** Tells the native side, so its error and progress messages match the interface. */
function syncNative() {
  if (typeof document !== 'undefined') document.documentElement.lang = current;
  // Deferred: this runs while modules are still being imported.
  if (isTauri())
    void Promise.resolve()
      .then(() => invoke('set_language', { language: current }))
      .catch(() => {});
}
syncNative();

export function language(): Language {
  return current;
}

export function setLanguage(next: Language) {
  if (next === current) return;
  current = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Without storage the choice lasts for this session.
  }
  syncNative();
  listeners.forEach((listener) => listener());
}

export function useLanguage(): Language {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    language,
    language,
  );
}

type Values = Record<string, string | number>;

/**
 * Translates an English source text. Placeholders like `{count}` are filled from `values`.
 * Missing German entries fall back to English (a test checks that none are missing).
 */
export function t(text: string, values?: Values): string {
  const template = current === 'de' ? (de[text] ?? text) : text;
  return values ? template.replace(/\{(\w+)\}/g, (all, key: string) => String(values[key] ?? all)) : template;
}

/** Locale for numbers and dates. */
export function locale(): string {
  return current === 'de' ? 'de-DE' : 'en-GB';
}
