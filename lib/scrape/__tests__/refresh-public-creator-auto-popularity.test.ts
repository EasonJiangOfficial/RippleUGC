/**
 * Auto-promotion gap (owner report 2026-07-24) — refreshPublicCreator must
 * recompute the popular-corpus standing on its success path.
 *
 * THE GAP
 * ───────
 * `recomputeAutoPopularity` (lib/popular-creator-sync.ts) was wired into
 * syncCreator's two success paths ONLY. But syncCreator REFUSES a "stray"
 * creator outright — one that is neither `isPopular`, nor linked into an
 * active campaign, nor PLATFORM+autoActive — returning
 * skipReason "not-popular-or-linked" (lib/popular-creator-sync.ts:563).
 *
 * The hourly rotation exists precisely to cover that complement:
 * STRAY_ROTATION_WHERE (worker/refresh-orchestrator-tick.ts:148) selects the
 * strays, oldest `lastScrapedAt` first, and enqueues them onto scrapeQueue,
 * which runs THIS module — not syncCreator. So strays were being scraped
 * every day, and their `maxVideoViews` was never recomputed even once.
 *
 * A read-only production probe on 2026-07-24 measured the damage:
 *   - 298 creators sit in the "not-popular-or-linked" bucket (all ADMIN-sourced)
 *   - 212 of them are in the scrapeable stray rotation pool (cap 150/tick)
 *   - 116 of those 212 had a stored `maxVideoViews` disagreeing with a live
 *     MAX(viewCount) over their own videos
 *   - 0 had a stored value >= POPULAR_VIEW_THRESHOLD, while 67 had a LIVE
 *     best video already past it
 *
 * THE FIX
 * ───────
 * The success path now recomputes, folded into the update that was already
 * happening — zero additional external API calls, one extra MAX() aggregate.
 *
 * THE LIMIT THAT WAS LIFTED (2026-07-26)
 * ──────────────────────────────────────
 * This file used to pin a deliberate half-fix: `deriveAutoIsPopular` returned
 * undefined for ADMIN rows, so the recompute refreshed `maxVideoViews` for
 * them but never flipped `isPopular`, and the comment here said auto-promoting
 * "the 67 ADMIN-sourced strays would contradict that standing ruling and needs
 * an owner decision, not a silent code change."
 *
 * That owner decision has now been made, in the owner's own words: "The 87
 * [creators] over should be promoted to popular." So the ADMIN assertions
 * below are INVERTED — an ADMIN row over the bar now promotes, exactly like a
 * PLATFORM one. (The count grew from 67/87 to 121 because the stored
 * `maxVideoViews` was itself understated; see
 * lib/inspiration/auto-popularity-reconcile.ts.)
 *
 * A NEW guard arrives with it: a PLATFORM row whose backing ConnectedAccount
 * is gone (`autoActive: false`) is never promoted by any path. That closes a
 * separate latent bug on THIS module's path — the reconciler's churn pass
 * sets `autoActive:false, isPopular:false`, which drops the row into exactly
 * the stray-rotation pool this file is about, and the rotation would then
 * flip `isPopular` back to true with nothing to ever churn it again (the
 * churn pass only scans `autoActive: true` rows). Pinned below.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() =>
  vi.fn<
    (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => Promise<unknown>
  >(async () => ({})),
);
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
const upsertVideo = vi.hoisted(() => vi.fn(async () => ({ id: "row" })));
const aggregateVideos = vi.hoisted(() =>
  vi.fn<
    () => Promise<{ _max: { viewCount: number | null } }>
  >(async () => ({ _max: { viewCount: null } })),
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

const tiktokScrapeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is the maxVideoViews/isPopular recompute, not
// profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (thumbnailMirrorFields, isDurableThumbnailUrl)
  // and stub ONLY the network+S3 call, matching the sibling
  // refresh-public-creator-*.test.ts idiom. This test doesn't assert on
  // thumbnailUrl, but the mock's shape must still be a faithful
  // ThumbnailMirrorResult so thumbnailMirrorFields() doesn't silently write
  // `undefined` into the upsert payload.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) =>
      items.map((it) =>
        it.url
          ? { url: it.url, durable: true as const }
          : { url: null, durable: false as const, reason: "no-url" as const },
      ),
  };
});
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

function tiktokVideo(id: string, viewCount: number) {
  return {
    platformVideoId: id,
    caption: "caption",
    thumbnailUrl: `https://t/${id}.jpg`,
    mediaUrl: "https://t/clip.mp4",
    postUrl: `https://tiktok.com/@u/video/${id}`,
    viewCount,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
  };
}

/** A stray: not popular, not campaign-linked — syncCreator would refuse it. */
function strayCreator(
  overrides: Partial<{
    source: "ADMIN" | "PLATFORM";
    excludedByAdmin: boolean;
    promotedByAdmin: boolean;
    // PLATFORM-only provenance: false means the backing ConnectedAccount is
    // gone. Overridable here so the churn-resurrection guard can be pinned.
    autoActive: boolean;
    maxVideoViews: number;
    // The row's CURRENT popularity, i.e. the state the refresh starts from.
    // Not a derivation input (deriveAutoIsPopular reads the flags, never
    // this) — it is here so a test can seed an already-popular row and assert
    // the refresh LEAVES it popular rather than only that it turns it on.
    isPopular: boolean;
  }> = {},
) {
  return {
    id: "c1",
    platform: "TIKTOK",
    username: "stray",
    isPopular: false,
    autoActive: false,
    source: "ADMIN",
    excludedByAdmin: false,
    promotedByAdmin: false,
    maxVideoViews: 0,
    igUserId: null,
    graphApiUnavailable: false,
    lastScrapedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  };
}

