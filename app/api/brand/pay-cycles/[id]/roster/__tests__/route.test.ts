/**
 * Tests for GET /api/brand/pay-cycles/[id]/roster — the payments-page
 * creator roster: every BrandMembership creator with their payout for ONE
 * pay cycle.
 *
 * Covers:
 *  - 401 unauthenticated; 404 unknown cycle; 404 foreign brand's cycle (no
 *    existence leak, no membership probe);
 *  - membership scoping (the roster is the brand's program, account chips
 *    scoped to every campaign row owned by the brand — cross-brand isolation);
 *  - OPEN cycle → mode "live": hand-computed canonical totals over the
 *    cycle's postedAt window via the SHARED breakdown builder (windowed
 *    aggregate bonus, REPLACE semantics), persisted entries ignored;
 *  - CLOSED cycle → mode "frozen": totals are the persisted PayCycleEntry
 *    amounts, NO live platform-post scan, members without entries show $0;
 *  - payoutStatus mapping from Payment rows (SENT→PAID etc.);
 *  - sort order: cycle payout desc, then name asc.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    payCycle: { findUnique: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    payCycleEntry: { findMany: vi.fn() },
    payment: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn(), groupBy: vi.fn() },
    // Stripe Connect models — only queried on the flag-ON path.
    payCycleFunding: { findUnique: vi.fn() },
    connectedPayoutAccount: { findMany: vi.fn() },
    payoutTransfer: { findMany: vi.fn() },
    // Per-creator rails: rail facts + Wise integration/email probes.
    user: { findUnique: vi.fn() },
    paymentIntegration: { findFirst: vi.fn() },
    creatorPayoutInfo: { findMany: vi.fn() },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
// This file exercises the flag-OFF roster path — the Connect toggle now lives in
// the DB (SiteSettings.stripeConnectEnabled), so force it OFF for the whole file.
// The flag-ON chip path is covered by connect-status.test.ts.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  // Per-creator rails: resolveRailFacts reads the Wise switch + launch gate.
  // OFF here keeps the Wise lane unready (payoutRail.warning coverage below);
  // the CreatorPayoutInfo probe itself is unconditional (payoutMethod display).
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));
// Identity passthrough — image signing is not under test.
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: async (v: string | null) => v ?? null,
}));
// Fake symmetric "encryption" — matches the `enc(<plaintext>)` convention used
// by the CreatorPayoutInfo fixtures below and elsewhere in the payout suites.
vi.mock("@/lib/encrypt", () => ({
  decrypt: (ciphertext: string) => {
    const m = /^enc\(([\s\S]*)\)$/.exec(ciphertext);
    if (!m) throw new Error("bad ciphertext");
    return m[1];
  },
}));

import { GET } from "@/app/api/brand/pay-cycles/[id]/roster/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const CYCLE_ID = "cycle-1";
const CAMPAIGN_ID = "camp-1";
const PERIOD_START = new Date("2026-05-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-06-01T00:00:00.000Z");

function req() {
  return new NextRequest(
    `http://localhost/api/brand/pay-cycles/${CYCLE_ID}/roster`,
  );
}
function params(id = CYCLE_ID) {
  return { params: Promise.resolve({ id }) };
}

/** The cycle row as the route's findUnique (with campaign rate) returns it. */
function cycleRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: CYCLE_ID,
    brandId: BRAND_ID,
    campaignId: CAMPAIGN_ID,
    status: "OPEN",
    frequency: "MONTHLY",
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    campaign: {
      id: CAMPAIGN_ID,
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 100000, bonus: 100 }],
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
    },
    ...over,
  };
}

function membership(creatorId: string, name: string | null) {
  return {
    creatorId,
    creator: { id: creatorId, name, image: null },
  };
}

