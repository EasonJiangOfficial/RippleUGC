/**
 * ROSTER ↔ DETAIL PARITY over the community account lens (the #1155 regression).
 *
 * The reported symptom: the community roster advertised Ryan Soto with an
 * `@ryan.abdiell` Instagram chip and platform count 1, and clicking through to
 * his detail page rendered no platform glyph, no handle and 0 videos. Two
 * surfaces, two hand-copied predicates:
 *   - GET /api/community/creators          → `{ userId: { in }, disconnectedAt: null }`
 *   - GET /api/community/creators/[id]     → …plus #1155's `campaignId: { not: null }`
 * so an account with no campaign appeared on one screen and vanished on the
 * other. Both now build their `where` from the SAME exported lens
 * (lib/brand/member-visibility.ts), and this test pins the parity.
 *
 * HOW IT TESTS: both REAL route handlers run against ONE shared fixture universe
 * of ConnectedAccount + PlatformPost rows, and the fake prisma EVALUATES each
 * route's own `where` against that universe (lib/brand/__tests__/
 * account-where-eval.ts). Nothing here asserts on a canned `mockResolvedValue`
 * — a route that ignored its own predicate could not pass. That matters
 * because #1155's tests DID pass: they asserted the literal (wrong) predicate.
 *
 * Only prisma + the leader guard + the image resolver are mocked; the real
 * `aggregateMembers`, `aggregateMemberViewStats`, `buildProfileUrlMap`,
 * `getMarketplaceAbout` and `getPublicProfileUrls` run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  selectAccounts,
  selectPostIds,
  type LensAccount,
  type LensPost,
} from "@/lib/brand/__tests__/account-where-eval";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Where-evaluating fake Prisma ────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn(), findUnique: vi.fn() },
  user: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
  progressLogEntry: { findMany: vi.fn() },
  // Detail "now" facts (lib/org/creator-now.ts) — not under test here.
  creatorTrendAlert: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
const mockPostedInLastDays = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 0));
// The hero's "n videos in 7d" is the daily target calendar's own counter
// (lib/org/daily-target-calendar.ts, tested there with its own reads).
vi.mock("@/lib/org/daily-target-calendar", () => ({
  loadPostedInLastDays: (...a: unknown[]) => mockPostedInLastDays(...a),
}));
// The editable deal subset (`dealTerms`) is lib/org/member-deal-edit.ts's
// read, tested there against its own where; here it only rides the payload.
const mockCoachEditableDeals = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<unknown[]> => []));
vi.mock("@/lib/org/member-deal-edit", () => ({
  coachEditableDeals: (...a: unknown[]) => mockCoachEditableDeals(...a),
  coachArchivedDeals: async () => [],
}));
// Likewise the linkable deal set (`activeDeals`), lib/org/member-account-edit.ts's.
vi.mock("@/lib/org/member-account-edit", async (orig) => ({
  ...(await orig<typeof import("@/lib/org/member-account-edit")>()),
  coachActiveDeals: async () => [],
  coachArchivedBrandDeals: async () => [],
}));

// Detail "now" facts read the roadmap; not under test here.
vi.mock("@/lib/community/roadmap", async (orig) => ({
  ...(await orig<typeof import("@/lib/community/roadmap")>()),
  getMemberRoadmapProgressForLeader: vi.fn(async () => null),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET as ROSTER_GET } from "@/app/api/community/creators/route";
import { GET as DETAIL_GET } from "@/app/api/community/creators/[id]/route";
import { NextRequest } from "next/server";

const COMMUNITY_ID = "community-A";
const MEMBER = "creator-a";

/**
 * The member's accounts. `acc-unattached` is the shape #1155 broke: a live
 * Post-for-Me connect never assigned to a campaign — the normal state of 53
 * live production accounts, NOT a "past/unattached social".
 */
