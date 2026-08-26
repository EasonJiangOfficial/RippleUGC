/**
 * Ask agent: ONE CREATOR CANNOT FILL EVERY SLOT.
 *
 * ─── The report ─────────────────────────────────────────────────────────────
 * Owner, 2026-08-24: *"why did it choose the same creator for all 7, it should
 * be different creators"*. Seven videos, all `@alexstudymode`, at 177.5K, 8.0K,
 * 6.8K, 2.0K, 1.9K, 1.5K views — after the one strong result it was scraping
 * that creator's mid-tier videos rather than reaching for other creators'
 * better ones. The fallback-ladder work reproduced the same defect at 24 of 25
 * from `@maxxingwjett`, which is the real shape of it: unbounded, and getting
 * worse the more a prolific account posts.
 *
 * ─── What these tests pin, in order of importance ───────────────────────────
 *  1. The cap is applied INSIDE the climb, so a rung stuffed by one creator
 *     still reads as SHORT and the ladder keeps going. Capping after the climb
 *     would let rung 0 satisfy the count alone and the ladder would never run
 *     — the test for that is `probes()`, not just the output list.
 *  2. The cap is a PREFERENCE, NOT A FILTER. A niche with one indexed creator
 *     must still answer "give me 7" with seven, and SAY the cap bound.
 *  3. An ask with NO stated count is unchanged. It never fires the ladder (the
 *     merged cost control), so the cap can only reorder one probe's rows — it
 *     must not turn `RETRIEVAL_K` into a goal, and must not truncate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));
vi.mock("@/lib/inspiration/openai", () => ({
  hasOpenAIKey: () => false,
  embedText: async () => null,
  EMBEDDING_DIMENSIONS: 1536,
}));

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findMany: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  retrieveAskContext,
  type AskVideoCitation,
  type AskRetrievalContext,
} from "@/lib/inspiration/ask";
import { MAX_ASK_VIDEOS_PER_CREATOR } from "@/lib/inspiration/diversify";
import type { TrendVideoSearchResult } from "@/lib/inspiration/search";

const NOW = new Date("2026-08-20T12:00:00.000Z");
const AI_NICHE = "n-ai-tools";

type ProbeFilters = {
  popularCampaignIds?: readonly string[];
  nicheIds?: readonly string[];
  excludeNicheIds?: readonly string[];
  postedAfter?: Date;
};

function probes(): ProbeFilters[] {
  return searchTrendVideosMock.mock.calls.map(
    (c: unknown[]) => c[1] as ProbeFilters,
  );
}

/** One video, from `handle`, at `views` — the owner's report is a view curve. */
function video(
  id: string,
  handle: string,
  views: number,
): TrendVideoSearchResult {
  return {
    id,
    nicheId: AI_NICHE,
    platform: "TIKTOK",
    creatorHandle: handle,
    caption: "the ai tool that writes for you",
    hook: "POV: you found it",
    format: "POV hook",
    thumbnailUrl: null,
    postUrl: `https://tiktok.com/${id}`,
    viewCount: views,
    likeCount: 10_000,
    commentCount: 100,
    postedAt: new Date("2026-08-18T09:00:00.000Z"),
    similarity: 0.8,
  } satisfies TrendVideoSearchResult;
}

/** THE REPORTED SET, verbatim: one creator, one strong video, six mid-tier. */
const ALEX_SEVEN = [
  video("a1", "alexstudymode", 177_500),
  video("a2", "alexstudymode", 8_000),
  video("a3", "alexstudymode", 6_800),
  video("a4", "alexstudymode", 2_000),
  video("a5", "alexstudymode", 1_900),
  video("a6", "alexstudymode", 1_500),
  video("a7", "alexstudymode", 1_400),
];

const PHRASLY = {
  campaignIds: ["camp-master"],
  campaignName: "Phrasly",
  consumedTokens: ["phrasly"],
  now: NOW,
} as const;

const OWNER_ASK =
  "Add 7 videos to Phrasly from the top trending Ai tool videos this week";

/** Just the video citations, typed. */
function videosOf(ctx: AskRetrievalContext): AskVideoCitation[] {
  return ctx.citations.filter(
    (c): c is AskVideoCitation => c.kind === "video",
  );
}