/** A windowed PlatformPost row as the live recompute selects it. */
function post(userId: string, over: Partial<Record<string, unknown>> = {}) {
  return {
    id: `pp-${Math.random().toString(36).slice(2, 8)}`,
    platform: "TIKTOK",
    viewCount: 0,
    mediaUrl: null,
    postedAt: new Date("2026-05-10T00:00:00Z"),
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
    manualEarningsOverride: null,
    unifiedVideoLink: null,
    connectedAccount: { userId, campaign: cycleRow().campaign },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.payCycle.findUnique.mockResolvedValue(cycleRow());
  mocks.prisma.brandMembership.findMany.mockResolvedValue([
    membership("creator-a", "Alice"),
    membership("creator-b", "Bob"),
    membership("creator-c", "Cara"),
  ]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([
    { id: "acc-a-ig", userId: "creator-a", platform: "INSTAGRAM", username: "alice_ig" },
    { id: "acc-a-tt", userId: "creator-a", platform: "TIKTOK", username: "alice_tt" },
    { id: "acc-b-tt", userId: "creator-b", platform: "TIKTOK", username: "bob_tt" },
  ]);
  mocks.prisma.payCycleEntry.findMany.mockResolvedValue([]);
  mocks.prisma.payment.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([]);
  // Per-creator rails defaults: brand on Stripe default, no Wise integration.
  mocks.prisma.user.findUnique.mockResolvedValue({
    brandPayoutMethod: "STRIPE_CONNECT",
    brandAutoPayoutEnabled: true,
  });
  mocks.prisma.paymentIntegration.findFirst.mockResolvedValue(null);
  mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/pay-cycles/[id]/roster — authz", () => {
  it("returns 401 when not authenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(401);
  });

  it("returns 404 for an unknown cycle (no roster leak)", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 for ANOTHER brand's cycle — indistinguishable from absent", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(
      cycleRow({ brandId: "brand-2" }),
    );
    const res = await GET(req(), params());
    expect(res.status).toBe(404);
    // Nothing else is queried — no membership/entry probing signal.
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.payCycleEntry.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — scoping", () => {
  it("lists the CALLER's program members and scopes chips to the brand's campaign family", async () => {
    const res = await GET(req(), params());
    expect(res.status).toBe(200);

    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: BRAND_ID } }),
    );
    // Handle chips: live accounts of the members on ANY campaign owned by
    // this brand — another brand's campaign accounts can never appear.
    expect(mocks.prisma.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: { in: ["creator-a", "creator-b", "creator-c"] },
          campaign: { brandId: BRAND_ID },
          disconnectedAt: null,
        },
      }),
    );

    const body = await res.json();
    expect(body.creators).toHaveLength(3);
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts).toEqual([
      {
        id: "acc-a-ig",
        platform: "INSTAGRAM",
        username: "alice_ig",
        refreshIds: ["acc-a-ig"],
      },
      {
        id: "acc-a-tt",
        platform: "TIKTOK",
        username: "alice_tt",
        refreshIds: ["acc-a-tt"],
      },
    ]);
  });

  it("live mode scopes the post scan to members + campaign + the cycle window", async () => {
    await GET(req(), params());
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          // NO `disconnectedAt` here (2026-08-20 money fix): a
          // disconnected or superseded-and-retired account's ALREADY
          // PUBLISHED work stays in the earnings basis. See
          // PAY_BASIS_INCLUDES_RETIRED_ACCOUNTS in lib/pay-cycle-service.ts.
          connectedAccount: {
            userId: { in: ["creator-a", "creator-b", "creator-c"] },
            campaign: { brandId: BRAND_ID },
          },
          // gte start / lt end — the pay-cycle boundary contract.
          postedAt: { gte: PERIOD_START, lt: PERIOD_END },
        },
      }),
    );
  });

  it("finds per-creator campaign accounts/posts even when the cycle is on the brand-owned campaign", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { id: "acc-a-own", userId: "creator-a", platform: "INSTAGRAM", username: "alice_creator_campaign" },
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      post("creator-a", {
        id: "pp-per-creator-campaign",
        viewCount: 5000,
        connectedAccount: {
          userId: "creator-a",
          campaign: { ...cycleRow().campaign, id: "camp-creator-a" },
        },
      }),
    ]);

    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );

    expect(alice.accounts).toEqual([
      {
        id: "acc-a-own",
        platform: "INSTAGRAM",
        username: "alice_creator_campaign",
        refreshIds: ["acc-a-own"],
      },
    ]);
    expect(alice.videoCount).toBe(1);
    expect(alice.totalViews).toBe(5000);
    expect(alice.totalPay).toBe(25);
    // No `disconnectedAt` — see PAY_BASIS_INCLUDES_RETIRED_ACCOUNTS.
    expect(mocks.prisma.platformPost.findMany.mock.calls[0][0].where.connectedAccount).toEqual({
      userId: { in: ["creator-a", "creator-b", "creator-c"] },
      campaign: { brandId: BRAND_ID },
    });
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — OPEN cycle (live)", () => {
  it("hand-computed canonical totals over the window, sorted payout desc then name", async () => {
    // Alice: two 60k videos → windowed aggregate 120k clears the 100k tier;
    // REPLACE → max(base 50, bonus 100) = $100.
    // Bob: one 5k video → base $25, no bonus.
    // Cara: no posts in the window → $0 (still listed — program roster).
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      post("creator-a", { id: "pp-a1", viewCount: 60000 }),
      post("creator-a", { id: "pp-a2", viewCount: 60000 }),
      post("creator-b", { id: "pp-b1", viewCount: 5000 }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.mode).toBe("live");
    expect(body.cycle).toEqual(
      expect.objectContaining({
        id: CYCLE_ID,
        status: "OPEN",
        periodStart: PERIOD_START.toISOString(),
        periodEnd: PERIOD_END.toISOString(),
      }),
    );

    expect(
      body.creators.map((c: { id: string; totalPay: number }) => [
        c.id,
        c.totalPay,
      ]),
    ).toEqual([
      ["creator-a", 100],
      ["creator-b", 25],
      ["creator-c", 0],
    ]);

    const alice = body.creators[0];
    expect(alice.videoCount).toBe(2);
    expect(alice.totalViews).toBe(120000);
    expect(alice.basePay).toBe(50);
    expect(alice.bonusPay).toBe(100);
    expect(alice.cpmPay).toBe(0);

    const bob = body.creators[1];
    expect(bob.videoCount).toBe(1);
    expect(bob.totalViews).toBe(5000);
    expect(bob.basePay).toBe(25);
    expect(bob.bonusPay).toBe(0);
  });

  it("ignores persisted entries on an OPEN cycle — live numbers win", async () => {
    // A stale entry (from an earlier recalc) says Bob earned $999; the live
    // window recompute says $25. OPEN cycles show live canonical numbers.
    mocks.prisma.payCycleEntry.findMany.mockResolvedValue([
      {
        creatorId: "creator-b",
        videoCount: 9,
        totalViews: 999999,
        basePay: 999,
        bonusPay: 0,
        cpmPay: 0,
        totalPay: 999,
      },
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      post("creator-b", { id: "pp-b1", viewCount: 5000 }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const bob = body.creators.find(
      (c: { id: string }) => c.id === "creator-b",
    );
    expect(bob.totalPay).toBe(25);
    expect(bob.hasEntry).toBe(true);
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — CLOSED cycle (frozen)", () => {
  beforeEach(() => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(
      cycleRow({ status: "CLOSED" }),
    );
    mocks.prisma.payCycleEntry.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        videoCount: 2,
        totalViews: 90000,
        basePay: 50,
        bonusPay: 30,
        cpmPay: 0,
        totalPay: 80,
      },
    ]);
  });

  it("frozen entry totals win and NO live post scan runs", async () => {
    const res = await GET(req(), params());
    const body = await res.json();

    expect(body.mode).toBe("frozen");
    // The frozen lens never recomputes — the entry IS the payout.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();

    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.totalPay).toBe(80);
    expect(alice.basePay).toBe(50);
    expect(alice.bonusPay).toBe(30);
    expect(alice.videoCount).toBe(2);
    expect(alice.totalViews).toBe(90000);
    expect(alice.hasEntry).toBe(true);

    // Members with no entry at close time show $0 — still on the roster.
    const bob = body.creators.find(
      (c: { id: string }) => c.id === "creator-b",
    );
    expect(bob.totalPay).toBe(0);
    expect(bob.hasEntry).toBe(false);
  });

  it("maps Payment rows to payoutStatus (SENT→PAID, PENDING→PENDING, none→UNPAID)", async () => {
    mocks.prisma.payment.findMany.mockResolvedValue([
      { creatorId: "creator-a", status: "SENT" },
      { creatorId: "creator-b", status: "PENDING" },
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.map((c: { id: string; payoutStatus: string }) => [
        c.id,
        c.payoutStatus,
      ]),
    );
    expect(byId["creator-a"]).toBe("PAID");
    expect(byId["creator-b"]).toBe("PENDING");
    expect(byId["creator-c"]).toBe("UNPAID");
    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { payCycleId: CYCLE_ID, brandId: BRAND_ID },
      }),
    );
  });

  /**
   * Unfunded Wise transfers must never read as PAID here either. This roster and the
   * pay-cycles list share lib/payout-status.ts precisely so the two surfaces can never
   * disagree on what "paid" means — see the cross-surface agreement test below.
   */
  it("haltedBeforeFund (SENT + HALTED_BEFORE_FUND) is PROCESSING, not PAID", async () => {
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        status: "SENT",
        transaction: { providerStatus: "HALTED_BEFORE_FUND" },
      },
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find((c: { id: string }) => c.id === "creator-a");
    expect(alice.payoutStatus).toBe("PROCESSING");
    expect(alice.payoutStatus).not.toBe("PAID");
  });

  it("AMBIGUOUS funding (SENT + FUNDING_INDETERMINATE) is PROCESSING, not PAID", async () => {
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        status: "SENT",
        transaction: { providerStatus: "FUNDING_INDETERMINATE" },
      },
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find((c: { id: string }) => c.id === "creator-a");
    expect(alice.payoutStatus).toBe("PROCESSING");
    expect(alice.payoutStatus).not.toBe("PAID");
  });

  it("REGRESSION: a normal successful send (SENT + SENT) is still PAID", async () => {
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        status: "SENT",
        transaction: { providerStatus: "SENT" },
      },
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find((c: { id: string }) => c.id === "creator-a");
    expect(alice.payoutStatus).toBe("PAID");
  });

  it("selects the provider transaction so the funded/unfunded split is derivable", async () => {
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    await GET(req(), params());
    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          transaction: { select: { providerStatus: true } },
        }),
      }),
    );
  });

  it("breaks payout ties by name ascending", async () => {
    mocks.prisma.payCycleEntry.findMany.mockResolvedValue([]);
    const res = await GET(req(), params());
    const body = await res.json();
    // All three at $0 — alphabetical by name.
    expect(body.creators.map((c: { name: string }) => c.name)).toEqual([
      "Alice",
      "Bob",
      "Cara",
    ]);
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — Stripe Connect flag OFF", () => {
  // This suite's statically-imported GET evaluated STRIPE_CONNECT_ENABLED at
  // import time (the env is unset in tests → flag off). The Connect chip path
  // must therefore make NO extra queries and attach NO connectStatus field.
  it("queries none of the Connect models and omits connectStatus", async () => {
    const res = await GET(req(), params());
    const body = await res.json();

    expect(mocks.prisma.payCycleFunding.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedPayoutAccount.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.payoutTransfer.findMany).not.toHaveBeenCalled();
    for (const c of body.creators) {
      expect(c.connectStatus).toBeUndefined();
    }
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — view freshness (test 14a)", () => {
  const V1 = new Date("2026-05-20T10:00:00.000Z"); // fresher
  const V0 = new Date("2026-05-19T10:00:00.000Z"); // older
  const U0 = new Date("2026-05-18T10:00:00.000Z"); // an unrelated post write time

  it("rolls per-account groupBy up to the per-creator OLDEST (min) viewsSyncedAt, and scopes the groupBy to the brand lens", async () => {
    mocks.prisma.platformPost.groupBy.mockResolvedValue([
      { connectedAccountId: "acc-a-ig", _max: { viewsSyncedAt: V0 } },
      { connectedAccountId: "acc-a-tt", _max: { viewsSyncedAt: V1 } },
    ]);

    const res = await GET(req(), params());
    expect(res.status).toBe(200);

    // Scoped to the SAME no-IDOR lens as the account/post queries. `updatedAt`
    // is NOT selected — it is not a sync time and must never stand in for one.
    expect(mocks.prisma.platformPost.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["connectedAccountId"],
        where: {
          connectedAccount: {
            userId: { in: ["creator-a", "creator-b", "creator-c"] },
            campaign: { brandId: BRAND_ID },
            disconnectedAt: null,
          },
        },
        _max: { viewsSyncedAt: true },
      }),
    );

    const body = await res.json();
    const alice = body.creators.find((c: { id: string }) => c.id === "creator-a");
    // Alice's STALEST account anchors her watermark (V0 < V1) — a payout is
    // only as fresh as the worst account feeding it.
    expect(alice.viewsSyncedAt).toBe(V0.toISOString());
    // Cara has no accounts/posts at all → null (no in-lens posts).
    const cara = body.creators.find((c: { id: string }) => c.id === "creator-c");
    expect(cara.viewsSyncedAt).toBeNull();
  });

  /**
   * THE MASK, AND WHY THIS TEST EXISTS (P1, money path).
   *
   * This watermark renders as "views synced N ago" directly above the approve-
   * payout control. Two masks used to live in one line of the roll-up:
   *   1. `row._max.viewsSyncedAt ?? row._max.updatedAt` let an account that had
   *      NEVER been read borrow an unrelated post write time and present it as
   *      a sync time.
   *   2. a MAX across the creator's accounts let ONE freshly-synced account
   *      vouch for every other account of theirs that had never been read.
   * Either one turns "we never fetched these views" into a confident recent
   * timestamp, immediately before money moves. If this test goes red, the
   * roster is lying to a payout approver again.
   */
  it("MASK REGRESSION: a never-read account is null, never a borrowed updatedAt, and never covered by a freshly-synced sibling", async () => {
    mocks.prisma.platformPost.groupBy.mockResolvedValue([
      // Alice: one account synced an hour ago, one NEVER read.
      { connectedAccountId: "acc-a-ig", _max: { viewsSyncedAt: V1 } },
      { connectedAccountId: "acc-a-tt", _max: { viewsSyncedAt: null } },
      // Bob: his only account has never been read, but its posts were written.
      { connectedAccountId: "acc-b-tt", _max: { viewsSyncedAt: null } },
    ]);

    const res = await GET(req(), params());
    const body = await res.json();

    const alice = body.creators.find((c: { id: string }) => c.id === "creator-a");
    // Mask 2: the fresh sibling must NOT vouch for the never-read account.
    expect(alice.viewsSyncedAt).toBeNull();
    expect(alice.viewsSyncedAt).not.toBe(V1.toISOString());

    const bob = body.creators.find((c: { id: string }) => c.id === "creator-b");
    // Mask 1: no borrowed timestamp of any kind.
    expect(bob.viewsSyncedAt).toBeNull();
    expect(bob.viewsSyncedAt).not.toBe(U0.toISOString());
  });

  it("null-safe: a creator with in-lens posts but no viewsSyncedAt reads null", async () => {
    mocks.prisma.platformPost.groupBy.mockResolvedValue([
      { connectedAccountId: "acc-a-ig", _max: { viewsSyncedAt: null } },
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find((c: { id: string }) => c.id === "creator-a");
    expect(alice.viewsSyncedAt).toBeNull();
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — payoutMethod (owner directive 2026-07-23, creator-owned, read-only here)", () => {
  function creatorRow(overrides: {
    payoutRailOverride?: "STRIPE_CONNECT" | "WISE" | null;
  } = {}) {
    return {
      creatorId: "creator-a",
      creator: { id: "creator-a", name: "Alice", image: null },
      payoutRailOverride: overrides.payoutRailOverride ?? null,
      autoPayoutOverride: null,
    };
  }

  it("no rail override and no CreatorPayoutInfo → awaiting-setup (kind null, not ready)", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue([creatorRow()]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators[0];
    expect(alice.payoutMethod).toEqual({ kind: null, ready: false });
  });

  it("rail override STRIPE_CONNECT wins over any CreatorPayoutInfo, ready reflects the connected-account probe", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      creatorRow({ payoutRailOverride: "STRIPE_CONNECT" }),
    ]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        method: "PAYPAL",
        details: "enc(irrelevant-when-stripe-wins)",
      },
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators[0];
    expect(alice.payoutMethod.kind).toBe("STRIPE_CONNECT");
    // This test file forces the Connect lane OFF (site-settings mock), so a
    // STRIPE_CONNECT creator always reads not-ready here — pinned so a future
    // change to the gate doesn't silently flip this without a test noticing.
    expect(alice.payoutMethod.ready).toBe(false);
  });

  it("rail unset, CreatorPayoutInfo method PAYPAL with a decryptable email → PAYPAL, ready", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue([creatorRow()]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        method: "PAYPAL",
        details: `enc(${JSON.stringify({ paypalEmail: "alice@example.com" })})`,
      },
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.creators[0].payoutMethod).toEqual({
      kind: "PAYPAL",
      ready: true,
    });
  });

  it("rail unset, CreatorPayoutInfo method WISE with an email → WISE, ready (legacy identity, no automatic lane)", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue([creatorRow()]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        method: "WISE",
        details: `enc(${JSON.stringify({ wiseEmail: "alice@wise.com" })})`,
      },
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.creators[0].payoutMethod).toEqual({ kind: "WISE", ready: true });
  });

  it("rail override WISE but no email on file → WISE, NOT ready (details incomplete)", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      creatorRow({ payoutRailOverride: "WISE" }),
    ]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([]);

    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.creators[0].payoutMethod).toEqual({ kind: "WISE", ready: false });
  });

  it("a PAYPAL CreatorPayoutInfo row with an undecryptable/corrupt blob → PAYPAL, NOT ready (never throws)", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue([creatorRow()]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([
      { creatorId: "creator-a", method: "PAYPAL", details: "not-encrypted-garbage" },
    ]);

    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creators[0].payoutMethod).toEqual({ kind: "PAYPAL", ready: false });
  });

  it("CreatorPayoutInfo is fetched even when the Wise lane is unready (unconditional, unlike the pre-existing gate)", async () => {
    // beforeEach already forces the Wise lane unready (getWisePayoutsEnabled
    // false). This is the READ-ONLY display's whole point: a creator's own
    // PayPal/Wise choice must be visible to the brand regardless of whether
    // the brand's own Wise integration happens to be ready.
    mocks.prisma.brandMembership.findMany.mockResolvedValue([creatorRow()]);
    mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        method: "PAYPAL",
        details: `enc(${JSON.stringify({ paypalEmail: "a@x.com" })})`,
      },
    ]);
    await GET(req(), params());
    expect(mocks.prisma.creatorPayoutInfo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: BRAND_ID, creatorId: { in: ["creator-a"] } },
      }),
    );
  });
});

