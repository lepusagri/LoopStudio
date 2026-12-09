/** The sections of the editor, chosen in the sidebar; one at a time opens below the player. */
export type EditorSection = 'analysis' | 'lyrics' | 'score' | 'sound';

const KEY = 'loopstudio.editorSection';

export function isEditorSection(value: unknown): value is EditorSection {
  return value === 'analysis' || value === 'lyrics' || value === 'score' || value === 'sound';
}

export function loadEditorSection(): EditorSection {
  try {
    const value = localStorage.getItem(KEY);
    if (isEditorSection(value)) return value;
  } catch {
    // Without storage the editor starts with the first section.
  }
  return 'analysis';
}

export function saveEditorSection(value: EditorSection): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Not remembering the choice is fine.
  }
}

const COMPACT_KEY = 'loopstudio.compactPlayer';

/** In the editor the player starts as a narrow bar, so the open section gets the room. */
export function loadPlayerCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) !== 'large';
  } catch {
    return true;
  }
}

export function savePlayerCompact(compact: boolean): void {
  try {
    localStorage.setItem(COMPACT_KEY, compact ? 'compact' : 'large');
  } catch {
    // Not remembering the choice is fine.
  }
}
