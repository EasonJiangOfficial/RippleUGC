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
 *   - a genuinely unsupported platform still 501s and never enqueues a mirror;
 *   - TikTok's NEW `preparing` path: a never-attempted row enqueues exactly
 *     one yt-dlp mirror job and answers 202, while a row inside the 24h
 *     failure cooldown enqueues NOTHING and answers `unavailable` instead of
 *     `preparing` forever (the owner's "don't retry a dead post forever"
 *     requirement).
 *
 * `resolvePlayableVideoUrl` is mocked here on purpose: the resolution logic
 * itself is covered in lib/inspiration/__tests__/media-proxy-mirror.test.ts,
 * so this file isolates the enqueue decision.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireGateMock = vi.fn();
const checkRateLimitMock = vi.fn();
const resolvePlayableVideoUrlMock = vi.fn();
const enqueueVideoMirrorMock = vi.fn();
const trendVideoFindUniqueMock = vi.fn();

// ⬅️ WAS `vi.mock("@/lib/session", { requireSession })` (2026-09-03). The play
// route moved off the session-only gate onto the library's plan gate when the
// owner narrowed inspiration to PRO (*"limit the inspiration page to pro and
// max plan no lite"*, *"also adjust the gating"*). Same call shape, same
// `{ userId, error }` return, so every case below is unchanged.
// ⛳ THE GUARD MOVED (2026-09-06), so the mock moved with it — same seam, same
// assertions. `.../play` used to call `requireInspirationUser` from @/lib/plan;
// a plan-only gate 403'd the confined EDITOR seat the middleware exempts
// precisely so the marketplace can play a reference video. It now calls
// `requireReferenceVideoViewer`, the Pro/Max-OR-staff union shared with the
// sibling insights route. See lib/inspiration/reference-video-access.ts.
vi.mock("@/lib/inspiration/reference-video-access", () => ({
  requireReferenceVideoViewer: () => requireGateMock(),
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

// `videoMirrorJobId` is exercised for REAL below (the route's mocked enqueue
// cannot observe de-dup, which is the whole point of the cooldown test). Import
// -ing the real lib/queue constructs Queues at module scope, so bullmq and the
// Redis connection are stubbed to keep that free of I/O — same shape as
// lib/__tests__/video-mirror-queue.test.ts.
vi.mock("bullmq", () => {
  function Queue() {}
  Queue.prototype.add = vi.fn(async () => ({ id: "x" }));
  Queue.prototype.getJob = vi.fn();
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { findUnique: (...a: unknown[]) => trendVideoFindUniqueMock(...a), update: vi.fn() },
    publicCreatorVideo: { findUnique: vi.fn(), update: vi.fn() },
    trendingFormatExampleVideo: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

const { GET } = await import("@/app/api/inspiration/video/[id]/play/route");
const { videoMirrorJobId } =
  await vi.importActual<typeof import("@/lib/queue")>("@/lib/queue");
const { MIRROR_FAILURE_COOLDOWN_MS, shouldEnqueueVideoMirror } = await import(
  "@/lib/inspiration/video-mirror"
);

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
  requireGateMock.mockResolvedValue({ userId: "user-1", error: null });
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

describe("a genuinely unsupported platform (e.g. YouTube) stays honestly unsupported", () => {
  it("returns 501 and enqueues no mirror", async () => {
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "unsupported",
      reason: "no-playable-media-for-YOUTUBE",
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

describe("TikTok `preparing` — the route kicks off the yt-dlp mirror", () => {
  /** A never-mirrored, never-attempted TikTok row. */
  function tiktokRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "vid-1",
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/123456",
      mediaUrl: null,
      platformVideoId: "tt-1",
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
      ...overrides,
    };
  }

  it("enqueues exactly one yt-dlp job carrying pageUrl, and answers 202", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(tiktokRow());
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toEqual({ state: "preparing", reason: "tiktok-mirror-pending" });
    expect(enqueueVideoMirrorMock).toHaveBeenCalledTimes(1);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledWith({
      videoId: "vid-1",
      source: "TREND_VIDEO",
      pageUrl: "https://www.tiktok.com/@creator/video/123456",
      strategy: "yt-dlp",
    });
  });

  it("does NOT retry forever: a row inside the 24h failure cooldown enqueues nothing and answers unavailable", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(
      tiktokRow({ videoMirrorAttemptedAt: new Date(Date.now() - 60_000) }),
    );
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.reason).toBe("tiktok-mirror-failed");
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });

  it("re-arms after the cooldown expires: a row whose failed attempt is OLDER than 24h enqueues again", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(
      tiktokRow({ videoMirrorAttemptedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }),
    );
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(202);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledTimes(1);
  });

  /**
   * `retry=1` — the escape hatch that makes the player's Retry button real.
   *
   * The 24h cooldown above is correct for a genuinely dead post and WRONG for
   * the failure that actually dominates: tiktok-api23 answering an empty HTTP
   * 204. Measured 2026-07-26, 5 of 6 production posts whose resolve failed
   * resolved fine within the following minute. Without this branch, Retry
   * re-probed, hit the cooldown, and re-rendered the identical failure panel
   * for a full day — a button that named an action it could not perform.
   */
  it("retry=1 overrides the cooldown, enqueues a FORCED job, and answers preparing again", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(
      tiktokRow({ videoMirrorAttemptedAt: new Date(Date.now() - 60_000) }),
    );
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });

    const res = await GET(
      new NextRequest(
        "http://localhost/api/inspiration/video/vid-1/play?source=TREND_VIDEO&probe=1&retry=1",
      ),
      params(),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      state: "preparing",
      reason: "tiktok-mirror-pending",
    });
    // `force` is not cosmetic: the cooldown-bucketed jobId is byte-identical to
    // the retained failed job's, and bullmq's add() on an existing key is a
    // silent no-op — so without it this enqueue would resolve "successfully"
    // and run nothing at all.
    expect(enqueueVideoMirrorMock).toHaveBeenCalledTimes(1);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledWith(
      {
        videoId: "vid-1",
        source: "TREND_VIDEO",
        pageUrl: "https://www.tiktok.com/@creator/video/123456",
        strategy: "yt-dlp",
      },
      { force: true },
    );
  });

  it("retry=1 costs its own narrow rate-limit bucket, and falls back to the honest failure when spent", async () => {
    trendVideoFindUniqueMock.mockResolvedValue(
      tiktokRow({ videoMirrorAttemptedAt: new Date(Date.now() - 60_000) }),
    );
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    // The ordinary probe bucket still allows; only the force bucket is spent.
    checkRateLimitMock.mockImplementation(async (key: string) =>
      key.startsWith("inspiration-video-mirror-force:")
        ? { allowed: false }
        : { allowed: true },
    );

    const res = await GET(
      new NextRequest(
        "http://localhost/api/inspiration/video/vid-1/play?source=TREND_VIDEO&probe=1&retry=1",
      ),
      params(),
    );

    // Never a `preparing` state nothing is working on — that would be the
    // infinite-spinner bug this whole route exists to prevent.
    expect(await res.json()).toEqual({
      state: "unavailable",
      reason: "tiktok-mirror-failed",
    });
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      "inspiration-video-mirror-force:user-1",
      { maxRequests: 10, windowSec: 60 },
    );
  });

  it("retry=1 on a row that is NOT in cooldown takes the ordinary path — one job, unforced", async () => {
    // The force branch must be reachable only when the cooldown is what is
    // blocking. Otherwise every retry would burn the force budget and mint a
    // second jobId namespace for no reason.
    trendVideoFindUniqueMock.mockResolvedValue(tiktokRow());
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });

    const res = await GET(
      new NextRequest(
        "http://localhost/api/inspiration/video/vid-1/play?source=TREND_VIDEO&retry=1",
      ),
      params(),
    );

    expect(res.status).toBe(202);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledTimes(1);
    expect(enqueueVideoMirrorMock).toHaveBeenCalledWith({
      videoId: "vid-1",
      source: "TREND_VIDEO",
      pageUrl: "https://www.tiktok.com/@creator/video/123456",
      strategy: "yt-dlp",
    });
    expect(checkRateLimitMock).not.toHaveBeenCalledWith(
      expect.stringContaining("inspiration-video-mirror-force:"),
      expect.anything(),
    );
  });

  it("rejects a postUrl that is not a TikTok page url instead of handing it to yt-dlp", async () => {
    // `pageUrl` becomes an argument to a subprocess on the worker. A row whose
    // postUrl points anywhere else must never become a job — yt-dlp would
    // happily extract from it (or from an internal host).
    trendVideoFindUniqueMock.mockResolvedValue(
      tiktokRow({ postUrl: "https://evil.example.com/@x/video/1" }),
    );
    resolvePlayableVideoUrlMock.mockResolvedValue({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });

    const res = await GET(req(), params());

    expect(res.status).toBe(503);
    expect((await res.json()).reason).toBe("unmirrorable-post-url");
    expect(enqueueVideoMirrorMock).not.toHaveBeenCalled();
  });
});

