/**
 * Regression tests for the Ask agent's video-fallback hook/format lift —
 * `lib/inspiration/ask.ts::popularCreatorVideoSearch` (renamed from
 * `fallbackTextSearch` on 2026-07-29).
 *
 * Background: the fallback path previously hard-coded `hook: null` and
 * `format: null` for PublicCreatorVideo rows, even though those columns are
 * populated by the enrich worker. These tests pin down:
 *
 *   1. PCV rows surface their own `hook` / `format` (no null clobber).
 *   2. TrendingFormatExampleVideo is NOT a video-citation source at all, so
 *      the old TFEV → PCV enrichment lift is unreachable. See the second
 *      describe block for why that emission was removed, and what replaced
 *      the coverage.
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
    campaign: { findMany: vi.fn() },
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
  prismaMock.campaign.findMany.mockResolvedValue([]);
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

// ─── TrendingFormatExampleVideo is no longer a VIDEO source ─────────────────
// The five tests that used to live here exercised a TFEV → PCV enrichment lift
// on TFEV rows emitted as VIDEO citations. That emission was removed on
// 2026-07-29 by owner ruling — *"Everything should be related to a trending
// creator"* — because TrendingFormatExampleVideo has no creator column and no
// relation to PublicCreator (only `platform` and a nullable `platformVideoId`),
// so a TFEV row cannot be gated to a popular creator inside the retrieval
// query. Gating it after the fact would be exactly the post-filter the ruling
// rules out, and leaving it ungated is what let admin-curated exemplars pose as
// popular-creator inspiration under the synthetic handle "trending-format".
//
// TFEV rows are NOT orphaned by this: they still reach the UI as a FORMAT
// citation's `exampleVideos` (lib/inspiration/ask.ts#searchFormats), owned by
// the curated trending format they illustrate — which is also where their
// thumbnails were always rendered.
//
// The lift path they covered is therefore unreachable, so the coverage is
// converted into a guard on the exclusion itself: restoring the TFEV video
// query fails this test.
describe("TrendingFormatExampleVideo is not a video citation source", () => {
  it("never queries TFEV for video citations, even when the PCV path is empty", async () => {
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
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);

    const ctx = await retrieveAskContext("show me study with me videos");

    expect(prismaMock.trendingFormatExampleVideo.findMany).not.toHaveBeenCalled();
    expect(ctx.citations).toEqual([]);
  });

  it("makes exactly ONE PublicCreatorVideo query — the enrichment-lift lookup is gone", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv-1",
        platformVideoId: "p1",
        caption: "study",
        hook: "its own hook",
        format: "its own format",
        thumbnailUrl: null,
        postUrl: "https://t/pcv-1",
        viewCount: 10,
        likeCount: 0,
        commentCount: 0,
        postedAt: now,
        creator: { platform: "TIKTOK", username: "alice" },
      },
    ]);

    const ctx = await retrieveAskContext("show me study videos");

    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    // PCV rows still surface their OWN enrichment — the behaviour the first
    // describe block in this file guards.
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      hook: "its own hook",
      format: "its own format",
    });
  });
});
