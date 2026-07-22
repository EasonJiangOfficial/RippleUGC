// FIRST import: bind the test DB URL before any @/lib import constructs prisma.
import "./wise-env";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser, createCampaign, createOpenPayCycle } from "./fixtures";
import {
  acquireBatchSpendReservation,
  commitReservation,
  releaseReservation,
  type AcquireBatchReservationResult,
} from "@/lib/payout/wise-spend-reservation";

/**
 * Wise wave-1 integration test — DURABLE PER-BRAND SPEND RESERVATION (real Postgres).
 *
 * Spec §7.4 (wise-batch-concurrency: "two cycles vs finite balance → reservation keeps
 * each all-or-nothing") + gap G5/G8. The `WiseSpendReservation` ledger — written under
 * the per-brand advisory lock — is what makes cross-process Wise spend all-or-nothing:
 * a peer that later takes the lock sees the durable hold and DECLINES rather than passing
 * the same balance snapshot a second time. This runs the REAL
 * `acquireBatchSpendReservation` / `commitReservation` / `releaseReservation` against
 * real Postgres, so both the advisory-lock serialization AND the ledger accumulation are
 * exercised — neither is observable under a single-connection unit mock.
 *
 * Balances are in integer cents throughout: balance 10_000¢ ($100) covers exactly one of
 * two 6_000¢ ($60) batches.
 */

const db = makeTestPrisma();
const TABLES = ["WiseSpendReservation", "PayCycle", "Campaign", "User"] as const;

type OkResult = Extract<AcquireBatchReservationResult, { ok: true }>;
type DeclineResult = Extract<AcquireBatchReservationResult, { ok: false }>;
const isOk = (r: AcquireBatchReservationResult): r is OkResult => r.ok;
const isDecline = (r: AcquireBatchReservationResult): r is DeclineResult => !r.ok;

const BALANCE = 10_000; // ¢
const BATCH = 6_000; // ¢ — two of these exceed BALANCE

