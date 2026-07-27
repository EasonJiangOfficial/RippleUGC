/**
 * The warm/live split inside the mirror job itself.
 *
 * Two properties are load-bearing here and both are about damage a speculative
 * system can do to a user who never asked for it:
 *
 *  1. COOLDOWN POISONING. A warm failure must never write
 *     `videoMirrorAttemptedAt`, because the play route reads that column as
 *     "terminal — show the dead-end panel, do not even try". At the measured
 *     ~2.4–6% post-retry failure rate a single backfill pass over the cold
 *     TikTok corpus would otherwise have dead-ended ~90–225 rows for 24h
 *     apiece, making warming actively worse than doing nothing for exactly the
 *     videos it failed on.
 *
 *  2. BUDGET TIER. Warm resolves must spend against the "warm" ceiling (45% of
 *     the daily limit), not the "interactive" one. Before this existed
 *     `mirrorTikTokVideoToStorage` called `resolve(pageUrl, apiKey)` with no
 *     tier at all, so every mirror job billed the interactive 6,000/day
 *     ceiling and was invisible to the bulk reserve.
 */
import { describe, it, expect, vi } from "vitest";
import {
  runVideoMirrorJob,
  runWarmVideoMirrorJob,
  shouldEnqueueVideoMirror,
  shouldWarmMirror,
  mirrorTikTokVideoToStorage,
  MIRROR_FAILURE_COOLDOWN_MS,
  WARM_MIRROR_FAILURE_COOLDOWN_MS,
  type VideoMirrorDb,
  type VideoMirrorReadDb,
  type VideoMirrorSource,
} from "@/lib/inspiration/video-mirror";
import type { TikTokApi23Tier } from "@/lib/scrape/tiktok-api23-budget";

/** The shape `recordVideoMirrorOutcome` passes to `<table>.update`. */
type UpdateArgs = { where: { id: string }; data: Record<string, unknown> };

/**
 * Mocks are declared with EXPLICIT parameter types rather than `vi.fn(async
 * () => …)`. An arrow with no parameters infers an args tuple of `[]`, so
 * `.mock.calls[0][0]` is a type error under `strict` — and, worse, the obvious
 * "fix" of casting the whole call site would erase the very argument these
 * tests exist to assert on.
 */
function makeDb() {
  const mkUpdate = () => vi.fn(async (_args: UpdateArgs) => ({}));
  const trendVideo = { update: mkUpdate() };
  const publicCreatorVideo = { update: mkUpdate() };
  const trendingFormatExampleVideo = { update: mkUpdate() };
  return {
    db: { trendVideo, publicCreatorVideo, trendingFormatExampleVideo } as VideoMirrorDb,
    trendVideo,
    publicCreatorVideo,
    trendingFormatExampleVideo,
  };
}

function makeReadDb(row: unknown): VideoMirrorReadDb {
  const findUnique = vi.fn(async (_args: unknown) => row);
  return {
    trendVideo: { findUnique },
    publicCreatorVideo: { findUnique },
    trendingFormatExampleVideo: { findUnique },
  } as unknown as VideoMirrorReadDb;
}

const FAILING_MIRROR = async (
  _source: VideoMirrorSource,
  _id: string,
  _pageUrl: string,
  _tier?: TikTokApi23Tier,
) => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const;

