/**
 * Tests for the auto view-threshold popularity derivation (owner ruling
 * 2026-07-23): "keep it so the popular creators are any creators that's
 * gotten a video over 10,000 views."
 *
 * Covers:
 *   - deriveAutoIsPopular's qualification matrix (unit, pure)
 *   - recomputeAutoPopularity's aggregate wiring (unit, mocked prisma)
 *   - syncCreator end-to-end: a creator crossing the threshold on a sync
 *     auto-promotes; ADMIN rows are never touched; excludedByAdmin is a
 *     permanent override
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POPULAR_VIEW_THRESHOLD } from "@/lib/inspiration/popular-view-threshold";

// ─── Scrape helpers — mocked at the module boundary ────────────────────────
const igScrapeMock = vi.hoisted(() => vi.fn());
const tiktokScrapeMock = vi.hoisted(() => vi.fn());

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

const prismaMock = vi.hoisted(() => ({
  publicCreator: {
    findUnique: vi.fn(),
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
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  syncCreator,
  deriveAutoIsPopular,
  recomputeAutoPopularity,
} from "@/lib/popular-creator-sync";

// ─── deriveAutoIsPopular — pure qualification matrix ───────────────────────

describe("deriveAutoIsPopular — qualification matrix", () => {
  it("ADMIN rows are never derived (undefined = don't touch isPopular)", () => {
    expect(deriveAutoIsPopular("ADMIN", false, 1_000_000)).toBeUndefined();
    expect(deriveAutoIsPopular("ADMIN", true, 0)).toBeUndefined();
  });

  it("PLATFORM row just under the threshold does NOT qualify", () => {
    expect(
      deriveAutoIsPopular("PLATFORM", false, POPULAR_VIEW_THRESHOLD - 1),
    ).toBe(false);
  });

  it("PLATFORM row exactly AT the threshold qualifies (>=)", () => {
    expect(deriveAutoIsPopular("PLATFORM", false, POPULAR_VIEW_THRESHOLD)).toBe(
      true,
    );
  });

  it("PLATFORM row over the threshold qualifies", () => {
    expect(
      deriveAutoIsPopular("PLATFORM", false, POPULAR_VIEW_THRESHOLD + 1),
    ).toBe(true);
  });

  it("excludedByAdmin is a PERMANENT override — false regardless of view count", () => {
    expect(deriveAutoIsPopular("PLATFORM", true, 10_000_000)).toBe(false);
  });
});

// ─── recomputeAutoPopularity — aggregate wiring ────────────────────────────

describe("recomputeAutoPopularity", () => {
  beforeEach(() => vi.clearAllMocks());

  it("maps a null MAX(viewCount) (no videos yet) to 0", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: null },
    });
    const result = await recomputeAutoPopularity("c1", "PLATFORM", false);
    expect(result.maxVideoViews).toBe(0);
    expect(result.isPopular).toBe(false);
  });

  it("promotes a PLATFORM creator whose aggregate crossed the threshold", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 15_000 },
    });
    const result = await recomputeAutoPopularity("c1", "PLATFORM", false);
    expect(result.maxVideoViews).toBe(15_000);
    expect(result.isPopular).toBe(true);
  });

  it("still computes maxVideoViews for ADMIN rows (sort needs it) but leaves isPopular undefined", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 500_000 },
    });
    const result = await recomputeAutoPopularity("c1", "ADMIN", false);
    expect(result.maxVideoViews).toBe(500_000);
    expect(result.isPopular).toBeUndefined();
  });
});

// ─── syncCreator end-to-end — promotion happens AT sync time ───────────────

function creator(overrides: Record<string, unknown> = {}) {
  return {
    id: "c1",
    platform: "INSTAGRAM",
    username: "someone",
    isPopular: false,
    source: "PLATFORM",
    excludedByAdmin: false,
    autoActive: true,
    lastScrapedAt: new Date("2026-06-01T00:00:00Z"),
    refreshTargets: [] as Array<{ campaignLinks: Array<{ id: string }> }>,
    ...overrides,
  };
}

function video(id: string, viewCount: number) {
  return {
    platformVideoId: id,
    caption: `caption ${id}`,
    thumbnailUrl: `https://cdn/${id}.jpg`,
    mediaUrl: `https://cdn/${id}.mp4`,
    postUrl: `https://example.com/${id}`,
    viewCount,
    likeCount: 10,
    commentCount: 1,
    postedAt: new Date(Date.now() - 60 * 60 * 1000),
  };
}

describe("syncCreator — auto-promotion on view-threshold crossing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RAPIDAPI_KEY = "test-key";
    prismaMock.publicCreatorVideo.count.mockResolvedValue(0); // initial sync
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.publicCreatorVideo.upsert.mockImplementation(
      async ({
        where,
      }: {
        where: {
          creatorId_platformVideoId: { platformVideoId: string };
        };
      }) => ({ id: `row-${where.creatorId_platformVideoId.platformVideoId}` }),
    );
    prismaMock.publicCreator.update.mockResolvedValue({ id: "c1" });
    prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  });

  it("a PLATFORM creator crossing 10k views on this exact sync gets isPopular: true written", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(creator());
    igScrapeMock.mockResolvedValue([video("v1", 12_000)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 12_000 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c1" },
        data: expect.objectContaining({
          isPopular: true,
          maxVideoViews: 12_000,
        }),
      }),
    );
  });

  it("a PLATFORM creator whose best video stays under 10k is NOT promoted", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(creator());
    igScrapeMock.mockResolvedValue([video("v1", 9_999)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 9_999 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: false, maxVideoViews: 9_999 }),
      }),
    );
  });

  it("an ADMIN-curated creator's isPopular is NEVER touched by the sync, even past the threshold", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ source: "ADMIN", isPopular: true }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 50_000)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 50_000 },
    });

    await syncCreator("c1");

    const call = prismaMock.publicCreator.update.mock.calls.find(
      (c: unknown[]) =>
        (c[0] as { data: Record<string, unknown> }).data.maxVideoViews ===
        50_000,
    );
    expect(call).toBeDefined();
    expect(
      (call![0] as { data: Record<string, unknown> }).data,
    ).not.toHaveProperty("isPopular");
  });

  it("excludedByAdmin keeps isPopular false even after crossing the threshold this sync", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ excludedByAdmin: true }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 999_999)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 999_999 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: false }),
      }),
    );
  });

  it("recomputes on a healthy-EMPTY scrape too (no new videos this tick, still refreshes maxVideoViews/isPopular)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      // Subsequent sync (already ingested) so the empty-candidates branch runs.
      creator({ lastScrapedAt: new Date() }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValue(3);
    // A non-empty (successful) scrape whose only video is OLDER than the
    // cursor window — filtered to empty `candidates`, which is syncCreator's
    // "healthy empty result" branch, distinct from a hard scrape failure
    // (an empty ARRAY from the scraper is treated as a failure — see
    // scrapeInstagramForSync's hasResults guard).
    igScrapeMock.mockResolvedValue([
      video("stale", 1)  ,
    ].map((v) => ({ ...v, postedAt: new Date("2020-01-01T00:00:00Z") })));
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 20_000 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isPopular: true,
          maxVideoViews: 20_000,
        }),
      }),
    );
  });
});
