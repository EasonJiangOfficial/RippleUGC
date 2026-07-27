/**
 * Warm-at-ingest selection and idempotence.
 *
 * The assertions that matter here are COUNTS, not shapes: every one of them is
 * ultimately a statement about money. A selector that quietly widens by 10x
 * still "works" — it just costs ~1,455 metered RapidAPI calls a day instead of
 * ~190, out of a 6,000/day ceiling shared with live scraping, and nothing in a
 * shape-based test would notice.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Typed with an explicit parameter rather than `vi.fn(async () => true)`: a
 * zero-parameter arrow infers an args tuple of `[]`, which makes
 * `.mock.calls[0][0]` a compile error under `strict` — and the assertions here
 * are specifically ABOUT the payload that gets passed.
 */
type WarmEnqueueArg = { videoId: string; strategy?: string };
const enqueueVideoMirrorWarm = vi.fn(async (_data: WarmEnqueueArg) => true);
const enqueueVideoMirror = vi.fn(async (_data: WarmEnqueueArg) => true);
/** Prisma `findMany` args, narrowed to the parts these tests assert on. */
type FindManyArgs = { where: Record<string, unknown>; take?: number };
const trendVideoFindMany = vi.fn(async (_args: FindManyArgs): Promise<unknown[]> => []);
const publicCreatorVideoFindMany = vi.fn(
  async (_args: FindManyArgs): Promise<unknown[]> => [],
);

// Forwarders name their parameter instead of spreading `unknown[]` — a spread
// cast to `[]` type-checks as passing ZERO arguments, which silently drops the
// payload these tests assert on.
vi.mock("@/lib/queue", () => ({
  enqueueVideoMirrorWarm: (data: WarmEnqueueArg) => enqueueVideoMirrorWarm(data),
  enqueueVideoMirror: (data: WarmEnqueueArg) => enqueueVideoMirror(data),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { findMany: (args: FindManyArgs) => trendVideoFindMany(args) },
    publicCreatorVideo: {
      findMany: (args: FindManyArgs) => publicCreatorVideoFindMany(args),
    },
  },
}));

const {
  warmMirrorTrendingHead,
  warmMirrorPublicCreatorVideos,
  warmMirrorPastedReference,
  enqueueWarmMirrors,
  selectWarmTrendHead,
  warmMirrorPayload,
  WARM_TREND_HEAD_LIMIT,
  WARM_POPULAR_CREATOR_TOP_N,
  EXPECTED_CALLS_PER_TIKTOK_WARM,
} = await import("@/lib/inspiration/warm-mirror");

const { WARM_MIRROR_FAILURE_COOLDOWN_MS, MIRROR_FAILURE_COOLDOWN_MS } =
  await import("@/lib/inspiration/video-mirror");

const NOW = new Date("2026-07-26T12:00:00Z");

/** A cold, warmable TikTok TrendVideo row. */
function tiktokRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "v1",
    platform: "TIKTOK",
    postUrl: "https://www.tiktok.com/@u/video/123",
    mediaUrl: null,
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    videoMirrorWarmAttemptedAt: null,
    viewCount: 1_000,
    postedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    creatorHandle: "u",
    ...over,
  };
}

