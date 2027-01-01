import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };
// The interface comes from these folders only. Without the limit Vite watches the whole checkout:
// on the developer PC .installer, .runtime-downloads and .wt hold about 100,000 files, and the
// window stayed white for minutes at every start.
const watched = ['index.html', 'package.json', 'public', 'shared', 'src', 'vendor'];
function unwatched(path: string) {
  const [first] = relative(import.meta.dirname, path).split(/[\\/]/);
  return (
    first !== '' &&
    first !== '..' &&
    !/^(\.env|tsconfig|vite\.config)/.test(first) &&
    !watched.includes(first)
  );
}
const THREE_ADDONS = [
  'postprocessing/EffectComposer.js',
  'postprocessing/RenderPass.js',
  'postprocessing/UnrealBloomPass.js',
  'postprocessing/OutputPass.js',
  'postprocessing/Pass.js',
  'environments/RoomEnvironment.js',
  'geometries/RoundedBoxGeometry.js',
  'utils/BufferGeometryUtils.js',
].map((path) => `three/addons/${path}`);

export default defineConfig({
  // The dependency cache lies outside node_modules (see cacheDir); Babel need not rewrite it.
  plugins: [react({ exclude: [/\/node_modules\//, /\/loopstudio-vite-/] })],
  // Only this page, not every HTML file in the checkout.
  // three is loaded with the note lane only; found that late, Vite would reload the whole page.
  // Tauri's own modules load as they are: on the developer PC writing the bundled copy of
  // @tauri-apps/api/event failed every time (UNKNOWN on open), and the dev server stopped.
  optimizeDeps: {
    entries: ['index.html'],
    include: ['three', ...THREE_ADDONS],
    exclude: ['@tauri-apps/api'],
  },
  // Single source for the version shown in the app: package.json.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // Keep Vite's dependency cache outside the repository: on Windows, scanners or folder sync
  // can lock node_modules/.vite while Vite renames it (EPERM on deps_temp_* -> deps).
  // One cache per checkout, so worktrees of other branches do not fight over the same folder.
  cacheDir: join(
    tmpdir(),
    'loopstudio-vite-' +
      createHash('sha256')
        .update(import.meta.dirname)
        .digest('hex')
        .slice(0, 8),
  ),
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true, watch: { ignored: [unwatched] } },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
});
