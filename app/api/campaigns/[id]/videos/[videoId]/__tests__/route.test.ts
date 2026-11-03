/**
 * Tests for GET /api/campaigns/[id]/videos/[videoId] — single posted-video
 * detail (UnifiedVideo group or standalone PlatformPost).
 *
 * Covers:
 *   - 401 unauthenticated
 *   - 404 when the campaign doesn't belong to the user
 *   - a 3-platform unified video returns all 3 members (incl. YouTube)
 *   - the unified lookup is scoped to the campaign — a unified video whose
 *     members belong to a different campaign is NOT returned under this
 *     campaign's URL (cross-campaign leak guard)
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
  unifiedVideo: { findFirst: vi.fn() },
  platformPost: { findFirst: vi.fn() },
  publicCreatorVideo: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/c1/videos/v1");
}

const params = Promise.resolve({ id: "c1", videoId: "v1" });

function platformPostDetail(overrides: Record<string, unknown>) {
  return {
    id: "pp-default",
    platform: "INSTAGRAM",
    platformPostId: "pp-default",
    caption: "caption",
    mediaUrl: "https://cdn/thumb.jpg",
    mediaType: "VIDEO",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-05-01T00:00:00Z"),
    connectedAccountId: "acc-ig",
    connectedAccount: { username: "eason.lifts", platform: "INSTAGRAM" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockPrisma.unifiedVideo.findFirst.mockResolvedValue(null);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.publicCreatorVideo.findFirst.mockResolvedValue(null);
});

describe("GET /api/campaigns/[id]/videos/[videoId]", () => {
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

  it("returns all 3 members of an Instagram+TikTok+YouTube unified video", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      name: "Campaign One",
      color: "#fff",
      connectedAccounts: [{ id: "acc-ig" }, { id: "acc-tt" }, { id: "acc-yt" }],
    });
    mockPrisma.unifiedVideo.findFirst.mockResolvedValueOnce({
      id: "uv-1",
      label: "matched",
      links: [
        { id: "l-ig", platformPost: platformPostDetail({ id: "ig", platform: "INSTAGRAM", viewCount: 11_100, connectedAccountId: "acc-ig" }) },
        { id: "l-tt", platformPost: platformPostDetail({ id: "tt", platform: "TIKTOK", viewCount: 823, connectedAccountId: "acc-tt" }) },
        { id: "l-yt", platformPost: platformPostDetail({ id: "yt", platform: "YOUTUBE", viewCount: 55_500, connectedAccountId: "acc-yt" }) },
      ],
    });

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body.type).toBe("unified");
    expect(body.posts).toHaveLength(3);
    expect(body.posts.map((p: { platform: string }) => p.platform).sort()).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
    ]);
    // A video's views are its best platform's, never the sum (owner 2026-11-03).
    expect(body.totalViews).toBe(55_500);
  });

  it("owner's case: TikTok 505 + YouTube 662 returns the max, never 1,167", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      name: "Campaign One",
      color: "#fff",
      connectedAccounts: [{ id: "acc-tt" }, { id: "acc-yt" }],
    });
    mockPrisma.unifiedVideo.findFirst.mockResolvedValueOnce({
      id: "uv-1",
      label: "matched",
      links: [
        { id: "l-tt", platformPost: platformPostDetail({ id: "tt", platform: "TIKTOK", viewCount: 505, likeCount: 11, commentCount: 1, connectedAccountId: "acc-tt" }) },
        { id: "l-yt", platformPost: platformPostDetail({ id: "yt", platform: "YOUTUBE", viewCount: 662, likeCount: 4, commentCount: 0, connectedAccountId: "acc-yt" }) },
      ],
    });

    const body = await (await GET(makeRequest(), { params })).json();

    expect(body).toMatchObject({ totalViews: 662, totalLikes: 11, totalComments: 1 });
    // The per-platform rows keep their own numbers.
    expect(body.posts.map((p: { viewCount: number }) => p.viewCount).sort()).toEqual([505, 662]);
  });

  it("drops unified-video members that belong to a different campaign", async () => {
    // This campaign only owns acc-ig and acc-yt.
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      name: "Campaign One",
      color: "#fff",
      connectedAccounts: [{ id: "acc-ig" }, { id: "acc-yt" }],
    });
    // The unified group also contains a TikTok member from another campaign's
    // account (acc-tt-other) — it must NOT surface here, nor count toward totals.
    mockPrisma.unifiedVideo.findFirst.mockResolvedValueOnce({
      id: "uv-1",
      label: "matched",
      links: [
        { id: "l-ig", platformPost: platformPostDetail({ id: "ig", platform: "INSTAGRAM", viewCount: 11_100, connectedAccountId: "acc-ig" }) },
        { id: "l-yt", platformPost: platformPostDetail({ id: "yt", platform: "YOUTUBE", viewCount: 55_500, connectedAccountId: "acc-yt" }) },
        { id: "l-tt", platformPost: platformPostDetail({ id: "tt", platform: "TIKTOK", viewCount: 9_999, connectedAccountId: "acc-tt-other" }) },
      ],
    });

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(body.posts).toHaveLength(2);
    expect(body.posts.map((p: { platform: string }) => p.platform).sort()).toEqual([
      "INSTAGRAM",
      "YOUTUBE",
    ]);
    // The foreign TikTok member is excluded; the best remaining platform wins.
    expect(body.totalViews).toBe(55_500);
  });

  it("scopes the unified lookup to the campaign's connected accounts", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      name: "Campaign One",
      color: "#fff",
      connectedAccounts: [{ id: "acc-a" }, { id: "acc-b" }],
    });
    // A unified video from a different campaign won't satisfy the scoped
    // query — Prisma returns null and the route 404s instead of leaking it.
    mockPrisma.unifiedVideo.findFirst.mockResolvedValueOnce(null);

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(404);
    // The query must constrain links to this campaign's accounts.
    const where = mockPrisma.unifiedVideo.findFirst.mock.calls[0][0].where;
    expect(where.userId).toBe("u1");
    expect(where.links.some.platformPost.connectedAccountId.in).toEqual([
      "acc-a",
      "acc-b",
    ]);
  });
});
