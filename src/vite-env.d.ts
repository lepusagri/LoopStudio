/// <reference types="vite/client" />

/** Version from package.json, injected by Vite. */
declare const __APP_VERSION__: string;

/** Signalsmith Stretch ships without types; src/audioEngine.ts declares the parts it uses. */
declare module 'signalsmith-stretch' {
  const createStretch: unknown;
  export default createStretch;
}
