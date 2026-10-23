/**
 * Tests for GET /api/finances
 *
 * Focused on the snapshot, manual-override and AGGREGATE-pay paths:
 *  - Earning with manualEarningsOverride set → isManualOverride: true,
 *    tier: "Manual", totalEarned === override
 *  - Earning without override → uses snapshot fields (not campaign current values)
 *  - View bonuses are ONE per-campaign aggregate (computeAggregatePay), never
 *    per-video — exposed via `campaignEarnings` (Codex MEDIUM, PR #280)
 *  - Explicit-empty bonus snapshots stay disabled (no live-rate fallback)
 *  - 401 for unauthenticated requests
 *  - Empty state when user has no campaigns
 *  - Date filter validation
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
    creatorPaymentOverride: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/finances/route";
import { resetPlatformAvgCache } from "@/lib/finances/platform-rate";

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
  cpmRate?: number | null;
  cpmViewUnit?: number;
  cpmCapViews?: number | null;
  cpmTiers?: { views: number; ratePerUnit: number }[] | null;
  /** Stack 2: HIGHEST (default) | COMBINED cross-platform view aggregation. */
  viewAggregationMode?: string | null;
  accountIds?: string[];
  // Projection-only fields (read only when projGranularity is requested).
  brandId?: string | null;
  masterCampaignId?: string | null;
  createdAt?: Date;
  dailyVideos?: number;
  archivedAt?: Date | null;
  isMaster?: boolean;
  retainerEnabled?: boolean;
  retainerAmount?: number | null;
} = {}) {
  const accountIds = opts.accountIds ?? ["acct-1"];
  return {
    id: opts.id ?? "camp-1",
    name: opts.name ?? "Test Campaign",
    paymentPerVideo: opts.paymentPerVideo ?? 10,
    basePayMinViews: opts.basePayMinViews ?? 0,
    viewBonuses: opts.viewBonuses ?? null,
    viewBonusMode: opts.viewBonusMode ?? "REPLACE",
    cpmRate: opts.cpmRate ?? null,
    cpmViewUnit: opts.cpmViewUnit ?? 1000,
    cpmCapViews: opts.cpmCapViews ?? null,
    cpmTiers: opts.cpmTiers ?? null,
    viewAggregationMode: opts.viewAggregationMode ?? null,
    brandId: opts.brandId ?? null,
    masterCampaignId: opts.masterCampaignId ?? null,
    createdAt: opts.createdAt ?? new Date("2026-01-01T00:00:00Z"),
    dailyVideos: opts.dailyVideos ?? 1,
    archivedAt: opts.archivedAt ?? null,
    isMaster: opts.isMaster ?? false,
    retainerEnabled: opts.retainerEnabled ?? false,
    retainerAmount: opts.retainerAmount ?? null,
    connectedAccounts: accountIds.map((id) => ({ id })),
  };
}

/**
 * Minimal PlatformPost fixture (standalone unless `unifiedVideoId` is given).
 */
