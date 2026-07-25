/**
 * Tests for the mirror orchestration in
 * GET /api/inspiration/video/[id]/play/route.ts.
 *
 * Covers the route's half of the lazy-mirror contract:
 *   - a first play that resolves to an EXPIRING url enqueues exactly one
 *     background mirror, and still returns the 302 immediately;
 *   - a play already served from S3 (`origin: "mirror"`) enqueues nothing;
 *   - a row inside the failure cooldown enqueues nothing;
 *   - a failed / impossible enqueue never degrades the response;
 *   - TikTok still 501s and never enqueues a mirror.
 *
 * `resolvePlayableVideoUrl` is mocked here on purpose: the resolution logic
 * itself is covered in lib/inspiration/__tests__/media-proxy-mirror.test.ts,
 * so this file isolates the enqueue decision.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const resolvePlayableVideoUrlMock = vi.fn();
const enqueueVideoMirrorMock = vi.fn();
const trendVideoFindUniqueMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

vi.mock("@/lib/inspiration/media-proxy", () => ({
  resolvePlayableVideoUrl: (...args: unknown[]) => resolvePlayableVideoUrlMock(...args),
}));

vi.mock("@/lib/queue", () => ({
  enqueueVideoMirror: (...args: unknown[]) => enqueueVideoMirrorMock(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { findUnique: (...a: unknown[]) => trendVideoFindUniqueMock(...a), update: vi.fn() },
    publicCreatorVideo: { findUnique: vi.fn(), update: vi.fn() },
    trendingFormatExampleVideo: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

const { GET } = await import("@/app/api/inspiration/video/[id]/play/route");

const LIVE_CDN_URL = "https://scontent.cdninstagram.com/v/fresh.mp4";
const PRESIGNED = "https://bucket.s3.us-east-1.amazonaws.com/obj?X-Amz-Signature=x";

function req(id = "vid-1", source = "TREND_VIDEO"): NextRequest {
  return new NextRequest(
    `http://localhost/api/inspiration/video/${id}/play?source=${source}`,
  );
}

function params(id = "vid-1") {
  return { params: Promise.resolve({ id }) };
}

/** A not-yet-mirrored, never-attempted TrendVideo row. */
function unmirroredRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "vid-1",
    platform: "INSTAGRAM",
    postUrl: "https://www.instagram.com/reel/ABC/",
    mediaUrl: LIVE_CDN_URL,
    platformVideoId: "ig-1",
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  enqueueVideoMirrorMock.mockResolvedValue(true);
  trendVideoFindUniqueMock.mockResolvedValue(unmirroredRow());
  resolvePlayableVideoUrlMock.mockResolvedValue({
    status: "playable",
    url: LIVE_CDN_URL,
    origin: "stored",
  });
});

describe("first play — enqueues exactly one mirror", () => {
  it("enqueues one job carrying the freshly-resolved url, and still 302s", async () => {
    const res = await GET(req(), params());

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(LIVE_CDN_URL);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledTimes(1);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledWith({
      videoId: "vid-1",
      source: "TREND_VIDEO",
      // Passing the just-resolved url is what keeps the worker from having to
      // re-resolve — a re-resolve would mean a second paid RapidAPI call.
      sourceUrl: LIVE_CDN_URL,
    });
  });

  it("enqueues on a REFRESHED url too (the paid path is exactly what we want to stop repeating)", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: LIVE_CDN_URL,
      origin: "refreshed",
    });

    await GET(req(), params());

    expect(enqueueVideoMirrorMock).toHaveBeenCalledTimes(1);
  });
});

describe("later plays — no enqueue, no RapidAPI", () => {
  it("enqueues NOTHING once the video is served from the S3 mirror", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(
      unmirroredRow({ mirroredVideoKey: "inspiration/videos/TREND_VIDEO/vid-1.mp4" }),
    );
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: PRESIGNED,
      origin: "mirror",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(PRESIGNED);
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });

  it("does not re-enqueue a row whose mirror failed inside the cooldown", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(
      unmirroredRow({ videoMirrorAttemptedAt: new Date(Date.now() - 60_000) }),
    );

    const res = await GET(req(), params());

    // Playback still works — we just stop retrying a doomed download.
    expect(res.status).toBe(302);
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });
});

describe("the mirror is a side-effect — it can never break playback", () => {
  it("still returns the 302 when the enqueue reports failure (Redis down)", async () => {
    enqueueVideoMirrorMock.mockResolvedValue(false);

    const res = await GET(req(), params());

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(LIVE_CDN_URL);
  });

  it("never enqueues an off-allowlist url", async () => {
    // Defense in depth: the resolver already allowlists, but the worker will
    // re-check too, so an unmirrorable url should not even become a job.
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "playable",
      url: "https://evil.example.com/clip.mp4",
      origin: "stored",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(302);
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });
});

describe("TikTok stays honestly unsupported", () => {
  it("returns 501 and enqueues no mirror", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unsupported",
      reason: "no-playable-media-for-TIKTOK",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(501);
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });

  it("returns 503 on an unavailable resolution and enqueues no mirror", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unavailable",
      reason: "post-deleted-or-unavailable",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(503);
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });
});