describe("GET /api/brand/pay-cycles/[id]/roster — duplicate live rows collapse to one chip", () => {
  function twin(overrides: Record<string, unknown> = {}) {
    return {
      id: "acc-1",
      userId: "creator-a",
      platform: "INSTAGRAM",
      username: "quadtradewayz",
      provider: "POST_FOR_ME",
      tokenExpiresAt: null,
      needsReauthAt: null,
      ...overrides,
    };
  }

  it("selects credential fields so collapse can keep the usable row", async () => {
    await GET(req(), params());
    expect(mocks.prisma.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          provider: true,
          tokenExpiresAt: true,
          needsReauthAt: true,
        }),
      }),
    );
  });

  it("does not return two chips for the same platform + handle", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      twin({ id: "outstand", provider: "OUTSTAND" }),
      twin({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts).toHaveLength(1);
  });

  it("keeps the usable Post for Me id, not the retired Outstand credential", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      twin({ id: "outstand", provider: "OUTSTAND" }),
      twin({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts[0].id).toBe("pfm");
    expect(alice.accounts[0]).toEqual({
      id: "pfm",
      platform: "INSTAGRAM",
      username: "quadtradewayz",
      // The chip stands for BOTH live rows — winner first. See the
      // "collapsed rows stay visible to freshness and refresh" block below.
      refreshIds: ["pfm", "outstand"],
    });
  });

  it("still keeps the usable credential when the retired row is listed second", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      twin({ id: "pfm", provider: "POST_FOR_ME" }),
      twin({ id: "outstand", provider: "OUTSTAND" }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts).toHaveLength(1);
    expect(alice.accounts[0].id).toBe("pfm");
  });

  it("between two live aggregator rows, keeps the one that is not expired", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      twin({
        id: "dead",
        provider: "POST_FOR_ME",
        needsReauthAt: new Date("2026-08-01T00:00:00Z"),
      }),
      twin({ id: "live", provider: "POST_FOR_ME", needsReauthAt: null }),
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts).toHaveLength(1);
    expect(alice.accounts[0].id).toBe("live");
  });
});

