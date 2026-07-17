import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser, createCampaign } from "./fixtures";
import { makeOverReturningMockPrisma } from "./mock-prisma";

/**
 * Proving test #1 — UNIQUE-CONSTRAINT CLAIM RACE (real Postgres).
 *
 * Maps to docs/plans/data-integrity-program-2026-07.md §4 test 3 and the exact
 * auto-create race the boundary-lock module documents:
 *   "the (campaignId, periodStart) unique index + P2002 retry remain the
 *    DB-level backstop for the auto-create race" (lib/pay-cycle-boundary-lock.ts).
 *
 * Two writers race to insert a PayCycle with the SAME (campaignId, periodStart).
 * On real Postgres the `@@unique([campaignId, periodStart])` index guarantees
 * exactly one commits and the other raises P2002. The WHERE/constraint-ignoring
 * unit mocks CANNOT observe this — they let both "succeed" — which is precisely
 * why this behavior was structurally unproven before CP-A.
 */

const prisma = makeTestPrisma();
const TABLES = ["PayCycle", "Campaign", "User"] as const;

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

/**
 * The claim the auto-create path performs: insert the cycle, treat a unique
 * violation as "another writer won this window". Returns which happened.
 */
async function claimCycleInsert(
  client: PrismaClient,
  args: { campaignId: string; brandId: string; periodStart: Date },
): Promise<"inserted" | "conflict"> {
  const periodEnd = new Date(
    args.periodStart.getTime() + 7 * 24 * 60 * 60 * 1000,
  );
  try {
    await client.payCycle.create({
      data: {
        campaignId: args.campaignId,
        brandId: args.brandId,
        frequency: "WEEKLY",
        periodStart: args.periodStart,
        periodEnd,
      },
    });
    return "inserted";
  } catch (err) {
    if (isUniqueViolation(err)) return "conflict";
    throw err;
  }
}

describe("pay-cycle unique-constraint claim race (real Postgres)", () => {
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

  it("two concurrent inserts on the same (campaignId, periodStart) → exactly one wins, one P2002", async () => {
    const periodStart = new Date("2026-03-02T00:00:00.000Z");

    const results = await Promise.all([
      claimCycleInsert(prisma, { campaignId, brandId, periodStart }),
      claimCycleInsert(prisma, { campaignId, brandId, periodStart }),
    ]);

    // Exactly one winner, exactly one conflict — the durable DB guarantee.
    expect(results.filter((r) => r === "inserted")).toHaveLength(1);
    expect(results.filter((r) => r === "conflict")).toHaveLength(1);

    // ...and the DB physically holds exactly ONE row for that key.
    const rows = await prisma.payCycle.count({
      where: { campaignId, periodStart },
    });
    expect(rows).toBe(1);
  });

  it("NEGATIVE-CAPABILITY: the WHERE/constraint-ignoring mock lets BOTH inserts 'win' (proves mocks miss the race)", async () => {
    const periodStart = new Date("2026-03-02T00:00:00.000Z");
    const mock = makeOverReturningMockPrisma();

    // Identical claim logic, run against the mock the unit suite uses today.
    const mockResults = await Promise.all([
      claimCycleInsert(mock, { campaignId, brandId, periodStart }),
      claimCycleInsert(mock, { campaignId, brandId, periodStart }),
    ]);

    // The mock reports TWO winners and ZERO conflicts — the exact false-green
    // that hid this race until the real-DB harness existed.
    expect(mockResults.filter((r) => r === "inserted")).toHaveLength(2);
    expect(mockResults.filter((r) => r === "conflict")).toHaveLength(0);

    // Real Postgres, same inputs, disagrees with the mock: exactly one winner.
    const realResults = await Promise.all([
      claimCycleInsert(prisma, { campaignId, brandId, periodStart }),
      claimCycleInsert(prisma, { campaignId, brandId, periodStart }),
    ]);
    expect(realResults.filter((r) => r === "inserted")).toHaveLength(1);
    expect(realResults.filter((r) => r === "conflict")).toHaveLength(1);
  });
});
