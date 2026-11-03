/**
 * Tests for GET /api/campaigns/[id]/videos — the data layer that feeds the
 * campaign page's synced/matched video cards.
 *
 * Regression guard for the "video cards don't show YouTube views" bug: a
 * 3-way matched group (Instagram + TikTok + YouTube) must surface ALL three
 * platform members — the route must never drop the YouTube PlatformPost.
 *
 * Covers:
 *   - 401 unauthenticated
 *   - 404 when the campaign doesn't belong to the user
 *   - empty list when the campaign has no connected accounts
 *   - a 3-platform matched group keeps all 3 members + aggregates their views
 *   - standalone (unmatched) posts of any platform render as single cards
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mocks ───────────────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  platformPost: { findMany: vi.fn() },
  // Read by getSiteSettings for `effectiveViewFreezeDays` — see the
  // view-freeze describe block at the bottom of this file.
  siteSettings: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";
import { invalidateSettingsCache } from "@/lib/site-settings";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/c1/videos");
}

const params = Promise.resolve({ id: "c1" });

function platformPost(overrides: Record<string, unknown>) {
  return {
    id: "p-default",
    platform: "INSTAGRAM",
    platformPostId: "pp-default",
    caption: "caption",
    mediaUrl: "https://cdn/thumb.jpg",
    mediaType: "VIDEO",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    connectedAccount: { username: "eason.lifts", platform: "INSTAGRAM" },
    unifiedVideoLink: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  // getSiteSettings memoises in module scope for 30 s — without this the
  // first test's site value would leak into every later one.
  invalidateSettingsCache();
  mockPrisma.siteSettings.findUnique.mockResolvedValue({
    id: "default",
    viewFreezeDays: 14,
  });
});

describe("GET /api/campaigns/[id]/videos", () => {
  it("returns the session error when unauthenticated", async () => {
    const unauthorized = new Response("Unauthorized", { status: 401 });
    mockRequireSession.mockResolvedValueOnce({ userId: null, error: unauthorized });

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(401);
    expect(mockPrisma.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("returns 404 when the campaign does not belong to the user", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce(null);

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(404);
  });

  it("returns an empty list when the campaign has no connected accounts", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({ connectedAccounts: [] });

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body).toEqual({ videos: [], effectiveViewFreezeDays: 14 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes connectedAccounts to disconnectedAt: null (R2 residual bug from #838)", async () => {
    // #838 fixed the campaign-detail GET's connectedAccounts filter but left
    // this video-grid data layer unfiltered — a soft-disconnected account's
    // historical posts kept showing as active campaign content forever
    // (PlatformPost rows persist across a disconnect for re-connect resync,
    // per the dashboard route's earnings-query comment, but must not RENDER
    // as live content any more than they contribute to earnings totals).
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-live" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([]);

    await GET(makeRequest(), { params });

    expect(mockPrisma.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: "c1", userId: "u1" },
      select: {
        // Tenant columns for the View-as (impersonation) scope guard (wave B).
        brandId: true,
        userId: true,
        masterCampaignId: true,
        connectedAccounts: {
          where: { disconnectedAt: null },
          select: { id: true },
        },
        // Rate config + budgetCap — read-only inputs to the best-effort
        // budget-cap alert check (lib/alerts/budget-cap/check.ts).
        name: true,
        archivedAt: true,
        budgetCap: true,
        paymentPerVideo: true,
        basePayMinViews: true,
        viewBonuses: true,
        viewBonusMode: true,
        cpmRate: true,
        cpmViewUnit: true,
        cpmCapViews: true,
        cpmTiers: true,
        cpmMode: true,
        cpmMinViews: true,
        // Per-campaign view-freeze override, resolved into the response's
        // `effectiveViewFreezeDays`.
        viewFreezeDays: true,
      },
    });
    // The findMany's `in` filter only ever sees the ids Prisma's own
    // disconnectedAt:null filter already returned — a disconnected
    // account's id can never reach this query.
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { connectedAccountId: { in: ["acc-live"] } },
      }),
    );
  });

  it("keeps all 3 members of an Instagram+TikTok+YouTube matched group", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-ig" }, { id: "acc-tt" }, { id: "acc-yt" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({
        id: "ig",
        platform: "INSTAGRAM",
        viewCount: 11_100,
        connectedAccount: { username: "eason.lifts", platform: "INSTAGRAM" },
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      platformPost({
        id: "tt",
        platform: "TIKTOK",
        viewCount: 823,
        connectedAccount: { username: "eason.lifts", platform: "TIKTOK" },
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      platformPost({
        id: "yt",
        platform: "YOUTUBE",
        viewCount: 5_000,
        connectedAccount: { username: "eason.lifts", platform: "YOUTUBE" },
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body.videos).toHaveLength(1);
    const group = body.videos[0];
    // All three members are present — the YouTube post must NOT be dropped.
    expect(group.posts).toHaveLength(3);
    expect(group.posts.map((p: { platform: string }) => p.platform).sort()).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
    ]);
    // The YouTube member carries its own view count.
    const yt = group.posts.find((p: { platform: string }) => p.platform === "YOUTUBE");
    expect(yt.viewCount).toBe(5_000);
    // The video's views are its best platform's (IG 11,100), never the sum
    // (owner 2026-11-03).
    expect(group.totalViews).toBe(11_100);
  });

  it("owner's case: a TikTok 505 + YouTube 662 card returns the max, never 1,167", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-tt" }, { id: "acc-yt" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({ id: "tt", platform: "TIKTOK", viewCount: 505, likeCount: 11, commentCount: 1, unifiedVideoLink: { unifiedVideoId: "uv-x" } }),
      platformPost({ id: "yt", platform: "YOUTUBE", viewCount: 662, likeCount: 4, commentCount: 0, unifiedVideoLink: { unifiedVideoId: "uv-x" } }),
    ]);

    const body = await (await GET(makeRequest(), { params })).json();

    expect(body.videos).toHaveLength(1);
    expect(body.videos[0]).toMatchObject({ totalViews: 662, totalLikes: 11, totalComments: 1 });
  });

  it("renders an unmatched YouTube post as a standalone single card", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-yt" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({
        id: "yt-solo",
        platform: "YOUTUBE",
        viewCount: 9_999,
        connectedAccount: { username: "eason.lifts", platform: "YOUTUBE" },
        unifiedVideoLink: null,
      }),
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].posts).toHaveLength(1);
    expect(body.videos[0].posts[0].platform).toBe("YOUTUBE");
    expect(body.videos[0].totalViews).toBe(9_999);
  });

  it("sorts matched groups by MAX(member.postedAt), not first member", async () => {
    // Group A: latest member posted 2026-05-08 (IG Wednesday).
    // Standalone B: posted 2026-05-09 (newest single).
    // Standalone C: posted 2026-05-05 (older).
    // Expected order: B (05-09), A (05-08), C (05-05).
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-ig" }, { id: "acc-tt" }],
    });
    // Intentionally NOT pre-sorted by postedAt — the route must compute its
    // own MAX-based sort regardless of Prisma's return order.
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({
        id: "a-tt",
        platform: "TIKTOK",
        // Earlier than the IG member — this would have been posts[0] under
        // the old "first-member" sort logic and incorrectly demoted group A.
        postedAt: new Date("2026-05-05T00:00:00Z"),
        connectedAccount: { username: "eason.lifts", platform: "TIKTOK" },
        unifiedVideoLink: { unifiedVideoId: "uv-A" },
      }),
      platformPost({
        id: "a-ig",
        platform: "INSTAGRAM",
        postedAt: new Date("2026-05-08T00:00:00Z"), // MAX for group A
        connectedAccount: { username: "eason.lifts", platform: "INSTAGRAM" },
        unifiedVideoLink: { unifiedVideoId: "uv-A" },
      }),
      platformPost({
        id: "b-solo",
        platform: "INSTAGRAM",
        postedAt: new Date("2026-05-09T00:00:00Z"),
        connectedAccount: { username: "eason.lifts", platform: "INSTAGRAM" },
        unifiedVideoLink: null,
      }),
      platformPost({
        id: "c-solo",
        platform: "TIKTOK",
        postedAt: new Date("2026-05-05T00:00:00Z"),
        connectedAccount: { username: "eason.lifts", platform: "TIKTOK" },
        unifiedVideoLink: null,
      }),
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body.videos.map((v: { id: string }) => v.id)).toEqual([
      "b-solo", // 2026-05-09
      "uv-A",   // MAX = 2026-05-08
      "c-solo", // 2026-05-05
    ]);
    // And the matched-group card surfaces the MAX as its own `postedAt`,
    // not the first-member's earlier timestamp.
    const groupA = body.videos.find((v: { id: string }) => v.id === "uv-A");
    expect(new Date(groupA.postedAt).toISOString()).toBe("2026-05-08T00:00:00.000Z");
  });

  it("breaks postedAt ties on id descending for deterministic ordering", async () => {
    // Two standalone posts with the exact same postedAt — order must be
    // stable across reloads, driven by id descending.
    const t = new Date("2026-05-05T12:00:00Z");
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-1" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({
        id: "post-aaa",
        postedAt: t,
        unifiedVideoLink: null,
      }),
      platformPost({
        id: "post-zzz",
        postedAt: t,
        unifiedVideoLink: null,
      }),
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    // id-desc tiebreaker → "post-zzz" before "post-aaa".
    expect(body.videos.map((v: { id: string }) => v.id)).toEqual([
      "post-zzz",
      "post-aaa",
    ]);
  });

  it("handles a matched group with one not-yet-posted member (null postedAt mixed with a real date)", async () => {
    // Defensive: PlatformPost.postedAt is non-null in the schema, but the
    // sort helper should still surface the real timestamp if a future
    // migration ever loosens that constraint. The route reduce skips nulls
    // and the group's serialized `postedAt` reflects the only real member.
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-ig" }, { id: "acc-tt" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({
        id: "ig-null",
        platform: "INSTAGRAM",
        // Cast through `as any` so the test exercises the null branch.
        postedAt: null as unknown as Date,
        connectedAccount: { username: "eason.lifts", platform: "INSTAGRAM" },
        unifiedVideoLink: { unifiedVideoId: "uv-mixed" },
      }),
      platformPost({
        id: "tt-real",
        platform: "TIKTOK",
        postedAt: new Date("2026-05-12T00:00:00Z"),
        connectedAccount: { username: "eason.lifts", platform: "TIKTOK" },
        unifiedVideoLink: { unifiedVideoId: "uv-mixed" },
      }),
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].id).toBe("uv-mixed");
    // The group's MAX-derived postedAt is the only non-null member's date.
    expect(new Date(body.videos[0].postedAt).toISOString()).toBe(
      "2026-05-12T00:00:00.000Z",
    );
  });
});

/**
 * `effectiveViewFreezeDays` — the campaign's REAL counting window.
 *
 * app/campaigns/[id]/page.tsx has read this field off this route's payload
 * since the "older videos / lifetime views" banner shipped, but NOTHING ever
 * sent it: `applyVideosPayload` left its state at null forever and the banner
 * fell through to `resolveViewFreezeDays(campaign.viewFreezeDays, null)` — a
 * hardcoded 14 that agrees with the rest of the system only while
 * `SiteSettings.viewFreezeDays` happens to equal 14 (it does today; ticket
 * dab2c1e3). These cases pin that the route resolves and sends it.
 */
