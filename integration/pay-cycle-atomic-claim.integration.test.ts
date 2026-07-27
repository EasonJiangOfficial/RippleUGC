import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { PrismaClient } from "@prisma/client";
import { makeTestPrisma, truncate } from "./db";
import {
  createBrandUser,
  createCampaign,
  createOpenPayCycle,
} from "./fixtures";
import { makeOverReturningMockPrisma } from "./mock-prisma";

/**
 * Proving test #2 — ATOMIC updateMany ELIGIBILITY CLAIM (real Postgres).
 *
 * Maps to docs/plans/data-integrity-program-2026-07.md §4 test 1 (a close
 * claiming a cycle) and the OPEN→CLOSED status-guarded write closePayCycle uses.
 *
 * A conditional `updateMany({ where: { id, status: OPEN }, data: { status: CLOSED }})`
 * is the atomic-claim idiom: under two concurrent writers, Postgres serializes
 * on the row lock, so exactly ONE gets `{ count: 1 }` (the winner) and the other
 * re-evaluates the WHERE after commit and gets `{ count: 0 }`. The unit mocks
 * ignore the `status` filter and return `count: 1` for BOTH — a double-close that
 * only the real DB rejects.
 */

const prisma = makeTestPrisma();
const TABLES = ["PayCycle", "Campaign", "User"] as const;

/** The atomic claim: flip OPEN→CLOSED only if still OPEN; count reveals who won. */
async function claimCycleClose(
  client: PrismaClient,
  payCycleId: string,
): Promise<"won" | "lost"> {
  const { count } = await client.payCycle.updateMany({
    where: { id: payCycleId, status: "OPEN" },
    data: { status: "CLOSED", closedAt: new Date() },
  });
  return count === 1 ? "won" : "lost";
}

/**
 * A BROKEN, non-atomic copy of the same claim: read-then-write (check OPEN, then
 * update unconditionally). Two concurrent runs both read OPEN before either
 * writes → both "win" → double-close. This is the mutation the atomic version
 * is meant to prevent; the test asserts it genuinely misbehaves on the real DB.
 */
async function claimCycleCloseBrokenNonAtomic(
  client: PrismaClient,
  payCycleId: string,
): Promise<"won" | "lost"> {
  const current = await client.payCycle.findUnique({
    where: { id: payCycleId },
    select: { status: true },
  });
  if (current?.status !== "OPEN") return "lost";
  // Non-atomic gap: both racers pass the check above before either writes.
  await client.payCycle.update({
    where: { id: payCycleId },
    data: { status: "CLOSED", closedAt: new Date() },
  });
  return "won";
}

describe("pay-cycle atomic close-claim eligibility (real Postgres)", () => {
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

  it("two concurrent atomic close-claims → exactly one wins, the cycle closes once", async () => {
    const cycle = await createOpenPayCycle(prisma, { campaignId, brandId });

    const results = await Promise.all([
      claimCycleClose(prisma, cycle.id),
      claimCycleClose(prisma, cycle.id),
    ]);

    expect(results.filter((r) => r === "won")).toHaveLength(1);
    expect(results.filter((r) => r === "lost")).toHaveLength(1);

    const row = await prisma.payCycle.findUniqueOrThrow({
      where: { id: cycle.id },
    });
    expect(row.status).toBe("CLOSED");
  });

  it("NEGATIVE-CAPABILITY: the WHERE-ignoring mock reports TWO winners (a double-close it cannot catch)", async () => {
    const cycle = await createOpenPayCycle(prisma, { campaignId, brandId });
    const mock = makeOverReturningMockPrisma();

    const mockResults = await Promise.all([
      claimCycleClose(mock, cycle.id),
      claimCycleClose(mock, cycle.id),
    ]);
    // Mock ignores `status: OPEN` → count 1 for both → phantom double-win.
    expect(mockResults.filter((r) => r === "won")).toHaveLength(2);

    // Real Postgres, same logic, same row: exactly one winner.
    const realResults = await Promise.all([
      claimCycleClose(prisma, cycle.id),
      claimCycleClose(prisma, cycle.id),
    ]);
    expect(realResults.filter((r) => r === "won")).toHaveLength(1);
    expect(realResults.filter((r) => r === "lost")).toHaveLength(1);
  });

  it("MUTATION: a non-atomic read-then-write copy double-closes on the real DB (the atomic version is load-bearing)", async () => {
    const cycle = await createOpenPayCycle(prisma, { campaignId, brandId });

    const results = await Promise.all([
      claimCycleCloseBrokenNonAtomic(prisma, cycle.id),
      claimCycleCloseBrokenNonAtomic(prisma, cycle.id),
    ]);

    // Both racers observed OPEN before either wrote → both "won". This is the
    // exact bug the atomic updateMany prevents; if this ever reported a single
    // winner, the atomic version would not actually be necessary. Proving the
    // harness is negative-capable: broken logic produces a wrong, catchable result.
    expect(results.filter((r) => r === "won")).toHaveLength(2);
  });
});
