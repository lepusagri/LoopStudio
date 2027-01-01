/**
 * What a song is made of, worked out from its notes by rules alone: keys by section, the degrees
 * of the chords and where foreign ones come from, and the scales a solo uses. Pure calculation;
 * SongAnalysis.tsx shows it.
 */
import { chordTones, type ChordEvent } from './chords';
import { language, t } from './i18n';
import type { Note } from './music';
import { rankKeys, type SongKey } from './soloPosition';
import type { BarRun } from './soloSections';

const mod12 = (value: number) => ((value % 12) + 12) % 12;
type Bar = { time: number; bar: number };

/** A key set by hand for some bars (played bars, from 1). Saved with the score. */
export type SectionKey = BarRun & SongKey;

// ---- Names ----

const MAJOR_TONICS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MINOR_TONICS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
const LETTERS = 'CDEFGAB';
const PITCHES = [0, 2, 4, 5, 7, 9, 11];
/** Letters above the tonic for each semitone, so that D♯ and E♭ are told apart. */
const LETTER_STEPS = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
const german = (name: string) =>
  language() !== 'de' ? name : name === 'B♭' ? 'B' : name.startsWith('B') ? `H${name.slice(1)}` : name;

const tonic = (key: SongKey) => (key.minor ? MINOR_TONICS : MAJOR_TONICS)[key.root];
export const tonicName = (key: SongKey) => german(tonic(key));
export const keyName = (key: SongKey) =>
  key.minor ? t('{root} minor', { root: tonicName(key) }) : t('{root} major', { root: tonicName(key) });

/** A pitch as the key writes it: C♯ in A major, not D♭. */
export function spell(pitch: number, key: SongKey): string {
  const step = LETTER_STEPS[mod12(pitch - key.root)];
  const letter = (LETTERS.indexOf(tonic(key)[0]) + step) % 7;
  const shift = mod12(pitch - PITCHES[letter] + 6) - 6;
  // Nobody reads double accidentals on a fretboard.
  if (Math.abs(shift) > 1) return german(MAJOR_TONICS[mod12(pitch)]);
  return german(LETTERS[letter] + (shift > 0 ? '♯' : shift < 0 ? '♭' : ''));
}

export const INTERVAL_NAMES = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'];

// ---- Ranges of bars ----

export function runTimes(bars: Bar[], run: BarRun, duration: number): { start: number; end: number } {
  return { start: bars[run.from - 1]?.time ?? 0, end: bars[run.to]?.time ?? duration };
}

/** The chords sounding in a stretch of time; the first one may have started before it. */
export function chordsWithin(chords: ChordEvent[], start: number, end: number): ChordEvent[] {
  return chords
    .filter((chord, i) => chord.time < end - 0.03 && (chords[i + 1]?.time ?? Infinity) > start + 0.03)
    .map((chord) => (chord.time < start ? { ...chord, time: start } : chord));
}

export const notesWithin = (notes: Note[], start: number, end: number) =>
  notes.filter((note) => note.time >= start - 1e-3 && note.time < end - 1e-3);

/** The keys that bars may be in, the best first. */
export function keysOfBars(notes: Note[], chords: ChordEvent[], bars: Bar[], run: BarRun, duration: number) {
  const { start, end } = runTimes(bars, run, duration);
  return rankKeys(notesWithin(notes, start, end), chordsWithin(chords, start, end), end);
}

/** The key set by hand for these bars: an entry that mostly covers the same ones. */
export function manualKey(keys: SectionKey[] | undefined, run: BarRun): SectionKey | undefined {
  const length = (item: BarRun) => item.to - item.from + 1;
  return keys?.find((item) => {
    const shared = Math.min(item.to, run.to) - Math.max(item.from, run.from) + 1;
    return shared * 2 > Math.max(length(item), length(run));
  });
}

/** Sets or clears (null) the key of some bars. */
export function withKey(keys: SectionKey[] | undefined, run: BarRun, key: SongKey | null) {
  const old = manualKey(keys, run);
  const rest = (keys ?? []).filter((item) => item !== old);
  const next = key ? [...rest, { from: run.from, to: run.to, root: key.root, minor: key.minor }] : rest;
  return next.length ? next.sort((a, b) => a.from - b.from) : undefined;
}

