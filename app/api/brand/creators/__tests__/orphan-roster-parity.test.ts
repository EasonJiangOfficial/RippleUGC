/**
 * ROSTER ↔ DETAIL PARITY over the brand DISPLAY account lens.
 *
 * Production (brand "Axle Platform"): Jeremy Breaux's roster card printed
 * "0 videos · 0 views" while the handle chips still rendered and one click
 * into detail showed "Total Videos 355 · Total Views 2,129". Two surfaces,
 * two predicates:
 *   - GET /api/brand/creators        chips → orgVisibleAccountWhere (wide)
 *   - GET /api/brand/creators        numbers → aggregateMemberViewStats(..., brandId)
 *     which pins connectedAccount.campaign.brandId (Prisma cannot traverse a
 *     NULL campaignId, so every campaignless account contributes zero)
 *   - GET /api/brand/creators/[id]   chips AND numbers → memberVisibleAccountWhere
 *
 * Both roster reads now build their `where` from the SAME exported display
 * lens, and this test pins the parity.
 *
 * HOW IT TESTS: both REAL route handlers run against ONE shared fixture
 * universe of ConnectedAccount + PlatformPost rows, and the fake prisma
 * EVALUATES each route's own `where` against that universe
 * (lib/brand/__tests__/account-where-eval.ts). Nothing here asserts on a
 * canned `mockResolvedValue` — a route that ignored its own predicate could
 * not pass. That matters because #1155's tests DID pass: they asserted the
 * literal (wrong) predicate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  selectAccounts,
  selectPostIds,
  type LensAccount,
  type LensPost,
} from "@/lib/brand/__tests__/account-where-eval";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    brandMembership: { findMany: vi.fn(), findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    payment: { groupBy: vi.fn(), findMany: vi.fn(), aggregate: vi.fn() },
    portfolio: { findMany: vi.fn() },
    progressLogEntry: { findMany: vi.fn() },
    // Detail "now" facts (lib/org/creator-now.ts) — not under test here.
    creatorTrendAlert: { findMany: vi.fn() },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
const mockPostedInLastDays = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 0));
// The hero's "n videos in 7d" is the daily target calendar's own counter
// (lib/org/daily-target-calendar.ts, tested there with its own reads).
vi.mock("@/lib/org/daily-target-calendar", () => ({
  loadPostedInLastDays: (...a: unknown[]) => mockPostedInLastDays(...a),
}));
// Detail "now" facts read the roadmap; not under test here.
vi.mock("@/lib/community/roadmap", async (orig) => ({
  ...(await orig<typeof import("@/lib/community/roadmap")>()),
  getMemberRoadmapProgressForLeader: vi.fn(async () => null),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET as ROSTER_GET } from "@/app/api/brand/creators/route";
import { GET as DETAIL_GET } from "@/app/api/brand/creators/[id]/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const OTHER_BRAND_ID = "brand-2";
const MEMBER = "creator-jeremy";

const LIVE = null;
const GONE = new Date("2026-01-01T00:00:00Z");

/**
 * The member's accounts. `acc-unattached` is the Jeremy Breaux shape: a live
 * Post-for-Me connect never assigned to a campaign — 355 synced posts that
 * the canonical campaign.brandId pin counted as zero.
 */
const ACCOUNTS: LensAccount[] = [
  {
    id: "acc-unattached",
    userId: MEMBER,
    platform: "INSTAGRAM",
    username: "jeremy.ig",
    platformUserId: "ig-1",
    disconnectedAt: LIVE,
    campaignId: null,
    campaign: null,
  },
  {
    id: "acc-brand",
    userId: MEMBER,
    platform: "TIKTOK",
    username: "jeremy.tt",
    platformUserId: "tt-1",
    disconnectedAt: LIVE,
    campaignId: "camp-brand",
    campaign: { id: "camp-brand", name: "Brand One", brandId: BRAND_ID },
  },
  {
    id: "acc-personal",
    userId: MEMBER,
    platform: "YOUTUBE",
    username: "jeremy.yt",
    platformUserId: "yt-1",
    disconnectedAt: LIVE,
    campaignId: "camp-personal",
    campaign: { id: "camp-personal", name: "My Own", brandId: null },
  },
  {
    id: "acc-other-brand",
    userId: MEMBER,
    platform: "FACEBOOK",
    username: "jeremy.fb",
    platformUserId: "fb-1",
    disconnectedAt: LIVE,
    campaignId: "camp-other",
    campaign: { id: "camp-other", name: "Rival", brandId: OTHER_BRAND_ID },
  },
  {
    id: "acc-dead",
    userId: MEMBER,
    platform: "INSTAGRAM",
    username: "jeremy.old",
    platformUserId: "ig-old",
    disconnectedAt: GONE,
    campaignId: null,
    campaign: null,
  },
  {
    id: "acc-other-member",
    userId: "creator-b",
    platform: "INSTAGRAM",
    username: "other.person",
    platformUserId: "ig-2",
    disconnectedAt: LIVE,
    campaignId: null,
    campaign: null,
  },
];

