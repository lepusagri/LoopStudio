/**
 * The pages of the editor, chosen in the sidebar (on the phone in a row of tabs). Only the loops
 * page shows the whole player; lyrics, score and MIDI get a narrow play bar, sound none at all.
 */
export type EditorSection = 'loops' | 'lyrics' | 'score' | 'midi' | 'sound';

const KEY = 'loopstudio.editorSection';

export function isEditorSection(value: unknown): value is EditorSection {
  return (
    value === 'loops' || value === 'lyrics' || value === 'score' || value === 'midi' || value === 'sound'
  );
}

export function loadEditorSection(): EditorSection {
  try {
    const value = localStorage.getItem(KEY);
    if (isEditorSection(value)) return value;
    // Picking out instruments now lives on the score page.
    if (value === 'analysis') return 'score';
  } catch {
    // Without storage the editor starts with the loops.
  }
  return 'loops';
}

export function saveEditorSection(value: EditorSection): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Not remembering the choice is fine.
  }
}

/** How much of the player a page shows. */
export function playerOnPage(page: EditorSection): 'full' | 'bar' | 'none' {
  return page === 'loops' ? 'full' : page === 'sound' ? 'none' : 'bar';
}
