/**
 * Round 1 (M1) — CROSS-ROUTE overlap, end to end against the REAL engine.
 *
 * route.test.ts pins the PATCH re-arm guard's decision surface with a mocked
 * owed ceiling. This file proves the actual latent-double-pay interaction the
 * finding flagged, wiring the REAL `settleCycleMaturity` /
 * `computeMaturitySettlementDelta` / `computeMaturitySettlementOwedCents` and
 * the REAL `PATCH` route against ONE stateful in-memory prisma — so a wave
 * genuinely re-mints, and the guard genuinely reads the engine's own owed math.
 *
 * Three flows, mirror images of the single-owner rule:
 *   A. A FAILED top-up whose amount a LATER settlement wave has already
 *      re-minted as a fresh PENDING row → PATCH re-arm returns 409 and the
 *      FAILED row stays FAILED (no second live row for the same owed cents).
 *   B. A FAILED top-up NOT yet re-covered → PATCH re-arm succeeds, and the
 *      SUBSEQUENT wave's delta now treats the re-armed PENDING row as baseline
 *      (non-FAILED paid), so it mints NOTHING — the wave and the route never
 *      both pay the same top-up.
 *   C. (round 2) CROSS-CREATOR headroom: creator A regressed to their close
 *      baseline (owed 0) while creator B is still growing. The settlement's
 *      AGGREGATE owed therefore carries headroom that belongs entirely to B —
 *      and the round-1 aggregate guard let A's stale FAILED row spend it. The
 *      per-creator guard 409s it, because A is owed nothing.
 *
 * The engine fixtures (persisted-at-close PayCycleEntry + a live ScheduledPost
 * whose views crossed a bonus tier) are the SAME proven shapes the settlement
 * suite drives computePayCycleEntryValues with, so the delta math here is
 * known-good, not re-derived.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".slice(0, 64);

function dec(value: number | string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

// ── Auth/dep stubs: this route's money-action stack. None gate the flows under
// test (OWNER session, no impersonation, not a community org, no frozen
// fingerprint on the rows), so they are constant no-ops here.
const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({ brandId: "brand-mat-1", teamRole: "OWNER" as const, error: null })),
);
vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: () => mockRequireBrandSession() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/community", () => ({ blockIfCommunityOrg: async () => null }));
vi.mock("@/lib/encrypt", () => ({ decrypt: vi.fn(), encrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/payout/recipient-fingerprint", () => ({ recipientFingerprint: vi.fn() }));
// Alerts are only reached on a HELD escrow settle (not exercised on these
// non-escrow flows) — stub it so nothing tries to touch a real client.
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

// ── ONE stateful fake prisma shared by the engine AND the route. Settlements +
// payments are mutable arrays (both sides create/update them); the pure engine
// inputs (payCycle, persisted entries, live posts) are per-test mockResolvedValue
// exactly as the settlement suite seeds them.
const mockPrisma = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const settlements: any[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const payments: any[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function matchStatus(rowStatus: string, filter: any): boolean {
    if (filter === undefined) return true;
    if (typeof filter === "string") return rowStatus === filter;
    if (filter.not !== undefined) return rowStatus !== filter.not;
    if (Array.isArray(filter.in)) return filter.in.includes(rowStatus);
    return true;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mp: any = {
    payCycle: { findUnique: vi.fn() },
    payCycleEntry: { findMany: vi.fn(async () => []) },
    scheduledPost: { findMany: vi.fn(async () => []) },
    // Durable pay claims (owner ruling 2026-08-13): the shared resolver reads
    // this to exclude already-paid identities; the close writes it. Empty =
    // nothing claimed, the pre-claim behaviour these tests assert.
    payCycleVideoClaim: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    platformPost: { findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn(async () => ({ escrowEnabled: false })) },
    creatorPayoutInfo: { findUnique: vi.fn(async () => null) },
    payCycleMaturitySettlement: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; payCycleId?: string } }) => {
        if (where.id) return settlements.find((s) => s.id === where.id) ?? null;
        if (where.payCycleId) return settlements.find((s) => s.payCycleId === where.payCycleId) ?? null;
        return null;
      }),
      // The nightly sweep's candidate scan. Projects `payCycle.campaignId`
      // because that is the boundary-lock key the sweep takes per row; the
      // fixtures denormalise it onto the settlement.
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: { status?: { in?: string[] }; windowEndsAt?: { lte?: Date } };
        } = {}) => {
          let list = [...settlements];
          if (Array.isArray(where?.status?.in)) {
            const allowed = where!.status!.in!;
            list = list.filter((s) => allowed.includes(s.status));
          }
          if (where?.windowEndsAt?.lte) {
            const cutoff = where.windowEndsAt.lte;
            list = list.filter((s) => s.windowEndsAt.getTime() <= cutoff.getTime());
          }
          return list.map((s) => ({
            id: s.id,
            payCycleId: s.payCycleId,
            payCycle: { campaignId: s.campaignId },
          }));
        },
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = settlements.find((s) => s.id === where.id);
        if (!row) throw new Error("fake settlement.update: not found");
        // ONE-SHOT INTERLEAVE HOOK — runs in the gap between the writer's
        // decision (already computed by now) and the row actually changing.
        // This is the exact instant the MAJOR-1 race lived in.
        const hook = mp.__beforeSettlementUpdate;
        if (hook) {
          mp.__beforeSettlementUpdate = null;
          await hook();
        }
        Object.assign(row, data);
        return row;
      }),
    },
    payCycleMaturityPayment: {
      // Route: pre-lock read (with the settlement relation the guard needs) and
      // the under-lock re-read (status/settlementId/amount). One shape serves
      // both — `select` is ignored, as with the other fakes in this repo.
      findFirst: vi.fn(
        async ({ where }: { where: { id?: string; brandId?: string } }) => {
          const p = payments.find(
            (row) =>
              row.id === where.id &&
              (where.brandId === undefined || row.brandId === where.brandId),
          );
          if (!p) return null;
          const s = settlements.find((row) => row.id === p.settlementId);
          return {
            ...p,
            settlement: s
              ? { payCycleId: s.payCycleId, payCycle: { campaignId: s.campaignId } }
              : null,
          };
        },
      ),
      // `creatorId` is absent on the ENGINE's read (it wants every creator's
      // prior payments) and PRESENT on the round-2 guard's read (which sums only
      // the locked row's creator) — so an undefined filter must match all rows.
      findMany: vi.fn(
        async ({
          where,
        }: {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          where: { settlementId: string; creatorId?: string | null; status?: any };
        }) =>
          payments.filter(
            (p) =>
              p.settlementId === where.settlementId &&
              (where.creatorId === undefined ||
                (p.creatorId ?? null) === where.creatorId) &&
              matchStatus(p.status as string, where.status),
          ),
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `mpay_${payments.length + 1}`, createdAt: new Date(), ...data };
        payments.push(row);
        return row;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; brandId?: string; status?: string };
          data: Record<string, unknown>;
        }) => {
          const p = payments.find(
            (row) =>
              row.id === where.id &&
              (where.brandId === undefined || row.brandId === where.brandId) &&
              (where.status === undefined || row.status === where.status),
          );
          if (!p) return { count: 0 };
          Object.assign(p, data);
          return { count: 1 };
        },
      ),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
        const p = payments.find((row) => row.id === where.id);
        if (!p) throw new Error("fake payment.findUniqueOrThrow: not found");
        return {
          ...p,
          creator: { id: p.creatorId, name: "Jane", email: "jane@example.com" },
        };
      }),
    },
    $executeRaw: vi.fn(async () => 0),
  };

  // ── An in-memory model of the Postgres TRANSACTION-SCOPED advisory lock ────
  // Round 4 (MAJOR-1). Until now `$transaction` was a bare passthrough, so the
  // fake could not express "this writer WAITS for that one" — every concurrent
  // flow ran to completion regardless of the lock, and no missing-lock defect
  // could ever be observed here.
  //
  // The model, matching `pg_advisory_xact_lock` semantics one for one:
  //   - the lock is taken by `acquirePayCycleBoundaryLock` calling `$executeRaw`
  //     on the TX CLIENT (so a tx that never calls it never blocks anyone);
  //   - a second transaction asking for it while it is held awaits the holder;
  //   - it is released when the tx callback SETTLES (= COMMIT/ROLLBACK), not
  //     when the statement returns.
  // One global key is enough: every flow in this file is the same campaign.
  let lockHolder: Promise<void> | null = null;
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown, _opts?: unknown) => {
    let release: (() => void) | null = null;
    const tx = {
      ...mp,
      $executeRaw: async (..._args: unknown[]) => {
        if (release) return 0; // already held by THIS tx — re-entrant no-op
        while (lockHolder) await lockHolder;
        let signal!: () => void;
        const held = new Promise<void>((resolve) => {
          signal = resolve;
        });
        lockHolder = held;
        release = () => {
          if (lockHolder === held) lockHolder = null;
          signal();
        };
        return 0;
      },
    };
    try {
      return await fn(tx);
    } finally {
      (release as (() => void) | null)?.();
    }
  });
  mp.__settlements = settlements;
  mp.__payments = payments;
  // One-shot `async () => void` fired inside `settlement.update` just before the
  // row changes; see that fake. Reset in beforeEach.
  mp.__beforeSettlementUpdate = null;
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// REAL engine + REAL route (+ real boundary lock) under the fake prisma above.
import { settleCycleMaturity, sweepMaturitySettlements } from "@/lib/pay-cycle-service";
import { PATCH } from "@/app/api/brand/maturity-payments/[id]/route";
import type { NextRequest } from "next/server";

const PAY_CYCLE_ID = "pc-mat-1";
const CAMPAIGN_ID = "camp-mat-1";
const BRAND_ID = "brand-mat-1";
const SETTLEMENT_ID = "settle-1";

function makeCampaign() {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    // A $30 bonus tier the live views (15k) crossed but the close snapshot never did.
    viewBonuses: [{ views: 10_000, bonus: 30 }],
    viewBonusMode: "ADD",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    retainerEnabled: false,
    retainerAmount: null,
  };
}

/** Seed the whole world so a wave (and the guard) recompute owed = $30.00:
 *  persisted-at-close $25.00, live views 15k → current $55.00 → owed $30.00. */
