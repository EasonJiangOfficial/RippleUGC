/**
 * GET /api/campaigns/[id]/stats — tracking-only handles count, once.
 *
 * Owner 2026-11-03 (D8-D10): an account a coach adds by username
 * (provider PUBLIC_HANDLE) shows on the deal page, so its posts count in the
 * deal's stats. When the student also has the same account on a login row on
 * the deal, the same clip is synced twice (one PlatformPost per row). It must
 * count ONCE in the post count and the chart.
 *
 * SIM-VS-LIVE: Prisma is mocked. This proves which ids the route excludes and
 * how; the SQL exclusion itself (`pp."id" <> ALL($n)`) is asserted as text.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn() },
    platformPost: {
      count: vi.fn(),
      findMany: vi.fn(),
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(
          mocks.prisma.connectedAccount.findMany,
        )(a),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/campaigns/[id]/stats/route";

const account = (id: string, provider: string, platform = "INSTAGRAM") => ({
  id,
  platform,
  username: "maya",
  provider,
  profilePictureUrl: null,
  followersCount: null,
  mediaCount: null,
  _count: { platformPosts: 1 },
});

const post = (over: Record<string, unknown>) => ({
  platform: "INSTAGRAM",
  viewCount: 100,
  excludeFromEarnings: false,
  markedIrrelevantAt: null,
  manualEarningsOverride: null,
  paymentPerVideoSnapshot: null,
  unifiedVideoLink: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: "student-1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    userId: "student-1",
    brandId: null,
    masterCampaignId: null,
  });
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.$queryRaw.mockResolvedValue([]);
});

async function get() {
  const res = await GET(
    new NextRequest("http://localhost/api/campaigns/camp-1/stats?range=7"),
    { params: Promise.resolve({ id: "camp-1" }) },
  );
  return { res, body: await res.json() };
}

/**
 * The `AND pp."id" <> ALL(...)` fragment the bucket query carries, if any. A
 * nested `Prisma.sql` arrives as one value of the outer template; `Prisma.empty`
 * is a fragment with no SQL text.
 */
function bucketExclusion(): Prisma.Sql | undefined {
  const values = mocks.prisma.$queryRaw.mock.calls[0].slice(1) as unknown[];
  return values.find(
    (v): v is Prisma.Sql =>
      typeof v === "object" && v !== null && "sql" in v && (v as Prisma.Sql).sql.trim() !== "",
  );
}

describe("a tracking-only handle on the deal", () => {
  it("is counted: the roster only leaves PARTNER out, and lists the handle", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      account("handle-ig", "PUBLIC_HANDLE"),
    ]);
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.findMany.mock.calls[0][0].where).toEqual({
      campaignId: "camp-1",
      disconnectedAt: null,
      provider: { not: "PARTNER" },
    });
    expect(body.connectedAccounts.map((a: { id: string }) => a.id)).toEqual(["handle-ig"]);
    // The synced-post count reaches the wire (countSyncedPosts over THIS
    // roster's ids), and stands in for the missing platform mediaCount.
    expect(body.connectedAccounts[0]).toMatchObject({ mediaCount: 1, syncedPostCount: 1 });
    // Alone on its platform it cannot have a second copy: no extra read.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(bucketExclusion()).toBeUndefined();
  });

  it("never serializes the provider marker it reads", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      account("handle-ig", "PUBLIC_HANDLE"),
    ]);
    const { body } = await get();
    expect(JSON.stringify(body)).not.toContain("PUBLIC_HANDLE");
  });
});

describe("one clip on the handle row AND the login row", () => {
  beforeEach(() => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      account("handle-ig", "PUBLIC_HANDLE"),
      account("login-ig", "POST_FOR_ME"),
      account("login-tt", "POST_FOR_ME", "TIKTOK"),
    ]);
  });

  it("reads only the shared platform's accounts, and drops the second copy everywhere", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      // The same reel: the scrape's /reel/ link and the API's /p/ link.
      post({ id: "pp-handle", connectedAccountId: "handle-ig", permalinkUrl: "https://www.instagram.com/reel/ABC123/", viewCount: 90 }),
      post({ id: "pp-login", connectedAccountId: "login-ig", permalinkUrl: "https://instagram.com/p/ABC123", viewCount: 100, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      // A different clip on the handle row stays.
      post({ id: "pp-other", connectedAccountId: "handle-ig", permalinkUrl: "https://www.instagram.com/reel/ZZZ/" }),
    ]);
    await get();

    expect(mocks.prisma.platformPost.findMany.mock.calls[0][0].where).toEqual({
      connectedAccountId: { in: ["handle-ig", "login-ig"] },
    });
    // Unmatched count: the dropped copy is not a video of its own.
    expect(mocks.prisma.platformPost.count.mock.calls[0][0].where.id).toEqual({
      notIn: ["pp-handle"],
    });
    // Group count: a group linked ONLY through the dropped copy is not counted.
    expect(
      mocks.prisma.unifiedVideo.count.mock.calls[0][0].where.links.some.platformPost.id,
    ).toEqual({ notIn: ["pp-handle"] });
    // Chart: the bucket SQL leaves the dropped copy's views out.
    const exclusion = bucketExclusion();
    expect(exclusion?.sql).toMatch(/pp\."id" <> ALL\(\$?\d*\??\)/);
    expect(exclusion?.values).toEqual([["pp-handle"]]);
  });

  it("a kept copy with no group takes the dropped copy's group, so the clip counts as that group once", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      // The coach-side decision sits on the login row: it is the copy kept.
      post({ id: "pp-login", connectedAccountId: "login-ig", permalinkUrl: "https://www.instagram.com/reel/ABC123/", manualEarningsOverride: 5 }),
      post({ id: "pp-handle", connectedAccountId: "handle-ig", permalinkUrl: "https://www.instagram.com/reel/ABC123/", unifiedVideoLink: { unifiedVideoId: "uv-9" } }),
    ]);
    await get();

    const groupWhere = mocks.prisma.unifiedVideo.count.mock.calls[0][0].where;
    expect(groupWhere.userId).toBe("student-1");
    expect(groupWhere.OR).toEqual([
      {
        links: {
          some: {
            platformPost: {
              connectedAccount: { campaignId: "camp-1", disconnectedAt: null, provider: { not: "PARTNER" } },
              id: { notIn: ["pp-handle"] },
            },
          },
        },
      },
      { id: { in: ["uv-9"] } },
    ]);
    // Neither copy counts as a standalone video: one is dropped, one is grouped.
    expect(mocks.prisma.platformPost.count.mock.calls[0][0].where.id).toEqual({
      notIn: ["pp-handle", "pp-login"],
    });
  });

  it("two different clips on the two rows both count", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      post({ id: "pp-a", connectedAccountId: "handle-ig", permalinkUrl: "https://www.instagram.com/reel/AAA/" }),
      post({ id: "pp-b", connectedAccountId: "login-ig", permalinkUrl: "https://www.instagram.com/reel/BBB/" }),
    ]);
    await get();
    expect(mocks.prisma.platformPost.count.mock.calls[0][0].where.id).toBeUndefined();
    expect(mocks.prisma.unifiedVideo.count.mock.calls[0][0].where.OR).toBeUndefined();
    expect(bucketExclusion()).toBeUndefined();
  });
});

describe("a deal with no tracking-only handle", () => {
  it("runs exactly today's queries: no extra read, no exclusions", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      account("login-ig", "POST_FOR_ME"),
      account("login-ig-2", "POST_FOR_ME"),
    ]);
    await get();
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.count.mock.calls[0][0].where.id).toBeUndefined();
    expect(bucketExclusion()).toBeUndefined();
  });
});