const ACCOUNTS: LensAccount[] = [
  {
    id: "acc-unattached",
    userId: MEMBER,
    platform: "INSTAGRAM",
    username: "ryan.abdiell",
    platformUserId: "ig-1",
    disconnectedAt: null,
    campaignId: null,
    campaign: null,
  },
  {
    id: "acc-campaign",
    userId: MEMBER,
    platform: "TIKTOK",
    username: "ryan.tt",
    platformUserId: "tt-1",
    disconnectedAt: null,
    campaignId: "camp-1",
    campaign: { id: "camp-1", name: "Camp One", brandId: "brand-x" },
  },
  // Genuinely an orphan: soft-disconnected. Must appear on NEITHER surface.
  {
    id: "acc-dead",
    userId: MEMBER,
    platform: "YOUTUBE",
    username: "ryan.yt",
    platformUserId: "UCdead",
    disconnectedAt: new Date("2026-01-01T00:00:00Z"),
    campaignId: null,
    campaign: null,
  },
  // Another member's account — proves the roster's `in` scoping still holds.
  {
    id: "acc-other-member",
    userId: "creator-b",
    platform: "INSTAGRAM",
    username: "other.person",
    platformUserId: "ig-2",
    disconnectedAt: null,
    campaignId: null,
    campaign: null,
  },
];

function post(
  id: string,
  accountId: string,
  platform: string,
  viewCount: number,
): LensPost {
  return {
    id,
    platformPostId: `plat-${id}`,
    connectedAccountId: accountId,
    platform,
    viewCount,
    mediaUrl: `https://cdn/${id}.jpg`,
    permalinkUrl: `https://example.com/${id}`,
    postedAt: new Date("2026-07-20T00:00:00Z"),
    markedIrrelevantAt: null,
    unifiedVideoId: null,
  };
}

/** 600 views on the unattached account, 50 on the campaign one. */
const POSTS: LensPost[] = [
  post("p-un-1", "acc-unattached", "INSTAGRAM", 100),
  post("p-un-2", "acc-unattached", "INSTAGRAM", 200),
  post("p-un-3", "acc-unattached", "INSTAGRAM", 300),
  post("p-camp-1", "acc-campaign", "TIKTOK", 50),
  // On the disconnected account — must never be counted.
  post("p-dead-1", "acc-dead", "YOUTUBE", 999),
];

/** Superset row: every lane's `select` is a subset of these fields. */
function shapeAccount(a: LensAccount) {
  return {
    id: a.id,
    userId: a.userId,
    platform: a.platform,
    username: a.username,
    platformUserId: a.platformUserId ?? null,
    campaignId: a.campaignId,
    campaign: a.campaign
      ? { id: a.campaign.id ?? null, name: a.campaign.name ?? null }
      : null,
    disconnectedAt: a.disconnectedAt,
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

const leaderOk = {
  userId: "leader-1",
  communityId: COMMUNITY_ID,
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  opportunitiesEnabled: true,
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);

  // Roster fan-out carries `take`; getCommunityMemberIds does not; the
  // membership `select` read (portfolio/tracker) is keyed by creatorId.
  mockPrisma.brandMembership.findMany.mockImplementation((args: any) => {
    if (args?.select?.portfolioUrl) {
      return Promise.resolve([
        { creatorId: MEMBER, portfolioUrl: null, status: null },
        { creatorId: "creator-b", portfolioUrl: null, status: null },
      ]);
    }
    return Promise.resolve([{ creatorId: MEMBER }, { creatorId: "creator-b" }]);
  });
  mockPrisma.brandMembership.findUnique.mockResolvedValue({
    joinedAt: new Date("2026-06-01T00:00:00Z"),
  });
  mockPrisma.user.findMany.mockResolvedValue([
    { id: MEMBER, name: "Ryan Soto", image: null, marketplaceSlug: null, role: "CREATOR", marketplaceHidden: false, creatorHeadline: null, creatorBio: null },
    { id: "creator-b", name: "Other Person", image: null, marketplaceSlug: null, role: "CREATOR", marketplaceHidden: false, creatorHeadline: null, creatorBio: null },
  ]);
  mockPrisma.campaign.findMany.mockResolvedValue([
    {
      userId: MEMBER,
      name: "Camp One",
      brandId: "brand-x",
      brand: { brandName: "Brand X", name: null },
    },
  ]);
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
  mockPrisma.progressLogEntry.findMany.mockResolvedValue([]);
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

  // The two calls under test: each route's OWN `where`, evaluated for real.
  mockPrisma.connectedAccount.findMany.mockImplementation((args: any) =>
    Promise.resolve(selectAccounts(ACCOUNTS, args?.where).map(shapeAccount)),
  );
  mockPrisma.platformPost.findMany.mockImplementation((args: any) => {
    const ids = new Set(selectPostIds(ACCOUNTS, POSTS, args?.where));
    return Promise.resolve(POSTS.filter((p) => ids.has(p.id)).map(shapePost));
  });
});

