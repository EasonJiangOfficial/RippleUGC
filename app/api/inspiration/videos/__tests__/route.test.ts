/**
 * Route tests for GET /api/inspiration/videos — auth gating, query
 * parsing, and the happy path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireProUserMock, listInspirationVideosMock } = vi.hoisted(() => ({
  requireProUserMock: vi.fn(),
  listInspirationVideosMock: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/inspiration/videos-list", () => ({
  listInspirationVideos: listInspirationVideosMock,
}));

import { GET } from "@/app/api/inspiration/videos/route";

function makeReq(qs: string): NextRequest {
  return new NextRequest(`http://localhost/api/inspiration/videos?${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/inspiration/videos", () => {
  it("returns 403 for a non-Pro user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET(makeReq(""));
    expect(res.status).toBe(403);
    expect(listInspirationVideosMock).not.toHaveBeenCalled();
  });

  it("returns a page with default limit/type for a Pro user", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    listInspirationVideosMock.mockResolvedValue({ items: [], nextCursor: null });

    const res = await GET(makeReq(""));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ items: [], nextCursor: null });
    expect(listInspirationVideosMock).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      type: "all",
    });
  });

  it("forwards cursor, limit and type filters", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    listInspirationVideosMock.mockResolvedValue({
      items: [
        {
          id: "t1",
          type: "TREND_VIDEO",
          title: null,
          thumbnailUrl: null,
          videoUrl: null,
          platform: "TIKTOK",
          createdAt: "2026-05-10T00:00:00.000Z",
        },
      ],
      nextCursor: "next-cur",
    });

    const res = await GET(
      makeReq("cursor=opaque&limit=12&type=trend"),
    );
    expect(res.status).toBe(200);
    expect(listInspirationVideosMock).toHaveBeenCalledWith({
      cursor: "opaque",
      limit: 12,
      type: "trend",
    });
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.nextCursor).toBe("next-cur");
  });

  it("normalises an unknown type value to `all`", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    listInspirationVideosMock.mockResolvedValue({ items: [], nextCursor: null });

    await GET(makeReq("type=bogus"));
    expect(listInspirationVideosMock).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      type: "all",
    });
  });

  it("ignores a non-numeric limit", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    listInspirationVideosMock.mockResolvedValue({ items: [], nextCursor: null });

    await GET(makeReq("limit=abc"));
    expect(listInspirationVideosMock).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      type: "all",
    });
  });

  it("returns 500 if the underlying service throws", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    listInspirationVideosMock.mockRejectedValue(new Error("db down"));
    const res = await GET(makeReq(""));
    expect(res.status).toBe(500);
  });
});
