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
  const platformPost = { update: mkUpdate() };
  return {
    db: { trendVideo, publicCreatorVideo, trendingFormatExampleVideo, platformPost } as VideoMirrorDb,
    trendVideo,
    publicCreatorVideo,
    trendingFormatExampleVideo,
    platformPost,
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

/**
 * THE BUDGET-EXHAUSTION FAILURE MODE — the one that makes the daily cap safe
 * instead of destructive.
 *
 * Hitting the warm ceiling is this tier's DESIGNED steady state (see
 * lib/scrape/tiktok-api23-budget.ts#WARM_BLOCK_FRACTION: "warm work is supposed
 * to consume its allowance and stop, every day, for as long as there is a cold
 * corpus left"). So the behaviour at the ceiling is not an edge case — it is
 * what the system does every single day once the backlog is bigger than one
 * day's allowance, which is the entire premise of a resumable backfill.
 *
 * What it did before this guard: `resolveTikTokPlayableUrl` returns `null` for
 * BOTH a genuine 204 and a budget refusal — they are indistinguishable to the
 * caller. So a budget-blocked warm job walked the full
 * TIKTOK_RESOLVE_ATTEMPTS(5) loop, sleeping TIKTOK_RESOLVE_RETRY_DELAY_MS
 * between each (~4.8 s of a warm slot spent on nothing), returned
 * `fetch-failed`, and — because the warm queue runs `attempts: 1`, making
 * attempt 1 the FINAL attempt — stamped `videoMirrorWarmAttemptedAt`. That
 * stamp is a SEVEN-DAY exclusion (WARM_MIRROR_FAILURE_COOLDOWN_MS) applied to a
 * row nothing was ever actually spent on.
 *
 * The blast radius is the whole deferred tail: every job the backfill queued
 * beyond today's allowance, plus every top-60 trending row the ingest hook
 * enqueues after the ceiling is reached. All of them get blacklisted for a week
 * without a single metered call being made — which silently falsifies the two
 * claims the feature rests on: the script's "re-run tomorrow; the selector
 * resumes itself" and the ingest hook's "re-running is free (three de-dup
 * layers)".
 *
 * The fix is a pre-check at the top of the warm job. Note it must be scoped to
 * METERED work only: Instagram warm jobs are direct-fetch and cost zero
 * provider calls, so a TikTok budget refusal must not stop them.
 */
describe("runWarmVideoMirrorJob — warm budget exhaustion must not blacklist untried rows", () => {
  const tiktokPayload = {
    videoId: "v1",
    source: "TREND_VIDEO" as const,
    pageUrl: "https://www.tiktok.com/@u/video/1",
    strategy: "yt-dlp" as const,
    warm: true,
    tier: "warm" as const,
  };

  const WARMABLE_ROW = {
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    videoMirrorWarmAttemptedAt: null,
  };

  it("spends nothing and stamps NOTHING when the warm budget is exhausted", async () => {
    const { db, trendVideo } = makeDb();
    const mirrorTikTok = vi.fn(FAILING_MIRROR);

    const out = await runWarmVideoMirrorJob(
      tiktokPayload,
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb(WARMABLE_ROW),
        mirrorTikTok,
        checkWarmBudget: async () => ({ allowed: false }),
      },
    );

    expect(out).toEqual({
      status: "skipped-budget",
      reason: "warm-budget-exhausted",
    });
    // Nothing resolved => no metered RapidAPI call, and no ~4.8 s of a warm
    // slot burned sleeping between five refusals.
    expect(mirrorTikTok).not.toHaveBeenCalled();
    // THE REGRESSION THIS FILE EXISTS TO FORBID: no cooldown stamp of any
    // kind. A row we declined to try is not a row that failed.
    expect(trendVideo.update).not.toHaveBeenCalled();
  });

  it("leaves the row fully warmable, so tomorrow's run genuinely resumes it", async () => {
    const { db } = makeDb();
    const now = Date.now();

    await runWarmVideoMirrorJob(
      tiktokPayload,
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb(WARMABLE_ROW),
        mirrorTikTok: vi.fn(FAILING_MIRROR),
        checkWarmBudget: async () => ({ allowed: false }),
      },
      now,
    );

    // The row is untouched, so the selector still picks it up — this is the
    // property `scripts/backfill-warm-video-mirrors.ts` advertises as
    // "the SELECTOR is the resume state".
    expect(shouldWarmMirror(WARMABLE_ROW, now)).toBe(true);
    // And it was never even one day, let alone seven, out of the running.
    expect(
      shouldWarmMirror(WARMABLE_ROW, now + WARM_MIRROR_FAILURE_COOLDOWN_MS),
    ).toBe(true);
  });

  it("does NOT stop free Instagram warming — the TikTok ceiling is not its ceiling", async () => {
    const { db } = makeDb();
    const mirrorDirect = vi.fn(
      async (_source: VideoMirrorSource, _id: string, _sourceUrl: string) => ({
        status: "mirrored" as const,
        key: "k",
        bytes: 42,
        contentType: "video/mp4",
      }),
    );

    const out = await runWarmVideoMirrorJob(
      {
        videoId: "ig1",
        source: "TREND_VIDEO",
        sourceUrl: "https://scontent.cdninstagram.com/v/x.mp4",
        strategy: "direct-fetch",
        warm: true,
      },
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb(WARMABLE_ROW),
        mirrorDirect,
        // Exhausted — and irrelevant, because this job costs zero calls.
        checkWarmBudget: async () => ({ allowed: false }),
      },
    );

    expect(out).toMatchObject({ status: "mirrored" });
    expect(mirrorDirect).toHaveBeenCalledTimes(1);
  });

  it("runs normally when the budget still has room", async () => {
    const { db } = makeDb();
    const checkWarmBudget = vi.fn(async () => ({ allowed: true }));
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
      tiktokPayload,
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb: makeReadDb(WARMABLE_ROW), mirrorTikTok, checkWarmBudget },
    );

    expect(out).toMatchObject({ status: "mirrored" });
    expect(mirrorTikTok).toHaveBeenCalledTimes(1);
    expect(checkWarmBudget).toHaveBeenCalledTimes(1);
  });

  it("checks the budget only AFTER the row re-read rules the job in", async () => {
    // Ordering matters for cost: an already-mirrored row must short-circuit
    // before we bother Redis for a budget number at all.
    const { db } = makeDb();
    const checkWarmBudget = vi.fn(async () => ({ allowed: true }));

    const out = await runWarmVideoMirrorJob(
      tiktokPayload,
      { attemptsMade: 0, configuredAttempts: 1 },
      {
        db,
        readDb: makeReadDb({
          ...WARMABLE_ROW,
          mirroredVideoKey: "inspiration/videos/TREND_VIDEO/v1.mp4",
        }),
        mirrorTikTok: vi.fn(FAILING_MIRROR),
        checkWarmBudget,
      },
    );

    expect(out).toEqual({ status: "skipped-stale", reason: "not-warmable" });
    expect(checkWarmBudget).not.toHaveBeenCalled();
  });

  it("a genuine resolve failure still stamps the warm cooldown", async () => {
    // The guard must not swallow real failures — a row that was actually tried
    // and failed still earns its 7-day warm cooldown, which is what stops the
    // backfill re-burning ~3.2 calls on the same doomed post every run.
    const { db, trendVideo } = makeDb();

    await expect(
      runWarmVideoMirrorJob(
        tiktokPayload,
        { attemptsMade: 0, configuredAttempts: 1 },
        {
          db,
          readDb: makeReadDb(WARMABLE_ROW),
          mirrorTikTok: vi.fn(FAILING_MIRROR),
          checkWarmBudget: async () => ({ allowed: true }),
        },
      ),
    ).rejects.toThrow(/fetch-failed/);

    expect(trendVideo.update).toHaveBeenCalledTimes(1);
    const args = trendVideo.update.mock.calls[0][0];
    expect(Object.keys(args.data)).toEqual(["videoMirrorWarmAttemptedAt"]);
  });
});

