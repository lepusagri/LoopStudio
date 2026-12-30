import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';

/** Project sync with the paired PC (PC home service, stage 3; see src-tauri/src/home_sync.rs). */

export type HomeSyncSettings = {
  /** Sync at start and when the project list opens. */
  auto: boolean;
  /** Fetch every project of the PC, not only the ones opened here. */
  keepAll: boolean;
  /** Sync recorded takes too. */
  takes: boolean;
  /** Sync automatically only in a Wi-Fi network (not over mobile data). */
  wifiOnly: boolean;
};

export type SyncChange = {
  name: string;
  what: 'fetched' | 'updated' | 'sent' | 'merged' | 'copy' | 'deletedHere' | 'deletedOnPc' | 'removedOnPc';
};
export type RemoteOnlyProject = { id: string; name: string; size: number; updatedAt: number };
export type SyncReport = {
  pc: string;
  lastSync: number | null;
  changes: SyncChange[];
  remoteOnly: RemoteOnlyProject[];
  errors: string[];
  /** Project files on this device that take part in the sync. */
  linked: string[];
};
export type SyncProgress = { message: string; percent: number | null };

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

const KEY = 'loopstudio.homeSync';
const DEFAULTS: HomeSyncSettings = { auto: true, keepAll: false, takes: false, wifiOnly: true };

export function homeSyncSettings(): HomeSyncSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<HomeSyncSettings>;
    return { ...DEFAULTS, ...stored };
  } catch {
    return DEFAULTS;
  }
}

export function setHomeSyncSettings(settings: HomeSyncSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Then the defaults apply again after a restart.
  }
}

/** Whether the device is on mobile data now, as far as the system tells (else: not). */
export function onMobileData(): boolean {
  const connection = (navigator as Navigator & { connection?: { type?: string } }).connection;
  return connection?.type === 'cellular';
}

let lastReport: SyncReport | null = null;
const listeners = new Set<() => void>();
function keep(report: SyncReport): SyncReport {
  lastReport = report;
  for (const listener of [...listeners]) listener();
  return report;
}

/** What the last sync said, wherever it was started. */
export function useSyncReport(): SyncReport | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => lastReport,
    () => null,
  );
}

/** The app runs one sync at a time; a second one waits for the first. */
let queue: Promise<unknown> = Promise.resolve();

/** Syncs with the PC; `skip` is the project open in the practice room, `only` fetches one project. */
export function runHomeSync(options: { skip?: string; only?: string } = {}): Promise<SyncReport> {
  const run = queue.then(async () => {
    const settings = homeSyncSettings();
    return keep(
      await invoke<SyncReport>('home_sync', {
        takes: settings.takes,
        keepAll: settings.keepAll,
        skip: options.skip ?? null,
        only: options.only ?? null,
      }),
    );
  });
  queue = run.catch(() => {});
  return run;
}

export async function homeSyncStatus(): Promise<SyncReport> {
  return keep(await invoke<SyncReport>('home_sync_status'));
}
