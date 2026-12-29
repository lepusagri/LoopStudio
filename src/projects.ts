import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Session } from './music';
import { webClient, webListProjects, webOpenProject, webSaveProject } from './webClient';

export type ProjectWorkspace = {
  materialId: string | null;
  /** Separated tracks of the whole song; every loop takes its tracks from them. */
  songMaterialId?: string | null;
  selectedLoopId: string | null;
  a: number | null;
  b: number | null;
  looping: boolean;
  view: 'guitar' | 'piano' | 'notation' | 'edit';
  volume: number;
};
export type ProjectSnapshot = {
  format: 'loopstudio-project';
  version: 1;
  name: string;
  media: { file: string; name: string; kind: 'audio' | 'video' };
  session: Session;
  workspace: ProjectWorkspace;
  updatedAt: number;
  /** Only for practising until it is unlocked (`projects/lock.rs`). */
  locked?: boolean;
};
export type OpenProject = { path: string; mediaPath: string; snapshot: ProjectSnapshot; warnings: string[] };
export type RecentProject = {
  path: string;
  name: string;
  mediaName: string;
  loopCount: number;
  updatedAt: number;
  /** The project file is no longer there (folder moved or deleted). */
  missing?: boolean;
  /** Outside the project folder, so it can be taken off the list. */
  elsewhere?: boolean;
  /** The recording that was replaced and can be brought back. */
  previousMedia?: string | null;
  /** Locked against changes; only practising is possible. */
  locked?: boolean;
};
export type NewProject = {
  parent: string;
  name: string;
  source: string;
  inheritCurrent: boolean;
  mediaName?: string;
  /** Practice-session key of the recording when it is not the source path (e.g. a Jellyfin item). */
  sessionKey?: string;
};

const MEDIA_EXTENSIONS = [
  'mp3',
  'wav',
  'flac',
  'ogg',
  'm4a',
  'aac',
  'opus',
  'mp4',
  'mkv',
  'webm',
  'mov',
  'm4v',
];

/**
 * File name for the recording inside a project: the display name (e.g. a Jellyfin title) made safe
 * for Windows file names, with the source file's extension added when the name has none.
 */
export function mediaFileName(name: string, sourcePath: string): string {
  const ext = sourcePath.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? '';
  let base = [...name]
    .filter((c) => c >= ' ')
    .join('')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (!base) base = 'recording';
  const own = base.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (own && MEDIA_EXTENSIONS.includes(own)) return base;
  return ext ? `${base.slice(0, 120)}.${ext}` : base.slice(0, 120);
}
export const emptyWorkspace = (): ProjectWorkspace => ({
  materialId: null,
  selectedLoopId: null,
  a: null,
  b: null,
  looping: false,
  view: 'notation',
  volume: 0.7,
});
export async function listProjects(): Promise<RecentProject[]> {
  if (webClient) return webListProjects();
  return isTauri() ? invoke('list_projects') : [];
}
/** Removes projects from the list; their folders stay. */
export async function forgetProjects(paths: string[]): Promise<void> {
  await invoke('forget_projects', { paths });
}
/** Bytes deleting a project would free. */
export async function projectSize(path: string): Promise<number> {
  return invoke('project_size', { path });
}
/** Moves a project's own files to the recycle bin (on Android: deletes them) and forgets it. */
export async function deleteProject(path: string): Promise<void> {
  await invoke('delete_project', { path });
}
export async function openProject(path: string): Promise<OpenProject> {
  if (webClient) return webOpenProject(path);
  return invoke('open_project', { path });
}
export async function createProject(
  input: NewProject,
  session: Session,
  workspace: ProjectWorkspace,
): Promise<OpenProject> {
  return invoke('create_project', {
    parent: input.parent,
    name: input.name.trim(),
    source: input.source,
    mediaName: input.mediaName ?? null,
    session,
    workspace,
  });
}
/** Another recording for a project; loops, takes and tracks of the old one go (`projects/replace.rs`). */
export async function replaceRecording(
  path: string,
  source: string,
  mediaName?: string,
): Promise<OpenProject> {
  return invoke('replace_recording', { path, source, mediaName: mediaName ?? null });
}
/** Swaps the project with its state before the recording was replaced. */
export async function restoreRecording(path: string): Promise<OpenProject> {
  return invoke('restore_recording', { path });
}
/** Locks a project against changes, or unlocks it. */
export async function lockProject(path: string, locked: boolean): Promise<void> {
  await invoke('lock_project', { path, locked });
}
export async function saveProject(
  path: string,
  session: Session,
  workspace: ProjectWorkspace,
): Promise<void> {
  if (webClient) return webSaveProject(path, session, workspace);
  return invoke('save_project', { path, session, workspace });
}
