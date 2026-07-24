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
    platformPost: { findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn(async () => ({ escrowEnabled: false })) },
    creatorPayoutInfo: { findUnique: vi.fn(async () => null) },
    payCycleMaturitySettlement: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; payCycleId?: string } }) => {
        if (where.id) return settlements.find((s) => s.id === where.id) ?? null;
        if (where.payCycleId) return settlements.find((s) => s.payCycleId === where.payCycleId) ?? null;
        return null;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = settlements.find((s) => s.id === where.id);
        if (!row) throw new Error("fake settlement.update: not found");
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
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown, _opts?: unknown) => fn(mp));
  mp.__settlements = settlements;
  mp.__payments = payments;
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// REAL engine + REAL route (+ real boundary lock) under the fake prisma above.
import { settleCycleMaturity } from "@/lib/pay-cycle-service";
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
  mockPrisma.scheduledPost.findMany.mockResolvedValue([
    { id: "sp-creator-1", userId: "creator-1", targets: [{ viewCount: 15_000, platformPostId: null, connectedAccountId: "ca-creator-1" }] },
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

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.__settlements.length = 0;
  mockPrisma.__payments.length = 0;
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
  mockPrisma.scheduledPost.findMany.mockResolvedValue([
    { id: "sp-a", userId: CREATOR_A, targets: [{ viewCount: aViews, platformPostId: null, connectedAccountId: "ca-a" }] },
    { id: "sp-b", userId: CREATOR_B, targets: [{ viewCount: bViews, platformPostId: null, connectedAccountId: "ca-b" }] },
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