function makePlatformPost(opts: {
  id?: string;
  connectedAccountId?: string;
  viewCount?: number;
  mediaType?: string;
  platformPostId?: string;
  caption?: string;
  postedAt?: Date;
  unifiedVideoId?: string;
  paymentPerVideoSnapshot?: number | null;
  basePayMinViewsSnapshot?: number;
  viewBonusesSnapshot?: unknown;
  viewBonusModeSnapshot?: string;
  cpmRateSnapshot?: number | null;
  cpmViewUnitSnapshot?: number;
  cpmCapViewsSnapshot?: number | null;
  cpmTiersSnapshot?: unknown;
  manualEarningsOverride?: number | null;
  excludeFromEarnings?: boolean;
  markedIrrelevantAt?: Date | null;
  overrideSource?: string | null;
  // The JOIN column the finances read filters on (connectedAccount.disconnectedAt).
  // The route never SELECTs it, but the disconnected-account exclusion tests need
  // it on the fixture so a faithful post mock can reproduce the :539 relation
  // filter exactly as Postgres would.
  connectedAccountDisconnectedAt?: Date | null;
}) {
  return {
    id: opts.id ?? "pp-1",
    platform: "INSTAGRAM",
    platformPostId: opts.platformPostId ?? "ig-001",
    caption: opts.caption ?? "test caption",
    mediaUrl: null,
    viewCount: opts.viewCount ?? 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: opts.postedAt ?? new Date("2026-01-15T10:00:00Z"),
    excludeFromEarnings: opts.excludeFromEarnings ?? false,
    markedIrrelevantAt: opts.markedIrrelevantAt ?? null,
    connectedAccountId: opts.connectedAccountId ?? "acct-1",
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: opts.basePayMinViewsSnapshot ?? 0,
    viewBonusesSnapshot: opts.viewBonusesSnapshot ?? null,
    viewBonusModeSnapshot: opts.viewBonusModeSnapshot ?? "REPLACE",
    cpmRateSnapshot: opts.cpmRateSnapshot ?? null,
    cpmViewUnitSnapshot: opts.cpmViewUnitSnapshot ?? 1000,
    cpmCapViewsSnapshot: opts.cpmCapViewsSnapshot ?? null,
    cpmTiersSnapshot: opts.cpmTiersSnapshot ?? null,
    manualEarningsOverride: opts.manualEarningsOverride ?? null,
    overrideSource: opts.overrideSource ?? null,
    mediaType: opts.mediaType ?? "VIDEO",
    connectedAccount: {
      platform: "INSTAGRAM",
      username: "test_user",
      disconnectedAt: opts.connectedAccountDisconnectedAt ?? null,
    },
    unifiedVideoLink: opts.unifiedVideoId
      ? { unifiedVideoId: opts.unifiedVideoId }
      : null,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("GET /api/finances", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: postTarget has no entries
    mocks.prisma.postTarget.findMany.mockResolvedValue([]);
    // Default: no per-creator payment overrides
    mocks.prisma.creatorPaymentOverride.findMany.mockResolvedValue([]);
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

  // ── Org-root display filter (task #75 D3) ──────────────────────────────────
  // The org's ROOT program campaign (userId === brandId) is loaded by the
  // `userId: userId!` query (an isCreatorEnabled brand owner owns it) but must
  // NEVER surface on the creator finances lens — not in the filter dropdown, not
  // as a fallback-rate seed, not projected. Every campaign here has no connected
  // accounts so the route early-returns after the filter, isolating the D3 seam.

  it("EXCLUDES the org-root campaign (userId===brandId) from the campaigns dropdown", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "camp-normal", name: "Normal", brandId: null, accountIds: [] }),
      // org-root: brandId === the acting user's id.
      makeCampaign({
        id: "camp-root",
        name: "Org Root",
        brandId: SESSION_USER_ID,
        accountIds: [],
      }),
      // replica joined in ANOTHER org (brandId ≠ userId) — a real creator campaign.
      makeCampaign({
        id: "camp-replica",
        name: "Replica",
        brandId: "brand-OTHER",
        accountIds: [],
      }),
    ]);

    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    // Exact side effect: the org-root row is dropped; the two creator rows stay.
    expect(body.campaigns).toEqual([
      { id: "camp-normal", name: "Normal" },
      { id: "camp-replica", name: "Replica" },
    ]);
    expect(body.campaigns.map((c: { id: string }) => c.id)).not.toContain(
      "camp-root",
    );
  });

  it("returns an EMPTY campaigns list when the only campaign is org-root", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({
        id: "camp-root",
        name: "Org Root",
        brandId: SESSION_USER_ID,
        accountIds: [],
      }),
    ]);

    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaigns).toEqual([]);
  });

  it("does NOT filter a normal creator campaign (happy path — no over-blocking)", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "camp-normal", name: "Normal", brandId: null, accountIds: [] }),
    ]);

    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaigns).toEqual([{ id: "camp-normal", name: "Normal" }]);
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

  it("snapshot view bonuses override campaign view bonuses (aggregate line)", async () => {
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

    // The bonus is an AGGREGATE per-campaign line, never per-video: the row
    // shows its own contribution (base 10) and the campaign line carries the
    // ONE matched bonus tier from the SNAPSHOT (campaign currently has none).
    const earning = body.earnings[0];
    expect(earning.bonus).toBe(0);
    expect(earning.basePay).toBe(10);
    expect(earning.totalEarned).toBe(10);
    expect(body.campaignEarnings).toHaveLength(1);
    expect(body.campaignEarnings[0].bonus).toBe(50);
    expect(body.campaignEarnings[0].bonusMode).toBe("REPLACE");
    // REPLACE: max(baseSum 10, bonus 50) = 50.
    expect(body.campaignEarnings[0].totalEarned).toBe(50);
    expect(body.summary.totalEarned).toBe(50);
  });

  // ── Aggregate bonus formula (computeAggregatePay) ─────────────────────────

  it("applies the view bonus ONCE per campaign on summed views — never per video", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
    ]);
    // Two videos that BOTH clear the 1,000-view tier. The old per-video math
    // paid the $50 bonus twice (max(10,50) × 2 = $100); the canonical
    // aggregate model matches ONE tier on the summed views: max(20, 50) = $50.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        id: "pp-a",
        connectedAccountId: "acct-1",
        platformPostId: "ig-a",
        paymentPerVideoSnapshot: 10,
        viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
        viewCount: 2000,
      }),
      makePlatformPost({
        id: "pp-b",
        connectedAccountId: "acct-2",
        platformPostId: "ig-b",
        paymentPerVideoSnapshot: 10,
        viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
        viewCount: 3000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    for (const e of body.earnings) {
      expect(e.bonus).toBe(0);
      expect(e.totalEarned).toBe(10);
    }
    expect(body.summary.totalEarned).toBe(50); // NOT 100
    expect(body.campaignEarnings[0].totalViews).toBe(5000);
    expect(body.campaignEarnings[0].bonus).toBe(50);
  });

  it("ADD mode stacks the single aggregate bonus on the base-pay sum", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        id: "pp-a",
        connectedAccountId: "acct-1",
        platformPostId: "ig-a",
        paymentPerVideoSnapshot: 10,
        viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
        viewBonusModeSnapshot: "ADD",
        viewCount: 2000,
      }),
      makePlatformPost({
        id: "pp-b",
        connectedAccountId: "acct-2",
        platformPostId: "ig-b",
        paymentPerVideoSnapshot: 10,
        viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
        viewBonusModeSnapshot: "ADD",
        viewCount: 3000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    // baseSum 20 + ONE aggregate bonus 50 = 70.
    expect(body.summary.totalEarned).toBe(70);
    expect(body.campaignEarnings[0].bonus).toBe(50);
    expect(body.campaignEarnings[0].bonusMode).toBe("ADD");
  });

  it("an explicit-empty bonus snapshot ([]) stays disabled — no fallback to live campaign bonuses", async () => {
    authedSession();
    // Campaign CURRENTLY has a juicy bonus table…
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({
        paymentPerVideo: null,
        viewBonuses: [{ views: 1000, bonus: 100 }],
      }),
    ]);
    // …but the post was synced while bonuses were DISABLED (explicit []).
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: null,
        viewBonusesSnapshot: [],
        viewCount: 50_000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(body.summary.totalEarned).toBe(0);
    expect(body.earnings).toHaveLength(0); // nothing payable to show
  });

  it("still returns unpaid synced posts as contentRows for calendar counts", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ paymentPerVideo: null }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: null,
        viewBonusesSnapshot: [],
        viewCount: 12_400,
        postedAt: new Date("2026-08-24T09:00:00Z"),
        caption: "organic hook",
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();
    expect(body.earnings).toHaveLength(0);
    expect(body.summary.totalEarned).toBe(0);
    expect(body.contentRows).toHaveLength(1);
    expect(body.contentRows[0].totalViews).toBe(12_400);
    expect(body.contentRows[0].description).toBe("organic hook");
    expect(body.contentRows[0].postedAt).toBe("2026-08-24T09:00:00.000Z");
  });

  it("tiers-only CPM snapshot (null flat rate) still pays through the tier schedule", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([makeCampaign({ paymentPerVideo: null })]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        paymentPerVideoSnapshot: null,
        cpmRateSnapshot: null,
        cpmTiersSnapshot: [{ views: 1000, ratePerUnit: 2 }],
        viewCount: 3000,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    // Marginal tier: (3000 − 1000) views × $2 / 1000 = $4.
    expect(body.earnings).toHaveLength(1);
    expect(body.earnings[0].cpm).toBe(4);
    expect(body.earnings[0].totalEarned).toBe(4);
    expect(body.summary.totalEarned).toBe(4);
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

  // ── bonusDelta — chart/CSV reconciliation field (Bugbot MEDIUM, PR #280) ──

  describe("campaignEarnings.bonusDelta", () => {
    it("REPLACE: bonusDelta = bonus − base sum, and rows + delta reconcile with summary.totalEarned", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({
          id: "pp-a",
          connectedAccountId: "acct-1",
          platformPostId: "ig-a",
          paymentPerVideoSnapshot: 10,
          viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
          viewCount: 2000,
        }),
        makePlatformPost({
          id: "pp-b",
          connectedAccountId: "acct-2",
          platformPostId: "ig-b",
          paymentPerVideoSnapshot: 10,
          viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
          viewCount: 3000,
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      // REPLACE: max(base 20, bonus 50) = 50 total; rows carry 10 + 10 = 20,
      // so the delta the rows are missing is 30 (NOT the full 50 bonus).
      expect(body.campaignEarnings[0].bonus).toBe(50);
      expect(body.campaignEarnings[0].bonusDelta).toBe(30);
      const rowSum = body.earnings.reduce(
        (sum: number, e: { totalEarned: number }) => sum + e.totalEarned,
        0,
      );
      expect(rowSum + body.campaignEarnings[0].bonusDelta).toBe(
        body.summary.totalEarned,
      );
    });

    it("ADD: bonusDelta is the full bonus", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({
          id: "pp-a",
          connectedAccountId: "acct-1",
          platformPostId: "ig-a",
          paymentPerVideoSnapshot: 10,
          viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
          viewBonusModeSnapshot: "ADD",
          viewCount: 2000,
        }),
        makePlatformPost({
          id: "pp-b",
          connectedAccountId: "acct-2",
          platformPostId: "ig-b",
          paymentPerVideoSnapshot: 10,
          viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
          viewBonusModeSnapshot: "ADD",
          viewCount: 3000,
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      expect(body.campaignEarnings[0].bonusDelta).toBe(50);
      const rowSum = body.earnings.reduce(
        (sum: number, e: { totalEarned: number }) => sum + e.totalEarned,
        0,
      );
      expect(rowSum + 50).toBe(body.summary.totalEarned); // 20 + 50 = 70
    });

    it("REPLACE: bonusDelta is 0 when the bonus does not clear the base sum", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({
          id: "pp-a",
          connectedAccountId: "acct-1",
          platformPostId: "ig-a",
          paymentPerVideoSnapshot: 100,
          viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
          viewCount: 2000,
        }),
        makePlatformPost({
          id: "pp-b",
          connectedAccountId: "acct-2",
          platformPostId: "ig-b",
          paymentPerVideoSnapshot: 100,
          viewBonusesSnapshot: [{ views: 1000, bonus: 50 }],
          viewCount: 3000,
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      // max(base 200, bonus 50) = 200 → the rows already carry everything.
      expect(body.summary.totalEarned).toBe(200);
      expect(body.campaignEarnings[0].bonusDelta).toBe(0);
    });
  });

  // ── Canonical group date — best.postedAt (Bugbot MEDIUM, PR #280) ─────────

  describe("month membership uses the canonical (best-row) date", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("excludes a straddling cross-platform group whose BEST row posted last month", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-10T12:00:00Z"));
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
      ]);
      // ONE unified video, two platforms straddling the Feb→Mar boundary.
      // The query orders postedAt desc, so the March (newest, LOW-view) row
      // is FIRST in the group — the row the old code keyed membership on.
      // The best (most-viewed) row posted in FEBRUARY and is the canonical
      // date for the group everywhere (aggregation, row date, membership).
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({
          id: "pp-march-low",
          connectedAccountId: "acct-2",
          platformPostId: "tt-1",
          unifiedVideoId: "uv-1",
          paymentPerVideoSnapshot: 10,
          viewCount: 100,
          postedAt: new Date("2026-03-05T10:00:00Z"),
        }),
        makePlatformPost({
          id: "pp-feb-best",
          connectedAccountId: "acct-1",
          platformPostId: "ig-1",
          unifiedVideoId: "uv-1",
          paymentPerVideoSnapshot: 10,
          viewCount: 5000,
          postedAt: new Date("2026-02-20T10:00:00Z"),
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      // Paid once, on the best platform → $10 total…
      expect(body.earnings).toHaveLength(1);
      expect(body.summary.totalEarned).toBe(10);
      // …dated by the BEST row (canonical), not the newest row…
      expect(body.earnings[0].postedAt).toBe("2026-02-20T10:00:00.000Z");
      // …so it belongs to February, NOT the current month.
      expect(body.summary.thisMonth).toBe(0);
    });

    it("includes a straddling group when the BEST row posted this month", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-10T12:00:00Z"));
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
      ]);
      // Mirror image: the best row is the March one; the low-view February
      // row must not pull the group out of the month.
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({
          id: "pp-march-best",
          connectedAccountId: "acct-2",
          platformPostId: "tt-1",
          unifiedVideoId: "uv-1",
          paymentPerVideoSnapshot: 10,
          viewCount: 5000,
          postedAt: new Date("2026-03-05T10:00:00Z"),
        }),
        makePlatformPost({
          id: "pp-feb-low",
          connectedAccountId: "acct-1",
          platformPostId: "ig-1",
          unifiedVideoId: "uv-1",
          paymentPerVideoSnapshot: 10,
          viewCount: 100,
          postedAt: new Date("2026-02-20T10:00:00Z"),
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      expect(body.summary.totalEarned).toBe(10);
      expect(body.earnings[0].postedAt).toBe("2026-03-05T10:00:00.000Z");
      expect(body.summary.thisMonth).toBe(10);
    });
  });

  // ── thisMonth anchors to the window's effective end (Bugbot LOW, PR #280) ─

  describe("summary.thisMonth under a filtered window", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function mockJanFebPosts() {
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ accountIds: ["acct-1", "acct-2"] }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({
          id: "pp-feb",
          connectedAccountId: "acct-2",
          platformPostId: "ig-feb",
          paymentPerVideoSnapshot: 20,
          postedAt: new Date("2026-02-15T10:00:00Z"),
        }),
        makePlatformPost({
          id: "pp-jan",
          connectedAccountId: "acct-1",
          platformPostId: "ig-jan",
          paymentPerVideoSnapshot: 10,
          postedAt: new Date("2026-01-10T10:00:00Z"),
        }),
      ]);
    }

    it("historical window: thisMonth is the window's most recent calendar month, not $0", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-09T12:00:00Z"));
      authedSession();
      mockJanFebPosts();

      const res = await GET(
        getRequest({
          start: "2026-01-01T00:00:00.000Z",
          end: "2026-02-28T23:59:59.999Z",
        }),
      );
      const body = await res.json();

      expect(body.summary.totalEarned).toBe(30);
      // The window ends in February → the month card shows February ($20),
      // never "$0 this month" beside a non-zero Total Earned.
      expect(body.summary.thisMonth).toBe(20);
    });

    it("window reaching the present (end in the current month) keeps the current-calendar-month meaning", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-20T12:00:00Z"));
      authedSession();
      mockJanFebPosts();

      const res = await GET(
        getRequest({
          start: "2026-01-01T00:00:00.000Z",
          end: "2026-02-28T23:59:59.999Z",
        }),
      );
      const body = await res.json();

      // `end` is in the future relative to "now" → anchor stays at now;
      // thisMonth = the CURRENT calendar month (February).
      expect(body.summary.totalEarned).toBe(30);
      expect(body.summary.thisMonth).toBe(20);
    });

    it("no end bound: thisMonth is still the current calendar month", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-20T12:00:00Z"));
      authedSession();
      mockJanFebPosts();

      const res = await GET(
        getRequest({ start: "2026-01-01T00:00:00.000Z" }),
      );
      const body = await res.json();

      expect(body.summary.totalEarned).toBe(30);
      expect(body.summary.thisMonth).toBe(20);
    });
  });

  // ── Projected (display-only `projection` block) ───────────────────────────

  describe("projection (projGranularity/projStart/projEnd)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    // Full June 2026 window (the page sends startOfMonth → endOfMonth).
    const JUNE = {
      projGranularity: "month",
      projStart: "2026-06-01T00:00:00.000Z",
      projEnd: "2026-06-30T23:59:59.999Z",
    };

    it("calendar opt-in uses only currently active deals for earnings, targets and projection while default keeps history", async () => {
      authedSession();
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-20T12:00:00Z"));
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ id: "own", accountIds: ["own-acct"], paymentPerVideo: 10, dailyVideos: 1, createdAt: new Date("2026-06-01T00:00:00Z") }),
        makeCampaign({ id: "replica", masterCampaignId: "master", accountIds: ["rep-acct"], paymentPerVideo: 20, dailyVideos: 1, createdAt: new Date("2026-06-01T00:00:00Z") }),
        makeCampaign({ id: "master", isMaster: true, accountIds: ["master-acct"], paymentPerVideo: 100, dailyVideos: 9, createdAt: new Date("2026-06-01T00:00:00Z") }),
        makeCampaign({ id: "archived", archivedAt: new Date("2026-06-15T00:00:00Z"), accountIds: ["old-acct"], paymentPerVideo: 50, dailyVideos: 2, createdAt: new Date("2026-06-01T00:00:00Z") }),
      ]);
      const posts = [
        makePlatformPost({ id: "own-post", connectedAccountId: "own-acct", paymentPerVideoSnapshot: 10, postedAt: new Date("2026-06-10T00:00:00Z") }),
        makePlatformPost({ id: "rep-post", connectedAccountId: "rep-acct", paymentPerVideoSnapshot: 20, postedAt: new Date("2026-06-10T00:00:00Z") }),
        makePlatformPost({ id: "master-post", connectedAccountId: "master-acct", paymentPerVideoSnapshot: 100, postedAt: new Date("2026-06-10T00:00:00Z") }),
        makePlatformPost({ id: "old-post", connectedAccountId: "old-acct", paymentPerVideoSnapshot: 50, postedAt: new Date("2026-06-10T00:00:00Z") }),
      ];
      mocks.prisma.platformPost.findMany.mockImplementation(async ({ where }: { where: { connectedAccountId: { in: string[] } } }) => posts.filter((p) => where.connectedAccountId.in.includes(p.connectedAccountId)));
      const active = await (await GET(getRequest({ ...JUNE, activeDeals: "1" }))).json();
      expect(active.summary.totalEarned).toBe(30);
      expect(active.summary.totalVideos).toBe(2);
      expect(active.contentRows).toHaveLength(2);
      expect(active.campaignEarnings).toHaveLength(2);
      expect(active.dealTargets.map((d: { campaignId: string }) => d.campaignId)).toEqual(["own", "replica"]);
      expect(active.projection.totals.projected).toBe(900);
      const historical = await (await GET(getRequest(JUNE))).json();
      expect(historical.summary.totalEarned).toBe(180);
      expect(historical.summary.totalVideos).toBe(4);
    });

    it("calendar past month excludes a now-archived deal and projects active targets without accounts", async () => {
      authedSession();
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-08-20T12:00:00Z"));
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ id: "archived-after-june", archivedAt: new Date("2026-07-15T00:00:00Z"), accountIds: [], paymentPerVideo: 90, dailyVideos: 4, createdAt: new Date("2026-06-01T00:00:00Z") }),
        makeCampaign({ id: "active-no-account", accountIds: [], paymentPerVideo: 7, dailyVideos: 2, createdAt: new Date("2026-06-01T00:00:00Z") }),
        makeCampaign({ id: "active-zero-target", accountIds: [], paymentPerVideo: 100, dailyVideos: 0, createdAt: new Date("2026-06-01T00:00:00Z") }),
      ]);
      const body = await (await GET(getRequest({ ...JUNE, activeDeals: "1" }))).json();
      expect(body.summary.totalEarned).toBe(0);
      expect(body.dealTargets.map((d: { campaignId: string }) => d.campaignId)).toEqual(["active-no-account", "active-zero-target"]);
      expect(body.projection.totals.projected).toBe(420);
      expect(body.projection.totals.maxPosts).toBe(60);
      expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
    });

    it("no projection params → no projection key (byte-identical payload)", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([makeCampaign()]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({ paymentPerVideoSnapshot: 10 }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();
      expect(body.projection).toBeUndefined();
      expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledTimes(1);
      expect(mocks.prisma.creatorPaymentOverride.findMany).not.toHaveBeenCalled();
    });

    it("returns 400 for an unknown projGranularity", async () => {
      authedSession();
      const res = await GET(getRequest({ projGranularity: "fortnight" }));
      expect(res.status).toBe(400);
    });

    it("returns 400 when a bounded granularity is missing its period", async () => {
      authedSession();
      const res = await GET(getRequest({ projGranularity: "month" }));
      expect(res.status).toBe(400);
    });

    it("returns 400 when projEnd is not after projStart", async () => {
      authedSession();
      const res = await GET(
        getRequest({
          projGranularity: "month",
          projStart: "2026-06-30T00:00:00.000Z",
          projEnd: "2026-06-01T00:00:00.000Z",
        }),
      );
      expect(res.status).toBe(400);
    });

    it("projected = dailyVideos × days × base pay (no realistic/attainment fields)", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 25,
          dailyVideos: 2,
          createdAt: new Date("2026-06-01T00:00:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest(JUNE));
      const body = await res.json();

      expect(body.projection.granularity).toBe("month");
      const line = body.projection.byCampaign[0];
      // 2 posts/day × 30 days of June = 60 → 60 × $25 = $1,500.
      expect(line.maxPostsPerDay).toBe(2);
      expect(line.maxPosts).toBe(60);
      expect(line.basePayPerPost).toBe(25);
      expect(line.projected).toBe(1500);
      expect(body.projection.totals.projected).toBe(1500);
      expect(body.projection.totals.maxPosts).toBe(60);
      // The Realistic lens is GONE — no attainment/realistic anywhere.
      expect(line).not.toHaveProperty("attainment");
      expect(line).not.toHaveProperty("realistic");
      expect(body.projection.totals).not.toHaveProperty("realistic");
      expect(body.projection.totals).not.toHaveProperty("projectedWithHistory");
      expect(body.projection).not.toHaveProperty("trailingPeriodCount");
    });

    it("no trailing-window lookback query: ONE platformPost query even with projection params", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ paymentPerVideo: 10, dailyVideos: 1 }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest(JUNE));
      expect(res.status).toBe(200);
      // The attainment lookback used to issue a SECOND platformPost query —
      // deleted with the Realistic view.
      expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledTimes(1);
    });

    it("hand-computed buckets: June weekly windows carry 350/350/350/350/100", async () => {
      authedSession();
      // dailyVideos 2 × $25: full 7-day buckets = 2 × 7 × 25 = $350; the
      // final partial bucket (Jun 29–30, 2 days) = 2 × 2 × 25 = $100.
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 25,
          dailyVideos: 2,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest(JUNE));
      const body = await res.json();
      const buckets = body.projection.buckets;

      expect(buckets).toHaveLength(5);
      expect(buckets.map((b: { projected: number }) => b.projected)).toEqual([
        350, 350, 350, 350, 100,
      ]);
      // Window boundaries tile the requested period exactly.
      expect(buckets[0].start).toBe("2026-06-01T00:00:00.000Z");
      expect(buckets[0].end).toBe("2026-06-07T23:59:59.999Z");
      expect(buckets[1].start).toBe("2026-06-08T00:00:00.000Z");
      expect(buckets[4].start).toBe("2026-06-29T00:00:00.000Z");
      expect(buckets[4].end).toBe("2026-06-30T23:59:59.999Z");
      // Bucket sum === the headline projected total.
      const sum = buckets.reduce(
        (s: number, b: { projected: number }) => s + b.projected,
        0,
      );
      expect(sum).toBe(body.projection.totals.projected);
    });

    // Owner, 2026-10-21: a MONTH is a flat 30 days, so creation proration is
    // pinned on a custom window (same June bounds) and the month gets its own case.
    const JUNE_CUSTOM = { ...JUNE, projGranularity: "custom" };

    it("month: a campaign created mid-month projects 30 × daily × base, spread over the weeks", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 10,
          dailyVideos: 3,
          createdAt: new Date("2026-06-20T08:30:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const body = await (await GET(getRequest(JUNE))).json();
      const line = body.projection.byCampaign[0];
      expect(line.maxPosts).toBe(90); // 3/day × 30
      expect(line.projected).toBe(900);
      expect(body.projection.totals.projected).toBe(900);
      // Spread over the 2/7/2 whole days the deal existed in each week (11):
      // no bar before Jun 20, and the bars still sum to the $900 headline.
      expect(
        body.projection.buckets.map((b: { projected: number }) => b.projected),
      ).toEqual([0, 0, 163.64, 572.72, 163.64]);
    });

    it("buckets prorate a campaign created mid-period (Jun 20 08:30, 3/day, $10 → 0/0/60/210/60)", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 10,
          dailyVideos: 3,
          createdAt: new Date("2026-06-20T08:30:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest(JUNE_CUSTOM));
      const body = await res.json();
      // Bucket 3 (Jun 15–21) clamps to creation → 2 inclusive days × 3 ×
      // $10 = $60; bucket 4 full ($210); bucket 5 (2 days) $60.
      expect(
        body.projection.buckets.map((b: { projected: number }) => b.projected),
      ).toEqual([0, 0, 60, 210, 60]);
      expect(body.projection.totals.projected).toBe(330);
    });

    it("prorates a partial period from campaign creation (Jun 20 08:30 → 11 days × 3/day = 33)", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 10,
          dailyVideos: 3,
          createdAt: new Date("2026-06-20T08:30:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest(JUNE_CUSTOM));
      const body = await res.json();
      const line = body.projection.byCampaign[0];
      expect(line.maxPosts).toBe(33);
      expect(line.projected).toBe(330); // 33 × $10
    });

    it("respects a per-creator payment override on a brand campaign", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 25, // campaign default
          dailyVideos: 1,
          brandId: "brand-1",
          createdAt: new Date("2026-06-01T00:00:00Z"),
        }),
      ]);
      // Brand bumped THIS creator to $40/post (per-field override).
      mocks.prisma.creatorPaymentOverride.findMany.mockResolvedValue([
        {
          paymentPerVideo: 40,
          basePayMinViews: null,
          viewBonuses: null,
          viewBonusMode: null,
          cpmRate: null,
          cpmViewUnit: null,
          cpmCapViews: null,
          cpmTiers: null,
          createdAt: new Date("2026-02-01T00:00:00Z"),
          campaign: { brandId: "brand-1" },
        },
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest(JUNE));
      const body = await res.json();
      const line = body.projection.byCampaign[0];
      expect(line.basePayPerPost).toBe(40); // override, not the $25 default
      expect(line.projected).toBe(1200); // 30 × $40
      // The override-resolved rate feeds the buckets too: $40 × 7 = $280/wk.
      expect(body.projection.buckets[0].projected).toBe(280);
    });

    it("excludes archived campaigns from the projection (they stay in Current)", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          id: "camp-archived",
          name: "Archived",
          paymentPerVideo: 50,
          archivedAt: new Date("2026-05-01T00:00:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({ paymentPerVideoSnapshot: 50, viewCount: 100 }),
      ]);

      const res = await GET(getRequest(JUNE));
      const body = await res.json();
      // Current still counts its earnings…
      expect(body.summary.totalEarned).toBe(50);
      // …but the projection skips it entirely (buckets included).
      expect(body.projection.byCampaign).toHaveLength(0);
      expect(body.projection.totals.projected).toBe(0);
      expect(
        body.projection.buckets.every(
          (b: { projected: number }) => b.projected === 0,
        ),
      ).toBe(true);
    });

    it("granularity=all projects each campaign over its own lifetime (whole UTC days) with NO buckets", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-10T12:00:00Z"));
      authedSession();
      // Created Jun 1 12:00 UTC → lifetime = Jun 1..Jun 10 = 10 UTC days.
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 10,
          dailyVideos: 1,
          createdAt: new Date("2026-06-01T12:00:00Z"),
        }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([]);

      const res = await GET(getRequest({ projGranularity: "all" }));
      const body = await res.json();
      const line = body.projection.byCampaign[0];
      expect(line.maxPosts).toBe(10);
      expect(line.projected).toBe(100);
      // No period bound → no chart buckets (the client omits the line).
      expect(body.projection.buckets).toEqual([]);
    });

    it("still projects when the campaign has no connected accounts (empty-accounts path)", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({
          paymentPerVideo: 25,
          dailyVideos: 1,
          accountIds: [],
        }),
      ]);

      const res = await GET(getRequest(JUNE));
      const body = await res.json();
      expect(body.summary.totalEarned).toBe(0);
      const line = body.projection.byCampaign[0];
      expect(line.projected).toBe(750); // 30 × $25
      expect(line.current).toBe(0);
      // 7-day buckets × $25/day = $175; final 2-day bucket $50.
      expect(
        body.projection.buckets.map((b: { projected: number }) => b.projected),
      ).toEqual([175, 175, 175, 175, 50]);
      // No accounts → the post query never runs at all.
      expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
    });

    it("per-campaign `current` mirrors the canonical campaignEarnings total", async () => {
      authedSession();
      mocks.prisma.campaign.findMany.mockResolvedValue([
        makeCampaign({ paymentPerVideo: 10, dailyVideos: 1 }),
      ]);
      mocks.prisma.platformPost.findMany.mockResolvedValue([
        makePlatformPost({ paymentPerVideoSnapshot: 10, viewCount: 100 }),
      ]);

      const res = await GET(getRequest(JUNE));
      const body = await res.json();
      expect(body.projection.byCampaign[0].current).toBe(
        body.campaignEarnings[0].totalEarned,
      );
    });
  });

  // ── Disconnected-account exclusion (display double-count) ──────────────────
  //
  // Soft-disconnect keeps the ConnectedAccount row (sets disconnectedAt) and its
  // PlatformPosts; a reconnect mints a NEW account and re-syncs the same videos,
  // so the OLD account still holds a duplicate PlatformPost for the same
  // platformPostId. finances used to read + sum BOTH → a ~2x display total the
  // pay cycle (which filters disconnectedAt:null) never agrees with. The route
  // now excludes disconnected accounts in TWO places, each proven here against a
  // FAITHFUL mock (the mock APPLIES the exact predicate the route requests, so
  // these assert the predicate's EFFECT on earnings, not the query shape alone):
  //   :471  campaign.connectedAccounts relation filter → drives accountIds
  //   :539  platformPost.connectedAccount.disconnectedAt filter → defense in depth
  // Each layer is exercised in isolation (the other layer's mock is disabled) so
  // BOTH are shown independently load-bearing — a defense-in-depth pair can't be
  // proven by a single test because either layer alone keeps the total correct.
  describe("excludes soft-disconnected accounts from earnings", () => {
    interface AcctFixture {
      id: string;
      disconnectedAt: Date | null;
    }
    const DISCONNECTED = new Date("2026-06-01T00:00:00Z");

    /** A campaign whose connectedAccounts carry a disconnectedAt status. */
    function campaignWith(
      accounts: AcctFixture[],
      opts: Parameters<typeof makeCampaign>[0] = {},
    ) {
      return {
        ...makeCampaign({ ...opts, accountIds: accounts.map((a) => a.id) }),
        connectedAccounts: accounts,
      };
    }

    /**
     * campaign.findMany that HONOURS the :471 relation filter
     * (connectedAccounts.where.disconnectedAt:null) exactly as Postgres would, so
     * accountIds only ever contains live accounts. Drop :471 from the route and
     * `args.select.connectedAccounts.where` disappears → this returns disconnected
     * accounts too, reproducing the pre-fix double-count.
     */
    function honourRelationFilter(campaigns: ReturnType<typeof campaignWith>[]) {
      mocks.prisma.campaign.findMany.mockImplementation(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async (args: any) => {
          const liveOnly =
            args?.select?.connectedAccounts?.where?.disconnectedAt === null;
          return campaigns.map((c) => ({
            ...c,
            connectedAccounts: liveOnly
              ? c.connectedAccounts.filter(
                  (a: AcctFixture) => a.disconnectedAt == null,
                )
              : c.connectedAccounts,
          }));
        },
      );
    }

    /**
     * campaign.findMany that IGNORES the relation filter — simulates a world
     * where a disconnected account still leaks into accountIds (e.g. :471
     * regressed), isolating the :539 post-read filter as the sole safety net.
     */
    function ignoreRelationFilter(campaigns: ReturnType<typeof campaignWith>[]) {
      mocks.prisma.campaign.findMany.mockImplementation(async () =>
        campaigns.map((c) => ({ ...c })),
      );
    }

    /** platformPost.findMany honouring ONLY connectedAccountId:{in} — used when
     *  :471 is the layer under test (post read does NOT itself filter status). */
    function postsByAccount(posts: ReturnType<typeof makePlatformPost>[]) {
      mocks.prisma.platformPost.findMany.mockImplementation(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async (args: any) => {
          const ids: string[] = args?.where?.connectedAccountId?.in ?? [];
          return posts.filter((p) => ids.includes(p.connectedAccountId));
        },
      );
    }

    /** platformPost.findMany honouring connectedAccountId:{in} AND the :539
     *  connectedAccount.disconnectedAt filter — used when :539 is under test. */
    function postsByAccountAndConnection(
      posts: ReturnType<typeof makePlatformPost>[],
    ) {
      mocks.prisma.platformPost.findMany.mockImplementation(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async (args: any) => {
          const ids: string[] = args?.where?.connectedAccountId?.in ?? [];
          const requiresLive =
            args?.where?.connectedAccount?.disconnectedAt === null;
          return posts.filter(
            (p) =>
              ids.includes(p.connectedAccountId) &&
              (!requiresLive || p.connectedAccount.disconnectedAt == null),
          );
        },
      );
    }

    // (1a) :471 relation filter — a disconnected account's post is excluded from
    // BOTH the earnings items and the summed total. Load-bearing: :471. Mutation
    // smoke: drop the :471 `where` → accountIds leaks acct-old → 2 earnings /
    // $60 → this test goes RED.
    it("(1a) :471 — a disconnected account's post is NOT listed and NOT summed", async () => {
      authedSession();
      honourRelationFilter([
        campaignWith([
          { id: "acct-live", disconnectedAt: null },
          { id: "acct-old", disconnectedAt: DISCONNECTED },
        ]),
      ]);
      postsByAccount([
        // live account: pays $10 via its snapshot.
        makePlatformPost({
          id: "pp-live",
          connectedAccountId: "acct-live",
          platformPostId: "ig-live",
          paymentPerVideoSnapshot: 10,
          viewCount: 1000,
        }),
        // disconnected account: a $50 brand override that must NOT be counted.
        makePlatformPost({
          id: "pp-old",
          connectedAccountId: "acct-old",
          platformPostId: "ig-old",
          manualEarningsOverride: 50,
          overrideSource: "BRAND",
          connectedAccountDisconnectedAt: DISCONNECTED,
          viewCount: 1000,
        }),
      ]);

      const res = await GET(getRequest());
      expect(res.status).toBe(200);
      const body = await res.json();

      // Exactly the live account's earning — total $10, NOT $60.
      expect(body.earnings).toHaveLength(1);
      expect(
        body.earnings[0].targets.map(
          (t: { platformPostId: string }) => t.platformPostId,
        ),
      ).toEqual(["ig-live"]);
      expect(
        body.earnings.some(
          (e: { targets: { platformPostId: string }[] }) =>
            e.targets.some((t) => t.platformPostId === "ig-old"),
        ),
      ).toBe(false);
      expect(body.summary.totalEarned).toBe(10);
      expect(body.summary.totalVideos).toBe(1);

      // The post read was scoped to the live account only (accountIds gated by :471).
      const postArgs = mocks.prisma.platformPost.findMany.mock.calls[0][0];
      expect(postArgs.where.connectedAccountId.in).toEqual(["acct-live"]);
    });

    // (1b) :539 post-read filter — even if a disconnected account LEAKS into
    // accountIds, the platformPost read drops its rows. Load-bearing: :539.
    // Mutation smoke: drop the :539 `connectedAccount` clause → the leaked
    // acct-old post is summed → 2 earnings / $60 → this test goes RED.
    it("(1b) :539 — a leaked disconnected account's post is still filtered on the post read", async () => {
      authedSession();
      ignoreRelationFilter([
        campaignWith([
          { id: "acct-live", disconnectedAt: null },
          { id: "acct-old", disconnectedAt: DISCONNECTED },
        ]),
      ]);
      postsByAccountAndConnection([
        makePlatformPost({
          id: "pp-live",
          connectedAccountId: "acct-live",
          platformPostId: "ig-live",
          paymentPerVideoSnapshot: 10,
          viewCount: 1000,
        }),
        makePlatformPost({
          id: "pp-old",
          connectedAccountId: "acct-old",
          platformPostId: "ig-old",
          manualEarningsOverride: 50,
          overrideSource: "BRAND",
          connectedAccountDisconnectedAt: DISCONNECTED,
          viewCount: 1000,
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      // accountIds leaked BOTH accounts, but the :539 filter dropped the old post.
      const postArgs = mocks.prisma.platformPost.findMany.mock.calls[0][0];
      expect(postArgs.where.connectedAccountId.in).toEqual(
        expect.arrayContaining(["acct-live", "acct-old"]),
      );
      expect(postArgs.where.connectedAccount).toEqual({ disconnectedAt: null });

      expect(body.earnings).toHaveLength(1);
      expect(
        body.earnings[0].targets.map(
          (t: { platformPostId: string }) => t.platformPostId,
        ),
      ).toEqual(["ig-live"]);
      expect(body.summary.totalEarned).toBe(10);
    });

    // (2) The migrated video: a reconnect left a stale duplicate on the OLD
    // (disconnected) account. The LIVE account's row must appear EXACTLY ONCE
    // with its brand override + attribution intact — never doubled.
    it("(2) migrated video appears once with brand override + attribution intact", async () => {
      authedSession();
      honourRelationFilter([
        campaignWith([
          { id: "acct-live", disconnectedAt: null },
          { id: "acct-old", disconnectedAt: DISCONNECTED },
        ]),
      ]);
      postsByAccount([
        makePlatformPost({
          id: "pp-live",
          connectedAccountId: "acct-live",
          platformPostId: "ig-777",
          manualEarningsOverride: 42,
          overrideSource: "BRAND",
          viewCount: 5000,
        }),
        // Stale duplicate of the SAME platformPostId on the disconnected account.
        makePlatformPost({
          id: "pp-old",
          connectedAccountId: "acct-old",
          platformPostId: "ig-777",
          manualEarningsOverride: 42,
          overrideSource: "BRAND",
          connectedAccountDisconnectedAt: DISCONNECTED,
          viewCount: 5000,
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      expect(body.earnings).toHaveLength(1);
      const earning = body.earnings[0];
      expect(earning.isManualOverride).toBe(true);
      expect(earning.tier).toBe("Manual");
      expect(earning.overrideSource).toBe("BRAND");
      expect(earning.paymentOverride).toBe(42);
      expect(earning.totalEarned).toBe(42);
      // ONE target (the live post), not two — the duplicate never surfaces.
      expect(earning.targets).toHaveLength(1);
      expect(earning.targets[0].platformPostId).toBe("ig-777");
      // Total is the single override, NOT 2x.
      expect(body.summary.totalEarned).toBe(42);
      expect(body.summary.totalVideos).toBe(1);
    });

    // (3) No over-filtering: a fully live account (disconnectedAt:null) is
    // unaffected — its posts still surface and sum normally.
    it("(3) a live (disconnectedAt:null) account is unaffected", async () => {
      authedSession();
      honourRelationFilter([
        campaignWith([{ id: "acct-live", disconnectedAt: null }]),
      ]);
      postsByAccount([
        makePlatformPost({
          id: "pp-live",
          connectedAccountId: "acct-live",
          platformPostId: "ig-live",
          paymentPerVideoSnapshot: 10,
          viewCount: 1000,
        }),
      ]);

      const res = await GET(getRequest());
      const body = await res.json();

      expect(body.earnings).toHaveLength(1);
      expect(body.earnings[0].targets[0].platformPostId).toBe("ig-live");
      expect(body.summary.totalEarned).toBe(10);
      expect(body.summary.totalVideos).toBe(1);
    });
  });
});

// ── Stack 2: cross-platform view aggregation (Campaign.viewAggregationMode) ──
// The finances surface is one of the SIX consumer sites (pay cycle, video
// earnings, finances, posts/[id], dashboard, campaign page) that must apply
// the campaign's mode consistently. Exact-dollar pins both ways.
describe("GET /api/finances — viewAggregationMode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.postTarget.findMany.mockResolvedValue([]);
    mocks.prisma.creatorPaymentOverride.findMany.mockResolvedValue([]);
  });

  /** A 600+600 unified cross-platform group against a $20 base gated at 1k. */
  function seedSplitGroup(viewAggregationMode: string | null) {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ viewAggregationMode }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        id: "pp-a",
        platformPostId: "ig-1",
        unifiedVideoId: "uv-1",
        viewCount: 600,
        paymentPerVideoSnapshot: 20,
        basePayMinViewsSnapshot: 1000,
      }),
      makePlatformPost({
        id: "pp-b",
        platformPostId: "tt-1",
        unifiedVideoId: "uv-1",
        viewCount: 600,
        paymentPerVideoSnapshot: 20,
        basePayMinViewsSnapshot: 1000,
      }),
    ]);
  }

  it("HIGHEST (default, byte-identical): 600+600 misses a 1000-view base gate — $0", async () => {
    seedSplitGroup(null);
    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.earnings).toHaveLength(1);
    expect(body.earnings[0].totalViews).toBe(600);
    expect(body.earnings[0].totalEarned).toBe(0);
    expect(body.summary.totalEarned).toBe(0);
  });

  it("COMBINED: the same group sums to 1200, clears the gate — exactly $20", async () => {
    seedSplitGroup("COMBINED");
    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.earnings).toHaveLength(1);
    expect(body.earnings[0].totalViews).toBe(1200);
    expect(body.earnings[0].totalEarned).toBe(20);
    expect(body.summary.totalEarned).toBe(20);
  });

  it("single-platform video is byte-identical across modes (control)", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ viewAggregationMode: "COMBINED" }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({
        id: "pp-solo",
        viewCount: 5000,
        paymentPerVideoSnapshot: 20,
        basePayMinViewsSnapshot: 1000,
      }),
    ]);
    const res = await GET(getRequest());
    const body = await res.json();
    expect(body.earnings[0].totalViews).toBe(5000);
    expect(body.earnings[0].totalEarned).toBe(20);
  });
});

