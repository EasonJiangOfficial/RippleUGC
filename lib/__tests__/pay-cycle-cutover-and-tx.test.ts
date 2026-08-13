/**
 * MONEY SEAM — pay native posts at close, FIX ROUND 2.
 *
 * Two close-path guards that the direct `calculatePayCycleEntries` unit tests
 * cannot exercise (they need the full `closePayCycle` transaction):
 *
 *   (iv) TX-SEPARATION — the close reads the eligible posts through the
 *        transaction client, NEVER the module `prisma`. Proven by making the
 *        GLOBAL prisma.platformPost.findMany THROW while the tx client succeeds:
 *        the close must still complete, so it cannot have fallen back to global.
 *
 *   (v)  CUTOVER GUARD (MED-6) — a video this close would pay whose ScheduledPost
 *        published a sibling target inside a prior CLOSED/PAID cycle that paid
 *        the creator ABORTS the close (fail-closed) with a structured collision
 *        list, so the owner reconciles by hand before the pre-native-seam
 *        double-pay can land.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mockGetStripeConnectEnabled = vi.hoisted(() => vi.fn(async () => false));
const mockGetWisePayoutsEnabled = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getWisePayoutsEnabled: mockGetWisePayoutsEnabled,
  // Per-creator rails (landed on main after this branch forked): resolveRailFacts
  // consults the launch gate, and the real launch-gate.ts reads this export.
  // Empty allowlist = every brand allowed.
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  // Maturity settlement (also post-fork) reads these off the site settings.
  getSiteSettings: vi.fn(async () => ({
    cyclePayoutMode: "CYCLE_ONLY",
    maturityWindowDays: 14,
  })),
  invalidateSettingsCache: vi.fn(),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

// The global module prisma. Its platformPost.findMany is a TRAP for the
// tx-separation test — the close must read through the tx client, never this.
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $executeRaw: vi.fn(async () => 0),
  user: { findUnique: vi.fn() },
  paymentIntegration: { findFirst: vi.fn() },
  payCycle: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  payCycleEntry: {
    findMany: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  postTarget: { findMany: vi.fn() },
  // Durable pay claims (owner ruling 2026-08-13): the shared resolver reads
  // this to exclude already-paid identities; the close writes it. Empty =
  // nothing claimed, the pre-claim behaviour these tests assert.
  payCycleVideoClaim: {
    findMany: vi.fn(async () => []),
    createMany: vi.fn(async () => ({ count: 0 })),
  },
  platformPost: { findMany: vi.fn() },
  creatorPayoutInfo: { findUnique: vi.fn() },
  // Escrow epic + pay stack 3 (both landed on main AFTER this branch forked):
  // closePayCycle now reads these four under the SAME boundary lock. Defaults
  // below keep these tests on the LEGACY non-escrow, CYCLE_ONLY path they were
  // written against — they assert the cutover guard and tx threading, nothing
  // about escrow or maturity.
  payCycleFunding: { findUnique: vi.fn() },
  escrowReservation: { findUnique: vi.fn() },
  campaign: { findUnique: vi.fn() },
  payment: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { closePayCycle, PayCycleCutoverError } from "@/lib/pay-cycle-service";

const dec = (v: string) => new Prisma.Decimal(v);

const CAMPAIGN = {
  paymentPerVideo: dec("25.00"),
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  cpmMinViews: null,
  tierEvaluationMode: "PER_VIDEO",
};

/** A PlatformPost row shaped exactly as the shared selector projects it. */
function ppRow(opts: {
  id: string;
  userId: string;
  viewCount: number;
  postedAt: Date;
  scheduledPostId?: string | null;
  unifiedVideoId?: string | null;
}) {
  return {
    id: opts.id,
    platform: "instagram",
    viewCount: opts.viewCount,
    mediaUrl: null,
    postedAt: opts.postedAt,
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    manualEarningsOverride: null,
    overrideSource: null,
    unifiedVideoLink: opts.unifiedVideoId
      ? { unifiedVideoId: opts.unifiedVideoId }
      : null,
    scheduledPostTarget: opts.scheduledPostId
      ? { scheduledPostId: opts.scheduledPostId }
      : null,
    connectedAccount: { userId: opts.userId, campaign: null },
  };
}

