import type { TabDraft } from './loopTabs';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { AnalysisResult } from './analysis';
import type { ScoreDocument, ScorePlaybackState } from './ScoreStudio';
import { t } from './i18n';
import { webClient, webLoadMaterial, webSaveMaterial } from './webClient';
type SavedScore = Omit<ScoreDocument, 'gp' | 'midi'> & { gp?: string; midi?: string };
export type LoopMaterial = {
  version: 1;
  tabDraft?: TabDraft;
  analysis: AnalysisResult | null;
  score: SavedScore | null;
  scoreState: ScorePlaybackState | null;
  analysisTrack: number;
  offset: number;
};
export function samePassage(a: number | null, b: number | null, start: number, end: number) {
  return a !== null && b !== null && Math.abs(a - start) < 0.01 && Math.abs(b - end) < 0.06;
}
function encode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer),
    pieces: string[] = [];
  for (let i = 0; i < bytes.length; i += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return btoa(pieces.join(''));
}
function decode(value: string): ArrayBuffer {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0)).buffer;
}
export function serializeScore(doc: ScoreDocument): SavedScore {
  const { gp, midi, ...rest } = doc;
  return { ...rest, gp: gp ? encode(gp) : undefined, ...(midi ? { midi: encode(midi) } : {}) };
}
export function restoreScore(doc: SavedScore): ScoreDocument {
  const { gp, midi, ...rest } = doc;
  return { ...rest, gp: gp ? decode(gp) : undefined, ...(midi ? { midi: decode(midi) } : {}) };
}
export async function saveMaterial(value: LoopMaterial, project?: string | null): Promise<string> {
  const data = JSON.stringify(value);
  if (webClient) return webSaveMaterial(data);
  if (isTauri())
    return project
      ? invoke('save_project_material', { path: project, data })
      : invoke('save_loop_material', { data });
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  const id = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  localStorage.setItem('loopstudio.material.' + id, data);
  return id;
}
export async function loadMaterial(id: string, project?: string | null): Promise<LoopMaterial> {
  const data =
    webClient && (project || id.startsWith('local-'))
      ? await webLoadMaterial(id, project ?? '')
      : isTauri()
        ? project
          ? await invoke<string>('load_project_material', { path: project, id })
          : await invoke<string>('load_loop_material', { id })
        : localStorage.getItem('loopstudio.material.' + id);
  if (!data) throw new Error(t('Saved note data is missing.'));
  const value = JSON.parse(data) as LoopMaterial;
  if (value.version !== 1) throw new Error(t('Unknown note data format.'));
  return value;
}
export async function findCachedAnalysis(
  source: string,
  start: number,
  end: number,
): Promise<AnalysisResult | null> {
  return isTauri() ? invoke('find_cached_analysis', { source, start, end }) : null;
}

export type CachedMaterial = { id: Promise<string>; value: LoopMaterial };
/**
 * Reuses the last saved material while its inputs are unchanged (compared by identity).
 * Autosave runs for view-only changes such as volume or A/B as well; this avoids
 * serializing the score (base64) and sending the full material to the backend again.
 * Relies on React state being updated immutably. Failed saves are not cached.
 */
export function createMaterialSaver(save: typeof saveMaterial = saveMaterial, size = 4) {
  let entries: { key: readonly unknown[]; project: string | null; cached: CachedMaterial }[] = [];
  return (key: readonly unknown[], build: () => LoopMaterial, project?: string | null): CachedMaterial => {
    const target = project ?? null;
    const hit = entries.find(
      (entry) =>
        entry.project === target &&
        entry.key.length === key.length &&
        entry.key.every((value, index) => Object.is(value, key[index])),
    );
    if (hit) return hit.cached;
    const value = build();
    const entry = { key, project: target, cached: { id: save(value, project), value } };
    entries = [entry, ...entries].slice(0, size);
    entry.cached.id.catch(() => {
      entries = entries.filter((item) => item !== entry);
    });
    return entry.cached;
  };
}
