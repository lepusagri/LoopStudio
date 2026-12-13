/**
 * What the new-project wizard asked to start once the editor page is open: the automatic sync of
 * the lyrics or of the notes. Each request is taken once, by the panel that runs it.
 */
export type WizardStart = 'lyrics' | 'score';

/** The way on after a sync the wizard started: the next page with work, or practising. */
export type WizardNext = { label: string; run: () => void };

const pending = new Set<WizardStart>();

export function requestStart(kind: WizardStart) {
  pending.add(kind);
}

/** True once after `requestStart(kind)`. */
export function takeStart(kind: WizardStart): boolean {
  return pending.delete(kind);
}

/** Forgets every request, e.g. when another project is opened. */
export function clearStarts() {
  pending.clear();
}
