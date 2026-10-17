/**
 * Verifier round 1, item 3 — lib/scrape/refresh-public-creator.ts:96 (TikTok
 * branch) and its Instagram counterpart.
 *
 * The rotation TikTok scrape ran at the default "interactive" budget tier
 * regardless of caller, violating this PR's own cron=bulk contract and
 * burning the user-reserved 20% headroom under a yt-dlp outage (the
 * tiktok-api23 fallback strategy is budget-gated — see
 * lib/scrape/tiktok-api23-budget.ts). The fix threads an explicit `tier`
 * parameter through `refreshPublicCreator` to BOTH platform scrapers, with
 * a default of "interactive" so existing direct API-route callers are
 * unaffected, and worker/scrape.ts's queue processor passing "bulk"
 * explicitly (see refresh-public-creator-tier-worker.test.ts equivalent
 * coverage note below — this file covers the refreshPublicCreator seam
 * itself).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
const upsertVideo = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
    },
    // PR-B: refreshPublicCreator now probes for a PFM-connected account
    // before scraping. Default to "no PFM data" so this pre-existing test
    // keeps exercising the scrape path unchanged.
    connectedAccount: {
      findFirst: vi.fn(async () => null),
    },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn(async () => ({
  videos: [],
  cutoffApplied: false,
})));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrapeMock = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => []),
);
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is tier threading, not profile sync).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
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

vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

beforeEach(async () => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "test-key";
  findManyVideos.mockResolvedValue([]);
  igCreatorPostsRapidWithCutoff.mockResolvedValue({
    videos: [],
    cutoffApplied: false,
  });
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
});

describe("refreshPublicCreator — tier threading (verifier round 1, item 3)", () => {
  it("TikTok: defaults to 'interactive' when no tier is passed", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt",
      platform: "TIKTOK",
      username: "tt-user",
    });

    await refreshPublicCreator("c-tt");

    expect(tiktokScrapeMock).toHaveBeenCalledWith(
      "tt-user",
      // No stored videos yet → a backfill scrape asks for INSPIRATION_BACKFILL_FETCH.
      50,
      "interactive",
    );
  });

  it("TikTok: passes through 'bulk' when the caller specifies it", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt2",
      platform: "TIKTOK",
      username: "tt-user2",
    });

    await refreshPublicCreator("c-tt2", "bulk");

    expect(tiktokScrapeMock).toHaveBeenCalledWith(
      "tt-user2",
      // No stored videos yet → a backfill scrape asks for INSPIRATION_BACKFILL_FETCH.
      50,
      "bulk",
    );
  });

  it("MUTATION SMOKE: if the tier arg were dropped, the 'bulk' assertion above would fail (tiktokScrapeMock would only see 2 args)", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt3",
      platform: "TIKTOK",
      username: "tt-user3",
    });
    await refreshPublicCreator("c-tt3", "bulk");
    const call = tiktokScrapeMock.mock.calls[0];
    expect(call.length).toBe(3);
    expect(call[2]).toBe("bulk");
  });

  it("Instagram: defaults to 'interactive' when no tier is passed", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-ig",
      platform: "INSTAGRAM",
      username: "ig-user",
    });

    await refreshPublicCreator("c-ig");

    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledWith(
      "ig-user",
      50,
      expect.anything(),
      "interactive",
    );
  });

  it("Instagram: passes through 'bulk' when the caller specifies it", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-ig2",
      platform: "INSTAGRAM",
      username: "ig-user2",
    });

    await refreshPublicCreator("c-ig2", "bulk");

    expect(igCreatorPostsRapidWithCutoff).toHaveBeenCalledWith(
      "ig-user2",
      50,
      expect.anything(),
      "bulk",
    );
  });
});
