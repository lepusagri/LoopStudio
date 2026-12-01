import type { Loop, Session } from './music';
import type { ProjectSnapshot, ProjectWorkspace } from './projects';

/**
 * What a browser keeps of a master's project: its own practice state. The master's project is
 * never changed; on opening, this is laid over the master's current version.
 */
export type LocalProject = {
  /** Loops the master had when this was saved; others are the browser's own loops. */
  masterLoopIds: string[];
  session: Session;
  workspace: ProjectWorkspace;
  savedAt: number;
};

/** Loop settings that belong to the person practising, not to the master's project. */
function practiceOf(loop: Loop | undefined): Pick<Loop, 'practice'> {
  return loop?.practice ? { practice: loop.practice } : {};
}

/**
 * The master's project with this browser's practice state laid over it: the master's loops in
 * the master's order (with this browser's practice settings), then the browser's own loops.
 * Loops the master has deleted since stay deleted; speed and view come from the browser.
 */
export function mergeLocal(master: ProjectSnapshot, local: LocalProject | null): ProjectSnapshot {
  if (!local) return master;
  const masterIds = new Set(master.session.loops.map((loop) => loop.id));
  const seenIds = new Set(local.masterLoopIds);
  const localById = new Map(local.session.loops.map((loop) => [loop.id, loop]));
  const loops: Loop[] = [
    ...master.session.loops.map((loop) => ({ ...loop, ...practiceOf(localById.get(loop.id)) })),
    ...local.session.loops.filter((loop) => !masterIds.has(loop.id) && !seenIds.has(loop.id)),
  ];
  const w = local.workspace;
  const selected = w.selectedLoopId ? loops.find((loop) => loop.id === w.selectedLoopId) : undefined;
  const workspace: ProjectWorkspace = selected
    ? {
        ...master.workspace,
        selectedLoopId: selected.id,
        materialId: selected.materialId ?? master.workspace.materialId,
        a: w.a,
        b: w.b,
        looping: w.looping,
        view: w.view,
        volume: w.volume,
      }
    : { ...master.workspace, selectedLoopId: null, view: w.view, volume: w.volume };
  return {
    ...master,
    session: { ...master.session, loops, speed: local.session.speed || master.session.speed },
    workspace,
  };
}

/** True for a loop that came from the master: in a browser only its own loops can be deleted. */
export function isMasterLoop(local: Pick<LocalProject, 'masterLoopIds'>, id: string) {
  return local.masterLoopIds.includes(id);
}

/** JSON with sorted keys, so the same note data compares equal however it was built. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
        )
      : item,
  );
}

/** A short hash of text (cyrb53, twice), for IDs of note data saved only in this browser. */
export function textHash(text: string): string {
  const cyrb53 = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed,
      h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
  };
  return cyrb53(1) + cyrb53(2);
}
