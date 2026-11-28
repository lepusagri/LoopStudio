import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };
export default defineConfig({
  plugins: [react()],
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
  server: { host: '127.0.0.1', port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
});
