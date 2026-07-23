/**
 * Tests for GET /api/campaigns/[id]/videos/[videoId]/view-history — the
 * brand-side views-over-time series endpoint.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  unifiedVideo: { findFirst: vi.fn() },
  platformPost: { findFirst: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/c1/videos/v1/view-history");
}

const params = Promise.resolve({ id: "c1", videoId: "v1" });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockPrisma.unifiedVideo.findFirst.mockResolvedValue(null);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);
});

describe("GET /api/campaigns/[id]/videos/[videoId]/view-history", () => {
  it("returns the session error when unauthenticated", async () => {
    const unauthorized = new Response("Unauthorized", { status: 401 });
    mockRequireSession.mockResolvedValueOnce({ userId: null, error: unauthorized });

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(401);
    expect(mockPrisma.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("404s when the campaign does not belong to the acting user (brand of another campaign)", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce(null);

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(404);
    expect(mockPrisma.postViewSnapshot.findMany).not.toHaveBeenCalled();
  });

  it("returns the snapshot series for a standalone PlatformPost, oldest first", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      brandId: null,
      userId: "u1",
      masterCampaignId: null,
      connectedAccounts: [{ id: "acc-ig" }],
    });
    mockPrisma.platformPost.findFirst.mockResolvedValueOnce({
      id: "v1",
      platform: "INSTAGRAM",
      connectedAccount: { username: "eason.lifts" },
    });
    mockPrisma.postViewSnapshot.findMany.mockResolvedValueOnce([
      { platformPostId: "v1", views: 10, likes: 1, comments: 0, capturedAt: new Date("2026-07-01T00:00:00Z") },
      { platformPostId: "v1", views: 50, likes: 3, comments: 1, capturedAt: new Date("2026-07-02T00:00:00Z") },
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.series).toEqual([
      {
        id: "v1",
        platform: "INSTAGRAM",
        username: "eason.lifts",
        points: [
          { capturedAt: "2026-07-01T00:00:00.000Z", views: 10, likes: 1, comments: 0 },
          { capturedAt: "2026-07-02T00:00:00.000Z", views: 50, likes: 3, comments: 1 },
        ],
      },
    ]);
  });

  it("returns one series per member of a unified (multi-platform) video, scoped to this campaign's accounts", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      brandId: null,
      userId: "u1",
      masterCampaignId: null,
      connectedAccounts: [{ id: "acc-ig" }, { id: "acc-tt" }],
    });
    mockPrisma.unifiedVideo.findFirst.mockResolvedValueOnce({
      links: [
        {
          platformPost: {
            id: "pp-ig",
            platform: "INSTAGRAM",
            connectedAccountId: "acc-ig",
            connectedAccount: { username: "eason.lifts" },
          },
        },
        {
          platformPost: {
            id: "pp-tt",
            platform: "TIKTOK",
            connectedAccountId: "acc-tt",
            connectedAccount: { username: "eason.lifts" },
          },
        },
      ],
    });
    mockPrisma.postViewSnapshot.findMany.mockResolvedValueOnce([
      { platformPostId: "pp-ig", views: 5, likes: null, comments: null, capturedAt: new Date("2026-07-01T00:00:00Z") },
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.series).toHaveLength(2);
    expect(body.series.find((s: { id: string }) => s.id === "pp-ig").points).toHaveLength(1);
    expect(body.series.find((s: { id: string }) => s.id === "pp-tt").points).toHaveLength(0);
  });

  it("returns an empty series (not a 404) when the video resolves to neither a UnifiedVideo nor a scoped PlatformPost", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValueOnce({
      id: "c1",
      brandId: null,
      userId: "u1",
      masterCampaignId: null,
      connectedAccounts: [{ id: "acc-ig" }],
    });

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.series).toEqual([]);
  });
});
