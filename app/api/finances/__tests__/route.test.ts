/**
 * Tests for GET /api/finances
 *
 * Focused on the new snapshot and manual-override paths:
 *  - Earning with manualEarningsOverride set → isManualOverride: true,
 *    tier: "Manual", totalEarned === override
 *  - Earning without override → uses snapshot fields (not campaign current values)
 *  - 401 for unauthenticated requests
 *  - Empty state when user has no campaigns
 *  - Date filter validation
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mocks ─────────────────────────────────────────────────────────────────

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    campaign: {
      findMany: vi.fn(),
    },
    platformPost: {
      findMany: vi.fn(),
    },
    postTarget: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/finances/route";

// ── Helpers ────────────────────────────────────────────────────────────────

const SESSION_USER_ID = "user-finances";

function authedSession() {
  mocks.getServerSession.mockResolvedValue({ user: { id: SESSION_USER_ID } });
}

function unauthSession() {
  mocks.getServerSession.mockResolvedValue(null);
}

function getRequest(params: Record<string, string> = {}): NextRequest {
  const url = new URL("http://localhost/api/finances");
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return new NextRequest(url.toString());
}

/**
 * Minimal campaign fixture that maps one connectedAccount.
 */
function makeCampaign(opts: {
  id?: string;
  name?: string;
  paymentPerVideo?: number | null;
  basePayMinViews?: number;
  viewBonuses?: { views: number; bonus: number }[] | null;
  viewBonusMode?: string;
  accountIds?: string[];
} = {}) {
  const accountIds = opts.accountIds ?? ["acct-1"];
  return {
    id: opts.id ?? "camp-1",
    name: opts.name ?? "Test Campaign",
    paymentPerVideo: opts.paymentPerVideo ?? 10,
    basePayMinViews: opts.basePayMinViews ?? 0,
    viewBonuses: opts.viewBonuses ?? null,
    viewBonusMode: opts.viewBonusMode ?? "REPLACE",
    connectedAccounts: accountIds.map((id) => ({ id })),
  };
}

/**
 * Minimal PlatformPost fixture (standalone — no unifiedVideoLink).
 */