describe("GET /api/finances — one clip on two rails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.postTarget.findMany.mockResolvedValue([]);
    mocks.prisma.creatorPaymentOverride.findMany.mockResolvedValue([]);
  });

  it("a boosted PARTNER copy and a Post-for-Me copy of the same reel count once", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ accountIds: ["partner-ig", "pfm-ig"], paymentPerVideo: 30 }),
    ]);
    const permalinkUrl = "https://www.instagram.com/reel/DauKYFGEryw/";
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      {
        ...makePlatformPost({
          id: "pp-partner",
          connectedAccountId: "partner-ig",
          platformPostId: "DauKYFGEryw",
          viewCount: 2000,
          paymentPerVideoSnapshot: 30,
        }),
        permalinkUrl,
      },
      {
        ...makePlatformPost({
          id: "pp-pfm",
          connectedAccountId: "pfm-ig",
          platformPostId: "17900000000000000",
          viewCount: 2000,
        }),
        permalinkUrl,
      },
    ]);
    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.earnings).toHaveLength(1);
    expect(body.earnings[0].id).toBe("pp-partner");
    expect(body.summary.totalEarned).toBe(30);
    expect(body.contentRows).toHaveLength(1);
  });
});

// ── Money Lost inputs (calendar estimate, display only) ──────────────────────

