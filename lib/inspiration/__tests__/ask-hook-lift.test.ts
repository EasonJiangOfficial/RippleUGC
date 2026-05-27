/**
 * Regression tests for the Ask agent's fallback hook/format lift —
 * `lib/inspiration/ask.ts::fallbackTextSearch`.
 *
 * Background: the fallback path previously hard-coded `hook: null` and
 * `format: null` for PublicCreatorVideo rows, even though those columns are
 * populated by the enrich worker. It ALSO had no way to lift the hook for
 * TrendingFormatExampleVideo (TFEV) rows that mirror a PublicCreatorVideo
 * by `(platform, platformVideoId)`. These tests pin down the new behavior:
 *
 *   1. PCV rows surface their own `hook` / `format` (no null clobber).
 *   2. TFEV rows lift `hook` / `format` from a matching PCV when one exists.
 *   3. Lift is platform-scoped — `platformVideoId` collisions across
 *      platforms must NOT bleed enrichment between rows.
 *   4. Format-name behavior: PCV-side `format` wins when available, else
 *      the admin-curated TrendingFormat name acts as the graceful default.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Search mock — vector path returns empty so fallback runs ────────────────
const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));

// ─── Prisma mock ─────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findMany: vi.fn() },
    trendingFormatExampleVideo: { findMany: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { retrieveAskContext } from "@/lib/inspiration/ask";

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]); // force fallback path
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
});

const now = new Date();

describe("fallback hook lift: PublicCreatorVideo", () => {
  it("returns the PCV's own hook + format instead of hard-coded null", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv1",
        platformVideoId: "tt-1",
        caption: "POV: best app for studying",
        hook: "POV: the best app for studying",
        format: "POV hook",
        thumbnailUrl: null,
        postUrl: "https://t/pcv1",
        viewCount: 100_000,
        likeCount: 200,
        commentCount: 8,
        postedAt: now,
        creator: { platform: "TIKTOK", username: "studyhannah" },
      },
    ]);

    const ctx = await retrieveAskContext("study app", { nicheId: "n1" });

    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "pcv1",
      source: "PUBLIC_CREATOR_VIDEO",
      hook: "POV: the best app for studying",
      format: "POV hook",
    });
    // And the rendered prompt block must NOT say "(none)" for the hook.
    expect(ctx.videoBlocks[0]).toContain("POV: the best app for studying");
    expect(ctx.videoBlocks[0]).not.toContain("hook: (none)");
  });

  it("still renders gracefully when the PCV hook column is null", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv-bare",
        platformVideoId: "tt-2",
        caption: "no hook yet",
        hook: null,
        format: null,
        thumbnailUrl: null,
        postUrl: "https://t/pcv-bare",
        viewCount: 1_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        creator: { platform: "TIKTOK", username: "studybob" },
      },
    ]);

    const ctx = await retrieveAskContext("study notes");
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "pcv-bare",
      hook: null,
      format: null,
    });
    expect(ctx.videoBlocks[0]).toContain("hook: (none)");
    expect(ctx.videoBlocks[0]).toContain("format: unknown");
  });
});

describe("fallback hook lift: TrendingFormatExampleVideo → PublicCreatorVideo", () => {
  it("lifts the hook from a PCV that matches (platform, platformVideoId)", async () => {
    prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([
      {
        id: "tfe-1",
        platform: "TIKTOK",
        platformVideoId: "shared-id-A",
        caption: "study with me",
        thumbnailUrl: null,
        postUrl: "https://t/tfe-1",
        viewCount: 500_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        format: { name: "Study With Me" },
      },
    ]);
    // The first findMany call is for the example/PCV pair, the SECOND call
    // is the PCV enrichment-lift lookup. Use mockResolvedValueOnce for the
    // initial empty PCV result, then return the matching enrichment row on
    // the second call.
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([]) // primary fallback PCV path — empty
      .mockResolvedValueOnce([
        {
          platformVideoId: "shared-id-A",
          hook: "lifted from the mirror PCV row",
          format: "Voiceover study session",
          transcript: "...",
          creator: { platform: "TIKTOK" },
        },
      ]);

    const ctx = await retrieveAskContext("study with me");

    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "tfe-1",
      source: "TRENDING_FORMAT_EXAMPLE",
      hook: "lifted from the mirror PCV row",
      // PCV-side format value wins over the admin-curated format name.
      format: "Voiceover study session",
    });
  });

  it("returns null hook (graceful) when no matching PCV exists", async () => {
    prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([
      {
        id: "tfe-orphan",
        platform: "INSTAGRAM",
        platformVideoId: "ig-orphan",
        caption: "no mirror",
        thumbnailUrl: null,
        postUrl: "https://t/tfe-orphan",
        viewCount: 1_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        format: { name: "Aesthetic Routine" },
      },
    ]);
    // Both calls return empty — no PCV mirror exists for this TFEV row.
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const ctx = await retrieveAskContext("aesthetic routine");

    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "tfe-orphan",
      hook: null,
      // No PCV mirror → graceful fallback to the curated TrendingFormat name.
      format: "Aesthetic Routine",
    });
  });

  it("does NOT cross-bleed enrichment from a different-platform PCV", async () => {
    // TFEV is on TIKTOK; a PublicCreatorVideo with the SAME platformVideoId
    // exists on INSTAGRAM. Without platform scoping the wrong hook would
    // leak in — this test pins the scoping.
    prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([
      {
        id: "tfe-clash",
        platform: "TIKTOK",
        platformVideoId: "collide-1",
        caption: "tiktok study",
        thumbnailUrl: null,
        postUrl: "https://t/tfe-clash",
        viewCount: 10_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        format: { name: "Study With Me" },
      },
    ]);
    // Primary fallback PCV path: empty. Enrichment lift: returns NO row
    // because the only PCV with that id is on a different platform, so the
    // platform-scoped OR clause filters it out. We model the correctly-
    // scoped result here.
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]); // platform-scoped lookup returns nothing

    const ctx = await retrieveAskContext("study tiktok");

    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "tfe-clash",
      hook: null, // no cross-platform bleed
      format: "Study With Me",
    });

    // Verify the enrichment-lift query was platform-scoped.
    const liftCall = prismaMock.publicCreatorVideo.findMany.mock.calls[1];
    expect(liftCall).toBeDefined();
    const liftArgs = liftCall[0];
    expect(Array.isArray(liftArgs.where.OR)).toBe(true);
    // Every OR branch must bind the creator.platform together with the
    // platformVideoId — never just one without the other.
    for (const branch of liftArgs.where.OR) {
      expect(branch.creator?.platform).toBeDefined();
      expect(branch.platformVideoId).toBeDefined();
    }
  });

  it("skips the enrichment lookup when no TFEV rows have a platformVideoId", async () => {
    // TFEV.platformVideoId is nullable. If every TFEV row is null we should
    // not waste a roundtrip on an empty OR clause.
    prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([
      {
        id: "tfe-noid",
        platform: "INSTAGRAM",
        platformVideoId: null,
        caption: "no id",
        thumbnailUrl: null,
        postUrl: "https://t/tfe-noid",
        viewCount: 1,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        format: { name: "Mystery" },
      },
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]); // only the primary call

    const ctx = await retrieveAskContext("mystery");
    expect(ctx.citations[0]).toMatchObject({
      trendVideoId: "tfe-noid",
      hook: null,
      format: "Mystery",
    });
    // Only ONE PCV findMany call — the lift lookup is skipped because
    // every TFEV row lacks a platformVideoId.
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
  });

  it("falls back to the admin-curated format name when PCV match has no format", async () => {
    // PCV mirror exists, but its `format` column is null (e.g. enrichment
    // hasn't classified it yet). The TFEV's curated format name should
    // still surface.
    prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([
      {
        id: "tfe-partial",
        platform: "TIKTOK",
        platformVideoId: "partial-1",
        caption: "partial enrichment",
        thumbnailUrl: null,
        postUrl: "https://t/tfe-partial",
        viewCount: 5_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        format: { name: "Curated Format Name" },
      },
    ]);
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          platformVideoId: "partial-1",
          hook: "but the hook IS populated",
          format: null,
          transcript: null,
          creator: { platform: "TIKTOK" },
        },
      ]);

    const ctx = await retrieveAskContext("partial");
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "tfe-partial",
      hook: "but the hook IS populated",
      // PCV.format is null, so the curated TrendingFormat name wins.
      format: "Curated Format Name",
    });
  });
});
