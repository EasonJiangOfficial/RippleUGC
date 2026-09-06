/**
 * workers-crons D5 (re-aimed) — escrow-disburse head-of-line starvation.
 *
 * The checklist's original premise ("no `distinct`, so one cycle is disbursed
 * 50 times") is REFUTED: `EscrowReservation.payCycleId` is `@unique`
 * (prisma/schema.prisma "payCycleId String @unique // one reservation per
 * cycle"), so the tick's 50 rows are 50 distinct cycles.
 *
 * The real defect is the one underneath it. worker/escrow-disburse.ts:
 *
 *     const openReservations = await prisma.escrowReservation.findMany({
 *       where: { status: "OPEN" },
 *       select: { payCycleId: true },
 *       take: MAX_PER_TICK,          // 50
 *       orderBy: { createdAt: "asc" },
 *     });
 *
 * is an UNCONDITIONAL oldest-first window, and several of `disburseEscrowCycle`'s
 * refusal branches leave the reservation OPEN forever with no retry backoff and
 * no dead-letter:
 *   - ACCOUNT_ENVIRONMENT_MISMATCH (lib/escrow/disburse.ts ~:1802)
 *   - DESTINATION_DRIFT           (lib/escrow/disburse.ts ~:1828)
 *   - NO_ELIGIBLE_LEGS            (lib/escrow/disburse.ts ~:1863)
 * So 50 permanently-stuck OPEN reservations older than a healthy one PIN the
 * window: the healthy cycle is never even SELECTED, on this tick or any future
 * tick, and the tick still reports `scanned: 50, processed: 50` — a heartbeat
 * that reads like full coverage.
 *
 * WHAT ANYONE IS TOLD: nothing. The heartbeat says "Scanned 50, processed 50",
 * the brand's cycle page shows the payout pending, the creator is not paid.
 *
 * Lane DB (ripplev2_qa_workers_crons). Expected: RED.
 * Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *        __tests__/qa/workers-crons/d5-escrow-disburse-head-of-line-starvation.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runEscrowDisburseTick } from "@/worker/escrow-disburse";

const RUN = `d5-${Date.now().toString(36)}`;
const STUCK = 50; // === MAX_PER_TICK in worker/escrow-disburse.ts
const brandId = `${RUN}-brand`;
const campaignId = `${RUN}-campaign`;
const cycleId = (i: number) => `${RUN}-cycle-${i}`;
const HEALTHY = cycleId(STUCK); // the newest cycle: created last, wants paying

beforeAll(async () => {
  await prisma.user.create({
    data: { id: brandId, email: `${RUN}@qa.ripple.local`, name: "D5 brand", role: "BRAND" },
  });
  await prisma.campaign.create({ data: { id: campaignId, userId: brandId, brandId, name: "D5" } });
  const account = await prisma.escrowAccount.create({
    data: { brandId, availableCents: 1_000_000, reservedCents: 1_000_000 },
  });
  const t0 = Date.now() - 90 * 60_000;
  for (let i = 0; i <= STUCK; i++) {
    const createdAt = new Date(t0 + i * 60_000); // oldest first, HEALTHY last
    await prisma.payCycle.create({
      data: {
        id: cycleId(i),
        campaignId,
        brandId,
        frequency: "MONTHLY",
        // (campaignId, periodStart) is unique — give every cycle its own window.
        periodStart: new Date(t0 - (i + 1) * 30 * 86_400_000),
        periodEnd: new Date(t0 - i * 30 * 86_400_000),
        status: "CLOSED",
        createdAt,
      },
    });
    await prisma.escrowReservation.create({
      data: {
        escrowAccountId: account.id,
        brandId,
        payCycleId: cycleId(i),
        amountCents: 1_000,
        status: "OPEN",
        createdAt,
      },
    });
  }
});

afterAll(async () => {
  await prisma.escrowReservation.deleteMany({ where: { brandId } });
  await prisma.payCycle.deleteMany({ where: { brandId } });
  await prisma.escrowAccount.deleteMany({ where: { brandId } });
  await prisma.campaign.deleteMany({ where: { id: campaignId } });
  await prisma.user.deleteMany({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe("D5 escrow-disburse: 50 permanently-OPEN reservations pin the window", () => {
  it("the payCycleId unique index means the 50 rows are 50 DISTINCT cycles (refutes the 'no distinct' premise)", async () => {
    const rows = await prisma.escrowReservation.findMany({
      where: { status: "OPEN", brandId },
      select: { payCycleId: true },
      take: 50,
      orderBy: { createdAt: "asc" },
    });
    expect(new Set(rows.map((r) => r.payCycleId)).size).toBe(rows.length);
  });

  it("three consecutive ticks never SELECT the newest healthy cycle, and every stuck row stays OPEN", async () => {
    const seen: string[][] = [];
    for (let tick = 0; tick < 3; tick++) {
      const r = await runEscrowDisburseTick();
      seen.push(r.results.map((x) => x.payCycleId));
      // ⛳ MOVED TO THE RULING, 2026-09-06. This asserted `scanned === STUCK` on
      // EVERY tick — the docblock above names that exact figure as the second
      // half of the defect ("the tick still reports scanned: 50, processed: 50
      // — a heartbeat that reads like full coverage"), so pinning it would have
      // required keeping it. The fix rotates the window across passes, so a
      // tick's `scanned` is now how many rows it genuinely looked at (50, then
      // the 1 nobody had reached, then 50 again as the pass resets) and
      // `deferred` says how many it deliberately stepped over.
      expect(r.scanned + r.deferred).toBeGreaterThanOrEqual(STUCK);
    }
    const stillOpen = await prisma.escrowReservation.count({
      where: { brandId, status: "OPEN" },
    });
    const healthyEverPicked = seen.some((ids) => ids.includes(HEALTHY));

    // The invariant: an unconditional oldest-first window must not let rows
    // that can never resolve permanently exclude rows that can.
    expect({ healthyEverPicked, stillOpen }).toEqual({
      healthyEverPicked: true,
      stillOpen: STUCK + 1,
    });
  }, 120_000);
});