describe("wise per-brand spend reservation ledger (real Postgres)", () => {
  let brandId = "";
  let cycle1 = "";
  let cycle2 = "";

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
    const c1 = await createCampaign(db, brandId);
    const c2 = await createCampaign(db, brandId);
    cycle1 = (await createOpenPayCycle(db, { campaignId: c1.id, brandId })).id;
    cycle2 = (
      await createOpenPayCycle(db, {
        campaignId: c2.id,
        brandId,
        periodStart: new Date("2026-02-01T00:00:00.000Z"),
      })
    ).id;
  });

  async function activeReservations() {
    return db.wiseSpendReservation.findMany({
      where: { brandId, state: { in: ["PENDING", "COMMITTED"] } },
      select: { payCycleId: true, amountCents: true, state: true },
    });
  }

  it("CONCURRENT two cycles vs a finite balance → exactly one WHOLE batch reserved, one declined insufficient", async () => {
    const results = await Promise.all([
      acquireBatchSpendReservation({
        brandId,
        payCycleId: cycle1,
        amountCents: BATCH,
        availableBalanceCents: BALANCE,
      }),
      acquireBatchSpendReservation({
        brandId,
        payCycleId: cycle2,
        amountCents: BATCH,
        availableBalanceCents: BALANCE,
      }),
    ]);

    const oks = results.filter(isOk);
    const declines = results.filter(isDecline);
    // The advisory lock serialises the two decisions; the ledger makes the second
    // see the first's hold → exactly one wins, one is declined (never a half-spend).
    expect(oks).toHaveLength(1);
    expect(declines).toHaveLength(1);
    expect(declines[0].reason).toBe("insufficient");
    expect(declines[0].reservedByOthersCents).toBe(BATCH);

    // The DB physically holds ONE reservation, for the WHOLE batch (all-or-nothing —
    // never a partial 4_000¢ top-up of the loser).
    const active = await activeReservations();
    expect(active).toHaveLength(1);
    expect(Number(active[0].amountCents)).toBe(BATCH);
    expect(active[0].state).toBe("PENDING");
  });

  it("SEQUENTIAL all-or-nothing: reserve cycle1, then cycle2 is declined and writes NOTHING", async () => {
    const r1 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    expect(r1.ok).toBe(true);

    const r2 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle2,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    expect(r2.ok).toBe(false);
    if (isDecline(r2)) expect(r2.reason).toBe("insufficient");

    const active = await activeReservations();
    expect(active).toHaveLength(1);
    expect(active[0].payCycleId).toBe(cycle1);
    // cycle2 got no row at all — the decline is fully closed, never partial.
    const cycle2Rows = await db.wiseSpendReservation.count({
      where: { payCycleId: cycle2 },
    });
    expect(cycle2Rows).toBe(0);
  });

  it("COMMITTED reservations still hold balance and decline further spends (fail-closed accumulation)", async () => {
    const r1 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    if (!isOk(r1)) throw new Error("expected cycle1 reservation to succeed");
    await commitReservation(r1.reservationId);

    const committed = await db.wiseSpendReservation.findUniqueOrThrow({
      where: { id: r1.reservationId },
      select: { state: true },
    });
    expect(committed.state).toBe("COMMITTED");

    // A COMMITTED hold still counts as active → cycle2 is declined exactly as if PENDING.
    const r2 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle2,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    expect(r2.ok).toBe(false);
    if (isDecline(r2)) {
      expect(r2.reason).toBe("insufficient");
      expect(r2.reservedByOthersCents).toBe(BATCH);
    }
  });

  it("RELEASED frees capacity for the next spend", async () => {
    const r1 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    if (!isOk(r1)) throw new Error("expected cycle1 reservation to succeed");
    await releaseReservation(r1.reservationId);

    const released = await db.wiseSpendReservation.findUniqueOrThrow({
      where: { id: r1.reservationId },
      select: { state: true, releasedAt: true },
    });
    expect(released.state).toBe("RELEASED");
    expect(released.releasedAt).not.toBeNull();

    // With the hold freed, cycle2 now fits the full balance again.
    const r2 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle2,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    expect(r2.ok).toBe(true);
  });

  it("unknown balance (null) FAILS CLOSED: nothing is reserved", async () => {
    const r = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: null,
    });
    expect(r.ok).toBe(false);
    if (isDecline(r)) expect(r.reason).toBe("unknown_balance");

    const active = await activeReservations();
    expect(active).toHaveLength(0);
  });

  it("re-running the SAME cycle refreshes its ONE reservation (idempotent — never double-counts)", async () => {
    const first = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    const second = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    if (!isOk(first) || !isOk(second)) throw new Error("both re-runs should succeed");
    // Same reservation refreshed, not a second row.
    expect(second.reservationId).toBe(first.reservationId);
    const active = await activeReservations();
    expect(active).toHaveLength(1);

    // Only 6_000¢ is held (not 12_000¢), so cycle2 is declined by the SINGLE hold.
    const r2 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle2,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    expect(r2.ok).toBe(false);
    if (isDecline(r2)) expect(r2.reservedByOthersCents).toBe(BATCH);
  });

  it("LOAD-BEARING: a naive balance-only check (no ledger) lets BOTH cycles spend — the over-spend the reservation prevents", async () => {
    // The broken alternative the reservation exists to replace: check the balance in
    // isolation, ignoring any other in-flight spend for the brand.
    const naivePasses = (amountCents: number) => BALANCE >= amountCents;
    expect(naivePasses(BATCH)).toBe(true); // cycle1 "passes"
    expect(naivePasses(BATCH)).toBe(true); // cycle2 ALSO "passes" → 12_000¢ > 10_000¢

    // The real ledger, same inputs, reserves only ONE whole batch.
    const r1 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle1,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    const r2 = await acquireBatchSpendReservation({
      brandId,
      payCycleId: cycle2,
      amountCents: BATCH,
      availableBalanceCents: BALANCE,
    });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
  });
});
