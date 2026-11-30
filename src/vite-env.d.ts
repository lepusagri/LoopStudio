/// <reference types="vite/client" />

/** Version from package.json, injected by Vite. */
declare const __APP_VERSION__: string;

/** Signalsmith Stretch (vendored) ships without types; src/audioEngine.ts declares the parts it uses. */
declare module '*/SignalsmithStretch.mjs' {
  const createStretch: unknown;
  export default createStretch;
}