describe("GET /api/finances — Money Lost inputs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.postTarget.findMany.mockResolvedValue([]);
    mocks.prisma.creatorPaymentOverride.findMany.mockResolvedValue([]);
  });

  it("keeps administrative master targets out of the calendar while retaining their earnings", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "own", dailyVideos: 2, accountIds: ["acct-own"] }),
      makeCampaign({ id: "replica", masterCampaignId: "template", dailyVideos: 1, accountIds: ["acct-replica"] }),
      makeCampaign({ id: "template", isMaster: true, dailyVideos: 51, accountIds: ["acct-template"] }),
      makeCampaign({ id: "paused", dailyVideos: 0, accountIds: [] }),
      makeCampaign({ id: "archived", dailyVideos: 4, archivedAt: new Date("2026-06-02T00:00:00Z"), accountIds: [] }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({ id: "pp-template", connectedAccountId: "acct-template", paymentPerVideoSnapshot: 10 }),
    ]);

    const body = await (await GET(getRequest())).json();
    expect(body.dealTargets.map((target: { campaignId: string }) => target.campaignId)).toEqual([
      "own", "replica", "paused", "archived",
    ]);
    expect(body.dealTargets.filter((target: { dailyVideos: number; archivedAt: string | null }) => target.dailyVideos > 0 && target.archivedAt === null)
      .reduce((sum: number, target: { dailyVideos: number }) => sum + target.dailyVideos, 0)).toBe(3);
    expect(body.summary.totalEarned).toBe(10);
  });

  it("serves each deal's daily target window and tags content rows with their deal", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({
        id: "camp-paid",
        name: "Paid",
        paymentPerVideo: 12,
        dailyVideos: 3,
        createdAt: new Date("2026-05-01T10:00:00Z"),
        accountIds: ["acct-1"],
      }),
      makeCampaign({
        id: "camp-free",
        name: "Free",
        paymentPerVideo: 0,
        dailyVideos: 0,
        archivedAt: new Date("2026-06-02T00:00:00Z"),
        accountIds: ["acct-2"],
      }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({ id: "pp-paid", connectedAccountId: "acct-1", paymentPerVideoSnapshot: 12 }),
      makePlatformPost({
        id: "pp-free",
        connectedAccountId: "acct-2",
        platformPostId: "ig-free",
        paymentPerVideoSnapshot: 0,
      }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();
    expect(body.dealTargets).toEqual([
      {
        campaignId: "camp-paid",
        dailyVideos: 3,
        createdAt: "2026-05-01T10:00:00.000Z",
        archivedAt: null,
        paymentPerVideo: 12,
        retainerEnabled: false,
        retainerAmount: null,
      },
      {
        campaignId: "camp-free",
        dailyVideos: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        archivedAt: "2026-06-02T00:00:00.000Z",
        paymentPerVideo: 0,
        retainerEnabled: false,
        retainerAmount: null,
      },
    ]);
    // The unpaid deal's post is hidden from `earnings` but still counts as
    // posted, so the calendar's per-day count and the target math agree.
    expect(
      body.contentRows.map((r: { campaignId: string }) => r.campaignId).sort(),
    ).toEqual(["camp-free", "camp-paid"]);
    // Display-only: the money totals are untouched by any of it.
    expect(body.summary.totalEarned).toBe(12);
  });

  it("serves dealTargets on the no-connected-accounts early return too", async () => {
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "camp-x", accountIds: [] }),
    ]);
    const body = await (await GET(getRequest())).json();
    expect(body.dealTargets).toHaveLength(1);
    expect(body.dealTargets[0].campaignId).toBe("camp-x");
  });

  it("serves Ripple's average per video only on the calendar's loss read", async () => {
    resetPlatformAvgCache();
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "camp-r", retainerEnabled: true, retainerAmount: 300, accountIds: ["acct-1"] }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost({ id: "pp-1", connectedAccountId: "acct-1", paymentPerVideoSnapshot: 12 }),
    ]);
    const plain = await (await GET(getRequest())).json();
    expect(plain).not.toHaveProperty("platformAvgPerVideo");
    expect(plain.dealTargets[0]).toMatchObject({ retainerEnabled: true, retainerAmount: 300 });
    const loss = await (await GET(getRequest({ lossRates: "1" }))).json();
    expect(loss.platformAvgPerVideo).toBe(12);
    // Display-only: the money totals are the same with or without it.
    expect(loss.summary.totalEarned).toBe(plain.summary.totalEarned);
    resetPlatformAvgCache();
  });

  it("the windowed loss read carries the creator's prior per-deal sums (narrow read)", async () => {
    resetPlatformAvgCache();
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "camp-p", accountIds: ["acct-1"] }),
    ]);
    const start = "2026-07-03T00:00:00.000Z";
    mocks.prisma.platformPost.findMany.mockImplementation(
      async (q: { where: { postedAt?: { lt?: Date } }; take?: number }) =>
        q.where.postedAt?.lt
          ? [makePlatformPost({ id: "old-1", connectedAccountId: "acct-1", paymentPerVideoSnapshot: 9 })]
          : [],
    );
    const body = await (await GET(getRequest({ lossRates: "1", start }))).json();
    expect(body.priorRates).toEqual({ "camp-p": { sum: 9, n: 1 } });
    type Q = { where: { postedAt?: { lt?: Date } }; select: Record<string, unknown> };
    const priorCall = (mocks.prisma.platformPost.findMany.mock.calls as unknown as [Q][])
      .map(([q]) => q)
      .find((q) => q.where.postedAt?.lt)!;
    expect(priorCall.where.postedAt!.lt!.toISOString()).toBe(start);
    // Narrow: no caption, media or other display columns.
    expect(priorCall.select).not.toHaveProperty("caption");
    expect(priorCall.select).not.toHaveProperty("mediaUrl");
    resetPlatformAvgCache();
  });

  it("a failed Ripple-average read never fails the loss read", async () => {
    resetPlatformAvgCache();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    authedSession();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      makeCampaign({ id: "camp-f", accountIds: ["acct-1"] }),
    ]);
    mocks.prisma.platformPost.findMany.mockImplementation(async (q: { take?: number }) => {
      if (q.take) throw new Error("statement timeout");
      return [makePlatformPost({ id: "pp-1", connectedAccountId: "acct-1", paymentPerVideoSnapshot: 12 })];
    });
    const res = await GET(getRequest({ lossRates: "1" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.platformAvgPerVideo).toBeNull();
    expect(body.dealTargets).toHaveLength(1);
    err.mockRestore();
    resetPlatformAvgCache();
  });
});
