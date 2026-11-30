import { useCallback, useState } from 'react';
import type { StemLevel } from './analysis';

export const DEFAULT_LEVEL: StemLevel = { muted: false, solo: false, volume: 1 };

/** Whether the separated tracks play instead of the original, and each track's level. */
export type StemMix = {
  mixing: boolean;
  levels: Record<number, StemLevel>;
  setMixing: (mixing: boolean) => void;
  /** Changes one track; any change switches over to the separated tracks. */
  change: (id: number, patch: Partial<StemLevel>) => void;
  /** Fresh levels for the given tracks, playing the original. */
  reset: (ids?: number[]) => void;
};

export function useStemMix(): StemMix {
  const [mixing, setMixing] = useState(false);
  const [levels, setLevels] = useState<Record<number, StemLevel>>({});
  const change = useCallback((id: number, patch: Partial<StemLevel>) => {
    setLevels((previous) => ({ ...previous, [id]: { ...(previous[id] ?? DEFAULT_LEVEL), ...patch } }));
    setMixing(true);
  }, []);
  const reset = useCallback((ids: number[] = []) => {
    setLevels(Object.fromEntries(ids.map((id) => [id, { ...DEFAULT_LEVEL }])));
    setMixing(false);
  }, []);
  return { mixing, levels, setMixing, change, reset };
}
