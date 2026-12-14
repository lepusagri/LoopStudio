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
  what: 'fetched' | 'updated' | 'sent' | 'merged' | 'copy' | 'deletedHere' | 'deletedOnPc';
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

/** Syncs with the PC; `skip` is the project open in the practice room, `only` fetches one project. */
export function runHomeSync(options: { skip?: string; only?: string } = {}): Promise<SyncReport> {
  const settings = homeSyncSettings();
  return invoke<SyncReport>('home_sync', {
    takes: settings.takes,
    keepAll: settings.keepAll,
    skip: options.skip ?? null,
    only: options.only ?? null,
  });
}

export function homeSyncStatus(): Promise<SyncReport> {
  return invoke<SyncReport>('home_sync_status');
}
