import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { makeTestPrisma, truncate } from "./db";
import {
  createBrandUser,
  createCampaign,
  createOpenPayCycle,
} from "./fixtures";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";

/**
 * Proving test #3 — TRANSACTION-SCOPED ADVISORY LOCK serializes concurrent
 * boundary writers (real Postgres).
 *
 * Maps to docs/plans/data-integrity-program-2026-07.md §4 tests 1 & 2, and
 * exercises the REAL production module lib/pay-cycle-boundary-lock.ts
 * (`acquirePayCycleBoundaryLock` → `SELECT pg_advisory_xact_lock(...)`).
 *
 * Two writers each do read-modify-write on the same PayCycle.totalAmount:
 *   - WITHOUT the lock, under READ COMMITTED, both read the same starting value
 *     and one increment is LOST (final = start + 1). A single-connection mock
 *     can never reproduce this — there is no concurrency to lose.
 *   - WITH acquirePayCycleBoundaryLock as the first statement, Postgres
 *     serializes them (the loser blocks until the winner commits), so both
 *     increments land (final = start + 2).
 *
 * The gap between the two outcomes (1 vs 2) is the durability guarantee the lock
 * provides — invisible to every existing mock-based test.
 */

const prisma = makeTestPrisma();
const TABLES = ["PayCycle", "Campaign", "User"] as const;

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A rendezvous barrier: every participant blocks until `parties` have arrived. */
function createBarrier(parties: number): () => Promise<void> {
  let arrived = 0;
  const gate = createDeferred();
  return () => {
    arrived += 1;
    if (arrived >= parties) gate.resolve();
    return gate.promise;
  };
}

async function incrementCycleTotal(
  payCycleId: string,
  campaignId: string,
  opts: { useLock: boolean; barrier?: () => Promise<void> },
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      if (opts.useLock) {
        // FIRST statement inside the tx, exactly as production requires.
        await acquirePayCycleBoundaryLock(tx, campaignId);
      }
      const row = await tx.payCycle.findUniqueOrThrow({
        where: { id: payCycleId },
        select: { totalAmount: true },
      });
      const current = Number(row.totalAmount);
      // In the no-lock case, hold here until BOTH writers have read the same
      // value — a deterministic reproduction of the lost-update interleave.
      if (opts.barrier) await opts.barrier();
      await tx.payCycle.update({
        where: { id: payCycleId },
        data: { totalAmount: current + 1 },
      });
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
}

async function readTotal(payCycleId: string): Promise<number> {
  const row = await prisma.payCycle.findUniqueOrThrow({
    where: { id: payCycleId },
    select: { totalAmount: true },
  });
  return Number(row.totalAmount);
}

describe("pay-cycle boundary advisory lock serialization (real Postgres)", () => {
  let campaignId = "";
  let brandId = "";

  beforeAll(async () => {
    await truncate(prisma, TABLES);
  });

  afterAll(async () => {
    await truncate(prisma, TABLES);
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await truncate(prisma, TABLES);
    const brand = await createBrandUser(prisma);
    brandId = brand.id;
    const campaign = await createCampaign(prisma, brandId);
    campaignId = campaign.id;
  });

  it("WITHOUT the lock: two concurrent read-modify-writes LOSE one increment (start+1, not start+2)", async () => {
    const cycle = await createOpenPayCycle(prisma, { campaignId, brandId });
    expect(await readTotal(cycle.id)).toBe(0);

    // Barrier forces both to read 0 before either writes → deterministic lost update.
    const barrier = createBarrier(2);
    await Promise.all([
      incrementCycleTotal(cycle.id, campaignId, { useLock: false, barrier }),
      incrementCycleTotal(cycle.id, campaignId, { useLock: false, barrier }),
    ]);

    // The hazard the lock exists to prevent: two +1s collapse into one.
    expect(await readTotal(cycle.id)).toBe(1);
  });

  it("WITH acquirePayCycleBoundaryLock: the same two writers are serialized → both increments land (start+2)", async () => {
    const cycle = await createOpenPayCycle(prisma, { campaignId, brandId });
    expect(await readTotal(cycle.id)).toBe(0);

    // No barrier — the advisory lock itself provides the serialization.
    await Promise.all([
      incrementCycleTotal(cycle.id, campaignId, { useLock: true }),
      incrementCycleTotal(cycle.id, campaignId, { useLock: true }),
    ]);

    expect(await readTotal(cycle.id)).toBe(2);
  });

  it("the lock changes the outcome (1 without vs 2 with) — the guarantee is load-bearing", async () => {
    const unlocked = await createOpenPayCycle(prisma, { campaignId, brandId });
    const locked = await createOpenPayCycle(prisma, {
      campaignId,
      brandId,
      periodStart: new Date("2026-02-01T00:00:00.000Z"),
    });

    const barrier = createBarrier(2);
    await Promise.all([
      incrementCycleTotal(unlocked.id, campaignId, { useLock: false, barrier }),
      incrementCycleTotal(unlocked.id, campaignId, { useLock: false, barrier }),
    ]);
    await Promise.all([
      incrementCycleTotal(locked.id, campaignId, { useLock: true }),
      incrementCycleTotal(locked.id, campaignId, { useLock: true }),
    ]);

    const unlockedFinal = await readTotal(unlocked.id);
    const lockedFinal = await readTotal(locked.id);
    expect(unlockedFinal).toBe(1);
    expect(lockedFinal).toBe(2);
    expect(unlockedFinal).not.toBe(lockedFinal);
  });
});
