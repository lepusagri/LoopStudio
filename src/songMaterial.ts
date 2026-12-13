import type { LoopMaterial } from './loopMaterials';
import type { Loop } from './music';

/**
 * The song's notes, sync and analysis when a project opens. They live in the workspace material.
 * Older projects kept notes per loop: when the workspace has no score, the score of a loop is
 * taken over once, the selected loop first. The loop files stay where they are.
 */
export async function songMaterialFrom(
  workspaceId: string | null,
  loops: Loop[],
  selectedLoopId: string | null,
  load: (id: string) => Promise<LoopMaterial>,
): Promise<LoopMaterial | null> {
  const workspace = workspaceId ? await load(workspaceId) : null;
  if (workspace?.score) return workspace;
  const ordered = [
    ...loops.filter((loop) => loop.id === selectedLoopId),
    ...loops.filter((loop) => loop.id !== selectedLoopId),
  ];
  const tried = new Set<string>(workspaceId ? [workspaceId] : []);
  for (const loop of ordered) {
    const id = loop.materialId;
    if (!id || tried.has(id)) continue;
    tried.add(id);
    let material: LoopMaterial;
    try {
      material = await load(id);
    } catch {
      // A missing or damaged old loop file is simply skipped.
      continue;
    }
    if (!material.score) continue;
    return {
      ...material,
      analysis: workspace?.analysis ?? material.analysis,
      tabDraft: workspace?.tabDraft ?? material.tabDraft,
    };
  }
  return workspace;
}