/** The `data` payload of the success-path publicCreator.update call. */
function successUpdateData(): Record<string, unknown> {
  const call = updateMock.mock.calls.find(
    (c) => c[0]?.data?.scrapeError === null,
  );
  if (!call) throw new Error("no success-path update recorded");
  return call[0].data;
}

beforeEach(async () => {
  vi.clearAllMocks();
  aggregateVideos.mockResolvedValue({ _max: { viewCount: null } });
  findManyVideos.mockResolvedValue([]);
  upsertVideo.mockResolvedValue({ id: "row" });
  ({ refreshPublicCreator } = await import(
    "@/lib/scrape/refresh-public-creator"
  ));
});

describe("refreshPublicCreator — auto-popularity recompute on the rotation path", () => {
  it("writes the recomputed maxVideoViews for a stray the daily sync refuses", async () => {
    findUniqueMock.mockResolvedValue(strayCreator({ maxVideoViews: 0 }));
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 42_000)]);
    // The creator's best video across ALL their rows, as the aggregate sees it.
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 42_000 } });

    const result = await refreshPublicCreator("c1");

    expect(result.error).toBeUndefined();
    // Before the fix this update carried only lastScrapedAt + scrapeError,
    // leaving maxVideoViews frozen at 0 forever.
    expect(successUpdateData().maxVideoViews).toBe(42_000);
  });

  it("aggregates over the creator's own videos", async () => {
    findUniqueMock.mockResolvedValue(strayCreator());
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 500)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 500 } });

    await refreshPublicCreator("c1");

    expect(aggregateVideos).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { creatorId: "c1" },
        _max: { viewCount: true },
      }),
    );
  });

  it("treats a creator with no videos as 0, never null/undefined", async () => {
    findUniqueMock.mockResolvedValue(strayCreator({ maxVideoViews: 999 }));
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 10)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: null } });

    await refreshPublicCreator("c1");

    expect(successUpdateData().maxVideoViews).toBe(0);
  });

  // INVERTED 2026-07-26 (owner's second ruling that day) — was
  // "auto-PROMOTES a live PLATFORM-sourced row whose best video clears 10k".
  // Views no longer promote anyone; the rotation's job is to keep
  // maxVideoViews honest so the ADMIN REVIEW QUEUE can see the creator.
  it("writes the crossed view count for a live PLATFORM row but does NOT promote it", async () => {
    // autoActive: true — a LIVE connected account. (Such a row reaches this
    // module via the admin "Scrape now" button rather than the stray
    // rotation, since PLATFORM+autoActive is already in the daily-sync set.)
    findUniqueMock.mockResolvedValue(
      strayCreator({ source: "PLATFORM", autoActive: true, maxVideoViews: 0 }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 10_500)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 10_500 } });

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data.maxVideoViews).toBe(10_500);
    expect(data.isPopular).toBe(false);
  });

  it("keeps a PROMOTED row popular through a rotation refresh", async () => {
    findUniqueMock.mockResolvedValue(
      strayCreator({ source: "ADMIN", promotedByAdmin: true, isPopular: true }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 3)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 3 } });

    await refreshPublicCreator("c1");

    expect(successUpdateData().isPopular).toBe(true);
  });

  it("does NOT promote a live PLATFORM row still under the 10k threshold", async () => {
    findUniqueMock.mockResolvedValue(
      strayCreator({ source: "PLATFORM", autoActive: true }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 9_999)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 9_999 } });

    await refreshPublicCreator("c1");

    expect(successUpdateData().isPopular).toBe(false);
  });

  it("never promotes a PLATFORM row an admin explicitly excluded", async () => {
    findUniqueMock.mockResolvedValue(
      strayCreator({
        source: "PLATFORM",
        autoActive: true,
        excludedByAdmin: true,
      }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 5_000_000)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 5_000_000 } });

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data.maxVideoViews).toBe(5_000_000);
    expect(data.isPopular).toBe(false);
  });

  // INVERTED TWICE. Originally `expect(data).not.toHaveProperty("isPopular")`
  // (ADMIN rows were exempt from the derivation entirely); then
  // "auto-PROMOTES an ADMIN row over the bar" when the bar was widened to
  // every source; now false again, because the bar no longer promotes at all.
  // The column IS still written for ADMIN rows — that part of the widening
  // stands — it is just always the override's answer.
  it("writes isPopular for an ADMIN row over the bar, and it is false", async () => {
    findUniqueMock.mockResolvedValue(strayCreator({ source: "ADMIN" }));
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 250_000)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 250_000 } });

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data.maxVideoViews).toBe(250_000);
    expect(data).toHaveProperty("isPopular");
    expect(data.isPopular).toBe(false);
  });

  it("does NOT promote an ADMIN row under the bar", async () => {
    findUniqueMock.mockResolvedValue(strayCreator({ source: "ADMIN" }));
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 1_989)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 1_989 } });

    await refreshPublicCreator("c1");

    expect(successUpdateData().isPopular).toBe(false);
  });

  it("never promotes an ADMIN row an admin explicitly excluded", async () => {
    findUniqueMock.mockResolvedValue(
      strayCreator({ source: "ADMIN", excludedByAdmin: true }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 5_000_000)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 5_000_000 } });

    await refreshPublicCreator("c1");

    expect(successUpdateData().isPopular).toBe(false);
  });

  // A manual promotion is a durable INPUT, so even the rotation path — which
  // recomputes isPopular from scratch — must re-affirm it rather than demote.
  it("re-affirms a MANUAL promotion on a row far below the bar", async () => {
    findUniqueMock.mockResolvedValue(
      strayCreator({ source: "ADMIN", promotedByAdmin: true }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 12)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 12 } });

    await refreshPublicCreator("c1");

    expect(successUpdateData().isPopular).toBe(true);
  });

  // THE CHURN-RESURRECTION GUARD. The reconciler's churn pass leaves a
  // disconnected creator's row at autoActive:false + isPopular:false, which is
  // precisely the stray-rotation shape this module scrapes. Before the
  // autoActive guard, this write flipped isPopular back to true and nothing
  // ever churned it again (the churn pass only scans autoActive:true rows).
  it("never resurrects a CHURNED PLATFORM row (backing account disconnected)", async () => {
    findUniqueMock.mockResolvedValue(
      strayCreator({ source: "PLATFORM", autoActive: false }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 5_000_000)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 5_000_000 } });

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    // The sort key still refreshes — only the popularity flag is pinned false.
    expect(data.maxVideoViews).toBe(5_000_000);
    expect(data.isPopular).toBe(false);
  });

  it("still stamps lastScrapedAt and clears scrapeError alongside the recompute", async () => {
    findUniqueMock.mockResolvedValue(strayCreator());
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 1_000)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 1_000 } });

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data.scrapeError).toBeNull();
    expect(data.lastScrapedAt).toBeInstanceOf(Date);
  });

  it("adds NO extra external scrape call — the recompute is DB-only", async () => {
    // The budget argument for this fix: the rotation already paid for the
    // scrape, so closing the gap costs zero additional RapidAPI calls.
    findUniqueMock.mockResolvedValue(strayCreator());
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 1_000)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 1_000 } });

    await refreshPublicCreator("c1");

    expect(tiktokScrapeMock).toHaveBeenCalledTimes(1);
  });
});
