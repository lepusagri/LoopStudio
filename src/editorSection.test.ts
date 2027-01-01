import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isEditorSection, loadEditorSection, playerOnPage, saveEditorSection } from './editorSection';

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('starts with the loops and remembers the choice', () => {
  expect(loadEditorSection()).toBe('loops');
  saveEditorSection('lyrics');
  expect(loadEditorSection()).toBe('lyrics');
});

it('ignores unknown stored values', () => {
  localStorage.setItem('loopstudio.editorSection', 'mixer');
  expect(loadEditorSection()).toBe('loops');
  expect(isEditorSection('score')).toBe(true);
  expect(isEditorSection('analysis')).toBe(false);
});

it('opens the score page where picking out instruments was chosen before', () => {
  localStorage.setItem('loopstudio.editorSection', 'analysis');
  expect(loadEditorSection()).toBe('score');
});

it('shows the whole player only for the loops', () => {
  expect(playerOnPage('loops')).toBe('full');
  expect(playerOnPage('lyrics')).toBe('bar');
  expect(playerOnPage('score')).toBe('bar');
  expect(playerOnPage('theory')).toBe('bar');
  expect(playerOnPage('midi')).toBe('bar');
  expect(playerOnPage('sound')).toBe('bar');
});
