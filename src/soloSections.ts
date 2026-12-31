/**
 * Solo sections of a score: the bars in which a solo track plays. A guitarist who takes over a
 * solo sees that track there in the full-screen notes, without the empty bars of the solo track
 * before and after. Bars are played bars (repeats unfolded), counted from 1.
 */
import { useEffect, useState } from 'react';
import type { ScoreDocument } from './ScoreStudio';
import { scoreBars } from './ScoreSongSync';
import type { ScoreBar } from './scoreSync';
import type { SongKey } from './soloPosition';
import { t } from './i18n';

export type SoloSection = {
  id: string;
  from: number;
  to: number;
  name?: string;
  /** Learning by ear: score times at which a piece starts, where set by hand. */
  cuts?: number[];
};
export type SoloOptions = {
  /** Rests of up to this many bars inside a solo don't split it. */
  bridge: number;
  /** Shorter passages of the solo track are not taken as a solo. */
  minBars: number;
  /** Bars shown before a solo starts. */
  lead: number;
  /** Bars before a solo with a notice. */
  warn: number;
};
export type SoloSetup = SoloOptions & {
  track: number;
  sections: SoloSection[];
  /** The song's key as set by hand, for the pentatonic boxes; estimated from the notes without it. */
  key?: SongKey;
};
export type BarRun = { from: number; to: number };

export const SOLO_DEFAULTS: SoloOptions = { bridge: 2, minBars: 2, lead: 1, warn: 2 };
const EPSILON = 1e-4;

