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
    // F#187 — prevent thread-pool hangs on heavy scrape/alert imports (playwright,
    // prisma, ioredis). Forked workers isolate module graphs and exit cleanly.
    pool: 'forks',
    fileParallelism: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: [
      '**/__tests__/**/*.test.ts',
      '**/__tests__/**/*.test.tsx',
      'lib/__tests__/**/*.test.ts',
    ],
    exclude: [
      'node_modules',
      '.next',
      'e2e/**',
      'portfolio-scaffold/**',
      // Agent worktrees (`.claude/worktrees/agent-*`) are isolated copies
      // of the repo each background agent operates in. They share the
      // project tree, so vitest would discover their tests when run from
      // the root; excluding them keeps the local suite clean and prevents
      // duplicate / stale-branch tests from poisoning the result.
      '.claude/worktrees/**',
      // Real-Postgres integration tests (CP-A, docs/plans/data-integrity-
      // program-2026-07.md §4) live in the top-level `integration/` dir and run
      // ONLY via vitest.integration.config.ts (they need a live database). They
      // sit outside any `__tests__/` dir so the `include` globs above never match
      // them; this exclude is a belt-and-suspenders guard so the default
      // `npx vitest run` can never pick them up and the ~65s unit suite stays
      // untouched.
      //
      // NOTE: scoped to the `integration/` DIRECTORY, NOT the broad
      // `**/*.integration.test.ts` glob the program doc suggested — that glob
      // would ALSO drop `lib/__tests__/remove-creator.integration.test.ts`, an
      // existing MOCK-based unit test that shares the `.integration.test.ts`
      // suffix and must stay in the unit suite. See docs/integration-tests.md.
      'integration/**',
      // THE HUNT SUITE. `__tests__/qa/**` is where each hunter writes the test
      // that NAMES its finding, and a finding's test is RED until the fix
      // lands — by design. Collected here, the branch would be permanently red
      // and the local gate would stop meaning anything: every agent that
      // touched it would first have to disprove that the red was theirs.
      //
      // They run under `vitest.qa.config.ts`, which includes ONLY this
      // directory and is otherwise byte-for-byte the same config (same setup
      // file, same pool, same alias), so a hunt test cannot pass there and fail
      // here for a reason that is about tooling. Guarded by
      // `__tests__/qa-hunt-suite-split.test.ts`.
      '__tests__/qa/**',
    ],
    setupFiles: ['./vitest.setup.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
