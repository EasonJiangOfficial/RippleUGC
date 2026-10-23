/**
 * Selection-shape tests for worker/popular-creator-daily-sync.ts's
 * runDailySync — the daily tick now targets creators that are EITHER
 * isPopular=true OR linked into an ACTIVE (non-archived, non-master)
 * campaign as an inspiration source (PublicCreator → refreshTargets →
 * RefreshTarget → campaignLinks → CampaignRefreshLink → campaign), because
 * lib/refresh/inspiration-read.ts (::listCampaignInspirationSourcesFromTargets)
 * reads inspiration videos from every campaign-linked creator regardless of
 * isPopular. Previously this tick only covered isPopular creators, so a
 * linked-but-not-popular creator's videos went stale even though those
 * campaign-inspiration surfaces kept drawing on them.
 *
 * The active-campaign predicate (ELIGIBLE_CAMPAIGN_LINK_WHERE in
 * lib/popular-creator-sync.ts) is DELIBERATELY PLAN-AGNOSTIC. It only
 * excludes a campaign that's soft-archived or a master/template.
 *
 * Unlike popular-creator-daily-sync.test.ts's in-test "driver" (which
 * replicates the outer loop and therefore can't catch a regression in the
 * REAL worker's `where` clause), this file imports the REAL `runDailySync` —
 * same pattern as popular-creator-daily-sync-budget.test.ts — with the BullMQ
 * surface mocked at the module boundary, so a revert of the actual
 * production `where` shape makes these assertions fail.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";

const {
  prismaMock,
  igScrapeMock,
  tiktokScrapeMock,
  dailySyncQueueMock,
  enrichQueueMock,
  upsertBatchMock,
} = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    publicCreatorVideo: {
      count: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
      aggregate: vi.fn(),
    },
    scheduledPost: {
      findMany: vi.fn(),
    },
  },
  igScrapeMock: vi.fn(),
  tiktokScrapeMock: vi.fn(),
  dailySyncQueueMock: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: vi.fn(async () => ({ id: "tick" })),
  },
  enrichQueueMock: {
    add: vi.fn(async () => ({ id: "j1" })),
  },
  upsertBatchMock: vi.fn<(arg: unknown) => Promise<undefined>>(
    async () => undefined,
  ),
}));

// BullMQ worker registration is an import side effect — stub it out.
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/queue", () => ({
  popularCreatorDailySyncQueue: dailySyncQueueMock,
  popularCreatorEnrichQueue: enrichQueueMock,
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: (...args: unknown[]) => igScrapeMock(...args),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (thumbnailMirrorFields, isDurableThumbnailUrl)
  // and stub ONLY the network+S3 call, so the durable/ephemeral distinction
  // this suite relies on is computed by production code, not re-implemented
  // here. The stub reports every non-null url as successfully mirrored.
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
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: (arg: unknown) => upsertBatchMock(arg),
}));

// Import AFTER mocks.
import { runDailySync,
  popularCreatorDailySyncRepeatableRegistration,
} from "../popular-creator-daily-sync";

/** The exact where-shape the tick is expected to pass for the non-scoped tick. */
const EXPECTED_SELECTION_WHERE = {
  handleDeadAt: null,
  // YOUTUBE/FACEBOOK stay excluded by the first arm. The second arm is the
  // narrow readmission added 2026-09-02: a row carrying a LIVE Post-for-Me
  // source account refreshes out of already-synced PlatformPost rows at zero
  // provider cost (lib/scrape/pfm-preferred.ts). Its `platform in` list is
  // exactly what PFM supports, so FACEBOOK can never take that arm.
  AND: [
    {
      OR: [
        { platform: { notIn: ["FACEBOOK"] } },
        {
          platform: { in: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] },
          sourcedFromConnectedAccount: {
            provider: "POST_FOR_ME",
            disconnectedAt: null,
          },
        },
      ],
    },
  ],
  OR: [
    { isPopular: true },
    {
      refreshTargets: {
        some: {
          campaignLinks: {
            some: { campaign: { archivedAt: null, isMaster: false } },
          },
        },
      },
    },
    // Connected-account auto-sourcing (owner ruling 2026-07-23) — a
    // PLATFORM-sourced, still-active row must be scraped even while
    // isPopular is still false, or it could never accumulate the views
    // needed to auto-promote. See AUTO_SOURCED_ACTIVE_WHERE in
    // lib/popular-creator-sync.ts.
    { source: "PLATFORM", autoActive: true },
  ],
};

