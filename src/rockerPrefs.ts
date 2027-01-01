/** What this device remembers of the jump game; the rest it shares with learning by ear. */
import type { Back, RockerOptions } from './rockerState';

export type Graphics = 'high' | 'simple';
export type RockerPrefs = Pick<RockerOptions, 'mode' | 'back' | 'tempo' | 'land'> & {
  /** Without a choice of one's own the graphics card decides (rockerGraphics.ts). */
  graphics?: Graphics;
};
export const TEMPOS = [50, 60, 70, 80, 90, 100];
export const ROCKER_DEFAULTS: RockerPrefs = { mode: 'calm', back: 'piece', tempo: 60, land: 'change' };
const KEY = 'loopstudio.rocker';
const REACHED = 'loopstudio.rockerReached';
/** Solos whose place is kept. */
const KEPT = 60;

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage it lasts for this session only.
  }
}

export function loadRockerPrefs(): RockerPrefs {
  const raw = (read(KEY) ?? {}) as Partial<RockerPrefs>;
  const lands: RockerPrefs['land'][] = ['change', 'canyon', 'lava', 'night'];
  const backs: Back[] = ['one', 'piece', 'solo'];
  return {
    mode: raw.mode === 'beat' ? 'beat' : ROCKER_DEFAULTS.mode,
    back: backs.find((back) => back === raw.back) ?? ROCKER_DEFAULTS.back,
    tempo: TEMPOS.find((tempo) => tempo === raw.tempo) ?? ROCKER_DEFAULTS.tempo,
    land: lands.find((land) => land === raw.land) ?? ROCKER_DEFAULTS.land,
    graphics: raw.graphics === 'high' || raw.graphics === 'simple' ? raw.graphics : undefined,
  };
}
export const saveRockerPrefs = ({ mode, back, tempo, land, graphics }: RockerPrefs) =>
  store(KEY, { mode, back, tempo, land, graphics });

/** The note a solo goes on with: pieces may be split another way the next time. */
type Reached = { solo: string; note: number }[];
function loadAll(): Reached {
  const raw = read(REACHED);
  return Array.isArray(raw)
    ? (raw as Reached).filter((item) => typeof item?.solo === 'string' && Number.isInteger(item.note))
    : [];
}
export const loadReached = (solo: string) => loadAll().find((item) => item.solo === solo)?.note ?? 0;
export const saveReached = (solo: string, note: number) =>
  store(
    REACHED,
    [...(note > 0 ? [{ solo, note }] : []), ...loadAll().filter((item) => item.solo !== solo)].slice(0, KEPT),
  );