/**
 * ⚠️ REGRESSION GUARD (#1519 → ticket 384bf947).
 *
 * A collapsed card HIDES a row, it does not retire it. #1519 collapsed the
 * account list BEFORE building `creatorByAccountId`, so a hidden account's
 * freshness watermark no longer resolved to a creator and fell straight out
 * of the min()/null roll-up documented four lines above it. The screen then
 * printed "synced 10m ago" over a basis containing views nobody had ever
 * fetched — read immediately before approving a payout. The hidden account
 * was also unreachable from the Refresh views loop, which posts chip ids, so
 * the stale half could never be corrected from that screen.
 *
 * Measured on production 2026-08-25: 16 live collapse groups; 13 where the
 * survivor is more than an hour fresher than a hidden sibling, and 2 where a
 * hidden sibling had NEVER been read at all.
 */
describe("GET /api/brand/pay-cycles/[id]/roster — collapsed rows stay visible to freshness and refresh", () => {
  const FRESH = new Date("2026-08-25T12:00:00Z");
  const STALE = new Date("2026-08-01T00:00:00Z");

  function twin(overrides: Record<string, unknown> = {}) {
    return {
      id: "acc-1",
      userId: "creator-a",
      platform: "INSTAGRAM",
      username: "quadtradewayz",
      provider: "POST_FOR_ME",
      tokenExpiresAt: null,
      needsReauthAt: null,
      ...overrides,
    };
  }

  beforeEach(() => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      twin({ id: "pfm", provider: "POST_FOR_ME" }),
      twin({ id: "outstand", provider: "OUTSTAND" }),
    ]);
  });

  it("reports the WORST freshness in a collapsed group, not the survivor's", async () => {
    mocks.prisma.platformPost.groupBy.mockResolvedValue([
      { connectedAccountId: "pfm", _max: { viewsSyncedAt: FRESH } },
      { connectedAccountId: "outstand", _max: { viewsSyncedAt: STALE } },
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.viewsSyncedAt).toBe(STALE.toISOString());
    expect(alice.viewsSyncedAt).not.toBe(FRESH.toISOString());
  });

  it("a NEVER-read hidden row nulls the roll-up instead of vanishing from it", async () => {
    mocks.prisma.platformPost.groupBy.mockResolvedValue([
      { connectedAccountId: "pfm", _max: { viewsSyncedAt: FRESH } },
      { connectedAccountId: "outstand", _max: { viewsSyncedAt: null } },
    ]);

    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.viewsSyncedAt).toBeNull();
  });

  it("exposes every hidden row on the chip so Refresh views can reach it", async () => {
    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts).toHaveLength(1);
    expect(alice.accounts[0].refreshIds).toEqual(["pfm", "outstand"]);
  });

  it("an uncollapsed chip still carries exactly its own id", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      twin({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const alice = body.creators.find(
      (c: { id: string }) => c.id === "creator-a",
    );
    expect(alice.accounts[0].refreshIds).toEqual(["pfm"]);
  });
});

