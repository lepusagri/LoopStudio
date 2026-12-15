import { useEffect, useState } from 'react';
import { NativeEngine } from './nativeEngine';

/**
 * A native engine without a song, while `wanted`: the Sound page hears the inputs live through
 * their chains before any song is open. A song's own engine takes over the device when it opens
 * (the Rust side keeps one engine), so this one is only wanted while no song is open.
 */
export function useIdleEngine(wanted: boolean, onError: (message: string) => void): NativeEngine | null {
  const [engine, setEngine] = useState<NativeEngine | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    let created: NativeEngine | null = null;
    NativeEngine.create(null, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return next.dispose();
        created = next;
        next.setFailureHandler((message) => {
          if (!controller.signal.aborted) onError(message);
        });
        setEngine(next);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) onError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      controller.abort();
      created?.dispose();
      setEngine(null);
    };
  }, [wanted, onError]);
  return engine;
}