function seedWorld() {
  mockPrisma.payCycle.findUnique.mockResolvedValue({
    id: PAY_CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    brandId: BRAND_ID,
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign: makeCampaign(),
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue([
    { creatorId: "creator-1", totalPay: dec("25.00") },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([
    ppRow("pp-creator-1", "creator-1", 15_000),
  ]);
  // Window still OPEN → waves stay PARTIAL (non-terminal), so a second wave can run.
  mockPrisma.__settlements.push({
    id: SETTLEMENT_ID,
    payCycleId: PAY_CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    status: "PARTIAL",
    settledAt: null,
    entriesJson: null,
    totalDeltaCents: null,
    createdAt: new Date(),
  });
}

/** A definitively-FAILED $30.00 top-up (an earlier wave's dispatch failed and
 *  was reversed) sitting on the settlement, awaiting a manual re-arm. */
function seedFailedTopUp() {
  mockPrisma.__payments.push({
    id: "mp-failed",
    settlementId: SETTLEMENT_ID,
    originPayCycleId: PAY_CYCLE_ID,
    brandId: BRAND_ID,
    creatorId: "creator-1",
    amount: dec("30.00"),
    currency: "USD",
    method: "PAYPAL",
    status: "FAILED",
    recipientFingerprint: null,
    escrowBacked: false,
  });
}

function patchReArm(id: string) {
  const req = { json: async () => ({ status: "PENDING" }) } as unknown as NextRequest;
  return PATCH(req, { params: Promise.resolve({ id }) });
}

/** Yield the macrotask queue N times. Every fake here is microtask-only, so a
 *  flow that CAN proceed will have run to completion after one turn; a flow
 *  parked on the boundary lock cannot proceed no matter how many turns pass.
 *  That asymmetry is what makes the round-4 serialisation assertion decisive
 *  rather than timing-dependent. */
async function drainMacrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.__settlements.length = 0;
  mockPrisma.__payments.length = 0;
  mockPrisma.__beforeSettlementUpdate = null;
  mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockRequireBrandSession.mockResolvedValue({ brandId: BRAND_ID, teamRole: "OWNER", error: null });
});

describe("PATCH re-arm ↔ settlement wave overlap (real engine)", () => {
  it("A: a later wave already re-minted the failed amount → PATCH re-arm 409, FAILED row untouched, no double row", async () => {
    seedWorld();
    seedFailedTopUp();

    // The later wave runs: the FAILED $30 is excluded from the baseline, so the
    // engine re-mints a fresh PENDING $30 to cover the still-owed top-up.
    const wave = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave.payments).toHaveLength(1);
    expect(String(wave.payments[0].amount)).toBe("30");
    expect(wave.payments[0].status).toBe("PENDING");
    const reMintId = wave.payments[0].id;
    expect(reMintId).not.toBe("mp-failed");

    // Now the owner tries to re-arm the ORIGINAL failed row. Owed is $30 and the
    // re-mint already covers it, so re-arming would create a SECOND live $30 →
    // over-commit. Fail closed.
    const res = await patchReArm("mp-failed");
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/re-?covered by a later settlement wave/i);
    expect(body).toMatchObject({ owedCents: 3000, liveTotalCents: 6000 });

    // The FAILED row is STILL FAILED, and there is exactly ONE live (non-FAILED)
    // row for the settlement — the wave's re-mint. No double-pay was armed.
    const failed = mockPrisma.__payments.find((p: { id: string }) => p.id === "mp-failed");
    expect(failed.status).toBe("FAILED");
    const live = mockPrisma.__payments.filter((p: { status: string }) => p.status !== "FAILED");
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe(reMintId);
  });

  it("B: not yet re-covered → PATCH re-arm succeeds, then the next wave treats the re-armed row as baseline and mints NOTHING", async () => {
    seedWorld();
    seedFailedTopUp();

    // No wave has re-minted yet. Owed $30, live non-FAILED total $0 → re-arming
    // this $30 lands exactly at owed (invariant is ≤) → allowed.
    const res = await patchReArm("mp-failed");
    expect(res.status).toBe(200);
    const reArmed = mockPrisma.__payments.find((p: { id: string }) => p.id === "mp-failed");
    expect(reArmed.status).toBe("PENDING");
    expect(reArmed.failureReason).toBeNull();

    // The very next settlement wave now sees the re-armed row as a non-FAILED
    // paid amount in its baseline: current 55 − persisted 25 − paid 30 = 0. It
    // mints nothing and moves no money — the route already owns this top-up.
    const paymentsBefore = mockPrisma.__payments.length;
    const wave = await settleCycleMaturity(PAY_CYCLE_ID);

    expect(wave.payments).toEqual([]);
    expect(wave.held).toBeNull();
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
    expect(mockPrisma.__payments.length).toBe(paymentsBefore); // no new row
    // Still exactly the one live top-up (the re-armed row) — never two.
    const live = mockPrisma.__payments.filter((p: { status: string }) => p.status !== "FAILED");
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe("mp-failed");
  });
});

