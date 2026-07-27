import { defineConfig } from "vitest/config";
import path from "path";

/**
 * Integration (real-Postgres) vitest project — CP-A of the data-integrity
 * program (docs/plans/data-integrity-program-2026-07.md §4).
 *
 * SEPARATE from vitest.config.ts on purpose. The default `npx vitest run` uses
 * vitest.config.ts and NEVER loads this file, so the ~65s unit suite is
 * completely unaffected and needs no Docker. This project only runs when
 * explicitly selected:
 *
 *   vitest run --config vitest.integration.config.ts   (npm run test:integration:pg)
 *
 * It points at a disposable local/CI Postgres, applies migrations once in
 * globalSetup, and does NOT load the unit suite's Prisma/redis mocks.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Forked workers, but run integration files SERIALLY: they share one
    // database, so parallel files truncating the same tables would race.
    pool: "forks",
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000, // migrate deploy + connect can be slow on a cold CI box
    include: ["integration/**/*.integration.test.ts"],
    exclude: ["node_modules", ".next", ".claude/worktrees/**"],
    globalSetup: ["./integration/global-setup.ts"],
    setupFiles: ["./integration/setup.ts"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
