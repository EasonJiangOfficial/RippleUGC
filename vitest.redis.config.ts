import { defineConfig } from "vitest/config";
import path from "path";

/**
 * Real-BullMQ / real-Redis vitest project (#75).
 *
 * SEPARATE from BOTH `vitest.config.ts` and `vitest.integration.config.ts`:
 *
 *  - The default `npx vitest run` (vitest.config.ts) excludes `integration/**`
 *    wholesale, so the ~65s unit suite never loads these files and still needs
 *    no infrastructure whatsoever.
 *  - `vitest.integration.config.ts` runs `prisma migrate deploy` in its
 *    globalSetup and hard-requires a Postgres service container. These tests
 *    need Redis and NOT Postgres, so folding them in would have given them a
 *    database dependency they do not have — and would have made real-BullMQ
 *    coverage unrunnable on any machine without docker.
 *
 * Run it explicitly:
 *
 *   vitest run --config vitest.redis.config.ts        (npm run test:redis)
 *
 * `integration/redis-global-setup.ts` boots a disposable `redis-server` on port
 * 63799 (or reuses whatever `REDIS_TEST_URL` points at, e.g. CI's service
 * container) and tears it down afterwards.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Forked workers. Files run SERIALLY: several tests assert stalled-job and
    // backoff TIMING, and competing for the same CPU makes those flaky.
    pool: "forks",
    fileParallelism: false,
    // Stalled-job recovery is intentionally slow (a worker must miss a lock
    // renewal and then be reaped), so these need more headroom than the unit
    // suite's 30s.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["integration/**/*.redis.test.ts"],
    exclude: ["node_modules", ".next", ".claude/worktrees/**"],
    globalSetup: ["./integration/redis-global-setup.ts"],
    // NOTE: no `setupFiles`. `integration/setup.ts` asserts a safe *Postgres*
    // URL, which these tests neither have nor need; `integration/redis.ts`
    // re-asserts the Redis tripwire on every call instead.
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