// ── Round 2: the per-creator tightening ────────────────────────────────────
// The invariant is aggregate-shaped only if the ENGINE is, and it isn't: its
// delta is per creator with a floor at 0. These fixtures use TWO creators whose
// owed totals move in opposite directions so the difference is observable.

const CREATOR_A = "creator-a";
const CREATOR_B = "creator-b";

/** Base $100/video plus STACKing view-bonus tiers picked so ONE post's views
 *  map to an exact dollar total: <13k → $100, 13k → $130, 16k → $160,
 *  20k → $200. (The bonus lane takes the single highest matched tier.) */
function makeTieredCampaign() {
  return {
    paymentPerVideo: 100,
    basePayMinViews: 0,
    viewBonuses: [
      { views: 13_000, bonus: 30 },
      { views: 16_000, bonus: 60 },
      { views: 20_000, bonus: 100 },
    ],
    viewBonusMode: "ADD",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    retainerEnabled: false,
    retainerAmount: null,
  };
}

/** Both creators closed at $100.00 persisted; the window is still open so waves
 *  stay PARTIAL and successive waves can run. */
function seedTwoCreatorWorld() {
  mockPrisma.payCycle.findUnique.mockResolvedValue({
    id: PAY_CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    brandId: BRAND_ID,
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign: makeTieredCampaign(),
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue([
    { creatorId: CREATOR_A, totalPay: dec("100.00") },
    { creatorId: CREATOR_B, totalPay: dec("100.00") },
  ]);
  mockPrisma.__settlements.push({
    id: SETTLEMENT_ID,
    payCycleId: PAY_CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    status: "PARTIAL",
    settledAt: null,
    entriesJson: null,
    totalDeltaCents: null,
    createdAt: new Date(),
  });
}

/** Move the LIVE metrics — this is what makes a later wave owe something new
 *  (or, for a regressing creator, nothing at all). */
function setLiveViews(aViews: number, bViews: number) {
  mockPrisma.platformPost.findMany.mockResolvedValue([
    ppRow("pp-a", CREATOR_A, aViews),
    ppRow("pp-b", CREATOR_B, bViews),
  ]);
}

describe("PATCH re-arm ↔ cross-creator headroom (real engine, round 2)", () => {
  it("C: creator A regressed to owed $0 while B still grows → A's stale FAILED $30 re-arm is 409, NOT paid out of B's headroom", async () => {
    seedTwoCreatorWorld();

    // ── A grows to $130 (B flat at $100). Wave 1 mints A a $30 top-up. ────────
    setLiveViews(13_000, 10_000);
    const wave1 = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave1.payments).toHaveLength(1);
    expect(wave1.payments[0].creatorId).toBe(CREATOR_A);
    expect(String(wave1.payments[0].amount)).toBe("30");
    const failedId = wave1.payments[0].id;

    // ── That top-up's dispatch fails definitively (reversed, row FAILED). ─────
    const failedRow = mockPrisma.__payments.find((p: { id: string }) => p.id === failedId);
    failedRow.status = "FAILED";
    failedRow.failureReason = "provider declined";

    // ── A's metrics REGRESS to their close baseline ($100 → A is now owed $0);
    //    B grows to $160. Wave 2 mints B $60 and nothing for A. ───────────────
    setLiveViews(10_000, 16_000);
    const wave2 = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave2.payments).toHaveLength(1);
    expect(wave2.payments[0].creatorId).toBe(CREATOR_B);
    expect(String(wave2.payments[0].amount)).toBe("60");

    // ── B keeps growing to $200 (owed $100) with no wave yet. This is the
    //    state that opens AGGREGATE headroom belonging entirely to B. ─────────
    setLiveViews(10_000, 20_000);

    // The exact hole the round-1 aggregate form left, made explicit:
    //   aggregate owed  = A max(0, 100−100)=0  +  B (200−100)=100  → 10000c
    //   live non-FAILED = B's $60                                  →  6000c
    //   6000 + A's stale 3000 = 9000 ≤ 10000  → the AGGREGATE guard ALLOWED it,
    //   paying creator A $30 that creator A is not owed.
    const aggregateLiveCents = mockPrisma.__payments
      .filter((p: { status: string }) => p.status !== "FAILED")
      .reduce((sum: number, p: { amount: Prisma.Decimal }) => sum + p.amount.mul(100).toNumber(), 0);
    expect(aggregateLiveCents).toBe(6_000);

    // Per-creator, the same re-arm has nowhere to hide: A is owed 0 and has no
    // live rows, so the projected 3000c exceeds A's ceiling of 0.
    const res = await patchReArm(failedId);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/over-commit/i);
    expect(body).toMatchObject({ owedCents: 0, liveTotalCents: 3_000 });

    // No money moved: A's row is still FAILED, no row was created, and B's
    // legitimate $60 top-up is untouched.
    const stillFailed = mockPrisma.__payments.find((p: { id: string }) => p.id === failedId);
    expect(stillFailed.status).toBe("FAILED");
    expect(stillFailed.failureReason).toBe("provider declined");
    expect(mockPrisma.__payments).toHaveLength(2);
    const liveForA = mockPrisma.__payments.filter(
      (p: { creatorId: string; status: string }) => p.creatorId === CREATOR_A && p.status !== "FAILED",
    );
    expect(liveForA).toHaveLength(0);
    const liveForB = mockPrisma.__payments.filter(
      (p: { creatorId: string; status: string }) => p.creatorId === CREATOR_B && p.status !== "FAILED",
    );
    expect(liveForB).toHaveLength(1);
    expect(String(liveForB[0].amount)).toBe("60");
  });

  it("C-boundary: the SAME shape but A is still owed exactly their failed amount → 200, and one cent more → 409", async () => {
    seedTwoCreatorWorld();

    // A at $130 (owed $30), B at $160 (owed $60). Wave 1 mints BOTH.
    setLiveViews(13_000, 16_000);
    const wave1 = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave1.payments).toHaveLength(2);
    const aPayment = wave1.payments.find((p) => p.creatorId === CREATOR_A)!;
    expect(String(aPayment.amount)).toBe("30");

    // A's $30 fails. A's owed is STILL exactly $30 (their metrics held), and A
    // now has no live rows → re-arming lands exactly AT the ceiling (≤ passes),
    // even though B's separate headroom is irrelevant to the decision.
    const failedRow = mockPrisma.__payments.find((p: { id: string }) => p.id === aPayment.id);
    failedRow.status = "FAILED";

    const ok = await patchReArm(aPayment.id);
    expect(ok.status).toBe(200);
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === aPayment.id).status,
    ).toBe("PENDING");

    // Now the one-cent-over side of the same boundary: fail the row again and
    // give A a second LIVE $0.01 row, so A's projected total is $30.01 against
    // an unchanged $30.00 ceiling (owed never nets out payments).
    failedRow.status = "FAILED";
    mockPrisma.__payments.push({
      id: "mpay-a-cent",
      settlementId: SETTLEMENT_ID,
      originPayCycleId: PAY_CYCLE_ID,
      brandId: BRAND_ID,
      creatorId: CREATOR_A,
      amount: dec("0.01"),
      currency: "USD",
      method: "PAYPAL",
      status: "PENDING",
      recipientFingerprint: null,
      escrowBacked: false,
    });

    const over = await patchReArm(aPayment.id);
    const overBody = await over.json();
    expect(over.status).toBe(409);
    expect(overBody).toMatchObject({ owedCents: 3_000, liveTotalCents: 3_001 });
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === aPayment.id).status,
    ).toBe("FAILED");
  });
});

