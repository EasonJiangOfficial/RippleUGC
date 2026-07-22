// FIRST import: bind the test DB URL before any @/lib import constructs prisma.
import "./wise-env";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// closePayCycle transitively imports `@/lib/queue`, which EAGERLY constructs
// ioredis-backed BullMQ queues at module load. The CI integration job (test.yml)
// provides Postgres ONLY — no Redis — and the LEGACY_MANUAL route under test never
// enqueues anything, so we neutralise the `bullmq` package with inert no-op classes.
// This stubs ONLY the irrelevant queue infra; the database (the thing under test) is
// fully real. (Wave-1 has no dispatch outbox — the D-phase feature — so there is no
// durable queue behaviour to assert here anyway.)
vi.mock("bullmq", () => {
  class Inert {
    async add() {
      return { id: "mock-job" };
    }
    async getJob() {
      return null;
    }
    async close() {}
    on() {
      return this;
    }
  }
  return { Queue: Inert, Worker: Inert, QueueEvents: Inert, FlowProducer: Inert };
});

import { makeTestPrisma, truncate } from "./db";
import { createBrandUser } from "./fixtures";
import { createBrandCampaignWithRate, seedPayableCreator } from "./wise-fixtures";
import { closePayCycle } from "@/lib/pay-cycle-service";

/**
 * Wise wave-1 integration test — PAY-CYCLE CLOSE RACE (real Postgres).
 *
 * Spec §7.4 (pay-cycle-close-race: "two clients invoke real closePayCycle concurrently
 * → one CLOSED, one Payment/creator, one durable route"). This runs the REAL
 * `closePayCycle` twice concurrently against real Postgres. The per-campaign boundary
 * advisory lock (taken FIRST inside the close txn) serialises the two writers, and the
 * status re-read UNDER the lock makes the loser observe CLOSED and abort — so exactly
 * one close mints the Payment rows and stamps the durable `payoutRoute`, while the other
 * throws "Pay cycle is not open" and rolls back with zero side effects. A
 * WHERE/constraint-ignoring unit mock lets both "win" (a double-close it cannot catch),
 * which is precisely why this needs a real DB.
 *
 * Scoped to wave-1: the LEGACY_MANUAL route materialises PENDING Payments + stamps the
 * route, with NO dispatch outbox / enqueue (the D-phase features are out of scope).
 */

const db = makeTestPrisma();
const TABLES = [
  "Payment",
  "PayCycleEntry",
  "PayCycle",
  "PostTarget",
  "ScheduledPost",
  "ConnectedAccount",
  "Campaign",
  "User",
] as const;

// Two payable creators, $50 each (campaign base rate), on one cycle window.
const PUBLISHED_AT = new Date("2026-01-03T00:00:00.000Z"); // inside the default cycle window
const PER_CREATOR = "50.00";

describe("pay-cycle close race — real closePayCycle (real Postgres)", () => {
  let brandId = "";
  let campaignId = "";
  let cycleId = "";
  let creatorA = "";
  let creatorB = "";

  beforeAll(async () => {
    await truncate(db, TABLES);
  });

  afterAll(async () => {
    await truncate(db, TABLES);
    await db.$disconnect();
  });

  beforeEach(async () => {
    await truncate(db, TABLES);
    brandId = (await createBrandUser(db)).id;
    campaignId = (await createBrandCampaignWithRate(db, brandId, PER_CREATOR)).id;
    cycleId = (
      await db.payCycle.create({
        data: {
          campaignId,
          brandId,
          frequency: "WEEKLY",
          periodStart: new Date("2026-01-01T00:00:00.000Z"),
          periodEnd: new Date("2026-01-08T00:00:00.000Z"),
        },
        select: { id: true },
      })
    ).id;
    creatorA = (
      await seedPayableCreator(db, { brandId, campaignId, publishedAt: PUBLISHED_AT })
    ).creatorId;
    creatorB = (
      await seedPayableCreator(db, { brandId, campaignId, publishedAt: PUBLISHED_AT })
    ).creatorId;
  });

  it("two concurrent closePayCycle → one CLOSED, one Payment per creator, one durable route", async () => {
    const results = await Promise.allSettled([
      closePayCycle(cycleId, { route: "LEGACY_MANUAL" }),
      closePayCycle(cycleId, { route: "LEGACY_MANUAL" }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    // Exactly one close wins; the loser aborts under the lock.
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].reason?.message ?? rejected[0].reason)).toMatch(
      /not open/i,
    );

    // The cycle is CLOSED once, with the durable route + closedAt stamped.
    const cycle = await db.payCycle.findUniqueOrThrow({ where: { id: cycleId } });
    expect(cycle.status).toBe("CLOSED");
    expect(cycle.payoutRoute).toBe("LEGACY_MANUAL");
    expect(cycle.closedAt).not.toBeNull();

    // Exactly ONE Payment per creator — never doubled by the racing close.
    const payments = await db.payment.findMany({
      where: { payCycleId: cycleId },
      select: { creatorId: true, amount: true, status: true, method: true },
    });
    expect(payments).toHaveLength(2);
    expect(new Set(payments.map((p) => p.creatorId))).toEqual(
      new Set([creatorA, creatorB]),
    );
    for (const p of payments) {
      expect(p.status).toBe("PENDING");
      expect(p.amount.toFixed(2)).toBe(PER_CREATOR);
      expect(p.method).toBe("PAYPAL"); // no CreatorPayoutInfo → close falls back to PAYPAL
    }
  });

  it("re-closing an already-CLOSED cycle throws and mints no additional Payments", async () => {
    await closePayCycle(cycleId, { route: "LEGACY_MANUAL" });
    const afterFirst = await db.payment.count({ where: { payCycleId: cycleId } });
    expect(afterFirst).toBe(2);

    await expect(
      closePayCycle(cycleId, { route: "LEGACY_MANUAL" }),
    ).rejects.toThrow(/not open/i);

    const afterSecond = await db.payment.count({ where: { payCycleId: cycleId } });
    expect(afterSecond).toBe(2); // unchanged — no double-mint
  });
});
