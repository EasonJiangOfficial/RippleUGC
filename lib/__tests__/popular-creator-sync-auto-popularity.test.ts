/**
 * Tests for the auto view-threshold popularity derivation (owner ruling
 * 2026-07-23): "keep it so the popular creators are any creators that's
 * gotten a video over 10,000 views."
 *
 * Updated 2026-07-26 for two owner rulings:
 *   1. The bar applies to EVERY source, not just PLATFORM. The old
 *      `source !== "PLATFORM"` bail left the admin-curated "External
 *      creators" corpus permanently exempt — a 42,195-view creator sat off
 *      the page. Owner: "The 87 [creators] over should be promoted to
 *      popular." The suite below pins the inverse of the old assertions.
 *   2. A manual admin promotion overrides the bar and must SURVIVE a sync
 *      ("allow me to just promote someone... overrides the 10k requirement").
 *
 * Covers:
 *   - deriveAutoIsPopular's qualification matrix incl. override precedence
 *   - recomputeAutoPopularity's aggregate wiring (unit, mocked prisma)
 *   - syncCreator end-to-end: crossing the threshold auto-promotes for BOTH
 *     sources; excludedByAdmin and promotedByAdmin both survive a sync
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
  type AutoPopularityInputs,
} from "@/lib/popular-creator-sync";

/** The flag half of AutoPopularityInputs, as recomputeAutoPopularity takes it. */
function flags(
  overrides: Partial<Omit<AutoPopularityInputs, "maxVideoViews">> = {},
): Omit<AutoPopularityInputs, "maxVideoViews"> {
  return {
    source: "PLATFORM",
    promotedByAdmin: false,
    excludedByAdmin: false,
    autoActive: true,
    ...overrides,
  };
}

// ─── deriveAutoIsPopular — pure qualification matrix ───────────────────────

/** Base = an ordinary auto-eligible row with no admin override in force. */
function inputs(overrides: Partial<AutoPopularityInputs> = {}): AutoPopularityInputs {
  return {
    source: "PLATFORM",
    promotedByAdmin: false,
    excludedByAdmin: false,
    autoActive: true,
    maxVideoViews: 0,
    ...overrides,
  };
}