// ── Round 3 (B1): the SETTLEMENT-TERMINALITY bound ─────────────────────────
// The round-2 guard's ceiling was a LIVE recompute with no time bound, so it
// kept climbing with view counts forever. But the engine stops minting the
// moment a settlement goes terminal — `settleCycleMaturity` fast-fails on
// SETTLED, `sweepMaturitySettlements` only scans PENDING/PARTIAL — so after
// terminality the live ceiling invents headroom no wave will ever fill, and a
// stale FAILED row can be re-armed on top of an already-SENT re-mint covering
// the SAME accrual. These flows drive the REAL engine to terminality and then
// exercise the REAL route against it.

const CREATOR_1 = "creator-1";

/** ONE creator on the tiered campaign: closed at $100.00 persisted. 13k live
 *  views → $130 (owed $30); 20k → $200 (owed $100). `windowEndsAt` is caller-
 *  controlled so a wave can be made FINAL (terminal) on demand.
 *
 *  `status` too, because a FINAL wave is now gated on consent (round 6): an
 *  ended window that is still PENDING/PARTIAL has not been published for the
 *  brand to confirm, and `settleCycleMaturity` refuses it. A flow that drives
 *  the engine to terminality THROUGH `settleCycleMaturity` therefore has to seed
 *  the consented state the brand's confirm click arrives in (READY) — the sweep
 *  is what puts a real settlement there. Flows that let the SWEEP terminalise
 *  keep the PARTIAL default, since PARTIAL + ended window is exactly what the
 *  sweep scans for. */
