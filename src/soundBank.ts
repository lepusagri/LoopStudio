import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { t } from './i18n';

/** Small General MIDI bank shipped with the app (Sonivox, from the embedded Fretwork editor). */
const BASIC_BANK_URL = `${import.meta.env.BASE_URL}fretwork/soundfont/sonivox.sf3`;

export type LoadedBank = { bytes: ArrayBuffer; full: boolean };
let cached: Promise<LoadedBank> | null = null;

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(t('Sound library not readable ({status})', { status: response.status }));
  return response.arrayBuffer();
}

/** Can the larger bank be downloaded here (desktop and Android app, not the browser demo)? */
export const canInstallFullBank = () => isTauri();

/** The installed MuseScore bank if present, otherwise the small built-in bank. Cached per session. */
export function loadSoundBank(): Promise<LoadedBank> {
  if (!cached) {
    cached = (async () => {
      const path = isTauri() ? await invoke<string | null>('sound_bank_path') : null;
      if (path) return { bytes: await fetchBytes(convertFileSrc(path)), full: true };
      return { bytes: await fetchBytes(BASIC_BANK_URL), full: false };
    })();
    cached.catch(() => (cached = null));
  }
  return cached;
}

/** Downloads the MuseScore bank (about 51 MB); the next loadSoundBank() uses it. */
export async function installFullSoundBank(): Promise<void> {
  await invoke<string>('install_sound_bank');
  cached = null;
}
