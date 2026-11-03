/**
 * `PostTarget.viewCount` is WRITE-DEAD — no brand surface may read it.
 *
 * PR #1553 deleted `PATCH /api/targets/[id]`, the column's only writer (it was
 * a creator-writable input into pay). Nothing has written the column since, so
 * it is frozen: measured on production 2026-08-25, 8301 of 8303 `PostTarget`
 * rows hold 0 and the two that do not are QA fixtures. `PlatformPost.viewCount`
 * — populated by the sync paths — is the sole source of truth for views, a rule
 * `lib/brand-view-stats.ts` already states in prose.
 *
 * Five surfaces were still reading the dead column and therefore rendering 0
 * views to BRANDS: the campaign leaderboard, the campaigns list card, the
 * performance CSV export, the creator views graph, and the post detail page.
 * Measured across all 86 production campaigns, the old read summed to 0 views
 * where the PlatformPost read sums to 29,635,603.
 *
 * Every fixture below deliberately puts a NON-ZERO number on the dead column
 * (`viewCount: 999`) and the real number on the linked PlatformPost. A route
 * that still reads the dead column returns 999 and fails; a route reading the
 * live column returns the real figure. That asymmetry is the whole point — a
 * fixture with the two equal would pass either way.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    payCycle: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mocks.requireBrandSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { GET as leaderboardGET } from "@/app/api/brand/leaderboard/route";
import { GET as campaignsGET } from "@/app/api/brand/campaigns/route";
import { GET as exportGET } from "@/app/api/brand/export/route";
import { GET as graphGET } from "@/app/api/posts/graph-data/route";

const BRAND = "brand-1";
const DEAD = 999; // what PostTarget.viewCount would contribute if still read
const LIVE = 5000; // the real reading, on the linked PlatformPost

/** A published target: dead column non-zero, live column the real number. */
function target(live = LIVE) {
  return { viewCount: DEAD, platformPost: { id: "pp-1", viewCount: live } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({
    userId: BRAND,
    brandId: BRAND,
    teamRole: "OWNER",
    error: null,
  });
  mocks.getServerSession.mockResolvedValue({ user: { id: BRAND, role: "BRAND" } });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: BRAND });
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/leaderboard", () => {
  it("totals a creator's views from the linked PlatformPost, not the dead PostTarget column", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-A",
        user: { name: "Alice", image: null },
        targets: [target()],
      },
      {
        userId: "creator-A",
        user: { name: "Alice", image: null },
        targets: [target(1234)],
      },
    ]);

    const res = await leaderboardGET(
      new NextRequest("http://localhost/api/brand/leaderboard?campaignId=camp-1"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body[0].totalViews).toBe(LIVE + 1234);
    expect(body[0].totalViews).not.toBe(DEAD * 2);
  });

  it("counts a target with no linked PlatformPost as 0, never as its dead column value", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-A",
        user: { name: "Alice", image: null },
        targets: [{ viewCount: DEAD, platformPost: null }],
      },
    ]);

    const res = await leaderboardGET(
      new NextRequest("http://localhost/api/brand/leaderboard?campaignId=camp-1"),
    );
    expect((await res.json())[0].totalViews).toBe(0);
  });
});

describe("GET /api/brand/campaigns", () => {
  it("the card's totalViews comes from the linked PlatformPost", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-x",
        name: "Campaign",
        description: null,
        color: "#3b82f6",
        paymentPerVideo: null,
        viewBonuses: [],
        inviteCode: "invite01",
        createdAt: new Date("2026-06-01T00:00:00Z"),
        payCycleFrequency: null,
        userId: BRAND,
        scheduledPosts: [{ userId: "creator-A", targets: [target()] }],
      },
    ]);

    const res = await campaignsGET(
      new NextRequest("http://localhost/api/brand/campaigns"),
    );
    const body = await res.json();
    const camp = (Array.isArray(body) ? body : body.campaigns)[0];
    expect(camp.totalViews).toBe(LIVE);
    expect(camp.totalViews).not.toBe(DEAD);
  });
});