describe("deriveAutoIsPopular — the decision matrix", () => {
  // ── REWRITTEN 2026-07-26 (second ruling of the day) ────────────────────
  //
  // This block used to be a "qualification matrix" asserting that a row at or
  // over POPULAR_VIEW_THRESHOLD became popular automatically:
  //
  //   "a row exactly AT the threshold qualifies (>=)"          -> true
  //   "a row over the threshold qualifies"                     -> true
  //   "an ADMIN-sourced row over the threshold qualifies"      -> true
  //   "promotedByAdmin beats excludedByAdmin"                  -> true
  //   "autoActive is ignored for ADMIN rows"                   -> true (50k)
  //
  // The owner reversed that ruling: "dont auto put creators with over 10k
  // views per vid as a popular creator, notify me in admin page and I
  // manually get to reject or approve them". Those five assertions are
  // INVERTED below rather than deleted — each one is now pinned to the
  // opposite answer, so a regression that re-wires the view count into the
  // derivation turns this suite red instead of passing quietly. The view bar
  // still exists; it feeds the review queue
  // (lib/inspiration/popular-review-queue.ts), which has its own suite.

  it("a row under the review bar is not popular", () => {
    expect(
      deriveAutoIsPopular(inputs({ maxVideoViews: POPULAR_VIEW_THRESHOLD - 1 })),
    ).toBe(false);
  });

  it("a row exactly AT the bar is NOT auto-promoted (views no longer promote)", () => {
    expect(
      deriveAutoIsPopular(inputs({ maxVideoViews: POPULAR_VIEW_THRESHOLD })),
    ).toBe(false);
  });

  it("a row far OVER the bar is NOT auto-promoted either", () => {
    expect(
      deriveAutoIsPopular(inputs({ maxVideoViews: 10_000_000 })),
    ).toBe(false);
  });

  it("an ADMIN-sourced row over the bar is NOT auto-promoted", () => {
    expect(
      deriveAutoIsPopular(inputs({ source: "ADMIN", maxVideoViews: 42_195 })),
    ).toBe(false);
  });

  it("no view count promotes anything, at any source", () => {
    for (const views of [0, 9_999, 10_000, 1_000_000, Number.MAX_SAFE_INTEGER]) {
      for (const source of ["ADMIN", "PLATFORM"] as const) {
        expect(
          deriveAutoIsPopular(inputs({ source, maxVideoViews: views })),
          `source=${source} views=${views}`,
        ).toBe(false);
      }
    }
  });

  // ── The one thing that DOES promote ──

  it("promotedByAdmin is the only input that makes a row popular — true at zero views", () => {
    expect(
      deriveAutoIsPopular(inputs({ promotedByAdmin: true, maxVideoViews: 0 })),
    ).toBe(true);
  });

  it("promotedByAdmin promotes ADMIN rows too", () => {
    expect(
      deriveAutoIsPopular(
        inputs({ source: "ADMIN", promotedByAdmin: true, maxVideoViews: 12 }),
      ),
    ).toBe(true);
  });

  // ── Override precedence ──

  it("excludedByAdmin is a PERMANENT no — false regardless of view count", () => {
    expect(
      deriveAutoIsPopular(inputs({ excludedByAdmin: true, maxVideoViews: 10_000_000 })),
    ).toBe(false);
  });

  it("excludedByAdmin holds for ADMIN rows too", () => {
    expect(
      deriveAutoIsPopular(
        inputs({ source: "ADMIN", excludedByAdmin: true, maxVideoViews: 10_000_000 }),
      ),
    ).toBe(false);
  });

  // INVERTED: precedence flipped deliberately. Every write path keeps the two
  // flags mutually exclusive, so this only fires on a row corrupted by a hand
  // edit — and the safe answer for a corrupted row is "stay off the public
  // page", not "go live".
  it("excludedByAdmin beats promotedByAdmin if a corrupted row ever has both", () => {
    expect(
      deriveAutoIsPopular(
        inputs({ promotedByAdmin: true, excludedByAdmin: true, maxVideoViews: 0 }),
      ),
    ).toBe(false);
  });

  // ── autoActive: a disconnected PLATFORM row outranks everything ──
  //
  // Needed because the DB-only reconcile pass sweeps EVERY row, including
  // churned ones that no scrape-selection predicate would ever have reached.
  it("a churned PLATFORM row (autoActive false) is never popular", () => {
    expect(
      deriveAutoIsPopular(inputs({ autoActive: false, maxVideoViews: 999_999 })),
    ).toBe(false);
  });

  it("a churned PLATFORM row is not resurrected by a manual promotion either", () => {
    expect(
      deriveAutoIsPopular(
        inputs({ autoActive: false, promotedByAdmin: true, maxVideoViews: 999_999 }),
      ),
    ).toBe(false);
  });

  // INVERTED: previously "autoActive is ignored for ADMIN rows" asserted TRUE
  // at 50,000 views, which was really asserting the view bar. autoActive is
  // still ignored for ADMIN rows — the correct way to show that now is that a
  // PROMOTED admin row stays popular with autoActive false.
  it("autoActive is ignored for ADMIN rows (a promoted ADMIN row stays popular)", () => {
    expect(
      deriveAutoIsPopular(
        inputs({
          source: "ADMIN",
          autoActive: false,
          promotedByAdmin: true,
          maxVideoViews: 0,
        }),
      ),
    ).toBe(true);
  });

  it("an un-promoted ADMIN row with autoActive false is still not popular", () => {
    expect(
      deriveAutoIsPopular(
        inputs({ source: "ADMIN", autoActive: false, maxVideoViews: 50_000 }),
      ),
    ).toBe(false);
  });
});

// ─── recomputeAutoPopularity — aggregate wiring ────────────────────────────

