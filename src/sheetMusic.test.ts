import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { sheetMusicDocument } from './sheetMusic';
import { tuning } from './music';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

beforeEach(() => {
  invoke.mockReset();
});

it('keeps recognised piano notation including both staves and sets the chosen tempo', async () => {
  const { document, warnings } = await sheetMusicDocument(fixture('omr-piano.musicxml'), {
    instrument: 'piano',
    bpm: 90,
    title: 'Music21 Fragment',
  });
  expect(warnings).toEqual([]);
  expect(document.name).toBe('Music21 Fragment.gp');
  expect(document.gpFormat).toBe('gp7');
  expect(document.tracks.map((t) => t.name)).toEqual(['Klavier']);
  expect(document.notes).toHaveLength(71);
  expect(document.bpm).toBe(90);
  expect(document.barCount).toBe(12);
  expect(document.meter).toEqual({ numerator: 3, denominator: 4 });
  // 12 Takte zu je drei Vierteln bei 90 BPM
  expect(document.duration).toBeCloseTo((12 * 3 * 60) / 90, 3);
  // Bass- und Violinschlüssel bleiben getrennt: tiefster Ton G2, höchster G5.
  expect(Math.min(...document.notes.map((n) => n.midi))).toBe(43);
  expect(Math.max(...document.notes.map((n) => n.midi))).toBe(79);
});

it('plays guitar notation an octave lower and adds tablature positions', async () => {
  const melody = fixture('omr-melody.musicxml');
  const written = (await sheetMusicDocument(melody, { instrument: 'piano', bpm: 120 })).document;
  invoke.mockImplementation(async (command: string, args: { notes: { pitch: number }[] }) => {
    expect(command).toBe('assign_fingerings');
    // Einfache Zuordnung für den Test: höchste Saite, auf der der Ton bis Bund 12 liegt.
    return {
      notes: args.notes.map((n, index) => {
        const string = tuning.findIndex((open) => n.pitch >= open && n.pitch - open <= 12);
        return { index, pitch: n.pitch, string: string + 1, fret: n.pitch - tuning[string], guitar: 1 };
      }),
      unassigned: [],
      extra_guitars: 0,
      wide_grips: 0,
    };
  });
  const { document } = await sheetMusicDocument(melody, {
    instrument: 'guitar',
    bpm: 120,
    fileName: 'foto.jpg',
  });
  expect(document.name).toBe('foto.gp');
  expect(document.tracks[0].name).toBe('Gitarre');
  expect(document.notes.map((n) => n.midi)).toEqual(written.notes.map((n) => n.midi - 12));
  for (const [i, n] of document.notes.entries()) expect(n.time).toBeCloseTo(written.notes[i].time, 6);
  expect(document.notes.every((n) => n.position)).toBe(true);
});

it('rejects empty results', async () => {
  await expect(sheetMusicDocument('', { instrument: 'piano', bpm: 120 })).rejects.toThrow(/leer/);
});