describe("cooldown poisoning — a warm failure must not dead-end a real user", () => {
  it("a WARM failure stamps videoMirrorWarmAttemptedAt ONLY", async () => {
    const { db, trendVideo } = makeDb();
    await expect(
      runVideoMirrorJob(
        {
          videoId: "v1",
          source: "TREND_VIDEO",
          pageUrl: "https://www.tiktok.com/@u/video/1",
          strategy: "yt-dlp",
          warm: true,
        },
        { attemptsMade: 0, configuredAttempts: 1 },
        { db, mirrorTikTok: FAILING_MIRROR },
      ),
    ).rejects.toThrow();

    expect(trendVideo.update).toHaveBeenCalledTimes(1);
    const data = trendVideo.update.mock.calls[0][0].data;
    expect(data).toHaveProperty("videoMirrorWarmAttemptedAt");
    // THE assertion this whole file exists for.
    expect(data).not.toHaveProperty("videoMirrorAttemptedAt");
  });

  it("a LIVE failure still stamps videoMirrorAttemptedAt, exactly as before", async () => {
    const { db, trendVideo } = makeDb();
    await expect(
      runVideoMirrorJob(
        {
          videoId: "v1",
          source: "TREND_VIDEO",
          pageUrl: "https://www.tiktok.com/@u/video/1",
          strategy: "yt-dlp",
        },
        { attemptsMade: 1, configuredAttempts: 2 },
        { db, mirrorTikTok: FAILING_MIRROR },
      ),
    ).rejects.toThrow();

    const data = trendVideo.update.mock.calls[0][0].data;
    expect(data).toHaveProperty("videoMirrorAttemptedAt");
    expect(data).not.toHaveProperty("videoMirrorWarmAttemptedAt");
  });

  it("a TERMINAL warm failure also spares the live cooldown", async () => {
    const { db, trendVideo } = makeDb();
    // No pageUrl → `missing-source` → terminal, stamped immediately.
    const out = await runVideoMirrorJob(
      { videoId: "v1", source: "TREND_VIDEO", strategy: "yt-dlp", warm: true },
      { attemptsMade: 0, configuredAttempts: 1 },
      { db },
    );
    expect(out.status).toBe("skipped");
    const data = trendVideo.update.mock.calls[0][0].data;
    expect(data).toHaveProperty("videoMirrorWarmAttemptedAt");
    expect(data).not.toHaveProperty("videoMirrorAttemptedAt");
  });

  it("THE COLD PATH SURVIVES: a warm-failed row is still fully playable", () => {
    const warmFailed = {
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
      videoMirrorWarmAttemptedAt: new Date(Date.now() - 1000),
    };
    // The live play path ignores the warm column entirely — the user gets a
    // real attempt, not the dead-end panel.
    expect(shouldEnqueueVideoMirror(warmFailed)).toBe(true);
    // …while the warm selector correctly declines to re-spend on it.
    expect(shouldWarmMirror(warmFailed)).toBe(false);
  });

  it("the asymmetry runs one way only: a LIVE failure suppresses warm too", () => {
    const liveFailed = {
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: new Date(Date.now() - 1000),
      videoMirrorWarmAttemptedAt: null,
    };
    expect(shouldEnqueueVideoMirror(liveFailed)).toBe(false);
    expect(shouldWarmMirror(liveFailed)).toBe(false);
  });

  it("both cooldowns expire on their own clocks", () => {
    const now = Date.now();
    const row = {
      mirroredVideoKey: null,
      videoMirrorAttemptedAt: null,
      videoMirrorWarmAttemptedAt: new Date(now - WARM_MIRROR_FAILURE_COOLDOWN_MS),
    };
    expect(shouldWarmMirror(row, now)).toBe(true);
    expect(WARM_MIRROR_FAILURE_COOLDOWN_MS).toBeGreaterThan(MIRROR_FAILURE_COOLDOWN_MS);
  });
});

describe("budget tier threading", () => {
  it("a warm job resolves at the WARM tier", async () => {
    const resolve = vi.fn(
      async (_url: string, _key: string, _tier?: TikTokApi23Tier) => null,
    );
    process.env.RAPIDAPI_KEY = "test-key";
    await mirrorTikTokVideoToStorage(
      "TREND_VIDEO",
      "v1",
      "https://www.tiktok.com/@u/video/1",
      { resolve, sleep: async () => {} },
      "warm",
    );
    expect(resolve).toHaveBeenCalled();
    for (const call of resolve.mock.calls) {
      expect(call[2]).toBe("warm");
    }
  });

  it("a live job still resolves at the INTERACTIVE tier by default", async () => {
    const resolve = vi.fn(
      async (_url: string, _key: string, _tier?: TikTokApi23Tier) => null,
    );
    process.env.RAPIDAPI_KEY = "test-key";
    await mirrorTikTokVideoToStorage(
      "TREND_VIDEO",
      "v1",
      "https://www.tiktok.com/@u/video/1",
      { resolve, sleep: async () => {} },
    );
    expect(resolve.mock.calls[0][2]).toBe("interactive");
  });

  it("runVideoMirrorJob forwards the payload's tier to the mirror function", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    await expect(
      runVideoMirrorJob(
        {
          videoId: "v1",
          source: "TREND_VIDEO",
          pageUrl: "https://www.tiktok.com/@u/video/1",
          strategy: "yt-dlp",
          warm: true,
          tier: "warm",
        },
        { attemptsMade: 0, configuredAttempts: 1 },
        { db, mirrorTikTok },
      ),
    ).rejects.toThrow();
    expect(mirrorTikTok).toHaveBeenCalledWith(
      "TREND_VIDEO",
      "v1",
      "https://www.tiktok.com/@u/video/1",
      "warm",
    );
  });

  it("a payload with NO tier defaults to interactive (in-flight Redis jobs)", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    await expect(
      runVideoMirrorJob(
        {
          videoId: "v1",
          source: "TREND_VIDEO",
          pageUrl: "https://www.tiktok.com/@u/video/1",
          strategy: "yt-dlp",
        },
        { attemptsMade: 0, configuredAttempts: 1 },
        { db, mirrorTikTok },
      ),
    ).rejects.toThrow();
    expect(mirrorTikTok.mock.calls[0][3]).toBe("interactive");
  });
});