function post(
  id: string,
  connectedAccountId: string,
  viewCount: number,
): LensPost {
  const acc = ACCOUNTS.find((a) => a.id === connectedAccountId)!;
  return {
    id,
    platformPostId: `plat-${id}`,
    connectedAccountId,
    platform: acc.platform,
    viewCount,
    mediaUrl: `https://cdn/${id}.jpg`,
    permalinkUrl: `https://example.com/${id}`,
    postedAt: new Date("2026-07-20T00:00:00Z"),
    markedIrrelevantAt: null,
    unifiedVideoId: null,
  };
}

const POSTS: LensPost[] = [
  post("p-un-1", "acc-unattached", 100),
  post("p-un-2", "acc-unattached", 200),
  post("p-un-3", "acc-unattached", 300),
  post("p-brand-1", "acc-brand", 10),
  post("p-brand-2", "acc-brand", 20),
  post("p-personal-1", "acc-personal", 5),
  post("p-other-1", "acc-other-brand", 9_000),
  post("p-dead-1", "acc-dead", 7_000),
  post("p-other-member-1", "acc-other-member", 50),
];

const DISPLAY_VIEWS = 635;
const DISPLAY_VIDEOS = 6;
const UNATTACHED_VIEWS = 600;

function shapeAccount(a: LensAccount) {
  return {
    id: a.id,
    userId: a.userId,
    platform: a.platform,
    username: a.username,
    platformUserId: a.platformUserId ?? null,
    campaignId: a.campaignId,
    campaign: a.campaign
      ? { id: a.campaign.id ?? a.campaignId, name: a.campaign.name ?? "Campaign" }
      : null,
    disconnectedAt: a.disconnectedAt,
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
  };
}

function shapePost(p: LensPost) {
  const acc = ACCOUNTS.find((a) => a.id === p.connectedAccountId)!;
  return {
    id: p.id,
    platformPostId: p.platformPostId,
    connectedAccountId: p.connectedAccountId,
    platform: p.platform,
    viewCount: p.viewCount,
    mediaUrl: p.mediaUrl,
    permalinkUrl: p.permalinkUrl ?? null,
    postedAt: p.postedAt,
    markedIrrelevantAt: p.markedIrrelevantAt,
    unifiedVideoLink: p.unifiedVideoId
      ? { unifiedVideoId: p.unifiedVideoId }
      : null,
    connectedAccount: { userId: acc.userId, username: acc.username },
  };
}

function membershipRow(creatorId: string, name: string) {
  return {
    creatorId,
    joinedAt: new Date("2026-01-01T00:00:00Z"),
    portfolioUrl: null,
    status: null,
    trackerLight: null,
    trackerStartDate: null,
    trackerMilestone: null,
    trackerNotes: null,
    trackerPhase: null,
    creator: {
      id: creatorId,
      name,
      email: `${creatorId}@example.test`,
      image: null,
      creatorHeadline: null,
      creatorBio: null,
      marketplaceSlug: null,
      role: "CREATOR",
      marketplaceHidden: false,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-brand",
    brandId: BRAND_ID,
    userId: BRAND_ID,
  });
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.user.findMany.mockResolvedValue([]);
  mocks.prisma.portfolio.findMany.mockResolvedValue([]);
  mocks.prisma.progressLogEntry.findMany.mockResolvedValue([]);
  mocks.prisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mocks.prisma.payment.groupBy.mockResolvedValue([]);
  mocks.prisma.payment.findMany.mockResolvedValue([]);
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

  mocks.prisma.brandMembership.findMany.mockResolvedValue([
    membershipRow(MEMBER, "Jeremy Breaux"),
    membershipRow("creator-b", "Other Person"),
  ]);
  mocks.prisma.brandMembership.findUnique.mockResolvedValue(
    membershipRow(MEMBER, "Jeremy Breaux"),
  );

  mocks.prisma.connectedAccount.findMany.mockImplementation(
    (args: { where?: unknown }) =>
      Promise.resolve(selectAccounts(ACCOUNTS, args?.where).map(shapeAccount)),
  );
  mocks.prisma.platformPost.findMany.mockImplementation(
    (args: { where?: unknown }) => {
      const ids = new Set(selectPostIds(ACCOUNTS, POSTS, args?.where));
      return Promise.resolve(
        POSTS.filter((p) => ids.has(p.id)).map(shapePost),
      );
    },
  );
});

interface Chip {
  platform: string;
  username: string;
}

function chips(accounts: { platform: string; username: string }[]): Chip[] {
  return accounts
    .map((a) => ({ platform: a.platform, username: a.username }))
    .sort((x, y) =>
      `${x.platform}${x.username}`.localeCompare(`${y.platform}${y.username}`),
    );
}

