/**
 * Passing projects and setlists on: one `.lspack` file with the projects (and the setlist order)
 * that another LoopStudio imports. The work happens in `src-tauri/src/project_exchange.rs`.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';

export const PACK_EXTENSION = 'lspack';

/** Whether a file name (with its ending) is that of an export. */
export function isPackName(name: string): boolean {
  return name.toLowerCase().endsWith(`.${PACK_EXTENSION}`);
}

/** The effect presets the projects use and their amp models and impulse responses. */
export type SoundSummary = { presets: number; files: number; bytes: number };
export type ExportEstimate = {
  bytes: number;
  takesBytes: number;
  missing: string[];
  warnings: string[];
  sound: SoundSummary;
};
export type ExportResult = { bytes: number; projects: number; warnings: string[] };
export type PackSetlist = { name: string; songs: number[] };
export type PreviewProject = {
  name: string;
  bytes: number;
  status: 'new' | 'same' | 'different';
  existing: string | null;
};
/** The sound a pack brings and what of it is new here. */
export type SoundPreview = {
  presets: number;
  presetsNew: number;
  files: number;
  filesNew: number;
  bytes: number;
};
export type PackPreview = {
  setlist: PackSetlist | null;
  projects: PreviewProject[];
  bytes: number;
  sound: SoundPreview | null;
};
export type Choice = 'copy' | 'replace' | 'keep' | 'skip';
export type ImportChoice = { choice: Choice; existing: string | null };
export type ImportResult = { projects: (string | null)[]; setlist: PackSetlist | null };
export type ExchangeProgress = { phase: 'export' | 'import'; done: number; total: number; name: string };

export function exportEstimate(paths: string[], withTakes: boolean): Promise<ExportEstimate> {
  return invoke('export_estimate', { paths, withTakes });
}
export function exportPack(
  paths: string[],
  setlistName: string | null,
  withTakes: boolean,
  withSound: boolean,
  destination: string,
): Promise<ExportResult> {
  return invoke('export_pack', { paths, setlistName, withTakes, withSound, destination });
}
export function inspectPack(path: string, parent: string): Promise<PackPreview> {
  return invoke('inspect_pack', { path, parent });
}
export function importPack(path: string, parent: string, choices: ImportChoice[]): Promise<ImportResult> {
  return invoke('import_pack', { path, parent, choices });
}

/** What happens to each project unless the user changes it: what is there already is used. */
export function defaultChoices(preview: PackPreview): ImportChoice[] {
  return preview.projects.map((p) => ({
    choice: p.status === 'same' ? 'keep' : 'copy',
    existing: p.existing,
  }));
}

/** The setlist's songs on this device after an import: skipped projects drop out. */
export function importedSongs(result: ImportResult, preview: PackPreview): { path: string; name: string }[] {
  const setlist = result.setlist;
  if (!setlist) return [];
  return setlist.songs.flatMap((index) => {
    const path = result.projects[index];
    const name = preview.projects[index]?.name ?? '';
    return path ? [{ path, name }] : [];
  });
}

/** A file name for the export: the name without characters Windows does not allow. */
export function packFileName(name: string): string {
  const base =
    [...name]
      .filter((c) => c >= ' ')
      .join('')
      .replace(/[<>:"/\\|?*]/g, '-')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 80) || 'LoopStudio';
  return `${base}.${PACK_EXTENSION}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

/** The progress of the running export or import, or null. */
export function useExchangeProgress(active: boolean): ExchangeProgress | null {
  const [progress, setProgress] = useState<ExchangeProgress | null>(null);
  useEffect(() => {
    if (!active) return;
    const stop = listen<ExchangeProgress>('project-exchange-progress', (event) => setProgress(event.payload));
    return () => {
      void stop.then((unlisten) => unlisten());
      setProgress(null);
    };
  }, [active]);
  return active ? progress : null;
}