function igRow(over: Partial<Record<string, unknown>> = {}) {
  return tiktokRow({
    platform: "INSTAGRAM",
    postUrl: "https://www.instagram.com/reel/abc/",
    mediaUrl: "https://scontent.cdninstagram.com/v/t50/abc.mp4?sig=1",
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  enqueueVideoMirrorWarm.mockResolvedValue(true);
  enqueueVideoMirror.mockResolvedValue(true);
});

describe("warmMirrorPayload", () => {
  it("routes TikTok to the paid resolve strategy via postUrl", () => {
    const p = warmMirrorPayload(tiktokRow() as never, "TREND_VIDEO");
    expect(p).toMatchObject({
      strategy: "yt-dlp",
      pageUrl: "https://www.tiktok.com/@u/video/123",
    });
  });

  it("routes Instagram to the FREE direct-fetch strategy via mediaUrl", () => {
    const p = warmMirrorPayload(igRow() as never, "PUBLIC_CREATOR_VIDEO");
    expect(p).toMatchObject({ strategy: "direct-fetch" });
    // The whole economic argument for warming Instagram at ingest is that it
    // costs ZERO provider calls — it must never take the resolve path.
    expect(p).not.toHaveProperty("pageUrl");
  });

  it("refuses a TikTok row whose postUrl is not an https tiktok.com url", () => {
    expect(
      warmMirrorPayload(
        tiktokRow({ postUrl: "https://evil.example.com/v/1" }) as never,
        "TREND_VIDEO",
      ),
    ).toBeNull();
    expect(
      warmMirrorPayload(tiktokRow({ postUrl: null }) as never, "TREND_VIDEO"),
    ).toBeNull();
  });

  it("refuses an Instagram row whose mediaUrl is off the CDN allowlist", () => {
    expect(
      warmMirrorPayload(
        igRow({ mediaUrl: "https://evil.example.com/a.mp4" }) as never,
        "PUBLIC_CREATOR_VIDEO",
      ),
    ).toBeNull();
  });
});

describe("enqueueWarmMirrors — idempotence and cooldowns", () => {
  it("enqueues exactly once per warmable row", async () => {
    const rows = [tiktokRow({ id: "a" }), tiktokRow({ id: "b" })];
    const s = await enqueueWarmMirrors(rows as never, "TREND_VIDEO", NOW.getTime());
    expect(s.enqueued).toBe(2);
    expect(enqueueVideoMirrorWarm).toHaveBeenCalledTimes(2);
  });

  it("skips an ALREADY MIRRORED row — a re-sync must not re-enqueue", async () => {
    const rows = [
      tiktokRow({ id: "a", mirroredVideoKey: "inspiration/videos/TREND_VIDEO/a.mp4" }),
      tiktokRow({ id: "b" }),
    ];
    const s = await enqueueWarmMirrors(rows as never, "TREND_VIDEO", NOW.getTime());
    expect(s.enqueued).toBe(1);
    expect(s.skippedNotWarmable).toBe(1);
    expect(enqueueVideoMirrorWarm).toHaveBeenCalledTimes(1);
    expect(enqueueVideoMirrorWarm).toHaveBeenCalledWith(
      expect.objectContaining({ videoId: "b" }),
    );
  });

  it("skips a row inside the LIVE failure cooldown", async () => {
    const rows = [
      tiktokRow({
        id: "a",
        videoMirrorAttemptedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      }),
    ];
    const s = await enqueueWarmMirrors(rows as never, "TREND_VIDEO", NOW.getTime());
    expect(s.enqueued).toBe(0);
    expect(s.skippedNotWarmable).toBe(1);
  });

  it("skips a row inside the WARM failure cooldown, and re-admits it after", async () => {
    const justFailed = tiktokRow({
      id: "a",
      videoMirrorWarmAttemptedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    });
    expect(
      (await enqueueWarmMirrors([justFailed] as never, "TREND_VIDEO", NOW.getTime()))
        .enqueued,
    ).toBe(0);

    // One millisecond past the warm cooldown it becomes eligible again.
    const later = NOW.getTime() + WARM_MIRROR_FAILURE_COOLDOWN_MS;
    expect(
      (await enqueueWarmMirrors([justFailed] as never, "TREND_VIDEO", later)).enqueued,
    ).toBe(1);
  });

  it("the WARM cooldown is longer than the LIVE one (spend, not UX)", () => {
    expect(WARM_MIRROR_FAILURE_COOLDOWN_MS).toBeGreaterThan(MIRROR_FAILURE_COOLDOWN_MS);
  });

  it("counts an unusable row as no-source rather than silently enqueuing it", async () => {
    const s = await enqueueWarmMirrors(
      [tiktokRow({ id: "a", postUrl: null })] as never,
      "TREND_VIDEO",
      NOW.getTime(),
    );
    expect(s.enqueued).toBe(0);
    expect(s.skippedNoSource).toBe(1);
    expect(enqueueVideoMirrorWarm).not.toHaveBeenCalled();
  });

  it("projects TikTok call cost but charges Instagram nothing", async () => {
    const tt = await enqueueWarmMirrors(
      [tiktokRow({ id: "a" }), tiktokRow({ id: "b" })] as never,
      "TREND_VIDEO",
      NOW.getTime(),
    );
    expect(tt.projectedTikTokCalls).toBe(Math.ceil(2 * EXPECTED_CALLS_PER_TIKTOK_WARM));

    vi.clearAllMocks();
    const ig = await enqueueWarmMirrors(
      [igRow({ id: "c" }), igRow({ id: "d" })] as never,
      "PUBLIC_CREATOR_VIDEO",
      NOW.getTime(),
    );
    expect(ig.enqueued).toBe(2);
    // The load-bearing claim: warming Instagram costs zero provider calls.
    expect(ig.projectedTikTokCalls).toBe(0);
  });

  it("reports a rejected enqueue instead of counting it as done", async () => {
    enqueueVideoMirrorWarm.mockResolvedValue(false);
    const s = await enqueueWarmMirrors(
      [tiktokRow({ id: "a" })] as never,
      "TREND_VIDEO",
      NOW.getTime(),
    );
    expect(s.enqueued).toBe(0);
    expect(s.enqueueFailed).toBe(1);
    expect(s.projectedTikTokCalls).toBe(0);
  });
});

describe("selectWarmTrendHead — ranks by trendScore, never by raw views", () => {
  it("prefers a fast-rising recent video over a higher-view old one", () => {
    // The measured negative result this encodes: across all 21 observed TikTok
    // plays, viewCount rank was 318–628 of 818 — ANTI-predictive. Ranking by
    // views would have warmed almost none of the videos people actually watch.
    const old = {
      id: "old-viral",
      viewCount: 10_000_000,
      postedAt: new Date(NOW.getTime() - 13 * 24 * 60 * 60 * 1000),
    };
    const fresh = {
      id: "fresh-rising",
      viewCount: 200_000,
      postedAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
    };
    const head = selectWarmTrendHead([old, fresh], 1, NOW);
    expect(head.map((r) => r.id)).toEqual(["fresh-rising"]);
  });

  it("caps at the limit so the head cannot grow with ingest volume", () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({
      id: `v${i}`,
      viewCount: 1_000 + i,
      postedAt: new Date(NOW.getTime() - i * 60_000),
    }));
    expect(selectWarmTrendHead(rows, WARM_TREND_HEAD_LIMIT, NOW)).toHaveLength(
      WARM_TREND_HEAD_LIMIT,
    );
  });
});

