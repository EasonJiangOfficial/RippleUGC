/**
 * End-to-end cross-brand LEAK guard for GET /api/brand/dashboard.
 *
 * Scenario (the Codex HIGH-severity finding): a creator ("shared-creator")
 * belongs to BOTH Brand A and Brand B. Each brand runs its own campaign on this
 * creator's own connected account, and the creator has synced PlatformPosts +
 * accrued earnings under each. Before the fix, Brand A's dashboard rolled the
 * creator's activity up by `userId` across ALL their campaigns — so Brand A saw
 * Brand B's campaign name, posts, views, and earnings (and vice-versa).
 *
 * This test wires a STATEFUL prisma mock that actually honors the brand-scope
 * where-clauses (`Campaign.brandId`, `connectedAccount.campaign.brandId`,
 * `ScheduledPost.campaign.brandId`). It then drives the real route + real
 * aggregation lanes and asserts Brand A's dashboard reflects ONLY Brand A's
 * campaign / posts / views / earnings — Brand B's never appear.
 *
 * A companion case proves the SAME shared creator + data, when read through the
 * org-dashboard with the COMMUNITY scope, still rolls up BOTH brands' campaigns
 * (the intentional coaching lens is unchanged).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

// ── Stateful in-memory dataset shared by the prisma mock ─────────────────────
// One creator on two brands. Each brand: a paying campaign + its own connected
// account + that account's PlatformPost.
const BRAND_A = "brand-a";
const BRAND_B = "brand-b";
const CREATOR = "shared-creator";

interface CampaignRow {
  id: string;
  userId: string;
  name: string;
  brandId: string | null;
  brandName: string | null;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: unknown;
  viewBonusMode: string;
  accountIds: string[];
}
interface AccountRow {
  id: string;
  userId: string;
  campaignId: string | null;
  brandId: string | null; // resolved campaign.brandId for filtering
}
interface PlatformPostRow {
  connectedAccountId: string;
  userId: string;
  accountBrandId: string | null;
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  mediaUrl: string | null;
  caption: string | null;
  platformPostId: string;
}

const NOW = new Date();

const CAMPAIGNS: CampaignRow[] = [
  {
    id: "camp-a",
    userId: CREATOR,
    name: "Brand A · Spring",
    brandId: BRAND_A,
    brandName: "Brand A Co",
    paymentPerVideo: 100,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "MAX",
    accountIds: ["acc-a"],
  },
  {
    id: "camp-b",
    userId: CREATOR,
    name: "Brand B · Holiday",
    brandId: BRAND_B,
    brandName: "Brand B Co",
    paymentPerVideo: 500,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "MAX",
    accountIds: ["acc-b"],
  },
];
const ACCOUNTS: AccountRow[] = [
  { id: "acc-a", userId: CREATOR, campaignId: "camp-a", brandId: BRAND_A },
  { id: "acc-b", userId: CREATOR, campaignId: "camp-b", brandId: BRAND_B },
];
const POSTS: PlatformPostRow[] = [
  // Brand A: 1 post, 1,000 views → $100 accrued spend.
  {
    connectedAccountId: "acc-a",
    userId: CREATOR,
    accountBrandId: BRAND_A,
    platform: "INSTAGRAM",
    viewCount: 1000,
    likeCount: 10,
    commentCount: 1,
    postedAt: NOW,
    mediaUrl: "https://cdn/a.jpg",
    caption: "Brand A clip",
    platformPostId: "pp-a",
  },
  // Brand B: 1 viral post, 9,000,000 views → $500 accrued spend. MUST NOT leak.
  {
    connectedAccountId: "acc-b",
    userId: CREATOR,
    accountBrandId: BRAND_B,
    platform: "TIKTOK",
    viewCount: 9_000_000,
    likeCount: 999,
    commentCount: 99,
    postedAt: NOW,
    mediaUrl: "https://cdn/b.jpg",
    caption: "Brand B viral",
    platformPostId: "pp-b",
  },
];

/** Resolve a possibly-nested brand filter from a where clause. */
function brandFilterFrom(where: Record<string, unknown> | undefined): string | undefined {
  if (!where) return undefined;
  // Campaign-direct.
  if (typeof where.brandId === "string") return where.brandId;
  // ScheduledPost.campaign.brandId.
  const campaign = where.campaign as { brandId?: string } | undefined;
  if (campaign?.brandId) return campaign.brandId;
  // PlatformPost via connectedAccount.campaign.brandId.
  const ca = where.connectedAccount as { campaign?: { brandId?: string } } | undefined;
  if (ca?.campaign?.brandId) return ca.campaign.brandId;
  // PostTarget via scheduledPost.campaign.brandId.
  const sp = where.scheduledPost as { campaign?: { brandId?: string } } | undefined;
  if (sp?.campaign?.brandId) return sp.campaign.brandId;
  return undefined;
}

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn(), findFirst: vi.fn() },
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  postTarget: { findMany: vi.fn() },
  // @handle decoration for the TOP leaderboard rows (attachLeaderboardAccounts).
  connectedAccount: { findMany: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) => (url ? `proxied:${url}` : null),
}));