describe("GET /api/campaigns/[id]/videos — effectiveViewFreezeDays", () => {
  it("sends the SITE window when the campaign has no override", async () => {
    mockPrisma.siteSettings.findUnique.mockResolvedValue({
      id: "default",
      viewFreezeDays: 45,
    });
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-1" }],
      viewFreezeDays: null,
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([]);

    const body = await (await GET(makeRequest(), { params })).json();

    // 45, NOT the 14-day default the page was silently using.
    expect(body.effectiveViewFreezeDays).toBe(45);
  });

  it("the per-campaign override wins over the site window", async () => {
    mockPrisma.siteSettings.findUnique.mockResolvedValue({
      id: "default",
      viewFreezeDays: 14,
    });
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [{ id: "acc-1" }],
      viewFreezeDays: 60,
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([]);

    const body = await (await GET(makeRequest(), { params })).json();

    expect(body.effectiveViewFreezeDays).toBe(60);
  });

  it("is sent even when the campaign has no connected accounts", async () => {
    mockPrisma.siteSettings.findUnique.mockResolvedValue({
      id: "default",
      viewFreezeDays: 45,
    });
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      connectedAccounts: [],
      viewFreezeDays: null,
    });

    const body = await (await GET(makeRequest(), { params })).json();

    expect(body.effectiveViewFreezeDays).toBe(45);
  });
});