describe("runWarmVideoMirrorJob — the run-time re-read", () => {
  const payload = {
    videoId: "v1",
    source: "TREND_VIDEO" as const,
    pageUrl: "https://www.tiktok.com/@u/video/1",
    strategy: "yt-dlp" as const,
    warm: true,
    tier: "warm" as const,
  };

  it("spends NOTHING when the row was mirrored while the job sat in the queue", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    const out = await runWarmVideoMirrorJob(
      payload,
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb({
          mirroredVideoKey: "inspiration/videos/TREND_VIDEO/v1.mp4",
          videoMirrorAttemptedAt: null,
          videoMirrorWarmAttemptedAt: null,
        }),
        mirrorTikTok,
      },
    );
    expect(out).toEqual({ status: "skipped-stale", reason: "not-warmable" });
    // The whole point: no resolve, so no metered RapidAPI call.
    expect(mirrorTikTok).not.toHaveBeenCalled();
  });

  it("spends nothing when the row was deleted between enqueue and run", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    const out = await runWarmVideoMirrorJob(
      payload,
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb: makeReadDb(null), mirrorTikTok },
    );
    expect(out).toEqual({ status: "skipped-stale", reason: "gone" });
    expect(mirrorTikTok).not.toHaveBeenCalled();
  });

  it("spends nothing when a live attempt failed while the job was queued", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    const out = await runWarmVideoMirrorJob(
      payload,
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb({
          mirroredVideoKey: null,
          videoMirrorAttemptedAt: new Date(),
          videoMirrorWarmAttemptedAt: null,
        }),
        mirrorTikTok,
      },
    );
    expect(out.status).toBe("skipped-stale");
    expect(mirrorTikTok).not.toHaveBeenCalled();
  });

  it("skips rather than proceeding blind when the re-read itself fails", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    const readDb = {
      trendVideo: {
        findUnique: vi.fn(async () => {
          throw new Error("db down");
        }),
      },
      publicCreatorVideo: { findUnique: vi.fn() },
      trendingFormatExampleVideo: { findUnique: vi.fn() },
    } as unknown as VideoMirrorReadDb;

    const out = await runWarmVideoMirrorJob(
      payload,
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb, mirrorTikTok },
    );
    expect(out.status).toBe("skipped-stale");
    expect(mirrorTikTok).not.toHaveBeenCalled();
  });

  it("proceeds normally for a row that still wants warming", async () => {
    const { db } = makeDb();
    const mirrorTikTok = vi.fn(
      async (
        _source: VideoMirrorSource,
        _id: string,
        _pageUrl: string,
        _tier?: TikTokApi23Tier,
      ) => ({
        status: "mirrored" as const,
        key: "k",
        bytes: 42,
        contentType: "video/mp4",
      }),
    );
    const out = await runWarmVideoMirrorJob(
      payload,
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb({
          mirroredVideoKey: null,
          videoMirrorAttemptedAt: null,
          videoMirrorWarmAttemptedAt: null,
        }),
        mirrorTikTok,
      },
    );
    expect(out).toMatchObject({ status: "mirrored", key: "k" });
    expect(mirrorTikTok).toHaveBeenCalledTimes(1);
  });

  it("reads the table matching the job's source, not always TrendVideo", async () => {
    const { db } = makeDb();
    const findUnique = vi.fn(async (_args: unknown) => null);
    const readDb = {
      trendVideo: { findUnique: vi.fn() },
      publicCreatorVideo: { findUnique },
      trendingFormatExampleVideo: { findUnique: vi.fn() },
    } as unknown as VideoMirrorReadDb;

    await runWarmVideoMirrorJob(
      { ...payload, source: "PUBLIC_CREATOR_VIDEO" },
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb },
    );
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "v1" } }),
    );
    expect(readDb.trendVideo.findUnique).not.toHaveBeenCalled();
  });
});
