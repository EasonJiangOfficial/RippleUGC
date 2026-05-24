import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Vitest configuration — single project, per-file environment override.
 *
 * Environment selection works via the in-file docblock at the top of any
 * test file that needs jsdom (RTL component tests):
 *
 *   // @vitest-environment jsdom
 *
 * Files without that directive run in the fast `node` env (pure helpers,
 * schema, route-logic tests). This keeps the existing 2,900+ pure-helper
 * tests on `node` while letting new component tests use jsdom + Testing
 * Library on a per-file basis. (vitest's `environmentMatchGlobs` was
 * removed in v4 — the docblock is the supported replacement.)
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      '**/__tests__/**/*.test.ts',
      '**/__tests__/**/*.test.tsx',
      'lib/__tests__/**/*.test.ts',
    ],
    exclude: ['node_modules', '.next', 'e2e/**', 'portfolio-scaffold/**'],
    setupFiles: ['./vitest.setup.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
