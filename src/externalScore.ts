import { invoke } from '@tauri-apps/api/core';
import type { ScoreDocument } from './ScoreStudio';
import { ensureGp7, updatedGp7 } from './gp7Document';
import { t } from './i18n';

export type ExternalEdit = { sessionId: string; baselineHash: string; context: string };
type Exported = { sessionId: string; baselineHash: string; path: string };
type Imported = { gp: string; hash: string; path: string; backupPath: string };
export function encodeGp(bytes: ArrayBuffer): string {
  const values = new Uint8Array(bytes),
    parts: string[] = [];
  for (let i = 0; i < values.length; i += 32768)
    parts.push(String.fromCharCode(...values.subarray(i, i + 32768)));
  return btoa(parts.join(''));
}
export async function gpHash(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function assertCurrent(isCurrent: () => boolean) {
  if (!isCurrent())
    throw new Error(t('The loop or the score has changed. The external working copy is kept.'));
}
export async function exportExternalScore(
  document: ScoreDocument,
  context: string,
  project: string | undefined,
  isCurrent: () => boolean,
) {
  const canonical = await ensureGp7(document);
  assertCurrent(isCurrent);
  const result = await invoke<Exported>('export_external_score', {
    project: project ?? null,
    documentId: document.id,
    context,
    gp: encodeGp(canonical.gp!),
  });
  assertCurrent(isCurrent);
  if ((await gpHash(canonical.gp!)) !== result.baselineHash)
    throw new Error(t('The external working copy does not match the score.'));
  assertCurrent(isCurrent);
  return {
    document: {
      ...canonical,
      externalEdit: { sessionId: result.sessionId, baselineHash: result.baselineHash, context },
    },
    path: result.path,
  };
}
export async function prepareExternalImport(
  document: ScoreDocument,
  context: string,
  project: string | undefined,
  isCurrent: () => boolean,
) {
  const edit = document.externalEdit;
  if (!edit || edit.context !== context || !document.gp || document.edited)
    throw new Error(t('Please open this score in Guitar Pro first.'));
  if ((await gpHash(document.gp)) !== edit.baselineHash)
    throw new Error(
      t(
        'The score has since been changed in LoopStudio. Please open a new working copy in Guitar Pro. The previous external file is kept.',
      ),
    );
  assertCurrent(isCurrent);
  const result = await invoke<Imported>('read_external_score', {
    project: project ?? null,
    sessionId: edit.sessionId,
    documentId: document.id,
    context,
    baselineHash: edit.baselineHash,
    gp: encodeGp(document.gp),
  });
  assertCurrent(isCurrent);
  const bytes = Uint8Array.from(atob(result.gp), (c) => c.charCodeAt(0)).buffer;
  if ((await gpHash(bytes)) !== result.hash)
    throw new Error(t('The external file could not be read completely. Please take it over again.'));
  assertCurrent(isCurrent);
  if (result.hash === edit.baselineHash)
    return { document: null, path: result.path, backupPath: result.backupPath };
  const next = await updatedGp7(document, bytes);
  assertCurrent(isCurrent);
  if (document.origin?.trackIds) {
    const previous = document.origin.trackIds;
    next.origin = {
      ...document.origin,
      trackIds: next.tracks.map((track) => {
        const matches = document.tracks
          .map((old, index) => ({ old, index }))
          .filter(({ old }) => old.name === track.name);
        // A renamed/new/ambiguous track must not inherit another instrument's audio stem.
        return matches.length === 1 ? (previous[matches[0].index] ?? -1) : -1;
      }),
    };
  }
  return {
    document: { ...next, externalEdit: { ...edit, baselineHash: result.hash } },
    path: result.path,
    backupPath: result.backupPath,
  };
}
