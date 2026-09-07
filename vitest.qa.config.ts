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
    /**
     * ⛔ FALSE, AND IT IS NOT A PERFORMANCE OVERSIGHT — MEASURED 2026-09-06.
     *
     * Every hunt file runs against ONE shared database (`ripplev2_qa`), and a
     * large minority of them drive GLOBAL sweeps: `drainOutbox()` takes every
     * PENDING row in the table, `runDailyDiscordDigest()` mails every eligible
     * member, the escrow and outbox crons walk whole tables. A global sweep
     * cannot be scoped to "my rows" from the outside, so while a sibling file
     * is inserting, the sweep under test picks the sibling's rows up and counts
     * them as its own. That is not a product defect and no amount of per-file
     * cleanup fixes it — the rows exist DURING the sweep, not after it.
     *
     * Measured on the same tree, same commit, back to back:
     *   fileParallelism: true   ->  Tests  9 failed | 273 passed (282)
     *   fileParallelism: false  ->  Tests  6 failed | 276 passed (282)
     * The three that changed verdict — dn-04, dn-09, dn-11 — were reading
     * OTHER files' digest sends and outbox rows (dn-11 asserted `unknown === 1`
     * and got 5; dn-09 asserted 3 deliveries and got 6). All three pass ALONE.
     *
     * The cost is the whole reason to state it here: 15.6s -> 88.5s. That is
     * the correct trade for a suite whose entire job is to be believed — a
     * hunt suite that reports a red nobody can reproduce costs an agent run,
     * which is worth far more than 73 seconds.
     *
     * ⚠️ Do NOT set this back to `true` to speed the suite up. The way to get
     * the parallelism back is a database PER FILE (or per lane, as
     * `QA_LANE`/`env.sh` already does for the app), not a shared one.
     */
    fileParallelism: false,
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
