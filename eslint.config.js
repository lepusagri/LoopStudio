import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    'dist/',
    'public/',
    'vendor/',
    'src-tauri/',
    'native-analysis/',
    'native-tab-tools/',
    'installers/',
    '.installer/',
    '.runtime-downloads/',
    'LoopStudio-runtime/',
    'LoopStudio-tools-runtime/',
  ]),
  {
    files: ['src/**/*.{ts,tsx}', 'vite.config.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: { ecmaVersion: 2022, globals: globals.browser },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Diese React-Compiler-Regeln markieren die bekannte Zustandsverwaltung in main.tsx
      // (Generationszähler in Refs, setState in Effekten). Bis zum Umbau nur als Warnung,
      // damit neue Verstöße sichtbar bleiben, die CI aber nicht blockieren.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
    },
  },
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js'],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 2022, globals: globals.node },
  },
]);
