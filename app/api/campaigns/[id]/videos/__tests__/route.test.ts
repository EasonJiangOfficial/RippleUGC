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
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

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

    expect(body).toEqual({ videos: [] });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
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
    // Aggregate includes YouTube views.
    expect(group.totalViews).toBe(11_100 + 823 + 5_000);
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
});