/** How many videos each creator contributed to the answer. */
function byCreator(videos: readonly AskVideoCitation[]) {
  const counts = new Map<string, number>();
  for (const v of videos) {
    counts.set(v.creatorHandle ?? "", (counts.get(v.creatorHandle ?? "") ?? 0) + 1);
  }
  return counts;
}

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([
    { popularNicheId: AI_NICHE, popularNiche: { name: "AI Tools" } },
  ]);
});

describe("the owner's report: 7 videos, 7 from one creator", () => {
  it("caps that creator and climbs for the rest instead of taking their mid-tier", async () => {
    // Rung 0 (the deal, this week) is stuffed with one creator. The deal's
    // NICHE holds three other creators — exactly the material the old code
    // never reached for, because seven rows looked like a full answer.
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) => {
        if (f.popularCampaignIds) return ALEX_SEVEN;
        if (f.nicheIds?.includes(AI_NICHE)) {
          return [
            video("b1", "hana.builds", 90_000),
            video("b2", "hana.builds", 40_000),
            video("c1", "toolsbyray", 75_000),
            video("c2", "toolsbyray", 30_000),
            video("d1", "nina.ai", 60_000),
          ];
        }
        return [];
      },
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);
    const videos = videosOf(ctx);
    const counts = byCreator(videos);

    // THE REGRESSION GUARD. Before this change every one of these seven was
    // `alexstudymode`; the assertion is per-creator, not "not all the same",
    // so a 6/1 split fails it too.
    for (const [handle, n] of counts) {
      expect(
        n,
        `${handle} took ${n} of the 7 slots`,
      ).toBeLessThanOrEqual(MAX_ASK_VIDEOS_PER_CREATOR);
    }
    expect(counts.get("alexstudymode")).toBe(2);
    // Seven slots at 2 per creator needs at least four different creators.
    expect(counts.size).toBeGreaterThanOrEqual(4);
    expect(videos).toHaveLength(7);

    // ⛳ THE MECHANISM, not just the output. The ladder only reached the niche
    // rung because the capped deal rung still counted as SHORT. If the cap ran
    // after the climb, rung 0's seven rows would have ended it and no
    // niche-scoped probe would exist.
    expect(probes().some((f) => f.nicheIds?.includes(AI_NICHE))).toBe(true);

    // A capped creator's best videos are kept, their mid-tier is not.
    const alex = videos
      .filter((v) => v.creatorHandle === "alexstudymode")
      .map((v) => v.viewCount);
    expect(alex).toEqual([177_500, 8_000]);
  });
});

describe("the degenerate case: the corpus really does hold one creator", () => {
  it("still returns all 7, drawn past the cap, and SAYS the cap bound", async () => {
    // Every rung — deal, niche, cross-niche, every window — is this one
    // creator. There is nobody else to reach for.
    searchTrendVideosMock.mockResolvedValue(ALEX_SEVEN);

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    // ⛔ THE CAP MUST NOT BECOME A FILTER. Answering a 7-video ask with 2
    // videos would trade the reported bug for a worse one.
    expect(videosOf(ctx)).toHaveLength(7);
    expect(byCreator(videosOf(ctx)).get("alexstudymode")).toBe(7);

    // And it is declared, on the ladder's existing honesty channel rather than
    // a second competing one.
    expect(ctx.fallback?.pastCreatorCap).toBe(7 - MAX_ASK_VIDEOS_PER_CREATOR);
    expect(ctx.scopeNote).toContain(
      "EXTRA videos from a creator already represented",
    );
    expect(ctx.scopeNote).toContain("do NOT present it as a");
  });
});

describe("an ask with no stated count is left exactly as it was", () => {
  it("keeps every row of the one probe it runs, reordered but never truncated", async () => {
    searchTrendVideosMock.mockResolvedValue(ALEX_SEVEN);

    const ctx = await retrieveAskContext(
      "what ai tool videos are working for Phrasly",
      PHRASLY,
    );

    // ⛳ RETRIEVAL_K IS A CEILING, NOT A TARGET. With no stated count the
    // ladder must not climb, so the cap has nothing to reach for and must
    // hand back the whole probe — not two videos.
    expect(videosOf(ctx)).toHaveLength(7);
    expect(probes()).toHaveLength(1);
  });
});
