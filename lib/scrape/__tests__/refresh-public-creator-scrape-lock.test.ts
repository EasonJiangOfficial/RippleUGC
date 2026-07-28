/**
 * Hardening #31 — same PublicCreator scraped concurrently burns duplicate
 * PAID RapidAPI/tiktok-api23 calls.
 *
 * refreshPublicCreator can be reached for the SAME creator from multiple,
 * mutually unaware sources: campaign-add (timestamped jobId), the daily cron
 * (date-keyed jobId — dedupes fine same-day), and admin bulk refresh. Because
 * campaign-add and admin bulk mint timestamped jobIds, BullMQ's per-jobId
 * dedupe can never collapse a CROSS-source collision, and worker/scrape.ts
 * runs concurrency: 3 — so two calls into this function for the same creator
 * can genuinely race, each independently paying for a provider fetch.
 *
 * The fix wraps the scrape body in a short-lived per-creator Redis SETNX
 * lock (see `acquireScrapeLock` in refresh-public-creator.ts). Two
 * properties this suite proves:
 *   1. A second concurrent call for the SAME creator never reaches the
 *      provider fetch — it returns early, cleanly, `skippedConcurrent: true`,
 *      and never throws (the race LOSER must not surface as a failure).
 *   2. A Redis error during lock acquisition FAILS OPEN — unlike
 *      lib/cron-lock.ts's `withCronLock` (fail-CLOSED: skip the tick), a
 *      lock hiccup here must never cost a user their scrape, so the call
 *      proceeds unlocked and still reaches the provider.
 *
 * No real Redis connection — the shared `getPublisher()` client
 * (lib/redis-pubsub.ts) is mocked via vi.mock, the same seam
 * lib/scrape/looter2-budget.ts and lib/inspiration/heal-thumbnail.ts use for
 * their own Redis SETNX dedupes. No real RapidAPI/tiktok-api23 call is ever
 * made — the platform scrapers are stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock the shared getPublisher() Redis client ────────────────────────────
const { mockSet, mockEval } = vi.hoisted(() => ({
  mockSet: vi.fn((..._args: unknown[]) => Promise.resolve<string | null>("OK")),
  mockEval: vi.fn((..._args: unknown[]) => Promise.resolve<unknown>(1)),
}));

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    set: mockSet,
    eval: mockEval,
  }),
}));

// ─── Mock prisma (TikTok path — no RAPIDAPI_KEY dependency) ─────────────────
const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
const upsertVideo = vi.hoisted(() => vi.fn(async () => ({ id: "row" })));
const aggregateVideos = vi.hoisted(() =>
  vi.fn<() => Promise<{ _max: { viewCount: number | null } }>>(async () => ({
    _max: { viewCount: null },
  })),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      aggregate: aggregateVideos,
    },
    connectedAccount: { findFirst: vi.fn(async () => null) },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

const tiktokScrapeMock = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => []),
);
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
const igCreatorPostsRapidWithCutoff = vi.hoisted(() =>
  vi.fn(async () => ({ videos: [], cutoffApplied: false })),
);
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) => items.map((it) => ({ url: it.url, durable: it.url != null })),
  };
});
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

const TT_CREATOR = { id: "c-tt-lock", platform: "TIKTOK", username: "tt-user" };

beforeEach(async () => {
  vi.clearAllMocks();
  mockSet.mockResolvedValue("OK");
  mockEval.mockResolvedValue(1);
  findUniqueMock.mockResolvedValue(TT_CREATOR);
  findManyVideos.mockResolvedValue([]);
  tiktokScrapeMock.mockResolvedValue([]);
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
});

describe("refreshPublicCreator — per-creator scrape lock (hardening #31)", () => {
  it("a second concurrent call for the SAME creator never reaches the provider fetch, and returns cleanly (no throw)", async () => {
    // First caller's SET NX wins ("OK"); the second caller's SET NX finds the
    // key already held (null) — this is the exact SETNX semantics of two
    // truly-concurrent callers racing the same lock key.
    mockSet.mockResolvedValueOnce("OK").mockResolvedValueOnce(null);

    const [a, b] = await Promise.all([
      refreshPublicCreator("c-tt-lock", "interactive"),
      refreshPublicCreator("c-tt-lock", "interactive"),
    ]);

    // Exactly one call reached the provider.
    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);

    // Exactly one of the two results is the "lost the race" shape.
    const skipped = [a, b].filter((r) => r.skippedConcurrent === true);
    const ran = [a, b].filter((r) => r.skippedConcurrent !== true);
    expect(skipped).toHaveLength(1);
    expect(ran).toHaveLength(1);

    // The loser's result is clean: no error, videosFound: 0, never threw
    // (Promise.all above would have rejected the whole test if it had).
    expect(skipped[0]).toMatchObject({
      creatorId: "c-tt-lock",
      username: "tt-user",
      platform: "TIKTOK",
      videosFound: 0,
      skippedConcurrent: true,
    });
    expect(skipped[0].error).toBeUndefined();
  });

  it("three concurrent calls for the same creator → exactly ONE provider fetch, the other two skip cleanly", async () => {
    mockSet
      .mockResolvedValueOnce("OK")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    const results = await Promise.all([
      refreshPublicCreator("c-tt-lock"),
      refreshPublicCreator("c-tt-lock"),
      refreshPublicCreator("c-tt-lock"),
    ]);

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.skippedConcurrent === true)).toHaveLength(2);
    expect(results.every((r) => r.error === undefined || r.skippedConcurrent)).toBe(
      true,
    );
  });

  it("does NOT gate different creators against each other (no false dedupe across creatorIds)", async () => {
    findUniqueMock.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "c-tt-lock"
        ? TT_CREATOR
        : { id: "c-tt-lock-2", platform: "TIKTOK", username: "tt-user-2" },
    );
    // Both SET NX calls succeed — different lock KEYS (per creatorId), so
    // neither should observe the other as "held".
    mockSet.mockResolvedValue("OK");

    const [a, b] = await Promise.all([
      refreshPublicCreator("c-tt-lock"),
      refreshPublicCreator("c-tt-lock-2"),
    ]);

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(2);
    expect(a.skippedConcurrent).toBeUndefined();
    expect(b.skippedConcurrent).toBeUndefined();
  });

  it("Redis error during lock acquisition FAILS OPEN — the scrape still reaches the provider (never silently skipped)", async () => {
    mockSet.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await refreshPublicCreator("c-tt-lock");

    // Fail-open: acquisition errored, but this call proceeded unlocked and
    // actually scraped — the OPPOSITE of lib/cron-lock.ts's fail-CLOSED
    // "skip this tick" behavior, which would be wrong here (a lock hiccup
    // must never cost a user their scrape).
    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
    expect(result.skippedConcurrent).toBeUndefined();
  });

  it("Redis error during acquisition never throws — the call resolves cleanly", async () => {
    mockSet.mockRejectedValueOnce(new Error("Redis timeout"));

    await expect(refreshPublicCreator("c-tt-lock")).resolves.not.toThrow();
  });

  it("Redis error during LOCK RELEASE (eval) is non-fatal — the scrape result is unaffected", async () => {
    mockEval.mockRejectedValue(new Error("Redis gone"));

    const result = await refreshPublicCreator("c-tt-lock");

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
    expect(result.skippedConcurrent).toBeUndefined();
  });

  it("releases the lock (token-checked EVAL) after a successful run, using the SAME token minted at SET", async () => {
    await refreshPublicCreator("c-tt-lock");

    expect(mockEval).toHaveBeenCalled();
    const [, , key, token] = mockEval.mock.calls[0] as unknown[];
    expect(key).toBe("lock:scrape-creator:c-tt-lock");
    const setArgs = mockSet.mock.calls[0] as unknown[];
    // set(key, token, "PX", ttlMs, "NX") — token is the 2nd positional arg.
    expect(setArgs[1]).toBe(token);
  });
});