// Owner 2026-11-04: "if theyre scraped why are they not automatically
// downloaded". REPLACES the 2026-10-25 opened-only rule: member posts
// (PLATFORM_POST) are now warmed by the member-video-warm cron. PlatformPost
// has no warm column and its one cooldown column is the coach click path's 24h
// lockout, so a warm failure there must write NOTHING.
describe("PLATFORM_POST is warm-capable (owner 2026-11-04)", () => {
  const ppPayload = {
    videoId: "pp-1",
    source: "PLATFORM_POST" as const,
    pageUrl: "https://www.tiktok.com/@u/video/1",
    strategy: "yt-dlp" as const,
    warm: true,
    tier: "warm" as const,
  };
  function ppReadDb(row: unknown) {
    const findUnique = vi.fn(async (_args: unknown) => row);
    const other = { findUnique: vi.fn() };
    return {
      findUnique,
      readDb: {
        trendVideo: other,
        publicCreatorVideo: other,
        trendingFormatExampleVideo: other,
        platformPost: { findUnique },
      } as unknown as VideoMirrorReadDb,
    };
  }
  const COLD = { mirroredVideoKey: null, videoMirrorAttemptedAt: null };
  const quiet = { warn: () => {}, log: () => {} };

  it("re-reads PlatformPost (live columns only), spends on the WARM tier, and records the key on success", async () => {
    const { db, platformPost } = makeDb();
    const { readDb, findUnique } = ppReadDb(COLD);
    const mirrorTikTok = vi.fn(
      async (_s: VideoMirrorSource, _i: string, _p: string, _t?: TikTokApi23Tier) =>
        ({ status: "mirrored", key: "inspiration/videos/PLATFORM_POST/pp-1.mp4", bytes: 9, contentType: "video/mp4" }) as const,
    );
    const out = await runWarmVideoMirrorJob(
      ppPayload,
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb, mirrorTikTok, checkWarmBudget: async () => ({ allowed: true }), logger: quiet },
    );
    expect(out.status).toBe("mirrored");
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      select: { mirroredVideoKey: true, videoMirrorAttemptedAt: true },
    });
    expect(mirrorTikTok.mock.calls[0][3]).toBe("warm");
    expect(platformPost.update).toHaveBeenCalledTimes(1);
    expect(platformPost.update.mock.calls[0][0].data.mirroredVideoKey).toBe(
      "inspiration/videos/PLATFORM_POST/pp-1.mp4",
    );
  });

  it("a warm FAILURE stamps nothing on PlatformPost, so the click path still tries", async () => {
    const { db, trendVideo, publicCreatorVideo, trendingFormatExampleVideo, platformPost } = makeDb();
    const { readDb } = ppReadDb(COLD);
    await expect(
      runWarmVideoMirrorJob(
        ppPayload,
        { attemptsMade: 0, configuredAttempts: 1 }, // attempt 1 IS the final one on the warm queue
        { db, readDb, mirrorTikTok: vi.fn(FAILING_MIRROR), checkWarmBudget: async () => ({ allowed: true }), logger: quiet },
      ),
    ).rejects.toThrow(/fetch-failed/);
    for (const t of [trendVideo, publicCreatorVideo, trendingFormatExampleVideo, platformPost]) {
      expect(t.update).not.toHaveBeenCalled();
    }
    // The row the click path reads is untouched, so a coach's click enqueues a live mirror.
    expect(shouldEnqueueVideoMirror(COLD)).toBe(true);
  });

  it("a TERMINAL warm failure (malformed payload) also stamps nothing on PlatformPost", async () => {
    const { db, platformPost } = makeDb();
    const { readDb } = ppReadDb(COLD);
    const out = await runWarmVideoMirrorJob(
      { ...ppPayload, pageUrl: undefined },
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb, checkWarmBudget: async () => ({ allowed: true }), logger: quiet },
    );
    expect(out).toEqual({ status: "skipped", reason: "missing-source" });
    expect(platformPost.update).not.toHaveBeenCalled();
  });

  it("a PlatformPost a coach's click mirrored while the job sat queued spends nothing", async () => {
    const { db } = makeDb();
    const { readDb } = ppReadDb({ mirroredVideoKey: "inspiration/videos/PLATFORM_POST/pp-1.mp4", videoMirrorAttemptedAt: null });
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    const checkWarmBudget = vi.fn(async () => ({ allowed: true }));
    const out = await runWarmVideoMirrorJob(
      ppPayload,
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb, mirrorTikTok, checkWarmBudget, logger: quiet },
    );
    expect(out).toEqual({ status: "skipped-stale", reason: "not-warmable" });
    expect(checkWarmBudget).not.toHaveBeenCalled();
    expect(mirrorTikTok).not.toHaveBeenCalled();
  });

  it("a forged unknown source is skipped before ANY spend or stamp", async () => {
    const { db, trendVideo, publicCreatorVideo, trendingFormatExampleVideo, platformPost } = makeDb();
    const { readDb } = ppReadDb(COLD);
    const mirrorTikTok = vi.fn(FAILING_MIRROR);
    const checkWarmBudget = vi.fn(async () => ({ allowed: true }));
    const out = await runWarmVideoMirrorJob(
      { ...ppPayload, source: "SOMETHING_ELSE" as unknown as VideoMirrorSource },
      { attemptsMade: 0, configuredAttempts: 1 },
      { db, readDb, mirrorTikTok, checkWarmBudget, logger: quiet },
    );
    expect(out).toEqual({ status: "skipped-stale", reason: "not-warmable" });
    expect(checkWarmBudget).not.toHaveBeenCalled();
    expect(mirrorTikTok).not.toHaveBeenCalled();
    for (const t of [trendVideo, publicCreatorVideo, trendingFormatExampleVideo, platformPost]) {
      expect(t.update).not.toHaveBeenCalled();
    }
  });
});