function video(id: string) {
  return {
    platformVideoId: id,
    caption: `caption ${id}`,
    thumbnailUrl: `https://cdn/${id}.jpg`,
    mediaUrl: `https://cdn/${id}.mp4`,
    postUrl: `https://example.com/${id}`,
    viewCount: 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date(Date.now() - 60 * 60 * 1000),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreatorVideo.upsert.mockImplementation(
    async ({
      where,
    }: {
      where: {
        creatorId_platformVideoId: { creatorId: string; platformVideoId: string };
      };
    }) => ({ id: `row-${where.creatorId_platformVideoId.platformVideoId}` }),
  );
  prismaMock.publicCreator.update.mockResolvedValue({ id: "x" });
  prismaMock.publicCreatorVideo.count.mockResolvedValue(40); // backfilled (>= INSPIRATION_BACKFILL_TARGET)
  prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
    _max: { viewCount: 0 },
  });
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  process.env.RAPIDAPI_KEY = "test-key";
});

describe("runDailySync — creator selection where-shape", () => {
  it("non-scoped tick queries with scrape-eligible-platform AND OR(isPopular, linked-to-active-campaign) where-shape", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([]);

    await runDailySync();

    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: EXPECTED_SELECTION_WHERE,
        orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
      }),
    );
  });

  it("orders NULLS FIRST so a never-scraped creator can't be permanently stranded behind the already-scraped pool (rotation-starvation regression)", async () => {
    // Postgres's ASC default puts NULLs LAST. If a budget-exhaustion `break`
    // (see runDailySync's Looter2BudgetExhaustedError handling) stops the
    // tick partway through, every creator after the cut point is deferred to
    // tomorrow — and under NULLS LAST, never-scraped creators sort dead last,
    // so they are never the ones that get through. NULLS FIRST is the fix:
    // the reverted `{ lastScrapedAt: "asc" }` shape must fail this assertion.
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([]);

    await runDailySync();

    const arg = prismaMock.publicCreator.findMany.mock.calls[0][0] as {
      orderBy: unknown;
    };
    expect(arg.orderBy).toEqual({
      lastScrapedAt: { sort: "asc", nulls: "first" },
    });
    expect(arg.orderBy).not.toEqual({ lastScrapedAt: "asc" });
  });

  it("scoped (admin manual-trigger) tick stays isPopular-only — matches its caller's up-front validation", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([]);

    await runDailySync("scoped-id");

    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "scoped-id", isPopular: true, handleDeadAt: null },
      }),
    );
  });

  it("a popular-only creator AND a campaign-linked-only creator returned by the selection BOTH sync (end-to-end through the widened guard)", async () => {
    const popularOnly = {
      id: "pop-1",
      platform: "INSTAGRAM" as const,
      username: "popular_alice",
      isPopular: true,
      lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      refreshTargets: [],
    };
    const linkedOnly = {
      id: "linked-1",
      platform: "INSTAGRAM" as const,
      username: "linked_bob",
      isPopular: false,
      lastScrapedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      refreshTargets: [{ campaignLinks: [{ id: "link-1" }] }],
    };
    // The selection findMany itself isn't re-filtered by the mock (that's the
    // real DB's job — verified by the where-shape assertion above); here we
    // verify that WHATEVER the selection returns, a linked-only creator makes
    // it all the way through syncCreator's own guard instead of being
    // silently skipped as "not-popular".
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      popularOnly,
      linkedOnly,
    ]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(popularOnly);
    igScrapeMock.mockResolvedValueOnce([video("v1")]);
    prismaMock.publicCreator.findUnique.mockResolvedValueOnce(linkedOnly);
    igScrapeMock.mockResolvedValueOnce([video("v2")]);

    const result = await runDailySync();

    expect(result.creatorsSynced).toBe(2);
    expect(result.errors).toBe(0);
    expect(igScrapeMock).toHaveBeenCalledTimes(2);
  });
});

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing this worker module starts its repeatable registration, which
 * console.logs when it settles. Unawaited, that log can land while vitest is
 * closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — ZERO failed tests and exit 1, which the push gate correctly refuses. It is
 * a race, so it surfaces on whichever importing file loses it on a busy box;
 * that is why every importer gets this, not just the one that happened to fail.
 *
 * Not a sleep and not a retry: the promise IS the work, so awaiting it is
 * deterministic.
 */
beforeAll(async () => {
  await popularCreatorDailySyncRepeatableRegistration;
});
