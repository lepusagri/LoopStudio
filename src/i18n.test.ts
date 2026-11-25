import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { de } from './i18n.de';
import { language, setLanguage, t } from './i18n';
import { noteName } from './music';
import { practiceSummary, normalizeLoopPractice } from './loopPractice';

const dir = new URL('.', import.meta.url);

/** Every string literal in the first argument of t(…) / translate(…) calls in the sources. */
function sourceTexts(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of readdirSync(dir)) {
    if (!/\.tsx?$/.test(file) || file.includes('.test.') || file.startsWith('i18n')) continue;
    const source = readFileSync(new URL(file, dir), 'utf8');
    const call = /\b(?:t|translate)\(/g;
    for (let match = call.exec(source); match; match = call.exec(source)) {
      // Walk the first argument up to a top-level comma or the closing parenthesis.
      let depth = 0,
        i = call.lastIndex,
        quote = '';
      let current = '';
      for (; i < source.length; i++) {
        const c = source[i];
        if (quote) {
          if (c === '\\') {
            current += source[++i];
            continue;
          }
          if (c === quote) {
            if (quote === "'") found.set(current, file);
            quote = '';
            current = '';
          } else current += c;
          continue;
        }
        if (c === "'" || c === '`') quote = c;
        else if (c === '(' || c === '{' || c === '[') depth++;
        else if (c === ')' || c === '}' || c === ']') {
          if (depth === 0) break;
          depth--;
        } else if (c === ',' && depth === 0) break;
      }
    }
  }
  return found;
}

afterEach(() => setLanguage('en'));

it('has a German text for every English source text', () => {
  const texts = sourceTexts();
  expect(texts.size).toBeGreaterThan(500);
  const missing = [...texts].filter(([text]) => !(text in de)).map(([text, file]) => `${file}: ${text}`);
  expect(missing).toEqual([]);
});

it('keeps the placeholders of every text', () => {
  const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  const broken = Object.entries(de).filter(([en, german]) => names(en).join() !== names(german).join());
  expect(broken).toEqual([]);
});

it('has no unused German texts', () => {
  // Display names in data (sounds, models, instruments) are translated where they are shown.
  const literals = new Set<string>(sourceTexts().keys());
  for (const file of readdirSync(dir)) {
    if (!/\.tsx?$/.test(file) || file.includes('.test.') || file.startsWith('i18n')) continue;
    for (const match of readFileSync(new URL(file, dir), 'utf8').matchAll(/'((?:[^'\\]|\\.)*)'/g))
      literals.add(match[1]);
  }
  expect(Object.keys(de).filter((text) => !literals.has(text))).toEqual([]);
});

it('switches the language at once and fills placeholders', () => {
  expect(language()).toBe('en');
  expect(t('Pass {passes}', { passes: 3 })).toBe('Pass 3');
  setLanguage('de');
  expect(t('Pass {passes}', { passes: 3 })).toBe('Durchlauf 3');
  expect(t('Unknown text stays as it is')).toBe('Unknown text stays as it is');
});

it('uses B in English and H in German note names', () => {
  expect(noteName(59, true)).toBe('B3');
  setLanguage('de');
  expect(noteName(59, true)).toBe('H3');
  expect(noteName(58)).toBe('A♯');
});

it('summarises practice settings in the current language', () => {
  const practice = normalizeLoopPractice({ speed: 0.75, semitones: -2, countIn: { enabled: true, bars: 1 } });
  expect(practiceSummary(practice)).toBe('75 % · −2 st · Count-in');
  setLanguage('de');
  expect(practiceSummary(practice)).toBe('75 % · −2 HT · Einzähler');
});
