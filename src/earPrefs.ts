/** What this device remembers of learning solos by ear: how it is played, and how far one got. */
import type { ScoreDocument } from './ScoreStudio';
import type { EarOptions } from './earGameState';
import type { Progress } from './earProgress';
import { mobileApp } from './platform';
import type { WorldName } from './earWorlds';
import { isMelody } from './soloPosition';
import { detectSolos, type SoloSection } from './soloSections';

export type EarPrefs = EarOptions & {
  /** The fretboard under the picture of both games. */
  neck: boolean;
  /** The world it flies through; `auto`: each step another. */
  world: 'auto' | WorldName;
  /** A guitar in standard tuning, or tuned as the notes are written. */
  tuning: 'standard' | 'written';
  /** One's own guitar is heard through the song's effect chain while playing. */
  monitor: boolean;
};
/** Whose tuning the game's own guitar and chords sound in; kept with the song. */
export type EarVoice = 'song' | 'guitar';
/**
 * How far the sounds lie off the notes of the game, which are those of one's guitar (semitones).
 * `retuned`: how far these lie off the notes as written. `player`: the pitch set for the recording.
 */
export const songShift = (retuned: number, tuning: EarPrefs['tuning'], player: number) =>
  Math.round(player) - (tuning === 'standard' ? retuned : 0);
/** Where the help or the answer lies on the fretboard it cannot be hidden. */
export const needsNeck = (prefs: Pick<EarPrefs, 'help' | 'answer'>, searching: boolean) =>
  prefs.help === 'place' || (prefs.answer === 'tap' && searching);
/** In the order of the levels. */
export const WORLD_NAMES = ['space', 'city', 'sky'] as const satisfies WorldName[];
/** After how many failures a piece is played again by itself; 0: never. */
export const AUTO_LISTEN = [0, 1, 2, 3, 5];
/** Seconds of searching until the next note is told; 0: never. */
export const REVEAL = [2, 5, 10, 0];
/** In percent of the original. */
export const TEMPOS = [50, 60, 70, 80, 90, 100];
const KEY = 'loopstudio.earGame';
export const EAR_DEFAULTS: EarPrefs = {
  length: 'medium',
  level: 'medium',
  answer: 'tap',
  strings: false,
  help: 'names',
  accuracy: 'loose',
  neck: true,
  tuning: 'standard',
  guitar: 'crunch',
  backing: 'song',
  // A phone hears its own speaker through its microphone: there it is switched on deliberately.
  monitor: !mobileApp,
  world: 'auto',
  mode: 'calm',
  tempo: 60,
  listen: 100,
  autoListen: 3,
  reveal: 2,
  delay: { tap: 0, guitar: 20 },
  board: true,
};
export const MOST_DELAY = 350;