import { GET } from "@/app/api/brand/dashboard/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/dashboard");
}

beforeEach(() => {
  vi.clearAllMocks();

  mockRequireBrandSession.mockResolvedValue({
    userId: BRAND_A,
    brandId: BRAND_A,
    teamRole: "OWNER" as const,
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue({
    orgType: "BRAND",
    brandName: "Brand A Co",
    name: null,
  });

  // Membership: the shared creator is a member of Brand A.
  mockPrisma.brandMembership.findMany.mockImplementation((args: { where: { brandId: string } }) =>
    Promise.resolve(
      args.where.brandId === BRAND_A
        ? [{ creatorId: CREATOR, joinedAt: NOW }]
        : [],
    ),
  );

  mockPrisma.user.findMany.mockResolvedValue([
    { id: CREATOR, name: "Shared Creator", image: null },
  ]);

  // Campaign.findMany — honor brandId + paymentPerVideo filters; project the
  // connectedAccounts shape the earnings/rate lanes select.
  mockPrisma.campaign.findMany.mockImplementation(
    (args: { where: Record<string, unknown> }) => {
      const brand = brandFilterFrom(args.where);
      const wantsPaying =
        (args.where.paymentPerVideo as { not?: unknown } | undefined)?.not === null;
      const rows = CAMPAIGNS.filter((c) => {
        if (brand && c.brandId !== brand) return false;
        if (wantsPaying && c.paymentPerVideo == null) return false;
        return true;
      }).map((c) => ({
        userId: c.userId,
        name: c.name,
        brandId: c.brandId,
        brand: c.brandId ? { brandName: c.brandName, name: null } : null,
        paymentPerVideo: c.paymentPerVideo,
        basePayMinViews: c.basePayMinViews,
        viewBonuses: c.viewBonuses,
        viewBonusMode: c.viewBonusMode,
        connectedAccounts: c.accountIds.map((id) => ({ id })),
      }));
      return Promise.resolve(rows);
    },
  );

  // The empty-state "most recent post" read: series-free, so a null answer
  // cannot move any number this test asserts on.
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);

  // PlatformPost.findMany — honor the connectedAccount.campaign.brandId filter,
  // plus an explicit `connectedAccountId in [...]` (the earnings lane's 2nd query).
  mockPrisma.platformPost.findMany.mockImplementation(
    (args: { where: Record<string, unknown> }) => {
      const brand = brandFilterFrom(args.where);
      const ca = args.where.connectedAccount as
        | { userId?: { in: string[] } }
        | undefined;
      const accIn = (args.where.connectedAccountId as { in?: string[] } | undefined)?.in;
      const rows = POSTS.filter((p) => {
        if (brand && p.accountBrandId !== brand) return false;
        if (ca?.userId?.in && !ca.userId.in.includes(p.userId)) return false;
        if (accIn && !accIn.includes(p.connectedAccountId)) return false;
        return true;
      }).map((p) => ({
        // The real select always carries the row id; groupSameVideo keys on it.
        id: p.platformPostId,
        platformPostId: p.platformPostId,
        platform: p.platform,
        mediaUrl: p.mediaUrl,
        caption: p.caption,
        viewCount: p.viewCount,
        likeCount: p.likeCount,
        commentCount: p.commentCount,
        postedAt: p.postedAt,
        connectedAccountId: p.connectedAccountId,
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        connectedAccount: { userId: p.userId },
        unifiedVideoLink: null,
      }));
      return Promise.resolve(rows);
    },
  );

  // Campaign.findFirst — the brand-variant single-campaign name resolver. Honor
  // the brandId filter so Brand A only ever resolves Brand A's campaign name.
  mockPrisma.campaign.findFirst.mockImplementation(
    (args: { where: { brandId?: string } }) => {
      const match = CAMPAIGNS.find((c) => c.brandId === args.where.brandId);
      return Promise.resolve(match ? { name: match.name } : null);
    },
  );

  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/dashboard · cross-brand leak (shared creator)", () => {
  it("Brand A sees ONLY Brand A's views/earnings for a creator shared with Brand B", async () => {
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    // Members table: the creator's totals reflect ONLY Brand A's 1,000-view post.
    const member = body.members.find(
      (m: { creatorId: string }) => m.creatorId === CREATOR,
    );
    expect(member).toBeDefined();
    expect(member.totalViews).toBe(1000); // NOT 9,001,000
    expect(member.videoCount).toBe(1);
    // Accrued spend is Brand A's $100 — NEVER Brand B's $500.
    expect(member.totalEarnings).toBe(100);

    // Hero KPIs reconcile to Brand A only.
    expect(body.hero.totalEarnings).toBe(100);
    expect(body.hero.totalViews).toBe(1000);
    expect(body.totalViews).toBe(1000);
    expect(body.hero.totalVideos).toBe(1);
  });

  it("Brand A's content surface never shows Brand B's viral post", async () => {
    const res = await GET(req());
    const body = await res.json();

    const captions = body.content.topVideos.map((v: { caption: string | null }) => v.caption);
    expect(captions).toContain("Brand A clip");
    expect(captions).not.toContain("Brand B viral");

    // The 9M-view TikTok must not show up anywhere in the content totals.
    const totalContentViews = body.content.platformViews.reduce(
      (sum: number, s: { views: number }) => sum + s.views,
      0,
    );
    expect(totalContentViews).toBe(1000);
    const tiktok = body.content.platformViews.find(
      (s: { platform: string }) => s.platform === "TIKTOK",
    );
    expect(tiktok.views).toBe(0);
  });

  it("Brand A's campaign breakdown lists only Brand A's campaign", async () => {
    // ScheduledPost attribution feeds the campaigns lane; give each brand one
    // PUBLISHED post, then prove only Brand A's survives the brand-scope filter.
    mockPrisma.scheduledPost.findMany.mockImplementation(
      (args: { where: Record<string, unknown> }) => {
        const brand = brandFilterFrom(args.where);
        const all = [
          {
            userId: CREATOR,
            updatedAt: NOW, // selected by the timeSeries lane (shares this mock)
            campaign: {
              name: "Brand A · Spring",
              brandId: BRAND_A,
              brand: { brandName: "Brand A Co", name: null },
              paymentPerVideo: 100,
              basePayMinViews: 0,
              viewBonuses: null,
              viewBonusMode: "MAX",
            },
            targets: [
              { platformPost: { viewCount: 1000, manualEarningsOverride: null, excludeFromEarnings: false, unifiedVideoLink: null } },
            ],
          },
          {
            userId: CREATOR,
            updatedAt: NOW,
            campaign: {
              name: "Brand B · Holiday",
              brandId: BRAND_B,
              brand: { brandName: "Brand B Co", name: null },
              paymentPerVideo: 500,
              basePayMinViews: 0,
              viewBonuses: null,
              viewBonusMode: "MAX",
            },
            targets: [
              { platformPost: { viewCount: 9_000_000, manualEarningsOverride: null, excludeFromEarnings: false, unifiedVideoLink: null } },
            ],
          },
        ];
        return Promise.resolve(brand ? all.filter((p) => p.campaign.brandId === brand) : all);
      },
    );

    const res = await GET(req());
    const body = await res.json();

    const names = body.campaigns.performance.map((r: { campaign: string }) => r.campaign);
    expect(names).toEqual(["Brand A · Spring"]);
    expect(names).not.toContain("Brand B · Holiday");

    const brands = body.campaigns.brands.map((b: { brand: string }) => b.brand);
    expect(brands).toEqual(["Brand A Co"]);
    expect(brands).not.toContain("Brand B Co");

    // The Brand A campaign earnings = $100, not Brand B's $500.
    expect(body.campaigns.performance[0].earnings).toBe(100);
    expect(body.campaigns.performance[0].views).toBe(1000);
  });
});

describe("org-dashboard · COMMUNITY scope unchanged (rolls up BOTH brands)", () => {
  it("community scope still aggregates the shared creator across ALL campaigns", async () => {
    // Re-drive the SAME dataset through the shared builder with the default
    // (community) scope — the coaching lens must still see both brands.
    const { buildOrgDashboard } = await import("@/lib/dashboard/org-dashboard");
    // Community org membership lookup keys on the org id we pass below.
    mockPrisma.brandMembership.findMany.mockImplementation(
      (args: { where: { brandId: string } }) =>
        Promise.resolve(
          args.where.brandId === "community-x"
            ? [{ creatorId: CREATOR, joinedAt: NOW }]
            : [],
        ),
    );

    const data = await buildOrgDashboard("community-x", "Coaching Co", "30d");

    const member = data.members.find((m) => m.creatorId === CREATOR);
    expect(member).toBeDefined();
    // BOTH posts roll up: 1,000 + 9,000,000 views, 2 videos.
    expect(member!.totalViews).toBe(9_001_000);
    expect(member!.videoCount).toBe(2);
    // Earnings span BOTH campaigns: $100 + $500.
    expect(member!.totalEarnings).toBe(600);
    expect(data.hero.totalViews).toBe(9_001_000);
    expect(data.hero.totalEarnings).toBe(600);
  });
});