describe("warmMirrorTrendingHead — the trend-ingest hook", () => {
  it("enqueues at most WARM_TREND_HEAD_LIMIT even when the window holds thousands", async () => {
    // Corpus volatility is real: TikTok TrendVideo went 646 → 818 in a day when
    // #1096 restored ingestion, and at ~462 rows/day the 14-day window will hold
    // thousands within a fortnight. A "warm everything in the window" rule would
    // scale with that; this one must not.
    trendVideoFindMany.mockResolvedValue(
      Array.from({ length: 300 }, (_, i) =>
        tiktokRow({ id: `v${i}`, postedAt: new Date(NOW.getTime() - i * 60_000) }),
      ),
    );
    const s = await warmMirrorTrendingHead({ now: NOW });
    expect(s.enqueued).toBe(WARM_TREND_HEAD_LIMIT);
    expect(enqueueVideoMirrorWarm).toHaveBeenCalledTimes(WARM_TREND_HEAD_LIMIT);
  });

  it("queries only unmirrored, alive-thumbnail rows inside the 14-day window", async () => {
    trendVideoFindMany.mockResolvedValue([]);
    await warmMirrorTrendingHead({ now: NOW });
    const where = trendVideoFindMany.mock.calls[0][0].where;
    expect(where.mirroredVideoKey).toBeNull();
    expect(where.thumbnailDeadAt).toBeNull();
    const since = (where.postedAt as { gte: Date }).gte;
    expect(NOW.getTime() - since.getTime()).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it("never throws when the DB is unavailable — ingestion must not fail on a warm pass", async () => {
    trendVideoFindMany.mockRejectedValue(new Error("db down"));
    const s = await warmMirrorTrendingHead({ now: NOW });
    expect(s.enqueued).toBe(0);
    expect(enqueueVideoMirrorWarm).not.toHaveBeenCalled();
  });

  it("SPEND OVER SIMULATED TIME: 24 ingest ticks stay bounded by the head rule", async () => {
    // This is the request-storm guard. Trend ingest fans out hourly across 15
    // niches at 40 videos each — ~462 new TikTok rows/day. Warming every new row
    // would cost ~1,455 calls/day (30% of the bulk ceiling) and would GROW with
    // scrape volume. The top-N rule must be invariant to it.
    //
    // Model: the corpus grows by 20 rows every tick, and rows already enqueued
    // in an earlier tick are treated as mirrored (the worker drained them), so
    // each tick only pays for what genuinely displaced something in the head.
    const mirrored = new Set<string>();
    let nextId = 0;
    const corpus: ReturnType<typeof tiktokRow>[] = [];

    let totalEnqueued = 0;
    for (let tick = 0; tick < 24; tick++) {
      for (let i = 0; i < 20; i++) {
        corpus.push(
          tiktokRow({
            id: `v${nextId++}`,
            postedAt: new Date(NOW.getTime() + tick * 3_600_000),
            viewCount: 1_000 + Math.floor(Math.random() * 1000),
          }),
        );
      }
      trendVideoFindMany.mockResolvedValue(
        corpus.filter((r) => !mirrored.has(r.id as string)).slice(-300),
      );
      const s = await warmMirrorTrendingHead({
        now: new Date(NOW.getTime() + tick * 3_600_000),
      });
      totalEnqueued += s.enqueued;
      for (const call of enqueueVideoMirrorWarm.mock.calls) {
        mirrored.add(call[0].videoId);
      }
      enqueueVideoMirrorWarm.mockClear();
    }

    // First tick warms the whole head (60); every later tick only warms the ~20
    // genuinely new rows that displaced something. Total is bounded by
    // head + ticks × growth, NOT by head × ticks (which would be 1,440).
    expect(totalEnqueued).toBeLessThanOrEqual(WARM_TREND_HEAD_LIMIT + 24 * 20);
    expect(totalEnqueued).toBeLessThan(WARM_TREND_HEAD_LIMIT * 24);

    const projectedCalls = Math.ceil(totalEnqueued * EXPECTED_CALLS_PER_TIKTOK_WARM);
    // Must stay well under the warm ceiling (2,700 = 45% of 6,000/day).
    expect(projectedCalls).toBeLessThan(2_700);
  });
});

describe("warmMirrorPublicCreatorVideos — the creator-refresh hook", () => {
  it("warms EVERY new Instagram row (free) with no view-rank restriction", async () => {
    publicCreatorVideoFindMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        ...igRow({ id: `ig${i}`, viewCount: i }),
        creatorId: "c1",
        creator: { platform: "INSTAGRAM", isPopular: false },
      })),
    );
    const s = await warmMirrorPublicCreatorVideos(["ig0"], { now: NOW });
    expect(s.enqueued).toBe(10);
    expect(s.projectedTikTokCalls).toBe(0);
  });

  it("restricts TikTok to popular creators' top-3-by-views", async () => {
    publicCreatorVideoFindMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        ...tiktokRow({ id: `tt${i}`, viewCount: i * 100 }),
        creatorId: "c1",
        creator: { platform: "TIKTOK", isPopular: true },
      })),
    );
    const s = await warmMirrorPublicCreatorVideos(["tt0"], { now: NOW });
    expect(s.enqueued).toBe(WARM_POPULAR_CREATOR_TOP_N);
    const ids = enqueueVideoMirrorWarm.mock.calls.map((c) => c[0].videoId);
    // Highest view counts win — this is the ONE place view-rank is used, and
    // only because it is literally what the creator card renders.
    expect(ids.sort()).toEqual(["tt7", "tt8", "tt9"]);
  });

  it("spends NOTHING on TikTok rows belonging to a non-popular creator", async () => {
    publicCreatorVideoFindMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        ...tiktokRow({ id: `tt${i}`, viewCount: i * 100 }),
        creatorId: "c1",
        creator: { platform: "TIKTOK", isPopular: false },
      })),
    );
    const s = await warmMirrorPublicCreatorVideos(["tt0"], { now: NOW });
    expect(s.enqueued).toBe(0);
    expect(s.projectedTikTokCalls).toBe(0);
  });

  it("does nothing at all when the refresh created no new rows (a re-sync)", async () => {
    const s = await warmMirrorPublicCreatorVideos([], { now: NOW });
    expect(s.enqueued).toBe(0);
    expect(publicCreatorVideoFindMany).not.toHaveBeenCalled();
    expect(enqueueVideoMirrorWarm).not.toHaveBeenCalled();
  });

  it("asks the DB only for rows that are still unmirrored", async () => {
    publicCreatorVideoFindMany.mockResolvedValue([]);
    await warmMirrorPublicCreatorVideos(["a", "b"], { now: NOW });
    expect(publicCreatorVideoFindMany.mock.calls[0][0].where).toMatchObject({
      mirroredVideoKey: null,
    });
  });
});

