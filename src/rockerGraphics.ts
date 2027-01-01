/** Which computers show the games by ear with their high graphics (rockerHd, earHd). */
import { useCallback, useState } from 'react';
import { iosDevice, mobileApp, webClient } from './platform';
import { loadGraphics, saveGraphics, type Graphics } from './rockerPrefs';

/** Phones, tablets and browsers keep the simple graphics. */
export const highPossible = !mobileApp && !webClient && !iosDevice;

/** Drawn by the processor, or by the small graphics of a Raspberry Pi. */
const WEAK = /swiftshader|llvmpipe|softpipe|software|basic render|videocore|v3d|mali|adreno|powervr/i;
let strong: boolean | undefined;
/** Whether the graphics card looks good enough; how fast it really is shows while drawing. */
export function strongGraphics() {
  if (strong !== undefined) return strong;
  const gl = document.createElement('canvas').getContext('webgl2', {
    failIfMajorPerformanceCaveat: true,
    powerPreference: 'high-performance',
  });
  if (!gl) return (strong = false);
  const more = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return (strong = !WEAK.test(name));
}

/** The high graphics did not work out here; until one chooses them again or the app starts anew. */
let highFailed = false;

/** Whether a game shows its high graphics, and the choice between them: one for both games. */
export function useHighGraphics() {
  const [chosen, setChosen] = useState(loadGraphics);
  const [failed, setFailed] = useState(highFailed);
  const high = highPossible && !failed && (chosen ?? (strongGraphics() ? 'high' : 'simple')) === 'high';
  return {
    high,
    failed,
    /** They do not work on this computer, or not fast enough. */
    fail: useCallback(() => setFailed((highFailed = true)), []),
    choose: useCallback((to: Graphics) => {
      setFailed((highFailed = false));
      saveGraphics(to);
      setChosen(to);
    }, []),
  };
}
export type HighGraphics = ReturnType<typeof useHighGraphics>;

/** Resolves once what was just put into the page can be seen. */
export const painted = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
