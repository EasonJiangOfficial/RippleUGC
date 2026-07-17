import type { PrismaClient } from "@prisma/client";

/**
 * A stand-in for the WHERE-ignoring Prisma mocks the unit suite uses today
 * (per-file `vi.mock('@/lib/prisma')` stubs that "over-return" — they ignore
 * the WHERE filter and never enforce a constraint).
 *
 * It exists so the real-DB tests can demonstrate, side by side, that the SAME
 * claim logic passes against this mock but is only actually CORRECT against real
 * Postgres — i.e. a green mock proves the mock works, never the integration.
 * This is the entire thesis of CP-A (docs/plans/data-integrity-program-2026-07.md §4).
 *
 * Only the two methods the claim helpers call are implemented:
 *   - `payCycle.create`  never throws a unique violation (constraint ignored);
 *   - `payCycle.updateMany` always reports `{ count: 1 }` (WHERE status filter ignored).
 */
export function makeOverReturningMockPrisma(): PrismaClient {
  const mock = {
    payCycle: {
      // Real Postgres would raise P2002 on the second concurrent insert with the
      // same (campaignId, periodStart); the mock cannot, so it "succeeds" twice.
      create: async () => ({ id: `mock-${Math.random().toString(36).slice(2)}` }),
      // Real Postgres re-checks `status: OPEN` under the row lock and returns
      // count 0 for the loser; the mock ignores the filter and always claims.
      updateMany: async () => ({ count: 1 }),
    },
  };
  return mock as unknown as PrismaClient;
}