const OPEN_CYCLE = {
  id: "pc-open",
  campaignId: "camp-1",
  brandId: "brand-1",
  status: "OPEN",
  periodStart: new Date("2026-02-01T00:00:00.000Z"),
  periodEnd: new Date("2026-03-01T00:00:00.000Z"),
  campaign: CAMPAIGN,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetStripeConnectEnabled.mockResolvedValue(false); // → LEGACY_MANUAL route
  mockGetWisePayoutsEnabled.mockResolvedValue(false);
  mockPrisma.user.findUnique.mockResolvedValue({
    brandPayoutMethod: "STRIPE_CONNECT",
  });
});

// ── (v) CUTOVER GUARD ─────────────────────────────────────────────────────────

describe("(v) cutover guard — fail-closed on possible pre-deploy double-pay", () => {
  beforeEach(() => {
    // The tx client IS the module prisma here (default single-client pattern).
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
    );
    // Top-level fast-fail read + campaign read.
    mockPrisma.payCycle.findUnique.mockResolvedValue(OPEN_CYCLE);
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
      _sum: { totalPay: dec("0") },
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([]);
    mockPrisma.payment.findMany.mockResolvedValue([]);
    mockPrisma.payCycle.update.mockResolvedValue({
      id: "pc-open",
      totalAmount: dec("0"),
      entries: [],
    });
    // Post-fork close-time reads (escrow era + pay-stack-3 mode). Legacy,
    // non-escrow, no campaign override ⇒ falls back to the site default
    // CYCLE_ONLY, so no maturity settlement is minted by these tests.
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
    mockPrisma.escrowReservation.findUnique.mockResolvedValue(null);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      cyclePayoutMode: null,
      maturityWindowDays: null,
    });
  });

  it("ABORTS with a structured collision when a scheduled sibling was paid in a prior closed cycle", async () => {
    // The in-window post this close would pay descends from ScheduledPost sp-cut.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow({
        id: "pp-cut",
        userId: "creator-1",
        viewCount: 4000,
        postedAt: new Date("2026-02-10T00:00:00.000Z"),
        scheduledPostId: "sp-cut",
      }),
    ]);
    // A SIBLING target of sp-cut published Jan 15 — inside the prior CLOSED cycle.
    mockPrisma.postTarget.findMany.mockResolvedValue([
      { scheduledPostId: "sp-cut", publishedAt: new Date("2026-01-15T00:00:00.000Z") },
    ]);
    // That prior cycle is CLOSED and its window contains Jan 15.
    mockPrisma.payCycle.findMany.mockResolvedValue([
      {
        id: "old-cycle",
        periodStart: new Date("2026-01-01T00:00:00.000Z"),
        periodEnd: new Date("2026-02-01T00:00:00.000Z"),
      },
    ]);
    // creator-1 was PAID a positive amount in that old cycle.
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { payCycleId: "old-cycle", creatorId: "creator-1" },
    ]);

    await expect(closePayCycle("pc-open")).rejects.toBeInstanceOf(
      PayCycleCutoverError,
    );

    // The collision list is exact + machine-readable for owner reconciliation.
    let thrown: PayCycleCutoverError | null = null;
    try {
      await closePayCycle("pc-open");
    } catch (err) {
      thrown = err as PayCycleCutoverError;
    }
    expect(thrown).toBeInstanceOf(PayCycleCutoverError);
    expect(thrown!.code).toBe("CUTOVER_DOUBLE_PAY_RISK");
    expect(thrown!.collisions).toEqual([
      { platformPostId: "pp-cut", scheduledPostId: "sp-cut", oldCycleId: "old-cycle" },
    ]);
    // Fail-closed: the cycle was NEVER flipped CLOSED (no update to CLOSED ran).
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeUndefined();
  });

  it("does NOT abort when the prior cycle paid the creator NOTHING (no positive entry)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow({
        id: "pp-cut",
        userId: "creator-1",
        viewCount: 4000,
        postedAt: new Date("2026-02-10T00:00:00.000Z"),
        scheduledPostId: "sp-cut",
      }),
    ]);
    mockPrisma.postTarget.findMany.mockResolvedValue([
      { scheduledPostId: "sp-cut", publishedAt: new Date("2026-01-15T00:00:00.000Z") },
    ]);
    mockPrisma.payCycle.findMany.mockResolvedValue([
      {
        id: "old-cycle",
        periodStart: new Date("2026-01-01T00:00:00.000Z"),
        periodEnd: new Date("2026-02-01T00:00:00.000Z"),
      },
    ]);
    // NO positive entry for creator-1 in the old cycle → the old close paid it $0.
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([]);

    const closed = await closePayCycle("pc-open");
    expect(closed).toBeDefined();
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
  });

  it("does NOT query the cutover tables for a pure-native close (no scheduled parent)", async () => {
    // A standalone native post has NO ScheduledPost, so the old close never paid
    // it — the guard must short-circuit before touching postTarget / old cycles.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow({
        id: "pp-native",
        userId: "creator-1",
        viewCount: 4000,
        postedAt: new Date("2026-02-10T00:00:00.000Z"),
      }),
    ]);

    await closePayCycle("pc-open");
    expect(mockPrisma.postTarget.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payCycle.findMany).not.toHaveBeenCalled();
  });
});

