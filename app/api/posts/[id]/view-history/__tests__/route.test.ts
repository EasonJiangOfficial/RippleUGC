/**
 * Tests for GET /api/posts/[id]/view-history — the creator's own click-
 * through views-over-time series endpoint.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findFirst: vi.fn() },
  unifiedVideo: { findFirst: vi.fn() },
  platformPost: { findFirst: vi.fn(), findMany: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/posts/p1/view-history");
}

const params = Promise.resolve({ id: "p1" });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.scheduledPost.findFirst.mockResolvedValue(null);
  mockPrisma.unifiedVideo.findFirst.mockResolvedValue(null);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);
});

describe("GET /api/posts/[id]/view-history", () => {
  it("returns the session error when unauthenticated", async () => {
    const unauthorized = new Response("Unauthorized", { status: 401 });
    mockRequireSession.mockResolvedValueOnce({ userId: null, error: unauthorized });

    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(401);
    expect(mockPrisma.scheduledPost.findFirst).not.toHaveBeenCalled();
  });

  it("404s when the id resolves to nothing this creator owns (a creator can't read another creator's post)", async () => {
    // Every ownership-scoped lookup misses — mirrors a foreign id under
    // this creator's own userId-scoped queries.
    const res = await GET(makeRequest(), { params });

    expect(res.status).toBe(404);
    expect(mockPrisma.postViewSnapshot.findMany).not.toHaveBeenCalled();
  });

  it("returns the series for a Ripple-published ScheduledPost's target", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValueOnce({
      campaign: { id: "camp1" },
      targets: [{ connectedAccountId: "acc1", platformPostId: "ext-1" }],
    });
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      { id: "pp1", platform: "TIKTOK", connectedAccount: { username: "eason" } },
    ]);
    mockPrisma.postViewSnapshot.findMany.mockResolvedValueOnce([
      { platformPostId: "pp1", views: 20, likes: 2, comments: 0, capturedAt: new Date("2026-07-01T00:00:00Z") },
    ]);

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.series).toEqual([
      {
        id: "pp1",
        platform: "TIKTOK",
        username: "eason",
        points: [{ capturedAt: "2026-07-01T00:00:00.000Z", views: 20, likes: 2, comments: 0 }],
      },
    ]);
  });

  it("falls back to a standalone PlatformPost owned by the creator's own connected account", async () => {
    mockPrisma.platformPost.findFirst.mockResolvedValueOnce({
      id: "p1",
      platform: "INSTAGRAM",
      connectedAccount: { username: "eason", campaign: null },
    });

    const res = await GET(makeRequest(), { params });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.series).toEqual([{ id: "p1", platform: "INSTAGRAM", username: "eason", points: [] }]);
  });

  it("scopes the standalone PlatformPost lookup to the acting creator's own connected account (ownership filter in WHERE)", async () => {
    await GET(makeRequest(), { params });

    expect(mockPrisma.platformPost.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1", connectedAccount: { userId: "creator-1" } },
      }),
    );
  });
});