function seedTerminalityWorld(windowEndsAt: Date, status = "PARTIAL") {
  mockPrisma.payCycle.findUnique.mockResolvedValue({
    id: PAY_CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    brandId: BRAND_ID,
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign: makeTieredCampaign(),
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue([
    { creatorId: CREATOR_1, totalPay: dec("100.00") },
  ]);
  mockPrisma.__settlements.push({
    id: SETTLEMENT_ID,
    payCycleId: PAY_CYCLE_ID,
    campaignId: CAMPAIGN_ID,
    windowEndsAt,
    status,
    settledAt: null,
    entriesJson: null,
    totalDeltaCents: null,
    settledOwedByCreatorJson: null,
    createdAt: new Date(),
  });
}

function setCreator1Views(views: number) {
  mockPrisma.platformPost.findMany.mockResolvedValue([
    ppRow("pp-1", CREATOR_1, views),
  ]);
}

/**
 * A standalone NATIVE PlatformPost row, shaped exactly as the shared pay-cycle
 * selector projects it.
 *
 * POST-SEAM SHAPE (PR #879): the maturity engine's recompute
 * (`computePayCycleEntryValues`) reads PlatformPost rows via
 * `selectPayCycleVideoGroupRows`, not `ScheduledPost.targets`. No unified link
 * and no scheduled parent ⇒ each row keeps its own `p:` identity and the
 * selector issues exactly one query. Only the fixture SHAPE moved; every
 * dollars/cents assertion in this file is unchanged.
 */
function ppRow(id: string, userId: string, viewCount: number) {
  return {
    id,
    platform: "instagram",
    viewCount,
    mediaUrl: null,
    // Inside the cycle window [2026-01-01, 2026-01-08).
    postedAt: new Date("2026-01-03T00:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: null,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: null,
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: null,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: null,
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: null,
    manualEarningsOverride: null,
    overrideSource: null,
    unifiedVideoLink: null,
    scheduledPostTarget: null,
    connectedAccount: { userId, campaign: null },
  };
}

const FUTURE = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
const PAST = () => new Date(Date.now() - 60 * 60 * 1000);

describe("PATCH re-arm ↔ settlement TERMINALITY (real engine, round 3 / B1)", () => {
  it("B1: books closed at $30 (SETTLED), views keep climbing post-window → re-arming the original FAILED $30 on top of the SENT re-mint is 409, not allowed by a stale live ceiling", async () => {
    seedTerminalityWorld(FUTURE());
    setCreator1Views(13_000); // current $130 vs persisted $100 → owed $30

    // ── wave 1 mints $30 → its dispatch FAILS definitively (escrow reversed).
    const wave1 = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave1.payments).toHaveLength(1);
    expect(String(wave1.payments[0].amount)).toBe("30");
    const failedId = wave1.payments[0].id;
    const failedRow = mockPrisma.__payments.find((p: { id: string }) => p.id === failedId);
    failedRow.status = "FAILED";
    failedRow.failureReason = "provider declined";

    // ── wave 2 re-mints the same $30 (a FAILED row is excluded from the paid
    //    baseline BY DESIGN) and that one is actually PAID.
    const wave2 = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave2.payments).toHaveLength(1);
    const paidId = wave2.payments[0].id;
    expect(paidId).not.toBe(failedId);
    expect(String(wave2.payments[0].amount)).toBe("30");
    const paidRow = mockPrisma.__payments.find((p: { id: string }) => p.id === paidId);
    paidRow.status = "SENT";

    // ── the window ends → the FINAL wave runs. Delta is $0 (the SENT re-mint
    //    already covers the whole accrual), so it mints nothing and the
    //    settlement goes TERMINAL with its books closed at $30 owed.
    const settlement = mockPrisma.__settlements[0];
    settlement.windowEndsAt = PAST();
    // The sweep publishes an ended window for the brand to confirm; the confirm
    // click is what reaches `settleCycleMaturity` for the final wave. Without
    // that consented state the round-6 gate refuses the wave outright.
    settlement.status = "READY";
    const finalWave = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(finalWave.payments).toEqual([]);
    expect(settlement.status).toBe("SETTLED");
    // The ceiling was FROZEN at terminality — cumulative owed, NOT the final
    // wave's $0 incremental delta (which is what entriesJson records).
    expect(settlement.entriesJson).toEqual([]);
    expect(settlement.totalDeltaCents).toBe(0);
    expect(settlement.settledOwedByCreatorJson).toEqual({ [CREATOR_1]: 3_000 });

    // ── views keep climbing AFTER the window closed. No wave will ever mint
    //    again (SETTLED is terminal), but a LIVE owed recompute now reads $100.
    setCreator1Views(20_000); // current $200 vs persisted $100 → live owed $100

    // ── the owner tries to re-arm the ORIGINAL failed row. The SENT re-mint
    //    already covers this creator's entire settled accrual, so this must 409.
    //    (Pre-fix, the live $100 ceiling made 6000 ≤ 10000 pass → double-pay.)
    const res = await patchReArm(failedId);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/over-commit/i);
    expect(body).toMatchObject({ owedCents: 3_000, liveTotalCents: 6_000 });

    // The rejected alternative, pinned explicitly: "Σ of ALL payments ever
    // minted, INCLUDING FAILED" is not a sound ceiling — it equals the
    // projected total exactly ($30 FAILED + $30 SENT = $60), so `>` is false
    // and it would have ALLOWED this very double-pay.
    const sumIncludingFailed = mockPrisma.__payments.reduce(
      (sum: number, p: { amount: Prisma.Decimal }) => sum + p.amount.mul(100).toNumber(),
      0,
    );
    expect(sumIncludingFailed).toBe(6_000);
    expect(body.liveTotalCents).toBe(sumIncludingFailed);

    // No money armed: the FAILED row is untouched and the SENT row is the only
    // live row for this creator.
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === failedId).status,
    ).toBe("FAILED");
    const live = mockPrisma.__payments.filter((p: { status: string }) => p.status !== "FAILED");
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe(paidId);
  });

  it("B1-mirror: when the FINAL wave's OWN mint is the row that FAILED, that row still covers genuinely-owed money → re-arm is ALLOWED (200)", async () => {
    // Same terminal settlement, opposite history: nothing was ever paid before
    // the final wave, so the failed row is the settlement's ONLY coverage of a
    // real $30 debt. Freezing the ceiling must not turn this into a dead-end.
    // Ended window AND consented (READY): a FINAL wave may only run against a
    // settlement the brand has confirmed (round 6). PARTIAL here would be refused.
    seedTerminalityWorld(PAST(), "READY"); // window already over → the first wave is FINAL
    setCreator1Views(13_000); // owed $30

    const finalWave = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(finalWave.payments).toHaveLength(1);
    const onlyId = finalWave.payments[0].id;
    expect(String(finalWave.payments[0].amount)).toBe("30");

    const settlement = mockPrisma.__settlements[0];
    expect(settlement.status).toBe("SETTLED");
    expect(settlement.settledOwedByCreatorJson).toEqual({ [CREATOR_1]: 3_000 });

    // Its dispatch fails definitively.
    const row = mockPrisma.__payments.find((p: { id: string }) => p.id === onlyId);
    row.status = "FAILED";

    // Views climb post-window too — irrelevant either way, the ceiling is frozen.
    setCreator1Views(20_000);

    // Nothing else is live for this creator, so projected ($30) lands exactly AT
    // the frozen ceiling ($30) → allowed. A blanket "refuse every terminal
    // re-arm" fix would have stranded a real debt here.
    const res = await patchReArm(onlyId);
    expect(res.status).toBe(200);
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === onlyId).status,
    ).toBe("PENDING");
  });

  it("B1-mirror-2 (round 4, MINOR-1): the frozen ceiling EXCEEDS the live one (views DROPPED post-terminality) → the frozen books, not the shrunken live recompute, decide, and a real debt stays re-armable (200)", async () => {
    // B1-mirror above is direction-blind: its frozen ceiling ($30) is BELOW the
    // post-window live one ($100), so a live recompute would have allowed the
    // same re-arm and the test passes with the frozen path deleted. This is its
    // missing mirror — the ONE direction where the two ceilings disagree in
    // favour of the creator. Views drop after terminality (a platform view
    // correction, or a video excluded from earnings), so a LIVE ceiling would
    // shrink BELOW money the books already committed and strand a genuine debt.
    // Ended window AND consented (READY): a FINAL wave may only run against a
    // settlement the brand has confirmed (round 6). PARTIAL here would be refused.
    seedTerminalityWorld(PAST(), "READY"); // window already over → the first wave is FINAL
    setCreator1Views(20_000); // current $200 vs persisted $100 → owed $100

    const finalWave = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(finalWave.payments).toHaveLength(1);
    const onlyId = finalWave.payments[0].id;
    expect(String(finalWave.payments[0].amount)).toBe("100");

    const settlement = mockPrisma.__settlements[0];
    expect(settlement.status).toBe("SETTLED");
    expect(settlement.settledOwedByCreatorJson).toEqual({ [CREATOR_1]: 10_000 });

    // Its dispatch fails definitively — $100 of genuinely-owed money is now
    // uncovered, and no wave will ever re-mint it (SETTLED is terminal).
    const row = mockPrisma.__payments.find((p: { id: string }) => p.id === onlyId);
    row.status = "FAILED";

    // NOW the metrics fall back. The books say $100; a live recompute says $30.
    setCreator1Views(13_000); // current $130 vs persisted $100 → live owed $30

    const res = await patchReArm(onlyId);
    expect(res.status).toBe(200);
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === onlyId).status,
    ).toBe("PENDING");

    // Pin WHICH ceiling answered, so this can never quietly become vacuous the
    // way B1-mirror did: the live recompute ($30) is strictly below the re-armed
    // amount ($100), so ONLY the frozen $100 can have allowed this. Deleting the
    // frozen branch turns this 200 into a 409.
    const liveOwedCents = 3_000;
    const frozenOwedCents = settlement.settledOwedByCreatorJson[CREATOR_1];
    expect(frozenOwedCents).toBeGreaterThan(liveOwedCents);
    expect(row.amount.mul(100).toNumber()).toBeGreaterThan(liveOwedCents);
    expect(row.amount.mul(100).toNumber()).toBe(frozenOwedCents);
  });

  it("B1-legacy: a TERMINAL settlement with NO frozen snapshot fails CLOSED (409) — no headroom is guessed for a row that cannot prove what it settled", async () => {
    // A settlement that went terminal before `settledOwedByCreatorJson` shipped.
    seedTerminalityWorld(PAST());
    const settlement = mockPrisma.__settlements[0];
    settlement.status = "SETTLED";
    settlement.settledAt = new Date();
    settlement.settledOwedByCreatorJson = null; // legacy: never written
    setCreator1Views(20_000); // a live recompute would read owed $100

    mockPrisma.__payments.push({
      id: "mp-legacy-failed",
      settlementId: SETTLEMENT_ID,
      originPayCycleId: PAY_CYCLE_ID,
      brandId: BRAND_ID,
      creatorId: CREATOR_1,
      amount: dec("30.00"),
      currency: "USD",
      method: "PAYPAL",
      status: "FAILED",
      recipientFingerprint: null,
      escrowBacked: false,
    });

    const res = await patchReArm("mp-legacy-failed");
    const body = await res.json();
    expect(res.status).toBe(409);
    // Ceiling collapses to this creator's already-live non-FAILED total (0
    // here), so any positive re-arm over-commits. Never the live $10,000.
    expect(body).toMatchObject({ owedCents: 0, liveTotalCents: 3_000 });
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === "mp-legacy-failed").status,
    ).toBe("FAILED");
  });

  it("M2: a creator whose live metrics VANISHED is owed 0, so a real FAILED debt is permanently un-re-armable through this lane — 409, documented dead-end (a)", async () => {
    // Non-terminal settlement (the live path), but the creator's metrics are
    // gone from the recompute entirely — the connected account was
    // disconnected, or every matching video is excludeFromEarnings /
    // markedIrrelevantAt (all filtered inside computePayCycleEntryValues).
    seedTerminalityWorld(FUTURE());
    mockPrisma.platformPost.findMany.mockResolvedValue([]); // nothing survives the filters

    mockPrisma.__payments.push({
      id: "mp-vanished",
      settlementId: SETTLEMENT_ID,
      originPayCycleId: PAY_CYCLE_ID,
      brandId: BRAND_ID,
      creatorId: CREATOR_1,
      amount: dec("30.00"),
      currency: "USD",
      method: "PAYPAL",
      status: "FAILED",
      recipientFingerprint: null,
      escrowBacked: false,
    });

    // current 0 vs persisted $100 → floored to owed 0 (no clawback, and no
    // headroom either).
    const res = await patchReArm("mp-vanished");
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toMatchObject({ owedCents: 0, liveTotalCents: 3_000 });
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === "mp-vanished").status,
    ).toBe("FAILED");

    // And the wave lane is equally shut — the engine would not mint for this
    // creator either, which is what makes the refusal consistent rather than
    // arbitrary. This is the ACCEPTED fail-closed dead-end documented in the
    // route's module doc; recovery means fixing the underlying metrics data.
    const wave = await settleCycleMaturity(PAY_CYCLE_ID);
    expect(wave.payments).toEqual([]);
  });
});