async function rosterRow() {
  const res = await ROSTER_GET(
    new NextRequest("http://localhost/api/brand/creators"),
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  const row = body.creators.find((c: { id: string }) => c.id === MEMBER);
  expect(row, "roster must include the member").toBeTruthy();
  return row;
}

async function detailPayload() {
  const res = await DETAIL_GET(
    new NextRequest(`http://localhost/api/brand/creators/${MEMBER}`),
    { params: Promise.resolve({ id: MEMBER }) },
  );
  expect(res.status).toBe(200);
  return res.json();
}

describe("brand roster ↔ detail parity over the display account lens", () => {
  it("counts campaignless posts on the roster the same way the chips show the handle", async () => {
    const row = await rosterRow();

    expect(chips(row.accounts)).toContainEqual({
      platform: "INSTAGRAM",
      username: "jeremy.ig",
    });
    // The canonical pin would have printed 30 views (brand campaign only)
    // and dropped the 600 on the campaignless account the chip still showed.
    expect(row.totalViews).toBe(DISPLAY_VIEWS);
    expect(row.videoCount).toBe(DISPLAY_VIDEOS);
    expect(row.totalViews).toBeGreaterThan(UNATTACHED_VIEWS - 1);
  });

  it("shows the same handle chips on the roster as on the detail page", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    expect(chips(detail.creator.accounts)).toEqual(chips(row.accounts));
    expect(row.platforms).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    expect(detail.creator.platforms).toEqual(row.platforms);
    expect(detail.creator.connectedAccountCount).toBe(row.connectedAccountCount);
  });

  it("does not render 0 videos / 0 views on the roster for a member the chips credit", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    expect(row.totalViews).toBe(DISPLAY_VIEWS);
    expect(detail.creator.totalViews).toBe(row.totalViews);
    expect(detail.creator.videoCount).toBe(row.videoCount);
    expect(row.videoCount).toBeGreaterThan(0);
    expect(detail.topVideos.length).toBe(row.videoCount);
  });

  it("counts one media synced under two providers once on roster and detail", async () => {
    // Same IG media seen through a second provider's account (#1496 shape).
    ACCOUNTS.push({ ...ACCOUNTS[0], id: "acc-unattached-dup" });
    POSTS.push({
      ...post("p-un-1-dup", "acc-unattached-dup", 100),
      platformPostId: "plat-p-un-1",
    });
    try {
      const row = await rosterRow();
      const detail = await detailPayload();

      expect(row.totalViews).toBe(DISPLAY_VIEWS);
      expect(row.videoCount).toBe(DISPLAY_VIDEOS);
      expect(detail.creator.totalViews).toBe(row.totalViews);
      expect(detail.creator.videoCount).toBe(row.videoCount);
      expect(detail.topVideos.length).toBe(row.videoCount);
    } finally {
      ACCOUNTS.pop();
      POSTS.pop();
    }
  });

  it("excludes another brand's campaign and disconnected accounts from both surfaces", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    expect(row.platforms).not.toContain("FACEBOOK");
    expect(detail.creator.platforms).not.toContain("FACEBOOK");
    expect(chips(row.accounts).some((c) => c.username === "jeremy.old")).toBe(
      false,
    );
    expect(row.totalViews).toBe(DISPLAY_VIEWS);
    expect(detail.creator.totalViews).toBe(DISPLAY_VIEWS);
    expect(detail.viewsPerPlatform.facebook).toBe(0);
  });

  it("scopes the roster's chips and numbers per member — no cross-member bleed", async () => {
    const res = await ROSTER_GET(
      new NextRequest("http://localhost/api/brand/creators"),
    );
    const body = await res.json();
    const other = body.creators.find(
      (c: { id: string }) => c.id === "creator-b",
    );
    expect(chips(other.accounts)).toEqual([
      { platform: "INSTAGRAM", username: "other.person" },
    ]);
    expect(other.totalViews).toBe(50);
    expect(other.videoCount).toBe(1);
    const row = body.creators.find((c: { id: string }) => c.id === MEMBER);
    expect(
      chips(row.accounts).some((c: Chip) => c.username === "other.person"),
    ).toBe(false);
  });

  it("the roster stats query uses the same display-lens where as the chip query", async () => {
    await ROSTER_GET(new NextRequest("http://localhost/api/brand/creators"));

    const chipWhere = mocks.prisma.connectedAccount.findMany.mock.calls[0][0]
      .where;
    const statsWhere = mocks.prisma.platformPost.findMany.mock.calls.find(
      (call) =>
        (call[0] as { where?: { connectedAccount?: unknown } } | undefined)
          ?.where?.connectedAccount !== undefined,
    )?.[0].where.connectedAccount;

    expect(statsWhere).toEqual(chipWhere);
    const admitted = selectAccounts(ACCOUNTS, chipWhere).map((a) => a.id);
    expect(admitted).toEqual([
      "acc-unattached",
      "acc-brand",
      "acc-personal",
      "acc-other-member",
    ]);
  });
});
