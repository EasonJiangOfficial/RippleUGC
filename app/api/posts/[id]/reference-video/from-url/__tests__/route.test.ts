/**
 * Route tests for POST /api/posts/[id]/reference-video/from-url — auth,
 * body parsing, the reuse vs scrape-and-create paths (resolver mocked), the
 * attach result shape, and error mapping (400 / 422 / 404 / 500).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  linkReferenceVideoMock,
  resolveMock,
  checkRateLimitMock,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} = vi.hoisted(() => {
  class PostNotFoundError extends Error {
    constructor() {
      super("Post not found");
      this.name = "PostNotFoundError";
    }
  }
  class ReferenceVideoNotFoundError extends Error {
    constructor() {
      super("Reference video not found");
      this.name = "ReferenceVideoNotFoundError";
    }
  }
  class InvalidReferenceUrlError extends Error {
    constructor(m: string) {
      super(m);
      this.name = "InvalidReferenceUrlError";
    }
  }
  class ReferenceScrapeError extends Error {
    constructor(m: string) {
      super(m);
      this.name = "ReferenceScrapeError";
    }
  }
  return {
    requireProUserMock: vi.fn(),
    linkReferenceVideoMock: vi.fn(),
    resolveMock: vi.fn(),
    checkRateLimitMock: vi.fn(),
    PostNotFoundError,
    ReferenceVideoNotFoundError,
    InvalidReferenceUrlError,
    ReferenceScrapeError,
  };
});

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: linkReferenceVideoMock,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
}));
vi.mock("@/lib/posts/reference-from-url", () => ({
  resolvePublicCreatorVideoFromUrl: resolveMock,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
}));

import { POST } from "@/app/api/posts/[id]/reference-video/from-url/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(
    "http://localhost/api/posts/p1/reference-video/from-url",
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

const params = Promise.resolve({ id: "p1" });

beforeEach(() => {
  vi.clearAllMocks();
  // Default: rate limit allows. Individual tests override to assert the 429.
  checkRateLimitMock.mockResolvedValue({
    allowed: true,
    remaining: 9,
    retryAfterSec: 0,
  });
});

describe("POST /api/posts/[id]/reference-video/from-url", () => {
  it("returns 401 when the session is missing", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(makeReq({ url: "https://youtu.be/abc" }), { params });
    expect(res.status).toBe(401);
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-Pro user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await POST(makeReq({ url: "https://youtu.be/abc" }), { params });
    expect(res.status).toBe(403);
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-user rate limit is exceeded (MEDIUM-4)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 42,
    });
    const res = await POST(
      makeReq({ url: "https://www.tiktok.com/@a/video/1" }),
      { params },
    );
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toMatch(/too quickly|try again/i);
    // The expensive resolve/scrape never runs when throttled.
    expect(resolveMock).not.toHaveBeenCalled();
    expect(linkReferenceVideoMock).not.toHaveBeenCalled();
    // Keyed per user.
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      "reference-from-url:u1",
      expect.objectContaining({ maxRequests: 10, windowSec: 60 }),
    );
  });

  it("returns 400 for an empty / missing url", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await POST(makeReq({ url: "" }), { params });
    expect(res.status).toBe(400);
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("returns 400 for extra keys (strict schema)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await POST(
      makeReq({ url: "https://youtu.be/abc", extra: 1 }),
      { params },
    );
    expect(res.status).toBe(400);
  });

  it("attaches a reused library video and returns the snapshot shape", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    resolveMock.mockResolvedValue({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-existing",
      created: false,
    });
    linkReferenceVideoMock.mockResolvedValue({
      id: "p1",
      referenceVideoType: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-existing",
      referenceVideoSnapshot: {
        title: "reused",
        thumbnailUrl: "https://t/x.jpg",
        videoUrl: "https://tiktok.com/@a/video/1",
        platform: "TIKTOK",
        createdAt: "2024-01-01T00:00:00.000Z",
      },
    });

    const res = await POST(
      makeReq({ url: "https://www.tiktok.com/@a/video/1" }),
      { params },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      id: "p1",
      referenceVideoType: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-existing",
      referenceVideoSnapshot: {
        title: "reused",
        thumbnailUrl: "https://t/x.jpg",
        videoUrl: "https://tiktok.com/@a/video/1",
        platform: "TIKTOK",
        createdAt: "2024-01-01T00:00:00.000Z",
      },
    });
    // Attaches the resolved row via the shared helper with the right args.
    expect(linkReferenceVideoMock).toHaveBeenCalledWith(
      "p1",
      "PUBLIC_CREATOR_VIDEO",
      "pcv-existing",
      "u1",
    );
  });

  it("attaches a freshly scraped-and-created video", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    resolveMock.mockResolvedValue({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-new",
      created: true,
    });
    linkReferenceVideoMock.mockResolvedValue({
      id: "p1",
      referenceVideoType: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-new",
      referenceVideoSnapshot: { title: "fresh", createdAt: "2024-02-02T00:00:00.000Z" },
    });

    const res = await POST(
      makeReq({ url: "https://youtu.be/dQw4w9WgXcQ" }),
      { params },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.referenceVideoId).toBe("pcv-new");
    expect(body.referenceVideoType).toBe("PUBLIC_CREATOR_VIDEO");
    expect(resolveMock).toHaveBeenCalledWith("https://youtu.be/dQw4w9WgXcQ");
    expect(linkReferenceVideoMock).toHaveBeenCalledWith(
      "p1",
      "PUBLIC_CREATOR_VIDEO",
      "pcv-new",
      "u1",
    );
  });

  it("returns 400 when the URL is unparseable (InvalidReferenceUrlError)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    resolveMock.mockRejectedValue(
      new InvalidReferenceUrlError("Unrecognized video URL"),
    );
    const res = await POST(makeReq({ url: "https://example.com/x" }), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/unrecognized/i);
    expect(linkReferenceVideoMock).not.toHaveBeenCalled();
  });

  it("returns 422 when scraping fails (ReferenceScrapeError)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    resolveMock.mockRejectedValue(
      new ReferenceScrapeError("Could not fetch video metadata"),
    );
    const res = await POST(makeReq({ url: "https://youtu.be/x" }), { params });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/fetch/i);
    expect(linkReferenceVideoMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the post is missing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    resolveMock.mockResolvedValue({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-new",
      created: true,
    });
    linkReferenceVideoMock.mockRejectedValue(new PostNotFoundError());
    const res = await POST(makeReq({ url: "https://youtu.be/x" }), { params });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/post/i);
  });

  it("returns 500 on an unexpected error", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    resolveMock.mockRejectedValue(new Error("db down"));
    const res = await POST(makeReq({ url: "https://youtu.be/x" }), { params });
    expect(res.status).toBe(500);
  });
});