// ── Round 4 (MAJOR-1): the SWEEP is the other route to terminality ──────────
// `settleCycleMaturity` freezes the ceiling inside a boundary-locked
// transaction. `sweepMaturitySettlements` writes the SAME column on the SAME
// rows — and did it unserialised, deciding terminality from an unlocked read
// and writing the frozen ceiling outside any transaction. A PATCH re-arm
// landing in that read→write gap evaluated its guard against the STILL-LIVE
// (larger) ceiling and armed a row the about-to-be-frozen books could not
// cover: two live rows totalling $60 against books frozen at $30.
//
// The fake `$transaction` above models `pg_advisory_xact_lock` so that gap is
// observable: with the sweep's lock in place the PATCH parks until the sweep
// COMMITS; with it removed the PATCH runs to completion inside the gap.
describe("sweep ↔ PATCH re-arm interleave (round 4, MAJOR-1)", () => {
  it("the sweep's terminal decision and its frozen-ceiling write are ONE locked transaction — a PATCH re-arm cannot land between them, and afterwards reads the frozen $30 books → 409", async () => {
    seedTerminalityWorld(PAST()); // PARTIAL, window already ended → sweep-eligible
    setCreator1Views(13_000); // current $130 vs persisted $100 → cumulative owed $30

    // The settlement's history: one $30 dispatch that FAILED definitively, and
    // its $30 re-mint that was actually SENT. So the accrual is fully covered,
    // the incremental delta is $0, and a non-FAILED payment exists → the sweep
    // will flip PARTIAL → SETTLED and freeze the books at $30.
    mockPrisma.__payments.push(
      {
        id: "mp-failed",
        settlementId: SETTLEMENT_ID,
        originPayCycleId: PAY_CYCLE_ID,
        brandId: BRAND_ID,
        creatorId: CREATOR_1,
        amount: dec("30.00"),
        currency: "USD",
        method: "PAYPAL",
        status: "FAILED",
        recipientFingerprint: null,
        escrowBacked: false,
      },
      {
        id: "mp-sent",
        settlementId: SETTLEMENT_ID,
        originPayCycleId: PAY_CYCLE_ID,
        brandId: BRAND_ID,
        creatorId: CREATOR_1,
        amount: dec("30.00"),
        currency: "USD",
        method: "PAYPAL",
        status: "SENT",
        recipientFingerprint: null,
        escrowBacked: false,
      },
    );

    let patchPromise: Promise<Response> | null = null;
    let patchResult: Response | null = null;
    let patchError: unknown = null;
    let patchFinishedInsideTheGap = false;

    // Fire the interleave at the EXACT instant the race lived in: the sweep has
    // decided (delta + paid rows already read) but the row has not changed yet.
    mockPrisma.__beforeSettlementUpdate = async () => {
      // A metrics sync lands first, so a LIVE ceiling would now read $100 —
      // enough headroom to wave the stale FAILED row through.
      setCreator1Views(20_000);
      // The owner clicks "retry" in the same instant. NOT awaited: the point is
      // whether it can COMPLETE while the sweep holds the boundary lock.
      patchPromise = patchReArm("mp-failed");
      void patchPromise.then(
        (res) => {
          patchResult = res;
        },
        (err) => {
          patchError = err;
        },
      );
      await drainMacrotasks();
      // Snapshot taken INSIDE the sweep's transaction, before its write.
      patchFinishedInsideTheGap = patchResult !== null || patchError !== null;
    };

    const sweep = await sweepMaturitySettlements();
    expect(sweep).toEqual({ scanned: 1, readyCount: 0, skippedCount: 0, settledCount: 1 });

    // ── THE serialisation assertion. The PATCH got ten macrotask turns against
    //    fakes that are otherwise microtask-only, so "did not finish" can only
    //    mean "was blocked". Remove the sweep's lock and this flips to true.
    expect(patchFinishedInsideTheGap).toBe(false);

    // The books the sweep committed: terminal, frozen at the CUMULATIVE $30 the
    // SENT row already covers — not the $100 the mid-gap metrics sync implies.
    const settlement = mockPrisma.__settlements[0];
    expect(settlement.status).toBe("SETTLED");
    expect(settlement.settledOwedByCreatorJson).toEqual({ [CREATOR_1]: 3_000 });

    // Now let the PATCH through. It ran its guard AFTER the sweep committed, so
    // it reads the frozen $30 and refuses to arm a second $30 on top of the SENT
    // one. (Pre-fix it read the live $100 and returned 200 → two live rows
    // totalling $60 against books frozen at $30.)
    const res = await patchPromise!;
    const body = await res.json();
    expect(patchError).toBeNull();
    expect(res.status).toBe(409);
    expect(body.error).toMatch(/over-commit/i);
    expect(body).toMatchObject({ owedCents: 3_000, liveTotalCents: 6_000 });

    // No money armed: the FAILED row is untouched and the SENT re-mint is still
    // the only live row for this creator.
    expect(
      mockPrisma.__payments.find((p: { id: string }) => p.id === "mp-failed").status,
    ).toBe("FAILED");
    const live = mockPrisma.__payments.filter((p: { status: string }) => p.status !== "FAILED");
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe("mp-sent");
  });
});