interface Chip {
  platform: string;
  username: string;
}

function chips(accounts: { platform: string; username: string }[]): Chip[] {
  return accounts
    .map((a) => ({ platform: a.platform, username: a.username }))
    .sort((x, y) => `${x.platform}${x.username}`.localeCompare(`${y.platform}${y.username}`));
}

async function rosterRow() {
  const res = await ROSTER_GET();
  expect(res.status).toBe(200);
  const body = await res.json();
  const row = body.creators.find((c: any) => c.creatorId === MEMBER);
  expect(row, "roster must include the member").toBeTruthy();
  return row;
}

async function detailPayload() {
  const res = await DETAIL_GET(
    new NextRequest(`http://localhost/api/community/creators/${MEMBER}`),
    { params: Promise.resolve({ id: MEMBER }) },
  );
  expect(res.status).toBe(200);
  return res.json();
}

describe("community roster ↔ detail parity over the account lens (#1155)", () => {
  it("shows the same platform chips on the roster as on the detail page", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    // The regression: roster said INSTAGRAM+TIKTOK, detail rendered TIKTOK only.
    expect(row.platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(detail.creator.platforms).toEqual(row.platforms);
    expect(detail.creator.connectedAccountCount).toBe(row.connectedAccountCount);
  });

  it("shows the same handle chips, including the campaign-less account", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    expect(chips(detail.creator.accounts)).toEqual(chips(row.accounts));
    // The exact chip from the bug report must be on BOTH surfaces.
    expect(chips(row.accounts)).toContainEqual({
      platform: "INSTAGRAM",
      username: "ryan.abdiell",
    });
    expect(chips(detail.creator.accounts)).toContainEqual({
      platform: "INSTAGRAM",
      username: "ryan.abdiell",
    });
  });

  it("does not render a 0-video detail page for a member the roster credits", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    expect(row.totalViews).toBe(650);
    expect(detail.creator.totalViews).toBe(row.totalViews);
    expect(detail.creator.videoCount).toBe(row.videoCount);
    expect(detail.creator.videoCount).toBeGreaterThan(0);
    expect(detail.topVideos.length).toBe(row.videoCount);
  });

  it("keeps the detail page internally consistent: per-platform views sum to the headline", async () => {
    const detail = await detailPayload();
    const perPlatform = Object.values(
      detail.viewsPerPlatform as Record<string, number>,
    ).reduce((a, b) => a + b, 0);
    // #1155 left the headline on the community-wide rollup while the charts
    // read a narrower lens: 650 total views over a 50-view donut.
    expect(perPlatform).toBe(detail.creator.totalViews);
    expect(detail.viewsPerPlatform.instagram).toBe(600);
    expect(detail.viewsPerPlatform.tiktok).toBe(50);
  });

  it("excludes the genuinely orphaned (disconnected) account from both surfaces", async () => {
    const row = await rosterRow();
    const detail = await detailPayload();

    expect(row.platforms).not.toContain("YOUTUBE");
    expect(detail.creator.platforms).not.toContain("YOUTUBE");
    expect(detail.viewsPerPlatform.youtube).toBe(0);
    // The disconnected account's 999 views never reach either headline.
    expect(row.totalViews).toBe(650);
    expect(detail.creator.totalViews).toBe(650);
  });

  it("scopes the roster's chips per member — no cross-member bleed", async () => {
    const res = await ROSTER_GET();
    const body = await res.json();
    const other = body.creators.find((c: any) => c.creatorId === "creator-b");
    expect(chips(other.accounts)).toEqual([
      { platform: "INSTAGRAM", username: "other.person" },
    ]);
    const row = body.creators.find((c: any) => c.creatorId === MEMBER);
    expect(
      chips(row.accounts).some((c: Chip) => c.username === "other.person"),
    ).toBe(false);
  });
});
