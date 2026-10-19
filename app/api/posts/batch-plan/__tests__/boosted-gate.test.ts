/**
 * ⛔ M3 — `POST /api/posts/batch-plan` HAD NO BOOSTED-CAMPAIGN GATE.
 *
 * `POST /api/posts` refuses a premium post on a normal campaign with
 * `400 PREMIUM_REQUIRES_BOOSTED_CAMPAIGN` (app/api/posts/route.ts ~441) — the
 * owner's rule, 2026-08-12: "if it's a normal campaign it shouldnt allow the
 * premium boosted posting only the api posting".
 *
 * The BATCH door had zero hits for `fulfilment` / `campaignBoosted` / `BOOSTED`,
 * and `evaluateBatchPremium` defaulted the entitlement to `true`. So: tick
 * premium on a NORMAL campaign, get shown a price, and all twenty rows are
 * stored `premiumRail: true` — then silently downgraded at resolution time,
 * where `lib/scheduling/destination.ts:422-434` logs ONE `console.warn` and
 * moves on. The creator believes they bought hand-posting from a real device
 * and receives ordinary API posts.
 *
 * FAILS CLOSED, deliberately: this refusal protects the creator from paying for
 * something the deployment cannot give them. Nothing is created, and un-marking
 * is one click.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

import { PREMIUM_RAIL_CREDIT_COST } from "@/lib/plan/premium-rail";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockRemaining = vi.hoisted(() => vi.fn());
const mockResolveGate = vi.hoisted(() => vi.fn());
const mockCreateRow = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => {
  const stub = {
    campaign: { findMany: vi.fn(), findFirst: vi.fn() },
    connectedAccount: { count: vi.fn(async () => 1) },
    video: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    scheduledPost: { create: vi.fn() },
    batchOperation: {
      create: vi.fn(async () => ({ id: "bop-1" })),
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({ id: "bop-1" })),
    },
  };
  return Object.assign(stub, {
    $transaction: async (fn: (tx: unknown) => unknown) => fn(stub),
  });
});

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  sharedRedis: () => ({
    get: async () => null,
    set: async () => "OK",
    eval: async () => 1,
  }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan")>();
  return {
    ...actual,
    remainingPostsToday: (...a: unknown[]) => mockRemaining(...a),
    canCreatePost: async () => ({ allowed: true }),
  };
});
vi.mock("@/lib/plan/premium-rail-gate", () => ({
  resolvePremiumRailGate: (...a: unknown[]) => mockResolveGate(...a),
}));
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: (...a: unknown[]) => mockCreateRow(...a),
}));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: vi.fn(),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: vi.fn(),
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: vi.fn(),
}));

import { POST } from "@/app/api/posts/batch-plan/route";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const BOOSTED = "camp-boosted";
const NORMAL = "camp-normal";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/batch-plan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ⏰ FIXTURE TIME IS RELATIVE, AND MUST STAY THAT WAY.
// A boosted row needs BOOSTED_MIN_LEAD_MS of lead time (3 hours,
// lib/scheduling/lead-time.ts). This helper used to hard-code
// `Date.UTC(2026, 8, 1, ...)`, which was comfortably future when it was
// written and became TODAY on 2026-09-01 — at which point the lead-time
// refusal fired FIRST and these tests started asserting
// `BOOSTED_MIN_LEAD_TIME` where they meant to assert
// `PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`. The gate never regressed; the fixture
// rotted. Anchoring to `Date.now()` makes that impossible to repeat.
const FIXTURE_BASE_MS = Date.now() + 7 * 24 * 3_600_000;

let rowSeq = 0;
function item(n: number, over: Record<string, unknown> = {}) {
  return {
    ref: `r${n}`,
    videoId: `vid-${n}`,
    description: "",
    scheduledAt: new Date(FIXTURE_BASE_MS + (n % 12) * 3_600_000).toISOString(),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  rowSeq = 0;
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockRemaining.mockResolvedValue({ limit: 60, usedToday: 0, remaining: 60 });
  mockPrisma.user.findUnique.mockResolvedValue({ id: "u1", plan: "MAX" });
  mockPrisma.video.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id })),
  );
  // ⛳ ONE `findMany` FOR THE WHOLE BATCH — the door reads
  // `plannableCampaignWhere` + `isCreatorScopedCampaign` now (the same
  // admission the creator's UGC Deal picker is built from) instead of one
  // `findFirst` per deal. Every id asked for here is this creator's own live
  // deal; `fulfilment` is what this file is actually about.
  mockPrisma.campaign.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({
        id,
        userId: "u1",
        brandId: null,
        fulfilment: id === BOOSTED ? "BOOSTED" : "NORMAL",
      })),
  );
  mockCreateRow.mockImplementation(
    async (_intent: unknown, create: () => Promise<unknown>) => {
      await create();
      return { id: `post-${(rowSeq += 1)}` };
    },
  );
  mockPrisma.scheduledPost.create.mockImplementation(async () => ({ id: "row" }));
  mockResolveGate.mockResolvedValue({
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
  });
});

describe("⛔ M3 — premium marks on a NORMAL campaign are refused, not downgraded", () => {
  it("400 PREMIUM_REQUIRES_BOOSTED_CAMPAIGN, and nothing is created", async () => {
    const res = await POST(
      req({
        campaignId: NORMAL,
        items: [item(1, { premiumRail: true }), item(2, { premiumRail: true })],
      }),
    );

    expect(
      res.status,
      "the batch door has no boosted gate at all, so twenty rows are stored " +
        "premiumRail:true and silently downgraded to the free API rail later",
    ).toBe(400);
    expect((await res.json()).code).toBe("PREMIUM_REQUIRES_BOOSTED_CAMPAIGN");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("refuses the WHOLE batch when even one row's own deal is a normal campaign", async () => {
    // Per-item `campaignId` overrides the batch's (resolveRowDeal). A single
    // un-boosted row is enough: half-selling the batch is what this route's
    // "refused whole, nothing created" rule exists to prevent.
    const res = await POST(
      req({
        campaignId: BOOSTED,
        items: [
          item(1, { premiumRail: true }),
          item(2, { premiumRail: true, campaignId: NORMAL }),
        ],
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("PREMIUM_REQUIRES_BOOSTED_CAMPAIGN");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("a premium row with NO campaign at all is refused — nothing backs a boost", async () => {
    const res = await POST(
      req({ items: [item(1, { premiumRail: true })] }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("PREMIUM_REQUIRES_BOOSTED_CAMPAIGN");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("GUARDS THE GUARD — a BOOSTED campaign still plans every premium row", async () => {
    const res = await POST(
      req({
        campaignId: BOOSTED,
        items: [item(1, { premiumRail: true }), item(2, { premiumRail: true })],
      }),
    );

    expect(res.status).toBe(200);
    expect(mockCreateRow).toHaveBeenCalledTimes(2);
  });

  // ⛔ INVERTED 2026-10-12: a real ADMIN keeps MAX features but is never
  // charged (lib/credits/debit.ts check 0a), so the gate gets
  // `creditMetered: false` and offers the rail with no balance pre-check.
  it("authorizes a real ADMIN role through the MAX gate, unmetered", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "u1",
      plan: "LITE",
      adminRole: "ADMIN",
    });

    const res = await POST(req({
      campaignId: BOOSTED,
      items: [item(1, { premiumRail: true })],
    }));

    expect(res.status).toBe(200);
    expect(mockResolveGate).toHaveBeenCalledWith("u1", "MAX", false);
    expect(mockCreateRow).toHaveBeenCalledOnce();
  });

  it("does not apply the expired-trial decide wall to a real ADMIN role", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "u1",
      plan: "FREE",
      adminRole: "ADMIN",
      trialEndsAt: new Date(Date.now() - 86_400_000),
      trialDecisionMade: false,
      stripeSubscriptionId: null,
    });

    const res = await POST(req({
      campaignId: BOOSTED,
      items: [item(1, { premiumRail: true })],
    }));

    expect(res.status).toBe(200);
    expect(mockResolveGate).toHaveBeenCalledWith("u1", "MAX", false);
  });

  it("GUARDS THE GUARD — an UNMARKED batch on a normal campaign is untouched", async () => {
    const res = await POST(req({ campaignId: NORMAL, items: [item(1), item(2)] }));

    expect(res.status).toBe(200);
    expect(mockCreateRow).toHaveBeenCalledTimes(2);
    // A plain batch must never reach the credit engine at all.
    expect(mockResolveGate).not.toHaveBeenCalled();
  });

  it("keeps explicit Normal and Boosted rows distinct on the same Boosted deal", async () => {
    const res = await POST(req({
      campaignId: BOOSTED,
      items: [
        item(1, { premiumRail: false }),
        item(2, { premiumRail: true }),
      ],
    }));

    expect(res.status).toBe(200);
    expect(
      mockPrisma.scheduledPost.create.mock.calls.map(
        ([arg]) => arg.data.premiumRail,
      ),
    ).toEqual([false, true]);
  });

  it("preserves the legacy campaign default when premiumRail is omitted", async () => {
    const res = await POST(req({ campaignId: BOOSTED, items: [item(1)] }));

    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.create.mock.calls[0]?.[0].data.premiumRail).toBe(true);
    expect(mockResolveGate).toHaveBeenCalledOnce();
  });

  it("applies the 3-hour lead only to the row whose resolved rail is Boosted", async () => {
    const soon = new Date(Date.now() + 10 * 60_000).toISOString();
    const res = await POST(req({
      campaignId: BOOSTED,
      items: [
        item(1, { premiumRail: false, scheduledAt: soon }),
        item(2, { premiumRail: true }),
      ],
    }));

    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.create.mock.calls[0]?.[0].data.premiumRail).toBe(false);
    expect(mockPrisma.scheduledPost.create.mock.calls[1]?.[0].data.premiumRail).toBe(true);
  });

  it("allows a Normal row on another owned normal deal beside a Boosted row", async () => {
    const res = await POST(req({
      campaignId: BOOSTED,
      items: [
        item(1, { premiumRail: true }),
        item(2, { campaignId: NORMAL, premiumRail: false }),
      ],
    }));

    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.create.mock.calls.map(([arg]) => ({
      campaignId: arg.data.campaignId,
      premiumRail: arg.data.premiumRail,
    }))).toEqual([
      { campaignId: BOOSTED, premiumRail: true },
      { campaignId: NORMAL, premiumRail: false },
    ]);
  });
});
