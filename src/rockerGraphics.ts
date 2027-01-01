/** Which computers show the games by ear with their high graphics (rockerHd, earHd). */
import { useCallback, useState } from 'react';
import { iosDevice, mobileApp, webClient } from './platform';
import { loadGraphics, saveGraphics, type Graphics } from './rockerPrefs';

/** Phones, tablets and browsers keep the simple graphics. */
export const highPossible = !mobileApp && !webClient && !iosDevice;

/** Drawn by the processor, or by the small graphics of a Raspberry Pi. */
const WEAK = /swiftshader|llvmpipe|softpipe|software|basic render|videocore|v3d|mali|adreno|powervr/i;
let strong: boolean | undefined;
/** What the graphics card calls itself, once it has been asked. */
let card = '';
/** Its name without the technical rest around it. */
export const shortCard = (name: string) =>
  (/^ANGLE \([^,]*, *(.+?)(?: *\(0x[^)]*\))?(?: Direct3D.*?)?,[^,]*\)$/.exec(name)?.[1] ?? name).trim();
export const graphicsCard = () => (strongGraphics(), shortCard(card));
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
  card = name;
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return (strong = !WEAK.test(name));
}

/** Why a game keeps its simple graphics: too slow (pictures a second), or they did not start. */
export type Failure = { pictures: number | null };
type Game = 'jump' | 'flight';
/** Where they did not work out; until one chooses them again or the app starts anew. */
const failures: Partial<Record<Game, Failure>> = {};
/** Something may go wrong once, such as a graphics driver that starts anew: then another try. */
const again: Partial<Record<Game, boolean>> = {};

/** Whether a game shows its high graphics, and the choice between them: one for both games. */
export function useHighGraphics(game: Game) {
  const [chosen, setChosen] = useState(loadGraphics);
  const [failure, setFailure] = useState(failures[game]);
  const [attempt, setAttempt] = useState(0);
  const high = highPossible && !failure && (chosen ?? (strongGraphics() ? 'high' : 'simple')) === 'high';
  return {
    high,
    failure,
    /** Another one: everything about the picture has to be made anew. */
    attempt,
    /** They do not work on this computer, or not fast enough: then with the pictures a second. */
    fail: useCallback(
      (pictures: number | null) => {
        if (pictures === null && !again[game]) {
          again[game] = true;
          setAttempt((count) => count + 1);
        } else setFailure((failures[game] = { pictures }));
      },
      [game],
    ),
    choose: useCallback(
      (to: Graphics) => {
        delete failures[game];
        delete again[game];
        setFailure(undefined);
        saveGraphics(to);
        setChosen(to);
      },
      [game],
    ),
  };
}
export type HighGraphics = ReturnType<typeof useHighGraphics>;

/** Resolves once what was just put into the page can be seen. */
export const painted = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