describe("recomputeAutoPopularity", () => {
  beforeEach(() => vi.clearAllMocks());

  it("maps a null MAX(viewCount) (no videos yet) to 0", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: null },
    });
    const result = await recomputeAutoPopularity("c1", flags());
    expect(result.maxVideoViews).toBe(0);
    expect(result.isPopular).toBe(false);
  });

  // REWRITTEN — these two used to assert "promotes a creator whose aggregate
  // crossed the threshold" / "promotes an ADMIN row too". They now pin that
  // the aggregate is still read and written while the flag stays false.
  it("reports the crossed aggregate but does NOT promote on it", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 15_000 },
    });
    const result = await recomputeAutoPopularity("c1", flags());
    expect(result.maxVideoViews).toBe(15_000);
    expect(result.isPopular).toBe(false);
  });

  it("does not promote an ADMIN row on views either, however large", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 500_000 },
    });
    const result = await recomputeAutoPopularity("c1", flags({ source: "ADMIN" }));
    expect(result.maxVideoViews).toBe(500_000);
    expect(result.isPopular).toBe(false);
  });

  it("keeps a PROMOTED creator popular while refreshing its view count", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 3 },
    });
    const result = await recomputeAutoPopularity(
      "c1",
      flags({ promotedByAdmin: true }),
    );
    expect(result.maxVideoViews).toBe(3);
    expect(result.isPopular).toBe(true);
  });

  it("aggregates across ALL videos including soft-retired ones (no retiredAt filter)", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 11_000 },
    });
    await recomputeAutoPopularity("c1", flags());
    expect(prismaMock.publicCreatorVideo.aggregate).toHaveBeenCalledWith({
      where: { creatorId: "c1" },
      _max: { viewCount: true },
    });
  });

  // ─── Finding 1 (2026-07-26): a creator-identity merge survivor's popular
  // status must SURVIVE the next recompute, not just the merge's own write.
  // `applyMerge` never writes `isPopular` directly — it moves the loser's
  // videos onto the survivor FIRST (so the aggregate below is over the
  // UNION), then calls exactly this function.
  //
  // REWRITTEN 2026-07-26 (second ruling of the day, landed after this test
  // was originally written): views no longer auto-promote AT ALL — see the
  // "decision matrix" describe block above. A merge that repoints a viral
  // loser's videos onto a quiet survivor is therefore NOT, by itself,
  // promotion: `maxVideoViews` still reflects the honest post-merge union
  // (it still feeds the "most viral" sort and the admin review queue), but
  // `isPopular` tracks only the survivor's own promotedByAdmin/excludedByAdmin
  // flags, same as any other recompute.
  it("a merge survivor's maxVideoViews reflects the (now-repointed) popular loser's aggregated views, but the merge alone does NOT auto-promote it", async () => {
    // production pair: nickdpredicts (survivor, quiet) <- talkswitnick
    // (loser, viral) — talkswitnick's videos have already been moved onto
    // nickdpredicts's creatorId by the time this runs (applyMerge steps 1-2
    // precede step 6), so the aggregate now reflects the union.
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 4_500_000 }, // talkswitnick's viral video, now creatorId=survivor
    });
    const result = await recomputeAutoPopularity(
      "survivor",
      flags({ source: "PLATFORM", autoActive: true }),
    );
    expect(result.maxVideoViews).toBe(4_500_000);
    expect(result.isPopular).toBe(false);
  });

  it("...but a merge survivor that WAS already promotedByAdmin stays popular through the recompute, merged-in views or not", async () => {
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 4_500_000 },
    });
    const result = await recomputeAutoPopularity(
      "survivor",
      flags({ source: "PLATFORM", autoActive: true, promotedByAdmin: true }),
    );
    expect(result.maxVideoViews).toBe(4_500_000);
    expect(result.isPopular).toBe(true);
  });

  it("...but excludedByAdmin still wins even after a merge brings in enough views to qualify", () => {
    // Requirement: "excludedByAdmin must never decrease" — an admin's
    // removal survives regardless of which side of the merge carried it or
    // how many views the union crosses.
    expect(
      deriveAutoIsPopular(
        inputs({ excludedByAdmin: true, maxVideoViews: 4_500_000 }),
      ),
    ).toBe(false);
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
    promotedByAdmin: false,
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

// REWRITTEN 2026-07-26 — this block was "syncCreator — auto-promotion on
// view-threshold crossing". A sync no longer promotes anyone; what it does is
// keep `maxVideoViews` (the review-queue input) honest while leaving the
// popularity flag entirely to the admin overrides. The three promotion
// assertions below are inverted, not removed.
describe("syncCreator — popularity + maxVideoViews recompute", () => {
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

  // INVERTED — was "a PLATFORM creator crossing 10k views on this exact sync
  // gets isPopular: true written". It must now write the new view count (so
  // the review queue sees it) and leave isPopular false.
  it("a PLATFORM creator crossing 10k writes the views but is NOT promoted", async () => {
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
          isPopular: false,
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

  // INVERTED AGAIN — was "an ADMIN-curated creator past the threshold IS
  // promoted by the sync" (the 2026-07-26 morning fix, modelled on the real
  // row @aahir_hacks / 42,195 views). The owner reversed that the same day:
  // an over-the-bar external creator now goes to the review queue, and the
  // sync must not promote it on the way past.
  it("an ADMIN-curated creator past the bar is NOT promoted by the sync", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ source: "ADMIN", isPopular: true, username: "aahir_hacks" }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 42_195)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 42_195 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: false, maxVideoViews: 42_195 }),
      }),
    );
  });

  it("an ADMIN-curated creator UNDER the threshold is demoted by the sync", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ source: "ADMIN", isPopular: true }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 4_000)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 4_000 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: false }),
      }),
    );
  });

  it("an ADMIN creator an admin EXCLUDED stays excluded through a sync past the bar", async () => {
    // isPopular:true so the row is still inside syncCreator's
    // not-popular-or-linked guard — this pins the DEMOTION on the way out,
    // i.e. the tick that follows an admin's removal must not re-promote it.
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ source: "ADMIN", excludedByAdmin: true, isPopular: true }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 500_000)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 500_000 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: false }),
      }),
    );
  });

  // ─── THE DURABILITY REQUIREMENT ────────────────────────────────────────
  //
  // "a manual promote that the next sync silently reverts is worse than no
  // button." A sync recomputes isPopular from scratch, so this is the test
  // that proves the manual promotion is expressed as a durable INPUT
  // (promotedByAdmin) and not merely as an isPopular write the recomputation
  // would clobber. Both sources, both far below the bar.
  it("a MANUAL promotion survives a sync that finds only sub-threshold videos (PLATFORM)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ promotedByAdmin: true, isPopular: true }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 12)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 12 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: true, maxVideoViews: 12 }),
      }),
    );
  });

  it("a MANUAL promotion survives a sync that finds only sub-threshold videos (ADMIN)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({ source: "ADMIN", promotedByAdmin: true, isPopular: true }),
    );
    igScrapeMock.mockResolvedValue([video("v1", 3)]);
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 3 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: true }),
      }),
    );
  });

  it("a manual promotion survives the healthy-EMPTY sync path too (no new videos)", async () => {
    prismaMock.publicCreator.findUnique.mockResolvedValue(
      creator({
        source: "ADMIN",
        promotedByAdmin: true,
        isPopular: true,
        lastScrapedAt: new Date(),
      }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValue(40); // backfilled (>= INSPIRATION_BACKFILL_TARGET)
    igScrapeMock.mockResolvedValue(
      [video("stale", 1)].map((v) => ({
        ...v,
        postedAt: new Date("2020-01-01T00:00:00Z"),
      })),
    );
    prismaMock.publicCreatorVideo.aggregate.mockResolvedValue({
      _max: { viewCount: 1 },
    });

    await syncCreator("c1");

    expect(prismaMock.publicCreator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPopular: true }),
      }),
    );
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
      // PROMOTED, so isPopular has a non-default answer to assert — otherwise
      // this test would pass vacuously now that views never promote.
      creator({ lastScrapedAt: new Date(), promotedByAdmin: true, isPopular: true }),
    );
    prismaMock.publicCreatorVideo.count.mockResolvedValue(40); // backfilled (>= INSPIRATION_BACKFILL_TARGET)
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
