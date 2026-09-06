/**
 * Route tests for GET /api/inspiration/video/[id]/play — auth/rate-limit
 * gating, dual-table row loading, and translating
 * lib/inspiration/media-proxy.ts's PlaybackResolution into the right HTTP
 * response (302 redirect on playable, 202 on preparing, 501/503 on the two
 * failure classes, 404/400 on bad input) as well as the `?probe=1` variant
 * (always 200 JSON, never a redirect). The resolver itself is mocked here —
 * its own decision matrix is covered by
 * lib/inspiration/__tests__/media-proxy.test.ts and
 * lib/inspiration/__tests__/media-proxy-mirror.test.ts; the TikTok mirror
 * enqueue side-effect is covered by
 * __tests__/api/inspiration-video-play-mirror.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireGateMock,
  checkRateLimitMock,
  resolvePlayableVideoUrlMock,
  trendVideoFindUniqueMock,
  trendVideoUpdateMock,
  publicCreatorVideoFindUniqueMock,
  publicCreatorVideoUpdateMock,
  trendingFormatExampleVideoFindUniqueMock,
  trendingFormatExampleVideoUpdateMock,
} = vi.hoisted(() => ({
  requireGateMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
  resolvePlayableVideoUrlMock: vi.fn(),
  trendVideoFindUniqueMock: vi.fn(),
  trendVideoUpdateMock: vi.fn(),
  publicCreatorVideoFindUniqueMock: vi.fn(),
  publicCreatorVideoUpdateMock: vi.fn(),
  trendingFormatExampleVideoFindUniqueMock: vi.fn(),
  trendingFormatExampleVideoUpdateMock: vi.fn(),
}));

// ⛳ THE GUARD MOVED (2026-09-06), so the mock moved with it — same seam, same
// assertions. The route used to call `requireInspirationUser` from @/lib/plan;
// a plan-only gate 403'd the confined EDITOR seat the middleware exempts
// precisely so the marketplace can play a reference video. It now calls
// `requireReferenceVideoViewer`, the Pro/Max-OR-staff union extracted from the
// sibling insights route. See lib/inspiration/reference-video-access.ts.
vi.mock("@/lib/inspiration/reference-video-access", () => ({
  requireReferenceVideoViewer: requireGateMock,
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
// Same isolation this file already applies to session / rate-limit / prisma:
// importing the real module would construct live BullMQ Queues (and therefore
// real ioredis clients) at import time. The mirror-enqueue BEHAVIOUR is covered
// in __tests__/api/inspiration-video-play-mirror.test.ts; this file is about
// row loading and the HTTP response mapping.
vi.mock("@/lib/queue", () => ({ enqueueVideoMirror: vi.fn() }));
vi.mock("@/lib/inspiration/media-proxy", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/media-proxy")
  >("@/lib/inspiration/media-proxy");
  return { ...actual, resolvePlayableVideoUrl: resolvePlayableVideoUrlMock };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { findUnique: trendVideoFindUniqueMock, update: trendVideoUpdateMock },
    publicCreatorVideo: {
      findUnique: publicCreatorVideoFindUniqueMock,
      update: publicCreatorVideoUpdateMock,
    },
    trendingFormatExampleVideo: {
      findUnique: trendingFormatExampleVideoFindUniqueMock,
      update: trendingFormatExampleVideoUpdateMock,
    },
  },
}));

import { GET } from "@/app/api/inspiration/video/[id]/play/route";

function makeReq(id: string, qs: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/inspiration/video/${id}/play?${qs}`,
  );
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireGateMock.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
});

describe("GET /api/inspiration/video/[id]/play — auth + input gating", () => {
  it("returns the session error unmodified when not authed", async () => {
    const NextResponse = (await import("next/server")).NextResponse;
    const authError = NextResponse.json({ error: "unauthorized" }, { status: 401 });
    requireGateMock.mockResolvedValue({ userId: null, error: authError });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(401);
    expect(trendVideoFindUniqueMock).not.toHaveBeenCalled();
  });

  it("429s when rate-limited", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(429);
  });

  it("400s on a missing source", async () => {
    const res = await GET(makeReq("v1", ""), ctx("v1"));
    expect(res.status).toBe(400);
  });

  it("400s on an invalid source", async () => {
    const res = await GET(makeReq("v1", "source=BOGUS"), ctx("v1"));
    expect(res.status).toBe(400);
  });

  it("404s when the row doesn't exist", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(null);
    const res = await GET(makeReq("missing", "source=TREND_VIDEO"), ctx("missing"));
    expect(res.status).toBe(404);
    expect(resolvePlayableVideoUrlMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/inspiration/video/[id]/play — dual-table row loading", () => {
  it("loads a TREND_VIDEO row directly (platform column on the row itself)", async () => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "tv1",
      platform: "INSTAGRAM",
      postUrl: "https://instagram.com/p/x",
      mediaUrl: "https://cdninstagram.com/v.mp4",
      platformVideoId: "pv1",
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: "https://cdninstagram.com/fresh.mp4",
      origin: "stored",
    });

    const res = await GET(makeReq("tv1", "source=TREND_VIDEO"), ctx("tv1"));
    expect(res.status).toBe(302);
    expect(publicCreatorVideoFindUniqueMock).not.toHaveBeenCalled();
    expect(resolvePlayableVideoUrlMock).toHaveBeenCalledWith(
      {
        id: "tv1",
        platform: "INSTAGRAM",
        postUrl: "https://instagram.com/p/x",
        mediaUrl: "https://cdninstagram.com/v.mp4",
        platformVideoId: "pv1",
      },
      expect.objectContaining({ persistMediaUrl: expect.any(Function) }),
    );
  });

  it("loads a PUBLIC_CREATOR_VIDEO row and joins platform from creator", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      id: "pcv1",
      postUrl: "https://instagram.com/p/y",
      mediaUrl: null,
      platformVideoId: "pv2",
      creator: { platform: "INSTAGRAM" },
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unavailable",
      reason: "dead",
    });

    const res = await GET(
      makeReq("pcv1", "source=PUBLIC_CREATOR_VIDEO"),
      ctx("pcv1"),
    );
    expect(res.status).toBe(503);
    expect(trendVideoFindUniqueMock).not.toHaveBeenCalled();
    expect(resolvePlayableVideoUrlMock).toHaveBeenCalledWith(
      {
        id: "pcv1",
        platform: "INSTAGRAM",
        postUrl: "https://instagram.com/p/y",
        mediaUrl: null,
        platformVideoId: "pv2",
      },
      expect.any(Object),
    );
  });

  it("loads a TRENDING_FORMAT_EXAMPLE row's own cached mediaUrl (unsupported platform in this fixture)", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue({
      id: "fx1",
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@x/video/1",
      platformVideoId: "pv3",
      mediaUrl: null,
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unsupported",
      reason: "no-playable-media-for-TIKTOK",
    });

    const res = await GET(
      makeReq("fx1", "source=TRENDING_FORMAT_EXAMPLE"),
      ctx("fx1"),
    );
    expect(res.status).toBe(501);
    expect(trendVideoFindUniqueMock).not.toHaveBeenCalled();
    expect(publicCreatorVideoFindUniqueMock).not.toHaveBeenCalled();
    expect(resolvePlayableVideoUrlMock).toHaveBeenCalledWith(
      {
        id: "fx1",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@x/video/1",
        mediaUrl: null,
        platformVideoId: "pv3",
      },
      expect.any(Object),
    );
  });

  it("passes a TRENDING_FORMAT_EXAMPLE row's non-null cached mediaUrl through instead of forcing it null", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue({
      id: "fx2",
      platform: "INSTAGRAM",
      postUrl: "https://www.instagram.com/reel/x/",
      platformVideoId: "pv4",
      mediaUrl: "https://scontent.cdninstagram.com/v/cached.mp4",
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: "https://scontent.cdninstagram.com/v/cached.mp4",
      origin: "stored",
    });

    const res = await GET(
      makeReq("fx2", "source=TRENDING_FORMAT_EXAMPLE"),
      ctx("fx2"),
    );
    expect(res.status).toBe(302);
    expect(resolvePlayableVideoUrlMock).toHaveBeenCalledWith(
      {
        id: "fx2",
        platform: "INSTAGRAM",
        postUrl: "https://www.instagram.com/reel/x/",
        mediaUrl: "https://scontent.cdninstagram.com/v/cached.mp4",
        platformVideoId: "pv4",
      },
      expect.any(Object),
    );
  });

  it("404s when the TRENDING_FORMAT_EXAMPLE row doesn't exist", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue(null);
    const res = await GET(
      makeReq("missing", "source=TRENDING_FORMAT_EXAMPLE"),
      ctx("missing"),
    );
    expect(res.status).toBe(404);
    expect(resolvePlayableVideoUrlMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/inspiration/video/[id]/play — resolution -> HTTP response", () => {
  beforeEach(() => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "INSTAGRAM",
      postUrl: "https://instagram.com/p/x",
      mediaUrl: "https://cdninstagram.com/v.mp4",
      platformVideoId: "pv1",
    });
  });

  it("302-redirects to the resolved url on `playable`, with no-store caching", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: "https://cdninstagram.com/fresh.mp4",
      origin: "refreshed",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://cdninstagram.com/fresh.mp4");
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
  });

  it("501s on `unsupported`", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unsupported",
      reason: "no-playable-media-for-TIKTOK",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(501);
    const body = await res.json();
    expect(body.reason).toBe("no-playable-media-for-TIKTOK");
  });

  it("503s on `unavailable`", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unavailable",
      reason: "dead",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(503);
  });

  it("wires persistMediaUrl to the TrendVideo table for a TREND_VIDEO source", async () => {
    resolvePlayableVideoUrlMock.mockImplementation(async (_row, deps) => {
      await deps.persistMediaUrl("v1", "https://cdninstagram.com/fresh.mp4");
      return { status: "playable", url: "https://cdninstagram.com/fresh.mp4", origin: "refreshed" };
    });
    await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(trendVideoUpdateMock).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: { mediaUrl: "https://cdninstagram.com/fresh.mp4" },
    });
    expect(publicCreatorVideoUpdateMock).not.toHaveBeenCalled();
  });

  it("wires persistMediaUrl to the PublicCreatorVideo table for a PUBLIC_CREATOR_VIDEO source", async () => {
    publicCreatorVideoFindUniqueMock.mockResolvedValue({
      id: "pcv1",
      postUrl: "https://instagram.com/p/y",
      mediaUrl: null,
      platformVideoId: "pv2",
      creator: { platform: "INSTAGRAM" },
    });
    resolvePlayableVideoUrlMock.mockImplementation(async (_row, deps) => {
      await deps.persistMediaUrl("pcv1", "https://cdninstagram.com/fresh2.mp4");
      return { status: "playable", url: "https://cdninstagram.com/fresh2.mp4", origin: "refreshed" };
    });
    await GET(makeReq("pcv1", "source=PUBLIC_CREATOR_VIDEO"), ctx("pcv1"));
    expect(publicCreatorVideoUpdateMock).toHaveBeenCalledWith({
      where: { id: "pcv1" },
      data: { mediaUrl: "https://cdninstagram.com/fresh2.mp4" },
    });
    expect(trendVideoUpdateMock).not.toHaveBeenCalled();
  });

  it("wires persistMediaUrl to the TrendingFormatExampleVideo table for a TRENDING_FORMAT_EXAMPLE source", async () => {
    trendingFormatExampleVideoFindUniqueMock.mockResolvedValue({
      id: "fx1",
      platform: "INSTAGRAM",
      postUrl: "https://instagram.com/p/z",
      platformVideoId: "pv3",
      mediaUrl: null,
    });
    resolvePlayableVideoUrlMock.mockImplementation(async (_row, deps) => {
      await deps.persistMediaUrl("fx1", "https://cdninstagram.com/fresh3.mp4");
      return { status: "playable", url: "https://cdninstagram.com/fresh3.mp4", origin: "refreshed" };
    });
    const res = await GET(
      makeReq("fx1", "source=TRENDING_FORMAT_EXAMPLE"),
      ctx("fx1"),
    );
    expect(res.status).toBe(302);
    expect(trendingFormatExampleVideoUpdateMock).toHaveBeenCalledWith({
      where: { id: "fx1" },
      data: { mediaUrl: "https://cdninstagram.com/fresh3.mp4" },
    });
    expect(trendVideoUpdateMock).not.toHaveBeenCalled();
    expect(publicCreatorVideoUpdateMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/inspiration/video/[id]/play — `preparing` (TikTok, no mirror yet)", () => {
  beforeEach(() => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/123",
      mediaUrl: null,
      platformVideoId: "pv1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
    });
  });

  it("202s with the preparing JSON body (not a redirect)", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toEqual({ state: "preparing", reason: "tiktok-mirror-pending" });
  });

  it("503s with tiktok-mirror-failed (not preparing forever) when a prior mirror attempt is inside the 24h cooldown", async () => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/123",
      mediaUrl: null,
      platformVideoId: "pv1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: new Date(Date.now() - 60_000),
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.reason).toBe("tiktok-mirror-failed");
  });

  it("503s with missing-post-url rather than enqueuing a yt-dlp job it cannot run", async () => {
    // A yt-dlp job needs the page url; without it the worker could only reject
    // the job as `missing-source` AFTER the user had polled for the full 60s.
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "TIKTOK",
      postUrl: null,
      mediaUrl: null,
      platformVideoId: "pv1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO"), ctx("v1"));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.reason).toBe("missing-post-url");
  });

  it("probe reports missing-post-url as a 200 JSON unavailable state", async () => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "TIKTOK",
      postUrl: null,
      mediaUrl: null,
      platformVideoId: "pv1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      state: "unavailable",
      reason: "missing-post-url",
    });
  });
});

describe("GET /api/inspiration/video/[id]/play?probe=1 — always 200 JSON, never a redirect", () => {
  beforeEach(() => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/123",
      mediaUrl: null,
      platformVideoId: "pv1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
    });
  });

  it("200s with state=playable instead of redirecting, AND hands back the resolved url", async () => {
    // The url is what deletes a whole round trip from every play: without it
    // the client pointed <video src> back at this same route minus `probe=1`,
    // re-running session + rate limit + the DB read + a fresh presign purely to
    // 302 to a url THIS response already held. It is not a new disclosure —
    // that 302 hands the identical url to the identical browser one hop later.
    const signed = "https://bucket.s3.us-east-1.amazonaws.com/signed?X-Amz-Signature=x";
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: signed,
      origin: "mirror",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const body = await res.json();
    expect(body).toEqual({ state: "playable", reason: "mirror", url: signed });
  });

  it("never leaks a url on a NON-playable state", async () => {
    // `url` is meaningful only alongside `state: "playable"`. A `preparing` or
    // `unavailable` body carrying one would be a client bug waiting to happen
    // (mounting a <video> against a url nothing resolved).
    for (const resolution of [
      { status: "preparing", reason: "tiktok-mirror-pending" },
      { status: "unavailable", reason: "dead" },
      { status: "unsupported", reason: "no-playable-media-for-YOUTUBE" },
    ]) {
      resolvePlayableVideoUrlMock.mockResolvedValue(resolution);
      const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
      const body = await res.json();
      expect(body).not.toHaveProperty("url");
    }
  });

  it("200s with state=preparing", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ state: "preparing", reason: "tiktok-mirror-pending" });
  });

  it("200s with state=unavailable (cooldown-failed) instead of preparing forever", async () => {
    trendVideoFindUniqueMock.mockResolvedValue({
      id: "v1",
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/123",
      mediaUrl: null,
      platformVideoId: "pv1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: new Date(Date.now() - 60_000),
    });
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ state: "unavailable", reason: "tiktok-mirror-failed" });
  });

  it("200s with state=unsupported", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unsupported",
      reason: "no-playable-media-for-YOUTUBE",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ state: "unsupported", reason: "no-playable-media-for-YOUTUBE" });
  });

  it("200s with state=unavailable (generic Instagram failure)", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unavailable",
      reason: "dead",
    });
    const res = await GET(makeReq("v1", "source=TREND_VIDEO&probe=1"), ctx("v1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ state: "unavailable", reason: "dead" });
  });
});
