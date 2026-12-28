import { useEffect, useState } from 'react';

const matches = (query: string) => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches;

/** Whether the CSS media `query` holds now, followed as the window changes. */
export function useMedia(query: string): boolean {
  const [holds, setHolds] = useState(() => matches(query));
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const update = () => setHolds(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return holds;
}
