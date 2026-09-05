import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * vitest.qa.config.ts — THE HUNT SUITE, AND ONLY THE HUNT SUITE.
 *
 * ═══ WHY THE HUNTERS' TESTS LIVE APART ═════════════════════════════════════
 * A hunter's job is to write a test that FAILS: a red test that names a defect
 * is the finding, and it stays red until the fixer lands. Put those files in
 * the default suite and the branch is permanently red, which costs two things
 * at once — the local gate stops meaning anything ("that red is just a
 * hunter's"), and the next agent has to first disprove that the red is theirs.
 * That is the exact cost `scripts/main-canary.sh` exists to stop paying.
 *
 * So `__tests__/qa/**` is EXCLUDED from vitest.config.ts and INCLUDED here,
 * and nowhere else. `npx vitest run __tests__` (the gate) never collects a
 * hunt test; `npx vitest run -c vitest.qa.config.ts` runs nothing else.
 *
 * ═══ EVERYTHING ELSE IS DELIBERATELY THE SAME ══════════════════════════════
 * Same `setupFiles` (so the egress guard is installed in a hunt run exactly as
 * it is in a gate run — vitest.setup.ts keys off the TREE, not a variable),
 * same `pool: 'forks'`, same jsdom-by-docblock rule, same `@` alias. A hunt
 * test that passes here and fails in the gate suite because of a config
 * difference would be a finding about this file, not about the product.
 *
 * Guarded by `__tests__/qa-hunt-suite-split.test.ts`, which asserts the two
 * configs cannot drift back together.
 *
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts            # all hunts
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/boosted
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    pool: 'forks',
    fileParallelism: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: [
      '__tests__/qa/**/*.test.ts',
      '__tests__/qa/**/*.test.tsx',
    ],
    exclude: [
      'node_modules',
      '.next',
      'e2e/**',
      'portfolio-scaffold/**',
      '.claude/worktrees/**',
      'integration/**',
    ],
    setupFiles: ['./vitest.setup.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