describe("GET /api/brand/export (performance CSV)", () => {
  it("the Total Views column comes from the linked PlatformPost", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      brandId: BRAND,
      name: "TestCamp",
    });
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-A",
        user: { name: "Alice", email: "a@example.com" },
        targets: [target()],
      },
    ]);

    const url = new URL("http://localhost/api/brand/export");
    url.searchParams.set("type", "performance");
    url.searchParams.set("campaignId", "camp-1");
    const text = await (await exportGET(new NextRequest(url))).text();
    expect(text).toContain(String(LIVE));
    expect(text).not.toContain(String(DEAD));
  });
});

// Owner 2026-11-03: a cross-posted video (TikTok 505 + YouTube 662) counts its
// BEST platform's views, never the 1,167 sum. Creator/campaign totals then sum
// those per-video bests.
describe("cross-posted video counts its best platform, never the sum", () => {
  const crossPost = { targets: [target(505), target(662)] };

  it("leaderboard", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { userId: "creator-A", user: { name: "Alice", image: null }, ...crossPost },
    ]);
    const body = await (
      await leaderboardGET(
        new NextRequest("http://localhost/api/brand/leaderboard?campaignId=camp-1"),
      )
    ).json();
    expect(body[0].totalViews).toBe(662);
  });

  it("campaign card", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-x",
        name: "Campaign",
        description: null,
        color: "#3b82f6",
        paymentPerVideo: null,
        viewBonuses: [],
        inviteCode: "invite01",
        createdAt: new Date("2026-06-01T00:00:00Z"),
        payCycleFrequency: null,
        userId: BRAND,
        scheduledPosts: [{ userId: "creator-A", ...crossPost }],
      },
    ]);
    const body = await (
      await campaignsGET(new NextRequest("http://localhost/api/brand/campaigns"))
    ).json();
    expect((Array.isArray(body) ? body : body.campaigns)[0].totalViews).toBe(662);
  });

  it("performance CSV", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: BRAND, name: "TestCamp" });
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { userId: "creator-A", user: { name: "Alice", email: "a@example.com" }, ...crossPost },
    ]);
    const url = new URL("http://localhost/api/brand/export");
    url.searchParams.set("type", "performance");
    url.searchParams.set("campaignId", "camp-1");
    const text = await (await exportGET(new NextRequest(url))).text();
    expect(text).toContain("662");
    expect(text).not.toContain("1167");
  });
});

describe("GET /api/posts/graph-data", () => {
  beforeEach(() => {
    mocks.resolveActingUserId.mockResolvedValue({
      userId: "creator-A",
      impersonating: false,
      scopeOrgId: null,
    });
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { id: "acc-1", campaignId: "camp-1" },
    ]);
  });

  it("a published post charts the linked PlatformPost's views, once", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-1",
        scheduledAt: new Date("2026-04-15T00:00:00Z"),
        status: "PUBLISHED",
        campaignId: "camp-1",
        targets: [
          {
            platformPost: { id: "pp-1", viewCount: LIVE },
            viewCount: DEAD,
            connectedAccountId: "acc-1",
            connectedAccount: { platform: "TIKTOK" },
          },
        ],
      },
    ]);
    // The SAME PlatformPost also comes back from the account-wide fetch. The
    // dedupe set must recognise it and not chart it a second time — it used to
    // compare `PostTarget.platformPostId` (the PROVIDER's id) against
    // `PlatformPost.id` (a cuid), so the skip could never fire.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-1",
        platform: "TIKTOK",
        postedAt: new Date("2026-04-15T00:00:00Z"),
        viewCount: LIVE,
        connectedAccountId: "acc-1",
        unifiedVideoLink: null,
      },
    ]);

    const entries = await (
      await graphGET(new NextRequest("http://localhost/api/posts/graph-data"))
    ).json();

    expect(entries).toHaveLength(1);
    expect(entries[0].source).toBe("scheduled");
    expect(entries[0].views).toBe(LIVE);
    expect(entries.reduce((s: number, e: { views: number }) => s + e.views, 0)).toBe(LIVE);
  });
});