export function loadEarPrefs(): EarPrefs {
  try {
    const raw = (JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? {}) as Partial<EarPrefs>;
    const one = <T extends string>(value: unknown, allowed: readonly T[], other: T): T =>
      allowed.includes(value as T) ? (value as T) : other;
    const delay = (way: 'tap' | 'guitar') => {
      const value = raw.delay?.[way];
      return typeof value === 'number' && Math.abs(value) <= MOST_DELAY ? value : EAR_DEFAULTS.delay[way];
    };
    return {
      length: one(raw.length, ['short', 'medium', 'long'], EAR_DEFAULTS.length),
      level: one(raw.level, ['easy', 'medium', 'hard'], EAR_DEFAULTS.level),
      answer: one(raw.answer, ['tap', 'guitar'], EAR_DEFAULTS.answer),
      tuning: one(raw.tuning, ['standard', 'written'], EAR_DEFAULTS.tuning),
      accuracy: one(raw.accuracy, ['loose', 'normal', 'strict'], EAR_DEFAULTS.accuracy),
      neck: raw.neck !== false,
      world: one(raw.world, ['auto', ...WORLD_NAMES], EAR_DEFAULTS.world),
      guitar: one(raw.guitar, ['lead', 'crunch', 'clean'], EAR_DEFAULTS.guitar),
      backing: one(raw.backing, ['song', 'clicks', 'chords'], EAR_DEFAULTS.backing),
      monitor: typeof raw.monitor === 'boolean' ? raw.monitor : EAR_DEFAULTS.monitor,
      strings: raw.strings === true,
      help: one(raw.help, ['place', 'names', 'ear'], EAR_DEFAULTS.help),
      mode: one(raw.mode, ['calm', 'beat'], EAR_DEFAULTS.mode),
      tempo:
        raw.tempo === 'auto' ? 'auto' : (TEMPOS.find((tempo) => tempo === raw.tempo) ?? EAR_DEFAULTS.tempo),
      listen: TEMPOS.find((tempo) => tempo === raw.listen) ?? EAR_DEFAULTS.listen,
      reveal: REVEAL.find((n) => n === raw.reveal) ?? EAR_DEFAULTS.reveal,
      autoListen: AUTO_LISTEN.find((n) => n === raw.autoListen) ?? EAR_DEFAULTS.autoListen,
      delay: { tap: delay('tap'), guitar: delay('guitar') },
      board: raw.board !== false,
    };
  } catch {
    return EAR_DEFAULTS;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage it lasts for this session only.
  }
}
export const saveEarPrefs = (prefs: EarPrefs) => store(KEY, prefs);

const LEARNED = 'loopstudio.earLearned';
/** Solos whose learned pieces are kept. */
const KEPT = 60;
type Learned = { solo: string; cuts: string; pieces: number[] };
function loadLearned(): Learned[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LEARNED) ?? 'null');
    return Array.isArray(raw)
      ? (raw as Learned[]).filter((item) => typeof item?.solo === 'string' && Array.isArray(item.pieces))
      : [];
  } catch {
    return [];
  }
}
/** What is learned of a solo counts for both games, as long as it is split the same way. */
export const progressOf = (solo: string): Progress => ({
  load: (cuts) =>
    loadLearned()
      .find((item) => item.solo === solo && item.cuts === cuts.join())
      ?.pieces.filter((piece) => Number.isInteger(piece) && piece >= 0 && piece < cuts.length) ?? [],
  save: (cuts, pieces) => {
    const key = cuts.join();
    const others = loadLearned().filter((item) => item.solo !== solo || item.cuts !== key);
    store(LEARNED, [{ solo, cuts: key, pieces }, ...others].slice(0, KEPT));
  },
});

/** The games: the note lane, and the two that listen and teach by ear. */
export type GameKind = 'lane' | 'flight' | 'jump';
const KIND = 'loopstudio.earGameKind';
export function loadGameKind(): GameKind {
  try {
    const kind: unknown = JSON.parse(localStorage.getItem(KIND) ?? 'null');
    return kind === 'jump' || kind === 'lane' ? kind : 'flight';
  } catch {
    return 'flight';
  }
}
export const saveGameKind = (kind: GameKind) => store(KIND, kind);

/**
 * The solos to learn: the sections marked in the preparation, else the passages of the musician's
 * own track if it plays single notes. Null when there is nothing to learn.
 */
export function earSource(
  doc: ScoreDocument,
  track: number,
): { track: number; sections: SoloSection[] } | null {
  const playable = (id: number) => doc.tracks.some((item) => item.id === id && !item.percussion);
  if (doc.solo?.sections.length && playable(doc.solo.track))
    return { track: doc.solo.track, sections: doc.solo.sections };
  if (!playable(track) || !isMelody(doc.notes.filter((note) => note.track === track))) return null;
  const sections = detectSolos(doc, track, { bridge: 1, minBars: 1 }).sections.map((run) => ({
    ...run,
    id: `bars-${run.from}-${run.to}`,
  }));
  return sections.length ? { track, sections } : null;
}