describe("warmMirrorPastedReference — high intent goes on the LIVE queue", () => {
  it("uses the live queue, not the warm one", async () => {
    const ok = await warmMirrorPastedReference(
      tiktokRow() as never,
      "PUBLIC_CREATOR_VIDEO",
      NOW.getTime(),
    );
    expect(ok).toBe(true);
    expect(enqueueVideoMirror).toHaveBeenCalledTimes(1);
    // Pacing a video the user is actively waiting for behind the warm limiter,
    // and billing it to a tier cut off at 45% of the day, would be backwards.
    expect(enqueueVideoMirrorWarm).not.toHaveBeenCalled();
  });

  it("ignores the WARM cooldown — a human asking is not speculation", async () => {
    const ok = await warmMirrorPastedReference(
      tiktokRow({
        videoMirrorWarmAttemptedAt: new Date(NOW.getTime() - 1000),
      }) as never,
      "PUBLIC_CREATOR_VIDEO",
      NOW.getTime(),
    );
    expect(ok).toBe(true);
    expect(enqueueVideoMirror).toHaveBeenCalledTimes(1);
  });

  it("still honours the LIVE cooldown and the already-mirrored check", async () => {
    expect(
      await warmMirrorPastedReference(
        tiktokRow({ mirroredVideoKey: "k" }) as never,
        "PUBLIC_CREATOR_VIDEO",
        NOW.getTime(),
      ),
    ).toBe(false);
    expect(
      await warmMirrorPastedReference(
        tiktokRow({ videoMirrorAttemptedAt: new Date(NOW.getTime() - 1000) }) as never,
        "PUBLIC_CREATOR_VIDEO",
        NOW.getTime(),
      ),
    ).toBe(false);
    expect(enqueueVideoMirror).not.toHaveBeenCalled();
  });
});
