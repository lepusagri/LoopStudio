/** Which computers show the jump game with its high graphics (rockerHd). */
import { iosDevice, mobileApp, webClient } from './platform';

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