// ── (iv) TX-SEPARATION ────────────────────────────────────────────────────────

describe("(iv) close reads through the tx client, never the module prisma", () => {
  it("completes even when the GLOBAL prisma.platformPost.findMany throws (tx succeeds)", async () => {
    // The trap: any read routed through the module prisma detonates.
    mockPrisma.platformPost.findMany.mockRejectedValue(
      new Error("GLOBAL prisma.platformPost.findMany must not be called at close"),
    );

    // A DISTINCT transaction client whose reads all succeed.
    const txClient = {
      $executeRaw: vi.fn(async () => 0),
      payCycle: {
        findUnique: vi.fn(async () => OPEN_CYCLE),
        update: vi.fn(async () => ({
          id: "pc-open",
          totalAmount: dec("0"),
          entries: [],
        })),
        findMany: vi.fn(async () => []),
      },
      payCycleEntry: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async () => ({})),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        aggregate: vi.fn(async () => ({ _sum: { totalPay: dec("0") } })),
      },
      postTarget: { findMany: vi.fn(async () => []) },
      // Durable pay claims (owner ruling 2026-08-13): the shared resolver reads
      // this to exclude already-paid identities; the close writes it. Empty =
      // nothing claimed, the pre-claim behaviour these tests assert.
      payCycleVideoClaim: {
        findMany: vi.fn(async () => []),
        createMany: vi.fn(async () => ({ count: 0 })),
      },
      platformPost: { findMany: vi.fn(async () => []) },
      payment: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => ({})),
        update: vi.fn(async () => ({})),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      // Post-fork close-time reads — must exist on the DISTINCT tx client too,
      // otherwise the close throws before it ever reaches the assertions about
      // WHICH client the eligible-posts read went through.
      user: { findUnique: vi.fn(async () => ({ escrowEnabled: false })) },
      payCycleFunding: { findUnique: vi.fn(async () => null) },
      escrowReservation: { findUnique: vi.fn(async () => null) },
      campaign: {
        findUnique: vi.fn(async () => ({
          cyclePayoutMode: null,
          maturityWindowDays: null,
        })),
      },
    };
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof txClient) => unknown) => fn(txClient),
    );
    // Top-level fast-fail read is the module prisma (payCycle, not platformPost).
    mockPrisma.payCycle.findUnique.mockResolvedValue(OPEN_CYCLE);

    const closed = await closePayCycle("pc-open");
    expect(closed).toBeDefined();
    // The eligible-posts read went through the tx client...
    expect(txClient.platformPost.findMany).toHaveBeenCalled();
    // ...and NEVER through the module prisma (the trap never fired).
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});