function makePlatformPost(opts: {
  id?: string;
  connectedAccountId?: string;
  viewCount?: number;
  mediaType?: string;
  platformPostId?: string;
  paymentPerVideoSnapshot?: number | null;
  basePayMinViewsSnapshot?: number;
  viewBonusesSnapshot?: unknown;
  viewBonusModeSnapshot?: string;
  manualEarningsOverride?: number | null;
  excludeFromEarnings?: boolean;
  markedIrrelevantAt?: Date | null;
}) {
  return {
    id: opts.id ?? "pp-1",
    platform: "INSTAGRAM",
    platformPostId: opts.platformPostId ?? "ig-001",
    caption: "test caption",
    mediaUrl: null,
    viewCount: opts.viewCount ?? 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date("2026-01-15T10:00:00Z"),
    excludeFromEarnings: opts.excludeFromEarnings ?? false,
    markedIrrelevantAt: opts.markedIrrelevantAt ?? null,
    connectedAccountId: opts.connectedAccountId ?? "acct-1",
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: opts.basePayMinViewsSnapshot ?? 0,
    viewBonusesSnapshot: opts.viewBonusesSnapshot ?? null,
    viewBonusModeSnapshot: opts.viewBonusModeSnapshot ?? "REPLACE",
    manualEarningsOverride: opts.manualEarningsOverride ?? null,
    mediaType: opts.mediaType ?? "VIDEO",
    connectedAccount: {
      platform: "INSTAGRAM",
      username: "test_user",
    },
    unifiedVideoLink: null,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("GET /api/finances", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: postTarget has no entries
    mocks.prisma.postTarget.findMany.mockResolvedValue([]);
  });

  // ── Auth ──────────────────────────────────────────────────────────────────

  it("returns 401 when not authenticated", async () => {
    unauthSession();
    const res = await GET(getRequest());
    expect(res.status).toBe(401);
  });

  // ── Empty state ───────────────────────────────────────────────────────────

  it("returns empty earnings when user has no campaigns", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([]);

    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.earnings).toEqual([]);
    expect(body.summary.totalEarned).toBe(0);
    expect(body.summary.totalVideos).toBe(0);
  });

  it("returns empty earnings when campaign has no connected accounts", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: [] }),
    ]);

    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.earnings).toEqual([]);
  });

  // ── Date validation ───────────────────────────────────────────────────────

  it("returns 400 when start date is invalid", async () => {
    authedSession();
    const res = await GET(getRequest({ start: "not-a-date" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when end date is invalid", async () => {
    authedSession();
    const res = await GET(getRequest({ end: "oops" }));
    expect(res.status).toBe(400);
  });

  // ── Manual override path ───────────────────────────────────────────────────

  it("manualEarningsOverride: isManualOverride=true, tier='Manual', totalEarned=override", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([makeCampaign()]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        manualEarningsOverride: 99,
        // Snapshot values different from override — should be ignored
        paymentPerVideoSnapshot: 5,
        viewCount: 10000,
      }),
    ]);

    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.earnings).toHaveLength(1);
    const earning = body.earnings[0];
    expect(earning.isManualOverride).toBe(true);
    expect(earning.tier).toBe("Manual");
    expect(earning.totalEarned).toBe(99);
    expect(earning.basePay).toBe(99); // override is stored in basePay
    expect(earning.bonus).toBe(0);
  });

  it("manualEarningsOverride=0 is treated as a valid override (not null)", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([makeCampaign()]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        manualEarningsOverride: 0,
        paymentPerVideoSnapshot: 50, // should be ignored
        viewCount: 5000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    // 0 is falsy but is a valid override — the route uses `!== null`
    // so override=0 should set isManualOverride=true and totalEarned=0
    expect(body.earnings).toHaveLength(1);
    const earning = body.earnings[0];
    expect(earning.isManualOverride).toBe(true);
    expect(earning.totalEarned).toBe(0);
  });

  it("excludeFromEarnings + override → totalEarned=0 but isManualOverride=true", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([makeCampaign()]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        manualEarningsOverride: 50,
        excludeFromEarnings: true,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();
    const earning = body.earnings[0];

    expect(earning.isManualOverride).toBe(true);
    expect(earning.totalEarned).toBe(0); // excluded overrides the amount
  });

  it("a brand-marked-irrelevant post stays LISTED but earns $0 (creator-side split)", async () => {
    // "Mark Irrelevant" is the brand's lens, but creator earnings derive from
    // the same posts the brand pays for — the row must show $0/excluded here
    // while the creator's video lists elsewhere keep the post.
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 25 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: 25,
        viewCount: 5000,
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.earnings).toHaveLength(1); // still listed
    expect(body.earnings[0].excluded).toBe(true); // reported like an exclude
    expect(body.earnings[0].totalEarned).toBe(0); // money the brand never pays
    expect(body.summary.totalEarned).toBe(0);
  });

  it("returns paymentOverride (raw amount) and computedAmount for each row", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 25 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        manualEarningsOverride: 80,
        paymentPerVideoSnapshot: 25,
        viewCount: 1000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();
    const earning = body.earnings[0];

    // Override drives totalEarned; computedAmount is the campaign default.
    expect(earning.paymentOverride).toBe(80);
    expect(earning.totalEarned).toBe(80);
    expect(earning.computedAmount).toBe(25);
  });

  it("computedAmount is exposed even when no override is set", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 12 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({ paymentPerVideoSnapshot: 12, viewCount: 500 }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();
    const earning = body.earnings[0];

    expect(earning.paymentOverride).toBeNull();
    expect(earning.computedAmount).toBe(12);
    expect(earning.totalEarned).toBe(12);
  });

  it("ignored post: totalEarned=0 but computedAmount still reflects the default", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 40 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: 40,
        excludeFromEarnings: true,
        viewCount: 2000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();
    const earning = body.earnings[0];

    expect(earning.excluded).toBe(true);
    expect(earning.totalEarned).toBe(0); // ignored → contributes nothing
    expect(earning.computedAmount).toBe(40); // default still visible in modal
  });

  it("summary excludes ignored posts; counts overridden posts at the override amount", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: ["acct-1", "acct-2", "acct-3"] }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      // Normal post — $10
      makePlatformPost({
        id: "pp-normal",
        connectedAccountId: "acct-1",
        paymentPerVideoSnapshot: 10,
        platformPostId: "ig-normal",
      }),
      // Overridden post — counts as $75 (not its snapshot $10)
      makePlatformPost({
        id: "pp-override",
        connectedAccountId: "acct-2",
        paymentPerVideoSnapshot: 10,
        manualEarningsOverride: 75,
        platformPostId: "ig-override",
      }),
      // Ignored post — contributes $0
      makePlatformPost({
        id: "pp-ignored",
        connectedAccountId: "acct-3",
        paymentPerVideoSnapshot: 999,
        excludeFromEarnings: true,
        platformPostId: "ig-ignored",
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    // 10 (normal) + 75 (override) + 0 (ignored) = 85
    expect(body.summary.totalEarned).toBe(85);
  });

  // ── Snapshot path ─────────────────────────────────────────────────────────

  it("uses snapshot rate when present — NOT current campaign rate", async () => {
    authedSession();
    // Campaign currently pays $100, but post was snapshotted at $5
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 100 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: 5, // snapshot: $5
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        viewCount: 500,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.earnings).toHaveLength(1);
    const earning = body.earnings[0];
    // Should use snapshot $5, not campaign $100
    expect(earning.basePay).toBe(5);
    expect(earning.totalEarned).toBe(5);
    expect(earning.isManualOverride).toBe(false);
  });

  it("falls back to campaign rate when no snapshot (legacy post)", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 20 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: null, // no snapshot
        viewBonusesSnapshot: null,
        viewCount: 500,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.earnings).toHaveLength(1);
    // Legacy fallback: uses campaign's current $20
    expect(body.earnings[0].basePay).toBe(20);
  });

  it("snapshot view bonuses override campaign view bonuses", async () => {
    authedSession();
    // Campaign has no bonuses currently
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 10, viewBonuses: null }),
    ]);
    // Post was snapshotted with a bonus tier
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: 10,
        viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
        viewBonusModeSnapshot: "REPLACE",
        viewCount: 2000, // above 1000 threshold
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    const earning = body.earnings[0];
    // basePay=10, bonus=50, REPLACE → max(10,50)=50
    expect(earning.bonus).toBe(50);
    expect(earning.totalEarned).toBe(50);
  });

  // ── basePayMinViews gate ──────────────────────────────────────────────────

  it("base pay is $0 when viewCount is below basePayMinViews", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 35 }),
    ]);
    // Just-published post: 0 views, snapshot min-views is 1000.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: 35,
        basePayMinViewsSnapshot: 1000,
        viewBonusesSnapshot: null,
        viewCount: 0,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.earnings).toHaveLength(1);
    // Below the 1000-view minimum → $0 base, not the $35 full rate.
    expect(body.earnings[0].basePay).toBe(0);
    expect(body.earnings[0].totalEarned).toBe(0);
  });

  it("base pay applies in full once viewCount reaches basePayMinViews", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: 35 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: 35,
        basePayMinViewsSnapshot: 1000,
        viewBonusesSnapshot: null,
        viewCount: 1000, // exactly at the minimum
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.earnings[0].basePay).toBe(35);
    expect(body.earnings[0].totalEarned).toBe(35);
  });

  // ── Summary calculations ──────────────────────────────────────────────────

  it("summary.totalEarned is the sum of all earnings", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        id: "pp-a",
        connectedAccountId: "acct-1",
        paymentPerVideoSnapshot: 10,
      }),
      makePlatformPost({
        id: "pp-b",
        connectedAccountId: "acct-2",
        paymentPerVideoSnapshot: 20,
        platformPostId: "ig-002",
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.summary.totalEarned).toBe(30);
    expect(body.summary.totalVideos).toBe(2);
  });

  it("summary.avgPerVideo is totalEarned / totalVideos", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: ["acct-1", "acct-2", "acct-3"] }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({ id: "pp-a", connectedAccountId: "acct-1", paymentPerVideoSnapshot: 30, platformPostId: "ig-a" }),
      makePlatformPost({ id: "pp-b", connectedAccountId: "acct-2", paymentPerVideoSnapshot: 30, platformPostId: "ig-b" }),
      makePlatformPost({ id: "pp-c", connectedAccountId: "acct-3", paymentPerVideoSnapshot: 30, platformPostId: "ig-c" }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.summary.totalEarned).toBe(90);
    expect(body.summary.avgPerVideo).toBeCloseTo(30);
  });

  it("returns campaigns list for filter dropdown", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "c1", name: "Alpha" }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.campaigns).toContainEqual({ id: "c1", name: "Alpha" });
  });
});