/** Index (0-based) of the played bar at a score time; -1 before the first bar. */
export function barIndexAt(bars: ScoreBar[], time: number): number {
  let low = 0,
    high = bars.length - 1,
    found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (bars[middle].time <= time + EPSILON) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/** For every played bar whether the track sounds in it. */
export function playingBars(doc: ScoreDocument, track: number): boolean[] {
  const bars = scoreBars(doc);
  const playing = bars.map(() => false);
  for (const note of doc.notes) {
    if (note.track !== track) continue;
    const first = Math.max(0, barIndexAt(bars, note.time));
    const end = note.time + Math.max(note.duration, 0);
    for (let i = first; i < bars.length && (i === first || bars[i].time < end - EPSILON); i++)
      playing[i] = true;
  }
  return playing;
}

/** Runs of consecutive true values as bar numbers (1-based). */
export function barRuns(playing: boolean[]): BarRun[] {
  const runs: BarRun[] = [];
  playing.forEach((on, i) => {
    if (!on) return;
    const last = runs[runs.length - 1];
    if (last && last.to === i) last.to = i + 1;
    else runs.push({ from: i + 1, to: i + 1 });
  });
  return runs;
}

/** Joins runs whose rest in between is at most `bridge` bars. */
export function bridgeRuns(runs: BarRun[], bridge: number): BarRun[] {
  const joined: BarRun[] = [];
  for (const run of runs) {
    const last = joined[joined.length - 1];
    if (last && run.from - last.to - 1 <= bridge) last.to = Math.max(last.to, run.to);
    else joined.push({ ...run });
  }
  return joined;
}

/** The solo passages of a track, and the passages too short to count as one. */
export function detectSolos(
  doc: ScoreDocument,
  track: number,
  options: Pick<SoloOptions, 'bridge' | 'minBars'> = SOLO_DEFAULTS,
): { sections: BarRun[]; short: BarRun[] } {
  const runs = bridgeRuns(barRuns(playingBars(doc, track)), Math.max(0, options.bridge));
  const long = (run: BarRun) => run.to - run.from + 1 >= Math.max(1, options.minBars);
  return { sections: runs.filter(long), short: runs.filter((run) => !long(run)) };
}

/** A track that is probably the solo track, by its name. */
export function guessSoloTrack(doc: ScoreDocument): number | null {
  return doc.tracks.find((track) => /\b(solo|lead)/i.test(track.name))?.id ?? null;
}

let counter = 0;
export function newSectionId(): string {
  counter = (counter + 1) % 1e6;
  return `solo-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Sections as found in the track, keeping names of sections that overlap an old one. */
export function soloSetup(
  doc: ScoreDocument,
  track: number,
  options: SoloOptions,
  previous?: SoloSetup,
): SoloSetup {
  const found = detectSolos(doc, track, options).sections;
  const sections = found.map((run) => {
    const old =
      previous?.track === track
        ? previous.sections.find((item) => item.from <= run.to && item.to >= run.from)
        : undefined;
    return {
      id: old?.id ?? newSectionId(),
      from: run.from,
      to: run.to,
      ...(old?.name ? { name: old.name } : {}),
      ...(old?.cuts && old.from === run.from && old.to === run.to ? { cuts: old.cuts } : {}),
    };
  });
  return { ...options, track, sections };
}

/** Sorted, inside the score and without overlaps (a later section starts after the one before). */
export function cleanSections(sections: SoloSection[], barCount: number): SoloSection[] {
  const sorted = sections
    .map((item) => ({
      ...item,
      from: Math.max(1, Math.min(barCount, Math.round(item.from))),
      to: Math.max(1, Math.min(barCount, Math.round(item.to))),
    }))
    .map((item) => (item.to < item.from ? { ...item, from: item.to, to: item.from } : item))
    .sort((a, b) => a.from - b.from);
  const result: SoloSection[] = [];
  for (const item of sorted) {
    const last = result[result.length - 1];
    if (last && item.from <= last.to) {
      if (item.to > last.to) result.push({ ...item, from: last.to + 1 });
    } else result.push(item);
  }
  return result;
}

export function sectionName(setup: SoloSetup, section: SoloSection): string {
  const name = section.name?.trim();
  return name || t('Solo {n}', { n: setup.sections.findIndex((item) => item.id === section.id) + 1 });
}

/** Start and end of a section in score seconds; `lead` bars before it count in. */
export function sectionTimes(doc: ScoreDocument, section: BarRun, lead = 0): { start: number; end: number } {
  const bars = scoreBars(doc);
  const first = Math.max(0, Math.min(bars.length - 1, section.from - 1 - Math.max(0, lead)));
  return {
    start: bars[first]?.time ?? 0,
    end: bars[section.to]?.time ?? doc.duration,
  };
}

/** The written bars (1-based, as in the score file) that cover a section and its lead-in. */
export function writtenRange(
  doc: ScoreDocument,
  section: BarRun,
  lead = 0,
): { start: number; count: number } {
  const bars = scoreBars(doc);
  const first = Math.max(0, section.from - 1 - Math.max(0, lead)),
    last = Math.min(bars.length - 1, section.to - 1);
  const written = bars.slice(first, last + 1).map((bar) => bar.bar);
  if (!written.length) return { start: 1, count: 1 };
  const start = Math.min(...written);
  return { start, count: Math.max(...written) - start + 1 };
}

export type SoloMoment = {
  section: SoloSection;
  /** 'warn': notice only; 'lead': the solo is shown already; 'solo': within the solo. */
  phase: 'warn' | 'lead' | 'solo';
  /** Bars until the solo starts (0 within it). */
  until: number;
  /** Bar within the solo (1-based; 0 before it) and the solo's length. */
  bar: number;
  length: number;
};

/** Where the playback stands relative to the taken-over solos at a score time. */
export function soloAt(
  doc: ScoreDocument,
  options: Pick<SoloOptions, 'lead' | 'warn'>,
  sections: SoloSection[],
  time: number,
): SoloMoment | null {
  const bars = scoreBars(doc);
  const current = barIndexAt(bars, time) + 1;
  if (current < 1) return null;
  for (const section of sections) {
    const length = section.to - section.from + 1;
    if (current >= section.from && current <= section.to)
      return { section, phase: 'solo', until: 0, bar: current - section.from + 1, length };
    const until = section.from - current;
    if (until > 0 && until <= options.lead) return { section, phase: 'lead', until, bar: 0, length };
    if (until > 0 && until <= options.warn) return { section, phase: 'warn', until, bar: 0, length };
  }
  return null;
}

/** How this device shows taken-over solos; kept per device like the musician's own track. */
export type SoloView = 'switch' | 'stack' | 'chords';
export type SoloPrefs = { on: boolean; view: SoloView; skipped: string[] };
const KEY = 'loopstudio.soloTakeover';
export const SOLO_PREFS: SoloPrefs = { on: false, view: 'switch', skipped: [] };

export function loadSoloPrefs(): SoloPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SoloPrefs> | null;
    return {
      on: raw?.on === true,
      view: raw?.view === 'stack' || raw?.view === 'chords' ? raw.view : 'switch',
      skipped: Array.isArray(raw?.skipped)
        ? raw.skipped.filter((id) => typeof id === 'string').slice(-500)
        : [],
    };
  } catch {
    return SOLO_PREFS;
  }
}

const listeners = new Set<(prefs: SoloPrefs) => void>();
export function saveSoloPrefs(prefs: SoloPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Without storage the choice lasts for this session only.
  }
  listeners.forEach((listener) => listener(prefs));
}

/** The device's solo choice, shared by every place that shows or changes it. */
export function useSoloPrefs(): [SoloPrefs, (next: SoloPrefs) => void] {
  const [prefs, setPrefs] = useState(loadSoloPrefs);
  useEffect(() => {
    listeners.add(setPrefs);
    return () => {
      listeners.delete(setPrefs);
    };
  }, []);
  return [prefs, saveSoloPrefs];
}

/** The sections this device takes over: none while switched off or when the own track is the solo track. */
export function takenSections(
  setup: SoloSetup | undefined,
  prefs: SoloPrefs,
  ownTrack: number,
): SoloSection[] {
  if (!setup || !prefs.on || setup.track === ownTrack) return [];
  return setup.sections.filter((section) => !prefs.skipped.includes(section.id));
}

/** The solo track drawn under the own one, bright only in the taken-over solos. */
export type SoloStack = { track: number; bright: number[] };

/**
 * The solo track to draw under the musician's own track, with the written bars (0-based) of
 * the solos he takes over; null when nothing is taken over or the score file can't show two
 * tracks (only a Guitar Pro file, unedited, has them both).
 */
export function soloStack(
  doc: ScoreDocument,
  setup: SoloSetup | undefined,
  sections: SoloSection[],
): SoloStack | null {
  if (!setup || !sections.length || !doc.gp || doc.edited) return null;
  const bright = new Set<number>();
  for (const section of sections) {
    const range = writtenRange(doc, section);
    for (let i = 0; i < range.count; i++) bright.add(range.start - 1 + i);
  }
  return { track: setup.track, bright: [...bright].sort((a, b) => a - b) };
}

type AlphaTabModule = typeof import('@coderline/alphatab');
type AlphaTabScore = InstanceType<AlphaTabModule['model']['Score']>;

/**
 * Pales the solo track's bars outside the taken-over solos, so the line stays in its place all
 * through the song without drawing the eye. Called on the loaded score, before it is drawn.
 */
export function paleSoloBars(
  at: AlphaTabModule,
  score: AlphaTabScore,
  stack: SoloStack,
  dark: boolean,
): void {
  const { model } = at;
  const pale = dark ? new model.Color(255, 255, 255, 60) : new model.Color(22, 27, 23, 60);
  const keys = (values: object) =>
    Object.values(values).filter((value): value is number => typeof value === 'number');
  const barKeys = keys(model.BarSubElement),
    beatKeys = keys(model.BeatSubElement),
    noteKeys = keys(model.NoteSubElement);
  const bright = new Set(stack.bright);
  const track = score.tracks.find((item) => item.index === stack.track);
  for (const staff of track?.staves ?? [])
    for (const bar of staff.bars) {
      if (bright.has(bar.index)) continue;
      bar.style = new model.BarStyle();
      for (const key of barKeys) bar.style.colors.set(key, pale);
      for (const voice of bar.voices)
        for (const beat of voice.beats) {
          beat.style = new model.BeatStyle();
          for (const key of beatKeys) beat.style.colors.set(key, pale);
          for (const note of beat.notes) {
            note.style = new model.NoteStyle();
            for (const key of noteKeys) note.style.colors.set(key, pale);
          }
        }
    }
}
