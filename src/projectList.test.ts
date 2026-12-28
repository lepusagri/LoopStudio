import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from './i18n';
import { lastUsed, shownProjects } from './projectList';
import { fewerBars, tileBars } from './projectLooks';
import { contrast } from './projectPicture';

const project = (name: string, updatedAt: number, mediaName = `${name}.mp3`) => ({
  path: name,
  name,
  mediaName,
  loopCount: 0,
  updatedAt,
});

afterEach(() => setLanguage('en'));

describe('the projects shown', () => {
  const all = [project('Song 10', 1), project('Übung', 3, 'Etude.mp4'), project('Song 2', 2)];
  const names = (query: string, sort: 'used' | 'name') =>
    shownProjects(all, query, sort).map((item) => item.name);

  it('come in the chosen order', () => {
    expect(names('', 'used')).toEqual(['Übung', 'Song 2', 'Song 10']);
    expect(names('', 'name')).toEqual(['Song 2', 'Song 10', 'Übung']);
  });
  it('are found by name and recording, without accents and in any word order', () => {
    expect(names('ubung', 'used')).toEqual(['Übung']);
    expect(names('ETUDE', 'used')).toEqual(['Übung']);
    expect(names('10 song', 'used')).toEqual(['Song 10']);
    expect(names('nothing', 'used')).toEqual([]);
  });
});

it('names the day of the last practice', () => {
  const now = new Date(2026, 11, 26, 0, 30);
  const at = (...date: [number, number, number, number]) => new Date(...date).getTime() / 1000;
  setLanguage('de');
  expect(lastUsed(at(2026, 11, 26, 0), now)).toBe('heute');
  expect(lastUsed(at(2026, 11, 25, 23), now)).toBe('gestern');
  expect(lastUsed(at(2026, 11, 9, 12), now)).toBe('9. Dez.');
  expect(lastUsed(at(2025, 11, 9, 12), now)).toBe('9. Dez. 2025');
});

it('keeps the peaks when an outline gets fewer bars', () => {
  expect(fewerBars([0.1, 1, 0.2, 0.3, 0.9, 0], 3)).toEqual([1, 0.3, 0.9]);
  expect(fewerBars([0.1, 0.2], 9)).toEqual([0.1, 0.2]);
});

it('spreads the bars of a tile over its height', () => {
  expect(tileBars([0.8, 0.8, 0.9, 0.9, 1, 1], 3).map((v) => Math.round(v * 10))).toEqual([2, 6, 10]);
  expect(tileBars([1, 1, 1], 3)).toEqual([0.5, 0.5, 0.5]);
});

it('tells a black frame from one with something to see', () => {
  expect(contrast(new Uint8ClampedArray(4 * 16))).toBe(0);
  const half = new Uint8ClampedArray(4 * 16).map((_, i) => (i < 32 ? 255 : 0));
  expect(contrast(half)).toBeGreaterThan(100);
});
