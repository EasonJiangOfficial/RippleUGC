/**
 * F8 fix — `refreshPublicCreator` is the single-creator scrape entry point
 * used by campaign-add API routes, the admin bulk refresh, AND the
 * scrapeQueue worker processor (worker/scrape.ts). Unlike the automated
 * rotation/daily-sync SELECTION queries (`HANDLE_ALIVE_WHERE`,
 * `POPULAR_OR_LINKED_SELECTION_WHERE`, `STRAY_ROTATION_WHERE`,
 * `baseCreatorWhere`), this entry point took a bare `creatorId` and filtered
 * nothing — so every caller that already has a specific creatorId in hand
 * (campaign-add, admin bulk actions, scrapeQueue jobs re-delivered for a
 * creator that has since been confirmed handle-dead) re-billed a dead handle
 * on every call.
 *
 * Design decision (see the fix's PR description for the full writeup): HARD
 * BLOCK by default — `refreshPublicCreator` skips the provider call entirely
 * (no RapidAPI/tiktok-api23 spend, no lock, no writes) whenever
 * `handleDeadAt` is already set, UNLESS the caller explicitly opts in via
 * `{ allowDeadHandleRetry: true }`. Only the single-creator, human-initiated
 * "scrape this source" route (app/api/campaigns/[id]/inspiration/[sourceId]/
 * scrape/route.ts) opts in — a human clicking "retry" on one specific
 * creator is the one legitimate "un-stick this" affordance. Every bulk path
 * (scrape-all, admin bulk, the scrapeQueue worker/cron rotation) leaves the
 * default alone and stays blocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock the shared getPublisher() Redis client (scrape lock) ─────────────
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

const DEAD_CREATOR = {
  id: "c-tt-dead",
  platform: "TIKTOK",
  username: "spc_deadhandle",
  handleDeadAt: new Date("2026-06-01T00:00:00.000Z"),
  handleDeadReason: "Could not resolve secUid for @spc_deadhandle",
  handleDeadConfirmedCount: 3,
  handleDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
  // A row confirmed dead through the normal confirmation ladder always has
  // a real lastScrapedAt (every attempt stamps one) — explicit here so the
  // contrast with DEAD_CREATOR_RETRIED below is unambiguous.
  lastScrapedAt: new Date("2026-06-01T00:00:00.000Z"),
};

// Codex finding (lib/scrape/refresh-public-creator.ts:284): the dedicated
// Retry endpoint (app/api/campaigns/[id]/inspiration/[sourceId]/retry/
// route.ts) clears `scrapeError` AND `lastScrapedAt` to null BEFORE
// re-enqueueing to the SAME scrapeQueue the cron/rotation path uses
// (worker/scrape.ts calls `refreshPublicCreator(creatorId, "bulk")` with no
// `allowDeadHandleRetry` — that opt-in is wired ONLY into the single-creator
// "scrape this source" route, a DIFFERENT endpoint). For an already
// handle-dead creator, the retry job hits the default-blocked guard above
// and returns `handleDeadSkipped: true` WITHOUT writing anything — so
// `lastScrapedAt` stays null forever and the UI (which reads
// `lastScrapedAt: null` + no error as "still mid-scrape") shows an infinite
// "Fetching videos…" spinner with no way to clear it through that button.
//
// `lastScrapedAt === null` while `handleDeadAt !== null` cannot occur
// through the normal confirmation ladder (every scrape attempt — success,
// failure, confirmed-gone — always stamps a fresh `lastScrapedAt`), so it is
// a reliable structural signal that a human just explicitly asked to retry
// THIS specific row, distinct from the automated rotation (which never
// selects handle-dead rows at all — see HANDLE_ALIVE_WHERE).
const DEAD_CREATOR_RETRIED = {
  id: "c-tt-dead-retried",
  platform: "TIKTOK",
  username: "spc_deadhandle_retried",
  handleDeadAt: new Date("2026-06-01T00:00:00.000Z"),
  handleDeadReason: "Could not resolve secUid for @spc_deadhandle_retried",
  handleDeadConfirmedCount: 3,
  handleDeadLastAttemptAt: new Date("2026-06-01T00:00:00.000Z"),
  lastScrapedAt: null,
};

const ALIVE_CREATOR = {
  id: "c-tt-alive",
  platform: "TIKTOK",
  username: "realcreator",
  handleDeadAt: null,
  handleDeadReason: null,
  handleDeadConfirmedCount: 0,
  handleDeadLastAttemptAt: null,
};

beforeEach(async () => {
  vi.clearAllMocks();
  mockSet.mockResolvedValue("OK");
  mockEval.mockResolvedValue(1);
  findManyVideos.mockResolvedValue([]);
  tiktokScrapeMock.mockResolvedValue([]);
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
});

describe("refreshPublicCreator — dead-handle guard (F8)", () => {
  it("a creator already marked handle-dead is NOT scraped by default — no provider call, no lock, no writes", async () => {
    findUniqueMock.mockResolvedValue(DEAD_CREATOR);

    const result = await refreshPublicCreator("c-tt-dead");

    expect(tiktokScrapeMock).not.toHaveBeenCalled();
    expect(mockSet).not.toHaveBeenCalled(); // never even takes the scrape lock
    expect(updateMock).not.toHaveBeenCalled(); // no lastScrapedAt/scrapeError write
    expect(result).toMatchObject({
      creatorId: "c-tt-dead",
      username: "spc_deadhandle",
      platform: "TIKTOK",
      videosFound: 0,
      handleDeadSkipped: true,
    });
    expect(result.error).toBeUndefined();
  });

  it("passing { allowDeadHandleRetry: true } DOES scrape a dead-marked creator (the explicit human 'retry this source' affordance)", async () => {
    findUniqueMock.mockResolvedValue(DEAD_CREATOR);

    const result = await refreshPublicCreator("c-tt-dead", "interactive", {
      allowDeadHandleRetry: true,
    });

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
    expect(result.handleDeadSkipped).toBeUndefined();
  });

  it("a creator with handleDeadAt null scrapes normally regardless of the flag (baseline unaffected)", async () => {
    findUniqueMock.mockResolvedValue(ALIVE_CREATOR);

    const result = await refreshPublicCreator("c-tt-alive");

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
    expect(result.handleDeadSkipped).toBeUndefined();
  });

  it("a confirmed-dead creator whose lastScrapedAt was explicitly reset to null (the Retry-endpoint signal) is scraped even WITHOUT allowDeadHandleRetry — otherwise a user's Retry click on a dead-marked source spins forever with no way to un-stick it (Codex finding)", async () => {
    findUniqueMock.mockResolvedValue(DEAD_CREATOR_RETRIED);

    const result = await refreshPublicCreator("c-tt-dead-retried", "bulk");

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
    expect(result.handleDeadSkipped).toBeUndefined();
  });

  it("does not gate a DIFFERENT (alive) creator just because some other creator is dead", async () => {
    findUniqueMock.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "c-tt-dead" ? DEAD_CREATOR : ALIVE_CREATOR,
    );

    const [dead, alive] = await Promise.all([
      refreshPublicCreator("c-tt-dead"),
      refreshPublicCreator("c-tt-alive"),
    ]);

    expect(dead.handleDeadSkipped).toBe(true);
    expect(alive.handleDeadSkipped).toBeUndefined();
    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
  });
});