// ---- Sections ----

export type SongSection = BarRun & { name: string; solo?: boolean };

/** Sections from the names written in the score, in playing order. */
export function writtenSections(bars: Bar[], names: Map<number, string>): SongSection[] {
  const found: SongSection[] = [];
  bars.forEach((bar, i) => {
    const name = names.get(bar.bar);
    const last = found[found.length - 1];
    if (name) found.push({ from: i + 1, to: i + 1, name });
    else if (last) last.to = i + 1;
    else found.push({ from: 1, to: 1, name: t('Start') });
  });
  return found.length > 1 ? found : [];
}

/** How little of a key change is believed: a stay of fewer bars is a detour, not a new key. */
const SWITCH = 1.5;
const SHORTEST = 4;

/** Stretches in one key, where the score names no sections. */
export function keyRuns(chords: ChordEvent[], bars: Bar[], duration: number): BarRun[] {
  const keys = Array.from({ length: 24 }, (_, i) => ({ root: i % 12, minor: i >= 12 }));
  const scale = (key: SongKey) => (key.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]);
  let costs = keys.map(() => 0);
  const back: number[][] = [];
  bars.forEach((_, i) => {
    const { start, end } = runTimes(bars, { from: i + 1, to: i + 1 }, duration);
    const inBar = chordsWithin(chords, start, end);
    const best = costs.indexOf(Math.min(...costs));
    const from: number[] = [];
    costs = keys.map((key, k) => {
      const steps = scale(key);
      let cost = 0;
      inBar.forEach((chord, c) => {
        const length = ((inBar[c + 1]?.time ?? end) - chord.time) / (end - start || 1);
        const tones = chordTones(chord);
        const outside = tones.filter((tone) => !steps.includes(mod12(chord.root + tone - key.root))).length;
        const home = chord.root === key.root && !tones.includes(key.minor ? 4 : 3);
        cost += length * (outside / tones.length - (home ? 0.3 : 0));
      });
      // On a tie the change comes as late as possible: a chord of both keys still belongs to the first.
      const stay = costs[k] < costs[best] + SWITCH - 1e-9;
      from.push(stay ? k : best);
      return cost + (stay ? costs[k] : costs[best] + SWITCH);
    });
    back.push(from);
  });
  if (!bars.length) return [];
  let state = costs.indexOf(Math.min(...costs));
  const path: number[] = [];
  for (let i = back.length - 1; i >= 0; i--) {
    path.unshift(state);
    state = back[i][state];
  }
  const runs: (BarRun & { key: SongKey })[] = [];
  const signature = (key: SongKey) => mod12(key.root + (key.minor ? 3 : 0));
  path.forEach((k, i) => {
    const last = runs[runs.length - 1];
    // Relative keys share their notes; going from one to the other is no break.
    if (last && signature(last.key) === signature(keys[k])) last.to = i + 1;
    else runs.push({ from: i + 1, to: i + 1, key: keys[k] });
  });
  const merged: BarRun[] = [];
  for (const { from, to } of runs) {
    const last = merged[merged.length - 1];
    if (last && (to - from + 1 < SHORTEST || last.to - last.from + 1 < SHORTEST)) last.to = to;
    else merged.push({ from, to });
  }
  return merged;
}

/** All sections to look at: the song's own ones, and solos where they are not named already. */
export function songSections(
  written: SongSection[],
  runs: BarRun[],
  solos: (BarRun & { name: string })[],
): SongSection[] {
  const overlaps = (a: BarRun, b: BarRun) => {
    const shared = Math.min(a.to, b.to) - Math.max(a.from, b.from) + 1;
    return shared / Math.max(a.to - a.from + 1, b.to - b.from + 1) > 0.7;
  };
  const base: SongSection[] = written.length
    ? written
    : runs.map((run) => ({
        ...run,
        name: runs.length === 1 ? t('Whole song') : t('Bars {from}–{to}', { from: run.from, to: run.to }),
      }));
  const out = base.map((item) => ({ ...item }));
  for (const solo of solos) {
    const named = out.find((item) => !item.solo && overlaps(item, solo));
    if (named && (written.length || runs.length > 1)) Object.assign(named, solo, { solo: true });
    else out.push({ ...solo, solo: true });
  }
  return out.sort((a, b) => a.from - b.from || b.to - a.to);
}

