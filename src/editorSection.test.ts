import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  isEditorSection,
  loadEditorSection,
  loadPlayerCompact,
  saveEditorSection,
  savePlayerCompact,
} from './editorSection';

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('starts with picking out instruments and remembers the choice', () => {
  expect(loadEditorSection()).toBe('analysis');
  saveEditorSection('lyrics');
  expect(loadEditorSection()).toBe('lyrics');
});

it('ignores unknown stored values', () => {
  localStorage.setItem('loopstudio.editorSection', 'mixer');
  expect(loadEditorSection()).toBe('analysis');
  expect(isEditorSection('score')).toBe(true);
  expect(isEditorSection('tracks')).toBe(false);
});

it('starts with the compact player and remembers the large one', () => {
  expect(loadPlayerCompact()).toBe(true);
  savePlayerCompact(false);
  expect(loadPlayerCompact()).toBe(false);
  savePlayerCompact(true);
  expect(loadPlayerCompact()).toBe(true);
});
