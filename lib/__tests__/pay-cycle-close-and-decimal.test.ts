/**
 * Edge-case + adversarial money tests for lib/pay-cycle-service.ts focused on
 * the two areas the existing suites do NOT cover with the REAL function:
 *
 *   1. closePayCycle — the Payment materialisation path: status guard,
 *      `totalPay.lte(0)` skip, CreatorPayoutInfo method fallback, idempotent
 *      re-close (update-not-duplicate), Decimal amount reconciliation, and the
 *      P2002 concurrent-insert race recovery.
 *   2. calculatePayCycleEntries — Decimal precision / rounding on fractional
 *      rates, Decimal override accumulation, stale-entry deleteMany targeting,
 *      and a null aggregate sum collapsing to 0.
 *
 * Prisma is fully mocked (no DB). Money values are asserted as Prisma.Decimal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => {
  const mp: any = {
    // The routing resolver reads the brand's chosen rail; default STRIPE_CONNECT so
    // (with the Connect toggle OFF below) these exercise the LEGACY path as before.
    user: {
      findUnique: vi.fn(async () => ({ brandPayoutMethod: "STRIPE_CONNECT" })),
    },
    paymentIntegration: {
      findFirst: vi.fn(async () => null),
    },
    // Escrow epic (U3 round 2, C2): read UNCONDITIONALLY by the era-mutual-
    // exclusion check. Defaults (no legacy funding, no reservation) combined
    // with `escrowEnabled` never being set on the `user` mock above keep the
    // escrow branch fully inert — byte-identical to pre-round-2 behaviour.
    payCycleFunding: {
      findUnique: vi.fn(async () => null),
    },
    escrowReservation: {
      findUnique: vi.fn(async () => null),
    },
    payCycle: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    // Pay stack 3: closePayCycle reads the campaign's cyclePayoutMode/
    // maturityWindowDays override under the boundary lock. null/null here
    // inherits the site default (CYCLE_ONLY, mocked above) — every existing
    // test in this file stays byte-identical (no settlement row created).
    campaign: {
      findUnique: vi.fn(async () => ({ cyclePayoutMode: null, maturityWindowDays: null })),
    },
    payCycleEntry: {
      findMany: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      aggregate: vi.fn(),
    },
    scheduledPost: {
      findMany: vi.fn(),
    },
    // Durable pay claims (owner ruling 2026-08-13): the shared video-group
    // resolver reads this table to exclude already-paid identities, and the
    // close writes it. Empty = nothing claimed yet, the pre-claim behaviour
    // these tests were written against.
    payCycleVideoClaim: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    platformPost: {
      findMany: vi.fn(),
    },
    creatorPayoutInfo: {
      findUnique: vi.fn(),
    },
    payment: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      // Per-creator rails: the close tx stamps railAtClose on every close
      // (LEGACY included — everything unstamped becomes LEGACY_MANUAL).
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    // Per-creator rails: loadRailOverrides reads membership overrides in-tx.
    brandMembership: {
      findMany: vi.fn(async () => []),
    },
    // Best-effort advisory boundary lock: the REAL acquirePayCycleBoundaryLock
    // (not mocked) calls tx.$executeRaw — a no-op spy lets it "take" and be
    // asserted (lock-key / lock-first test).
    $executeRaw: vi.fn(async (_q?: unknown) => 0),
  };
  // closePayCycle now mints + closes in ONE interactive tx; passthrough so
  // tx === mp and every tx.* call routes to these same spies.
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(mp));
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// These tests exercise the LEGACY (non-Connect) close path — keep the Connect
// toggle OFF so closePayCycle doesn't pre-stamp or run Connect prep.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => true),
  // Per-creator rails: resolveRailFacts consults the launch gate (empty
  // allowlist = every brand allowed). The Wise lane still resolves not-ready
  // here (no CONNECTED integration), keeping these on the LEGACY path.
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

import {
  closePayCycle,
  calculatePayCycleEntries,
  computePreviewPayCycleEntries,
} from "@/lib/pay-cycle-service";
import { payCycleBoundaryLockKey } from "@/lib/pay-cycle-boundary-lock";
import { wiseEligibleSetDigest } from "@/lib/payout/wise-eligibility";
import { Prisma } from "@prisma/client";

function dec(value: number | string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected Decimal or number, got ${typeof value}`);
}

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: null,
    ...overrides,
  };
}

function makePayCycle(campaign: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    id: "pc-1",
    campaignId: "camp-1",
    brandId: "brand-1",
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign,
    ...overrides,
  };
}

// The close now reads `prisma.platformPost.findMany` ONLY (the shared eligible-
// posts selector), never `scheduledPost`. Seeds are PlatformPost rows exactly
// as `selectEligiblePayCyclePosts` selects them (modeled on the canonical
// `ppRow` in pay-cycle-native-close-parity.test.ts). A null snapshot falls the
// row back to the cycle campaign's current rate.
const IN_WINDOW = new Date("2026-01-03T00:00:00.000Z");

let _ppSeq = 0;
function nextPpId(): string {
  _ppSeq += 1;
  return `pp-${_ppSeq}`;
}

function makePlatformPost(
  userId: string,
  viewCount: number,
  opts: {
    id?: string;
    platform?: string;
    postedAt?: Date;
    excludeFromEarnings?: boolean;
    markedIrrelevantAt?: Date | null;
    manualEarningsOverride?: number | string | Prisma.Decimal | null;
    overrideSource?: string | null;
    unifiedVideoId?: string | null;
    paymentPerVideoSnapshot?: number | Prisma.Decimal | null;
    basePayMinViewsSnapshot?: number;
    viewBonusesSnapshot?: unknown;
    viewBonusModeSnapshot?: string;
    cpmRateSnapshot?: number | Prisma.Decimal | null;
    cpmViewUnitSnapshot?: number;
    cpmCapViewsSnapshot?: number | null;
    cpmTiersSnapshot?: unknown;
    cpmModeSnapshot?: string;
    cpmMinViewsSnapshot?: number | null;
    tierEvaluationModeSnapshot?: string;
    campaign?: Record<string, unknown> | null;
  } = {},
) {
  return {
    id: opts.id ?? nextPpId(),
    platform: opts.platform ?? "instagram",
    viewCount,
    mediaUrl: null,
    postedAt: opts.postedAt ?? IN_WINDOW,
    excludeFromEarnings: opts.excludeFromEarnings ?? false,
    markedIrrelevantAt: opts.markedIrrelevantAt ?? null,
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: opts.basePayMinViewsSnapshot ?? 0,
    viewBonusesSnapshot: opts.viewBonusesSnapshot ?? null,
    viewBonusModeSnapshot: opts.viewBonusModeSnapshot ?? "REPLACE",
    cpmRateSnapshot: opts.cpmRateSnapshot ?? null,
    cpmViewUnitSnapshot: opts.cpmViewUnitSnapshot ?? 1000,
    cpmCapViewsSnapshot: opts.cpmCapViewsSnapshot ?? null,
    cpmTiersSnapshot: opts.cpmTiersSnapshot ?? null,
    cpmModeSnapshot: opts.cpmModeSnapshot ?? "ADD",
    cpmMinViewsSnapshot: opts.cpmMinViewsSnapshot ?? null,
    tierEvaluationModeSnapshot: opts.tierEvaluationModeSnapshot ?? "PER_VIDEO",
    manualEarningsOverride:
      opts.manualEarningsOverride != null
        ? new Prisma.Decimal(opts.manualEarningsOverride)
        : null,
    overrideSource: opts.overrideSource ?? null,
    unifiedVideoLink: opts.unifiedVideoId
      ? { unifiedVideoId: opts.unifiedVideoId }
      : null,
    connectedAccount: { userId, campaign: opts.campaign ?? null },
  };
}

// ── calculatePayCycleEntries — Decimal / rounding edge cases ─────────────────

describe("calculatePayCycleEntries — Decimal precision & accumulation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const upserted = new Map<string, Prisma.Decimal>();
    mockPrisma.payCycleEntry.upsert.mockImplementation(
      async (args: { create?: { creatorId?: string; totalPay?: unknown } }) => {
        const c = args.create;
        if (c?.creatorId !== undefined) {
          upserted.set(c.creatorId, new Prisma.Decimal(money(c.totalPay ?? 0)));
        }
        return {};
      },
    );
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockImplementation(async () => {
      let sum = new Prisma.Decimal(0);
      for (const v of upserted.values()) sum = sum.plus(v);
      return { _sum: { totalPay: sum } };
    });
    mockPrisma.payCycle.update.mockResolvedValue({});
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("fractional per-video rate ($33.33 x 3) accumulates EXACTLY in Decimal (no float drift)", async () => {
    // 33.33 * 3 = 99.99 — plain-float `0.3333*3` style math drifts; Decimal is exact.
    const campaign = makeCampaign({ paymentPerVideo: dec("33.33") });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 10),
      makePlatformPost("creator-1", 10),
      makePlatformPost("creator-1", 10),
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(call.create.basePay).toBeInstanceOf(Prisma.Decimal);
    expect((call.create.basePay as Prisma.Decimal).toFixed(2)).toBe("99.99");
    expect((call.create.totalPay as Prisma.Decimal).toFixed(2)).toBe("99.99");
  });

  it("0.1 + 0.2 style rate sums to clean cents (Decimal, not 0.30000000000000004)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: dec("0.1") });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 1),
      makePlatformPost("creator-1", 1),
      makePlatformPost("creator-1", 1),
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect((call.create.totalPay as Prisma.Decimal).toString()).toBe("0.3");
  });

  // ── L-5 (Lens-2 LOW#2): preview/close digest precision agreement ──────────────
  // A SYNTHETIC sub-cent pay component (a 3dp manual override — not reproducible with
  // today's 2dp columns, but computeAggregatePay does NOT round the override lane) is
  // rounded to whole cents at the shared compute-core boundary, so the funding-preview
  // digest (from in-memory entries) and the close digest (from DB-persisted Decimal(12,2)
  // entries) agree BY CONSTRUCTION.
  function wireSubCentOverride() {
    const campaign = makeCampaign({ paymentPerVideo: 25 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 100, {
        postedAt: new Date("2026-01-02"),
        paymentPerVideoSnapshot: 25,
        // 12.345 — an override with a sub-cent third digit; the override IS the pay,
        // so the raw aggregate totalPay is exactly 12.345 (un-rounded upstream).
        manualEarningsOverride: dec("12.345"),
      }),
    ]);
  }

  it("L-5: the PERSIST path rounds a sub-cent totalPay to whole cents (12.345 → 12.35) before writing the Decimal(12,2) row", async () => {
    wireSubCentOverride();

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // The value written is already 2dp — the DB never has to re-round it.
    expect((call.create.totalPay as Prisma.Decimal).toFixed(3)).toBe("12.350");
  });

  it("L-5: the in-memory PREVIEW entries carry the SAME 2dp value the DB persists — so preview & close digests AGREE by construction", async () => {
    wireSubCentOverride();

    const previewEntries = await computePreviewPayCycleEntries("pc-1");
    expect(previewEntries).toHaveLength(1);
    const previewTotal = previewEntries[0].totalPay;
    // (a) The pure in-memory preview value is rounded to whole cents (NOT 12.345) — the
    // exact fix. Without the compute-core rounding this reads "12.345" and step (c) fails.
    expect(previewTotal.toFixed(3)).toBe("12.350");

    // (b) Simulate the close path: entries are persisted to a Decimal(12,2) column and
    // re-read. Because the preview value is ALREADY 2dp, the DB round-trip is identity.
    const closeTotal = new Prisma.Decimal(previewTotal.toFixed(2));

    // (c) Cents computed EXACTLY as previewWiseEligibilitySplit does on each path
    // (Math.round(toNum(totalPay) * 100)) must be identical → the two digests agree.
    const previewCents = Math.round(previewTotal.toNumber() * 100);
    const closeCents = Math.round(closeTotal.toNumber() * 100);
    expect(previewCents).toBe(1235);
    expect(previewCents).toBe(closeCents);
    expect(
      wiseEligibleSetDigest([{ creatorId: "creator-1", amountCents: previewCents }]),
    ).toBe(
      wiseEligibleSetDigest([{ creatorId: "creator-1", amountCents: closeCents }]),
    );
  });

  it("L-5: an all-2dp cycle is IDENTITY — the rounding never changes a currently-correct amount", async () => {
    const campaign = makeCampaign({ paymentPerVideo: dec("33.33") });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 10),
      makePlatformPost("creator-1", 10),
      makePlatformPost("creator-1", 10),
    ]);

    const previewEntries = await computePreviewPayCycleEntries("pc-1");
    // 33.33 × 3 = 99.99 exactly — a 2dp value passes through unchanged.
    expect(previewEntries[0].totalPay.toFixed(2)).toBe("99.99");
  });

  it("manual override is summed in Decimal and added to base pay exactly", async () => {
    // One override video ($12.34) + one base-pay video ($25) → 37.34, exact.
    const campaign = makeCampaign({ paymentPerVideo: 25 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 100, {
        postedAt: new Date("2026-01-02"),
        paymentPerVideoSnapshot: 25,
        manualEarningsOverride: dec("12.34"),
      }),
      makePlatformPost("creator-1", 100, {
        postedAt: new Date("2026-01-03"),
        paymentPerVideoSnapshot: 25,
        manualEarningsOverride: null,
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // basePay = base $25 + override $12.34 = 37.34 ; totalPay same (REPLACE base==total here)
    expect((call.create.basePay as Prisma.Decimal).toFixed(2)).toBe("37.34");
    expect((call.create.totalPay as Prisma.Decimal).toFixed(2)).toBe("37.34");
  });

  it("a $0 manual override IS honored (override !== null) — base pay is bypassed → $0 video", async () => {
    // override of exactly 0 is distinct from null: the video earns $0, NOT base pay.
    const campaign = makeCampaign({ paymentPerVideo: 50 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 999, {
        postedAt: new Date("2026-01-02"),
        paymentPerVideoSnapshot: 50,
        manualEarningsOverride: dec("0"),
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Video counted, but pay is the $0 override — NOT the $50 base.
    expect(call.create.videoCount).toBe(1);
    expect(money(call.create.totalPay)).toBe(0);
    expect(money(call.create.basePay)).toBe(0);
  });

  it("deleteMany targets stale creators via notIn(activeCreatorIds); active set passed through", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 10 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-A", 5),
      makePlatformPost("creator-B", 5),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.deleteMany).toHaveBeenCalledTimes(1);
    const delArg = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect(delArg.where.payCycleId).toBe("pc-1");
    const notIn = (delArg.where.creatorId as { notIn: string[] }).notIn;
    expect(notIn).toEqual(expect.arrayContaining(["creator-A", "creator-B"]));
    expect(notIn).toHaveLength(2);
  });

  it("with ZERO active creators, deleteMany uses the __none__ sentinel (deletes ALL cycle entries)", async () => {
    // No posts → no creator groups → the stale-row delete must scope to a
    // sentinel so `notIn: []` doesn't become a no-op that leaves orphan rows.
    const campaign = makeCampaign();
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    await calculatePayCycleEntries("pc-1");

    const delArg = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect((delArg.where.creatorId as { notIn: string[] }).notIn).toEqual(["__none__"]);
  });

  it("null aggregate _sum.totalPay collapses to 0 on the brand-facing payCycle.totalAmount", async () => {
    const campaign = makeCampaign();
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    // Simulate Postgres SUM over an empty set returning NULL.
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({ _sum: { totalPay: null } });

    await calculatePayCycleEntries("pc-1");

    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(updateArg.data.totalAmount).toBe(0);
  });

  it("totalAmount is recomputed from the PERSISTED aggregate, not the in-memory loop", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 10 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([makePlatformPost("creator-1", 5)]);
    // Force the aggregate to a sentinel value the in-memory loop could never
    // produce, proving totalAmount sources the persisted aggregate.
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
      _sum: { totalPay: dec("777.77") },
    });

    await calculatePayCycleEntries("pc-1");

    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(777.77);
  });
});

// ── closePayCycle — Payment materialisation & idempotency ────────────────────

describe("closePayCycle — Payment materialisation, idempotency & races", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // calculatePayCycleEntries runs inside closePayCycle — stub its dependencies
    // so it completes as a no-op (no scheduled posts).
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({ _sum: { totalPay: dec(0) } });
    mockPrisma.payCycle.update.mockResolvedValue({ id: "pc-1", entries: [] });
    mockPrisma.payment.findFirst.mockResolvedValue(null);
    // Read-based reconcile loads existing payments once via findMany; default to
    // none so a plain close takes the create path.
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payment.create.mockResolvedValue({});
    mockPrisma.payment.update.mockResolvedValue({});
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  });

  function setupClose(entries: Array<{ creatorId: string; totalPay: Prisma.Decimal }>) {
    // findUnique is called once at top of closePayCycle AND once inside
    // calculatePayCycleEntries — return the cycle both times.
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign(), { status: "OPEN" }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue(entries);
  }

  it("throws when the pay cycle does not exist", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);
    await expect(closePayCycle("missing")).rejects.toThrow("Pay cycle not found");
  });

  it("throws when the cycle is not OPEN (already CLOSED) — no double payout", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign(), { status: "CLOSED" }),
    );
    await expect(closePayCycle("pc-1")).rejects.toThrow("Pay cycle is not open");
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("skips $0 entries — no Payment row created (totalPay.lte(0))", async () => {
    setupClose([{ creatorId: "creator-zero", totalPay: dec("0") }]);
    await closePayCycle("pc-1");
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("skips NEGATIVE entries — a negative totalPay never produces a Payment", async () => {
    // Defensive: a negative computed total must never become an outbound payout.
    setupClose([{ creatorId: "creator-neg", totalPay: dec("-5.00") }]);
    await closePayCycle("pc-1");
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("creates a PENDING Payment for a positive entry with the creator's saved method", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({ method: "WISE" });

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const data = mockPrisma.payment.create.mock.calls[0][0].data;
    expect(data.method).toBe("WISE");
    expect(data.status).toBe("PENDING");
    expect(data.currency).toBe("USD");
    expect(money(data.amount)).toBe(42.5);
    expect(data.brandId).toBe("brand-1");
    expect(data.creatorId).toBe("creator-1");
    expect(data.payCycleId).toBe("pc-1");
  });

  it("falls back to PAYPAL when the creator has no saved payout method", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);

    await closePayCycle("pc-1");

    const data = mockPrisma.payment.create.mock.calls[0][0].data;
    expect(data.method).toBe("PAYPAL");
  });

  // ── read-based reconcile (replaces the create-catch-P2002 loop) ────────────
  // The reconcile branch now loads the ONE existing Payment per (payCycleId,
  // creatorId) via payment.findMany (the partial unique index guarantees at most
  // one), then decides per creator — no constraint-violation control flow. Every
  // BEHAVIORAL assertion of the old existing-check + P2002-recovery path is kept.

  it("idempotent re-close: an existing PENDING Payment with the SAME amount is left untouched", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "existing-pay", creatorId: "creator-1", amount: dec("42.50"), status: "PENDING" },
    ]);

    await closePayCycle("pc-1");

    // No duplicate create, no needless update (amount is equal).
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("re-close reconciles a DRIFTED amount via update (override edited since last close)", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("50.00") }]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "existing-pay", creatorId: "creator-1", amount: dec("42.50"), status: "PENDING" }, // stale
    ]);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const upd = mockPrisma.payment.update.mock.calls[0][0];
    expect(upd.where.id).toBe("existing-pay");
    expect(money(upd.data.amount)).toBe(50);
    // Update touches ONLY the amount field (mirrors the old catch-path exactly).
    expect(Object.keys(upd.data)).toEqual(["amount"]);
  });

  it("Decimal equality uses value, not reference: 42.50 vs new Decimal(42.5) is NOT an update", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.5") }]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "existing-pay", creatorId: "creator-1", amount: dec("42.50"), status: "PENDING" }, // value-equal
    ]);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("a drifted APPROVED payment is also reconciled in place (still-editable status), never duplicated", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("99.00") }]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "appr-pay", creatorId: "creator-1", amount: dec("80.00"), status: "APPROVED" },
    ]);

    await closePayCycle("pc-1");

    // Reconciles the winner's amount, not a 2nd row — the money no-op the old
    // P2002-recovery guaranteed.
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const upd = mockPrisma.payment.update.mock.calls[0][0];
    expect(upd.where.id).toBe("appr-pay");
    expect(money(upd.data.amount)).toBe(99);
  });

  it("an existing CONFIRMED payout is NEVER downgraded (no retro-edit of settled money)", async () => {
    // The critical invariant the old P2002-CONFIRMED branch protected: a settled
    // payout must never be retro-edited by a re-close computing a lower total.
    setupClose([{ creatorId: "creator-1", totalPay: dec("120.00") }]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "settled-pay", creatorId: "creator-1", amount: dec("99.00"), status: "CONFIRMED" },
    ]);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
    // And it does NOT create a duplicate row either (the creator already has one).
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("a Payment create error propagates and rolls the whole close back (not swallowed)", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);
    mockPrisma.payment.findMany.mockResolvedValue([]); // no existing → create path
    const other = new Prisma.PrismaClientKnownRequestError("boom", {
      code: "P2010",
      clientVersion: "x",
    });
    mockPrisma.payment.create.mockRejectedValue(other);

    // The error escapes the tx (rolling it back on real Postgres); closePayCycle
    // rejects rather than silently swallowing it.
    await expect(closePayCycle("pc-1")).rejects.toBe(other);
  });

  it("legacy partial state: a mix of pre-existing payments is reconciled in place — updated not duplicated — and the close still succeeds", async () => {
    // A cycle left half-closed (a pre-transactional-era crash, or any re-close):
    //   creator-drift   → a PENDING row whose amount drifted → updated in place
    //   creator-settled → a CONFIRMED row → left untouched (no downgrade)
    //   creator-new     → no row yet → a fresh PENDING is created
    setupClose([
      { creatorId: "creator-drift", totalPay: dec("50.00") },
      { creatorId: "creator-settled", totalPay: dec("70.00") },
      { creatorId: "creator-new", totalPay: dec("30.00") },
    ]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "pay-drift", creatorId: "creator-drift", amount: dec("42.50"), status: "PENDING" },
      { id: "pay-settled", creatorId: "creator-settled", amount: dec("60.00"), status: "CONFIRMED" },
    ]);

    const closed = await closePayCycle("pc-1");

    // Exactly ONE update (the drifted PENDING → 50).
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const upd = mockPrisma.payment.update.mock.calls[0][0];
    expect(upd.where.id).toBe("pay-drift");
    expect(money(upd.data.amount)).toBe(50);
    // The settled row is never targeted by an update (no downgrade).
    const updatedIds = mockPrisma.payment.update.mock.calls.map(
      (c: Array<{ where: { id: string } }>) => c[0].where.id,
    );
    expect(updatedIds).not.toContain("pay-settled");
    // Exactly ONE create — only the brand-new creator, never a duplicate for the
    // two who already had rows.
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const created = mockPrisma.payment.create.mock.calls[0][0].data;
    expect(created.creatorId).toBe("creator-new");
    expect(money(created.amount)).toBe(30);
    expect(created.status).toBe("PENDING");
    // And the close completes (returns the CLOSED cycle).
    expect(closed).toBeDefined();
  });

  it("takes the campaign boundary lock FIRST — keyed on the cycle's campaign, before any mint read", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);
    mockPrisma.payment.findMany.mockResolvedValue([]);

    await closePayCycle("pc-1");

    // The REAL acquirePayCycleBoundaryLock ran against the tx's $executeRaw,
    // keyed on this cycle's campaign (makePayCycle → campaignId "camp-1").
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = mockPrisma.$executeRaw.mock.calls[0]?.[0] as unknown as {
      values: unknown[];
    };
    expect(sql.values).toContain(payCycleBoundaryLockKey("camp-1"));

    // Lock is taken BEFORE the entries read AND the existing-payments read, so no
    // peer can move the window between the reads and the mint.
    const lockOrder = mockPrisma.$executeRaw.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(
      mockPrisma.payCycleEntry.findMany.mock.invocationCallOrder[0],
    );
    expect(lockOrder).toBeLessThan(
      mockPrisma.payment.findMany.mock.invocationCallOrder[0],
    );
  });

  it("marks the cycle CLOSED with a closedAt timestamp after materialising payments", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);

    await closePayCycle("pc-1");

    const updateCall = mockPrisma.payCycle.update.mock.calls.find(
      (c: Array<{ data?: { status?: string } }>) => c[0]?.data?.status === "CLOSED",
    );
    expect(updateCall).toBeDefined();
    expect(updateCall![0].data.closedAt).toBeInstanceOf(Date);
  });

  it("multiple entries each get their own Payment; $0 ones are skipped within the same close", async () => {
    setupClose([
      { creatorId: "creator-pos-1", totalPay: dec("15.00") },
      { creatorId: "creator-zero", totalPay: dec("0") },
      { creatorId: "creator-pos-2", totalPay: dec("7.25") },
    ]);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(2);
    const createdCreators = mockPrisma.payment.create.mock.calls.map(
      (c: Array<{ data: { creatorId: string } }>) => c[0].data.creatorId,
    );
    expect(createdCreators).toEqual(
      expect.arrayContaining(["creator-pos-1", "creator-pos-2"]),
    );
    expect(createdCreators).not.toContain("creator-zero");
  });
});