// ---- Chords in a key ----

const DEGREES = ['I', '♭II', 'II', '♭III', 'III', 'IV', '♯IV', 'V', '♭VI', 'VI', '♭VII', 'VII'];
const isMinor = (chord: ChordEvent) => chordTones(chord).includes(3);

/** The degree as in "♭VII" or "ii7"; small letters are minor chords. */
export function degreeName(chord: ChordEvent, key: SongKey): string {
  const roman = DEGREES[mod12(chord.root - key.root)];
  const suffix = chord.suffix === '5' ? '' : chord.suffix.replace(/^(min|m(?!aj)|-)/, '');
  return (isMinor(chord) ? roman.replace(/[IV]+/, (letters) => letters.toLowerCase()) : roman) + suffix;
}

/** Tones of a chord outside the key, and where it probably comes from. */
export function foreignChord(chord: ChordEvent, key: SongKey): { tones: string[]; why: string } | null {
  const scale = key.minor ? MINOR : MAJOR;
  const all = chordTones(chord);
  const outside = all
    .map((tone) => mod12(chord.root + tone))
    .filter((pitch) => !scale.includes(mod12(pitch - key.root)));
  if (!outside.length) return null;
  const step = mod12(chord.root - key.root),
    major = all.includes(4),
    seventh = major && all.includes(10);
  // As the chord writes them: the third of B7 is D♯ in any key.
  const tones = outside.map((pitch) => spell(pitch, { root: chord.root, minor: isMinor(chord) }));
  const why = () => {
    if (key.minor && step === 7 && major) return t('dominant with leading tone, from harmonic minor');
    if (key.minor && step === 5 && major) return t('major IV, typical of Dorian');
    if (!key.minor && seventh && (step === 0 || step === 5)) return t('blues seventh');
    if (!key.minor && step === 10 && !isMinor(chord)) return t('♭VII, typical of Mixolydian and rock');
    if (!key.minor && (([3, 8].includes(step) && major) || (step === 5 && isMinor(chord))))
      return t('borrowed from {key}', { key: keyName({ root: key.root, minor: true }) });
    if (major && step !== 0 && scale.includes(mod12(step + 5)))
      return t('secondary dominant to {root}', { root: spell(chord.root + 5, key) });
    return t('not from the key');
  };
  return { tones, why: why() };
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

/** Well-known progressions found among the degrees, with how often they come. */
export function progressions(degrees: string[]): { degrees: string; name: string; count: number }[] {
  const known: [string, string][] = [
    ['I V vi IV', t('four-chord pop progression')],
    ['I vi IV V', t('fifties progression')],
    ['i ♭VI ♭III ♭VII', t('minor pop progression')],
    ['i ♭VII ♭VI V', t('Andalusian cadence')],
    ['I ♭VII IV', t('rock progression with ♭VII')],
    ['♭VI ♭VII I', t('climb to the I by ♭VI and ♭VII')],
    ['i ♭VI ♭VII', t('minor rock progression')],
    ['ii V I', t('II–V–I cadence')],
    ['i IV', t('Dorian change')],
  ];
  const plain = degrees
    .map((degree) => /^[♭♯]?[IViv]+/.exec(degree)?.[0] ?? degree)
    .filter((degree, i, all) => degree !== all[i - 1]);
  const found: { degrees: string; name: string; count: number }[] = [];
  for (const [pattern, name] of known) {
    const parts = pattern.split(' ');
    let count = 0;
    for (let i = 0; i + parts.length <= plain.length; i++)
      if (parts.every((part, j) => plain[i + j] === part)) count++;
    // Once is enough for four chords; two in a row prove little.
    if (count >= (parts.length > 2 ? 1 : 2)) found.push({ degrees: parts.join('–'), name, count });
  }
  return found.slice(0, 2);
}

// ---- The scales of a solo ----

export type ScaleId =
  | 'minorPentatonic'
  | 'blues'
  | 'majorPentatonic'
  | 'ionian'
  | 'mixolydian'
  | 'lydian'
  | 'aeolian'
  | 'dorian'
  | 'phrygian'
  | 'harmonicMinor'
  | 'mixed';
/** `telling`: the steps that set the scale apart from its neighbours. */
export type Scale = { id: ScaleId; steps: number[]; telling: number[] };
export const SCALES: Scale[] = [
  { id: 'minorPentatonic', steps: [0, 3, 5, 7, 10], telling: [] },
  { id: 'blues', steps: [0, 3, 5, 6, 7, 10], telling: [6] },
  { id: 'majorPentatonic', steps: [0, 2, 4, 7, 9], telling: [] },
  { id: 'ionian', steps: MAJOR, telling: [4, 11] },
  { id: 'mixolydian', steps: [0, 2, 4, 5, 7, 9, 10], telling: [4, 10] },
  { id: 'lydian', steps: [0, 2, 4, 6, 7, 9, 11], telling: [6] },
  { id: 'aeolian', steps: MINOR, telling: [8] },
  { id: 'dorian', steps: [0, 2, 3, 5, 7, 9, 10], telling: [9] },
  { id: 'phrygian', steps: [0, 1, 3, 5, 7, 8, 10], telling: [1] },
  { id: 'harmonicMinor', steps: [0, 2, 3, 5, 7, 8, 11], telling: [8, 11] },
  { id: 'mixed', steps: [0, 2, 3, 4, 5, 7, 9, 10], telling: [3, 4] },
];
const isMode = (scale: Scale) => scale.steps.length === 7;

export function scaleName(id: ScaleId): string {
  switch (id) {
    case 'minorPentatonic':
      return t('minor pentatonic');
    case 'blues':
      return t('minor pentatonic with blue note');
    case 'majorPentatonic':
      return t('major pentatonic');
    case 'ionian':
      return t('Ionian (major)');
    case 'mixolydian':
      return t('Mixolydian');
    case 'lydian':
      return t('Lydian');
    case 'aeolian':
      return t('Aeolian (natural minor)');
    case 'dorian':
      return t('Dorian');
    case 'phrygian':
      return t('Phrygian');
    case 'harmonicMinor':
      return t('harmonic minor');
    case 'mixed':
      return t('major and minor pentatonic mixed');
  }
}

/** How long each pitch sounds in a note: a bend counts for the pitches it passes through. */
function heard(note: Note, add: (midi: number, length: number) => void) {
  const length = Math.max(0, note.duration);
  const curve = note.technique?.kind === 'bend' ? note.technique.curve : undefined;
  if (note.technique?.kind === 'mute') return;
  if (!curve?.length) return add(note.midi, length);
  const PARTS = 8;
  for (let part = 0; part < PARTS; part++) {
    const at = (part + 0.5) / PARTS;
    const next = curve.findIndex(([place]) => place >= at);
    let value = curve[curve.length - 1][1];
    if (next === 0) value = curve[0][1];
    else if (next > 0) {
      const [p0, v0] = curve[next - 1],
        [p1, v1] = curve[next];
      value = v0 + ((v1 - v0) * (at - p0)) / (p1 - p0 || 1);
    }
    add(note.midi + Math.round(value), length / PARTS);
  }
}

/** The share of each step over the key's root in the sounding time. */
export function stepShares(notes: Note[], root: number): number[] {
  const shares = new Array<number>(12).fill(0);
  for (const note of notes) heard(note, (midi, length) => (shares[mod12(midi - root)] += length));
  const total = shares.reduce((sum, share) => sum + share, 0);
  return total > 0 ? shares.map((share) => share / total) : shares;
}

export type Passage = BarRun & {
  scale: Scale;
  shares: number[];
  /** Steps played outside the scale. */
  outside: number[];
  /** Steps of the scale that are not played. */
  missing: number[];
  /** Seven-note scales that hold every note played, those closest to the chords first. */
  fits: Scale[];
  /** The chords speak for the first of them. */
  decided: boolean;
};

/** A share of less than this is a slip or a passing note. */
const PLAYED = 0.02;
const CHANGE = 0.55;

const outsideTones = (scale: Scale, chords: ChordEvent[], root: number) => {
  const tones = chords.flatMap((chord) => chordTones(chord).map((tone) => mod12(chord.root + tone - root)));
  return tones.length ? tones.filter((tone) => !scale.steps.includes(tone)).length / tones.length : 0;
};

/**
 * The scales of a solo, bar by bar: the one that leaves the fewest notes outside, small ones
 * first. A change of scale costs something, so that a single note doesn't cause one.
 */
export function soloScales(
  notes: Note[],
  chords: ChordEvent[],
  bars: Bar[],
  run: BarRun,
  key: SongKey,
  duration: number,
): Passage[] {
  const numbers = Array.from({ length: run.to - run.from + 1 }, (_, i) => run.from + i);
  const inBars = numbers.map((bar) => {
    const { start, end } = runTimes(bars, { from: bar, to: bar }, duration);
    return { notes: notesWithin(notes, start, end), chords: chordsWithin(chords, start, end) };
  });
  if (!inBars.some((bar) => bar.notes.length)) return [];
  let costs = SCALES.map(() => 0);
  const back: number[][] = [];
  for (const bar of inBars) {
    const shares = stepShares(bar.notes, key.root);
    const best = costs.indexOf(Math.min(...costs));
    const from: number[] = [];
    costs = SCALES.map((scale, i) => {
      const outside = shares.reduce((sum, share, step) => sum + (scale.steps.includes(step) ? 0 : share), 0);
      const cost = bar.notes.length
        ? outside * 6 +
          scale.steps.length * 0.08 +
          (isMode(scale) ? outsideTones(scale, bar.chords, key.root) * 0.35 : 0)
        : 0;
      const stay = costs[i] <= costs[best] + CHANGE;
      from.push(stay ? i : best);
      return cost + (stay ? costs[i] : costs[best] + CHANGE);
    });
    back.push(from);
  }
  let state = costs.indexOf(Math.min(...costs));
  const path: number[] = [];
  for (let i = back.length - 1; i >= 0; i--) {
    path.unshift(state);
    state = back[i][state];
  }
  const runs: (BarRun & { scale: Scale })[] = [];
  path.forEach((i, at) => {
    const last = runs[runs.length - 1];
    if (last?.scale === SCALES[i]) last.to = numbers[at];
    else runs.push({ from: numbers[at], to: numbers[at], scale: SCALES[i] });
  });
  return runs.map((item) => {
    const own = inBars.slice(item.from - run.from, item.to - run.from + 1);
    const shares = stepShares(
      own.flatMap((bar) => bar.notes),
      key.root,
    );
    const used = shares.flatMap((share, step) => (share >= PLAYED ? [step] : []));
    const under = own.flatMap((bar) => bar.chords);
    const fits = SCALES.filter((scale) => isMode(scale) && used.every((step) => scale.steps.includes(step)))
      .map((scale) => ({ scale, outside: outsideTones(scale, under, key.root) }))
      .sort((a, b) => a.outside - b.outside);
    return {
      ...item,
      shares,
      outside: used.filter((step) => !item.scale.steps.includes(step)),
      missing: item.scale.steps.filter((step) => !used.includes(step)),
      fits: fits.map((fit) => fit.scale),
      decided: fits.length > 1 && fits[0].outside < fits[1].outside - 1e-6,
    };
  });
}

/** How often a solo meets a new chord on one of its tones, and on its third. */
export function targetNotes(
  notes: Note[],
  chords: ChordEvent[],
  bars: Bar[],
  run: BarRun,
  duration: number,
): { changes: number; tones: number; thirds: number } {
  const { start, end } = runTimes(bars, run, duration);
  const eighth = (end - start) / (run.to - run.from + 1) / 8;
  const result = { changes: 0, tones: 0, thirds: 0 };
  for (const chord of chordsWithin(chords, start, end)) {
    const first = notes.find((note) => note.time >= chord.time - 0.03 && note.time < chord.time + eighth);
    if (!first) continue;
    result.changes++;
    const step = mod12(first.midi - chord.root);
    if (!chordTones(chord).includes(step)) continue;
    result.tones++;
    if (step === 3 || step === 4) result.thirds++;
  }
  return result;
}
