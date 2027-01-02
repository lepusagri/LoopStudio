/**
 * What can be played in the games view: the saved loops and the solos of a song, each as a passage
 * of the recording and of the score.
 */
import { earSource } from './earPrefs';
import { loopColor } from './loopColors';
import { samePassage } from './loopMaterials';
import type { Loop } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { sectionName, sectionTimes } from './soloSections';
import { t } from './i18n';

export const SOLO_COLOR = '#f5a524';
/** Loops are set by hand: a note struck this little before one (s) still belongs to it. */
export const LOOP_SLACK = 0.06;

export type GamePassage = {
  id: string;
  /** `range`: A and B without a saved loop. `part`: where the own track plays, without marked solos. */
  kind: 'loop' | 'solo' | 'range' | 'part' | 'song';
  name: string;
  color: string;
  /** In the recording. */
  start: number;
  end: number;
  /** In the score. */
  from: number;
  to: number;
  /** The track that is played. */
  track: number;
  cuts?: number[];
  /** Notes and recording do not run together, so nobody knows which notes the loop has. */
  unsynced?: boolean;
};

type Given = {
  doc: ScoreDocument;
  /** The musician's own track. */
  track: number;
  loops: Loop[];
  a: number | null;
  b: number | null;
  /** A and B enclose something. */
  valid: boolean;
  synced: boolean;
  toScore: (time: number) => number;
  toMedia: (time: number) => number;
};

/** The own track, or the solo track where only that one plays. */
function trackIn(doc: ScoreDocument, own: number, from: number, to: number): number {
  const plays = (id: number) =>
    doc.notes.some((note) => note.track === id && note.time >= from - LOOP_SLACK && note.time < to);
  return doc.solo && !plays(own) && plays(doc.solo.track) ? doc.solo.track : own;
}

export function gamePassages(given: Given): GamePassage[] {
  const { doc, track, loops, a, b, valid, synced, toScore, toMedia } = given;
  const ofRecording = (start: number, end: number) => {
    const from = toScore(start),
      to = toScore(end);
    return {
      start,
      end,
      from,
      to,
      track: trackIn(doc, track, from, to),
      ...(synced ? {} : { unsynced: true }),
    };
  };
  const found: GamePassage[] = loops
    .map((loop, i) => ({
      id: `loop-${loop.id}`,
      kind: 'loop' as const,
      name: loop.name,
      color: loopColor(i),
      ...ofRecording(loop.start, loop.end),
    }))
    .sort((x, y) => x.start - y.start);
  const source = earSource(doc, track);
  const marked = !!doc.solo && source?.sections === doc.solo.sections;
  const solos = (source?.sections ?? []).map((section): GamePassage => {
    const { start, end } = sectionTimes(doc, section);
    return {
      id: section.id,
      kind: marked ? 'solo' : 'part',
      name: marked
        ? sectionName(doc.solo!, section)
        : t('Bars {from}–{to}', { from: section.from, to: section.to }),
      color: SOLO_COLOR,
      start: toMedia(start),
      end: toMedia(end),
      from: start,
      to: end,
      track: source!.track,
      ...(section.cuts?.length ? { cuts: section.cuts } : {}),
    };
  });
  if (valid && ![...found, ...solos].some((item) => samePassage(a, b, item.start, item.end)))
    found.unshift({ id: 'range', kind: 'range', name: 'A–B', color: '#98a2b2', ...ofRecording(a!, b!) });
  return [...found, ...solos];
}

/** All of it, as the games that listen play it. */
export function wholeSong(doc: ScoreDocument, track: number, duration: number): GamePassage {
  return {
    id: 'song',
    kind: 'song',
    name: t('Whole song'),
    color: '#98a2b2',
    start: 0,
    end: duration,
    from: 0,
    to: Infinity,
    track: trackIn(doc, track, 0, Infinity),
  };
}

/** The passage that is set in the practice view. */
export function currentPassage(
  passages: GamePassage[],
  { a, b, selectedId }: Pick<Given, 'a' | 'b'> & { selectedId: string | null },
): GamePassage | null {
  const same = passages.filter((item) => samePassage(a, b, item.start, item.end));
  return same.find((item) => item.id === `loop-${selectedId}`) ?? same[0] ?? null;
}

/**
 * Where the games start: with the loop being practised, else with A and B, else with the first solo.
 * Null is the whole song.
 */
export function firstPassage(
  passages: GamePassage[],
  current: GamePassage | null,
  looping: boolean,
  lane: boolean,
): GamePassage | null {
  const open = lane ? passages : passages.filter((item) => !item.unsynced);
  if (looping && current && open.includes(current)) return current;
  return open.find((item) => item.kind === 'range') ?? open.find((item) => item.kind === 'solo') ?? null;
}

/** Rows for a strip on which no two passages cover each other, as far as `most` rows allow it. */
export function stripRows(passages: GamePassage[], most: number): GamePassage[][] {
  const rows: GamePassage[][] = [];
  for (const item of [...passages].sort((x, y) => x.start - y.start)) {
    const free = rows.find((row) => row[row.length - 1].end <= item.start + 0.01);
    if (free) free.push(item);
    else if (rows.length < most) rows.push([item]);
    else rows[rows.length - 1].push(item);
  }
  return rows;
}