/**
 * The route half of the cooldown is covered above, but "the route called the
 * enqueue mock" says NOTHING about whether the enqueue does any work — and the
 * defect was precisely that it did not. `removeOnFail: { count: 500 }` retains
 * a failed job's key, and bullmq's `add()` on an existing key is a silent
 * no-op, so the STATIC jobId this route used to produce meant every post-
 * cooldown play enqueued nothing at all: the row was never re-stamped, so it
 * stayed retry-eligible and answered `preparing` on every play forever. For
 * TikTok, whose only byte path is the mirror, that is a permanent spinner.
 *
 * These assertions therefore run the REAL `videoMirrorJobId` around the same
 * boundary `shouldEnqueueVideoMirror` uses, which is the only thing that can
 * observe the de-dup the route's mock hides.
 */
describe("the enqueue the route makes is a real one — jobId rotates with the cooldown", () => {
  const AT = 1_800_000_000_000;

  it("is unchanged while the row is still inside its cooldown (burst de-dup survives)", () => {
    const first = videoMirrorJobId("vid-1", "TREND_VIDEO", AT);
    // Ten concurrent first-plays a few seconds apart collapse into one job.
    for (const offset of [0, 1, 250, 3_000, 59_000]) {
      expect(videoMirrorJobId("vid-1", "TREND_VIDEO", AT + offset)).toBe(first);
    }
  });

  it("CHANGES once the row becomes retry-eligible again, so the re-enqueue actually runs", () => {
    const atFailure = AT;
    const afterCooldown = AT + MIRROR_FAILURE_COOLDOWN_MS;

    // Sanity: this is the same clock the route's predicate uses to decide.
    expect(
      shouldEnqueueVideoMirror(
        { mirroredVideoKey: null, videoMirrorAttemptedAt: new Date(atFailure) },
        afterCooldown,
      ),
    ).toBe(true);

    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", afterCooldown)).not.toBe(
      videoMirrorJobId("vid-1", "TREND_VIDEO", atFailure),
    );
  });
});
