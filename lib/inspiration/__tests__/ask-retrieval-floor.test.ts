/**
 * Ask retrieval: the similarity floor and the structured `widened` flag.
 *
 * ─── The two defects, and why they are ONE change ───────────────────────────
 * 1. Video retrieval had no similarity floor. `searchTrendVideos` computes
 *    `similarity = 1 - distance` and never filters on it, so top-K by distance
 *    came back unconditionally whenever ANY enriched in-scope row existed —
 *    and video is the DEFAULT path for an ambiguous question. The system
 *    prompt then tells the model the retrieved set IS the corpus and its
 *    numbers are authoritative, so a nearest-neighbour set of unrelated videos
 *    came out confident, cited, and invisible. #1208 added exactly this floor
 *    on the FORMAT path (FORMAT_SEMANTIC_SIMILARITY_FLOOR) and left video
 *    unfloored.
 * 2. #1208's widen-on-miss means a non-empty scoped corpus ALWAYS yields
 *    citations, and the worker derives `hasCorpusContext` from
 *    `videoBlocks.length > 0`, which cancels the soft-freshness web grant. So
 *    the fix that stopped the web hijacking corpus questions also stopped the
 *    web ever helping a genuinely external one.
 *
 * The join: `widenedTokens` is only ever set by the KEYWORD paths. Without the
 * floor from (1), a pgvector set of pure semantic noise still reports
 * `widened: false` and keeps suppressing the web tier — so (2) alone is inert.
 * The tests below pin that coupling, in both directions.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findMany: vi.fn() },
    trendingFormatExampleVideo: { findMany: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  retrieveAskContext,
  classifyAskModelTier,
  partitionVideosBySimilarityFloor,
  VIDEO_SEMANTIC_SIMILARITY_FLOOR,
  FORMAT_SEMANTIC_SIMILARITY_FLOOR,
} from "@/lib/inspiration/ask";
import {
  ASK_STOP_WORDS,
  isAskStopWord,
  tokenizeAskQuestion,
  tokenizeAskQuestionForNames,
} from "@/lib/inspiration/ask-intent";
import type { TrendVideoSearchResult } from "@/lib/inspiration/search";

const FLOOR = VIDEO_SEMANTIC_SIMILARITY_FLOOR;

function video(
  id: string,
  similarity: number,
  extra: Partial<TrendVideoSearchResult> = {},
): TrendVideoSearchResult {
  return {
    id,
    nicheId: "n1",
    platform: "TIKTOK",
    creatorHandle: `creator_${id}`,
    caption: "study hack you need",
    hook: "POV",
    format: "POV hook",
    thumbnailUrl: null,
    postUrl: `https://t/${id}`,
    viewCount: 500_000,
    likeCount: 10,
    commentCount: 1,
    postedAt: new Date("2026-07-20"),
    similarity,
    ...extra,
  };
}

/** One PublicCreatorVideo row for the keyword-fallback path. */
function pcv(
  id: string,
  caption: string,
  username: string,
  viewCount = 100_000,
) {
  return {
    id,
    platformVideoId: id,
    caption,
    hook: null,
    format: null,
    thumbnailUrl: null,
    postUrl: `https://t/${id}`,
    viewCount,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-07-20"),
    creator: { platform: "TIKTOK", username },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
});

// ─── The floor itself ───────────────────────────────────────────────────────
describe("VIDEO_SEMANTIC_SIMILARITY_FLOOR", () => {
  it("sits above zero and no higher than the format floor it mirrors", () => {
    // Zero would be inert. Above the format floor would be wrong in the other
    // direction: a video vector embeds Hook+Caption+Transcript (a long
    // document) while a format vector embeds a one-line description, and a
    // short query's cosine against a long document is systematically lower.
    expect(FLOOR).toBeGreaterThan(0);
    expect(FLOOR).toBeLessThanOrEqual(FORMAT_SEMANTIC_SIMILARITY_FLOOR);
  });

  it("keeps only above-floor rows when any clear it", () => {
    const out = partitionVideosBySimilarityFloor([
      video("hi", FLOOR + 0.3),
      video("lo", FLOOR - 0.1),
      video("edge", FLOOR),
    ]);
    // The floor is inclusive — an exactly-at-floor row is a match.
    expect(out.items.map((v) => v.id)).toEqual(["hi", "edge"]);
    expect(out.belowFloorOnly).toBe(false);
  });

  it("KEEPS every row when none clear it, and says so", () => {
    // The judgement call this encodes: a useful-but-imperfect result set must
    // not become an empty one. Dropping these would re-create the "no data"
    // answer that sent users to third-party analytics products.
    const out = partitionVideosBySimilarityFloor([
      video("a", FLOOR - 0.05),
      video("b", 0.01),
    ]);
    expect(out.items.map((v) => v.id)).toEqual(["a", "b"]);
    expect(out.belowFloorOnly).toBe(true);
  });

  it("reports nothing to widen for an empty result set", () => {
    expect(partitionVideosBySimilarityFloor([])).toEqual({
      items: [],
      belowFloorOnly: false,
    });
  });
});

// ─── Below-floor vector results: widened, never dropped ─────────────────────
describe("below-floor vector results are widened, not discarded", () => {
  const EXTERNAL_ASK = "what's working for Duolingo currently?";

  it("still returns the citations, and marks the retrieval widened", async () => {
    searchTrendVideosMock.mockResolvedValue([
      video("v1", 0.09),
      video("v2", 0.05),
    ]);
    const ctx = await retrieveAskContext(EXTERNAL_ASK);

    expect(ctx.citations).toHaveLength(2);
    expect(ctx.videoBlocks).toHaveLength(2);
    expect(ctx.widened).toBe(true);
  });

  it("says in the scope note that these are the nearest available, not a match", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1", 0.09)]);
    const ctx = await retrieveAskContext(EXTERNAL_ASK);
    expect(ctx.scopeNote).toMatch(/BELOW the relevance floor/);
    expect(ctx.scopeNote).toMatch(/nearest available material/i);
    expect(ctx.scopeNote).toMatch(/do NOT claim these videos are examples/i);
  });

  it("drops the below-floor rows when at least one row clears the floor", async () => {
    searchTrendVideosMock.mockResolvedValue([
      video("good", FLOOR + 0.4),
      video("noise", 0.02),
    ]);
    const ctx = await retrieveAskContext("videos about note taking");
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({ trendVideoId: "good" });
    expect(ctx.widened).toBe(false);
  });

  it("a genuinely relevant query returns its results unwidened and unannotated", async () => {
    searchTrendVideosMock.mockResolvedValue([
      video("v1", 0.62),
      video("v2", 0.41),
    ]);
    const ctx = await retrieveAskContext("videos about note taking");
    expect(ctx.citations).toHaveLength(2);
    expect(ctx.widened).toBe(false);
    expect(ctx.scopeNote).not.toMatch(/relevance floor/i);
    expect(ctx.scopeNote).not.toMatch(/No corpus items matched/i);
  });

  it("never floors a popularity-ranked ask — that query is ordered by our own view counts", async () => {
    // "most popular vids" is answered by viewCount DESC, not cosine distance
    // (searchTrendVideos is called with orderBy: "viewCount"), so a low
    // similarity to the question TEXT says nothing about whether the set is
    // right. Flooring it would mark every such ask widened and hand back the
    // web grant #1208 removed — the viewlify.app/totalviews.co answer.
    searchTrendVideosMock.mockResolvedValue([
      video("v1", 0.03),
      video("v2", 0.01),
    ]);
    const ctx = await retrieveAskContext(
      "What are the most popular vids for Phrasly right now?",
    );
    expect(searchTrendVideosMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ orderBy: "viewCount" }),
    );
    expect(ctx.citations).toHaveLength(2);
    expect(ctx.widened).toBe(false);
    expect(ctx.scopeNote).not.toMatch(/relevance floor/i);
  });
});

// ─── `widened` on the keyword paths ─────────────────────────────────────────
describe("widened surfaces on the keyword paths too", () => {
  it("is true when the creator keyword search widened past a miss", async () => {
    prismaMock.publicCreator.findMany.mockImplementation(
      ({ where }: { where: { OR?: unknown[] } }) =>
        Promise.resolve(
          where.OR
            ? []
            : [
                {
                  id: "c1",
                  platform: "TIKTOK",
                  username: "studywithhannaah",
                  displayName: null,
                  profilePicUrl: null,
                  followerCount: 1_000,
                  popularRank: 1,
                  popularNiche: { name: "Study" },
                  popularCampaign: null,
                  _count: { videos: 12 },
                },
              ],
        ),
    );
    const ctx = await retrieveAskContext("which creators cover zzzunmatchable");
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.widened).toBe(true);
    expect(ctx.scopeNote).toContain('"zzzunmatchable"');
  });

  it("is true when the video keyword fallback widened past a miss", async () => {
    prismaMock.publicCreatorVideo.findMany.mockImplementation(
      ({ where }: { where: { OR?: unknown[] } }) =>
        Promise.resolve(
          where.OR ? [] : [pcv("p1", "study hack", "studyhannah")],
        ),
    );
    const ctx = await retrieveAskContext("zzzunmatchable videos");
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.widened).toBe(true);
  });

  it("is false when the keyword search matched on its own terms", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("p1", "note taking hack for studying", "studyhannah"),
    ]);
    const ctx = await retrieveAskContext("note taking videos");
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.widened).toBe(false);
  });
});

// ─── Low-signal single-token caption matches ────────────────────────────────
describe("a result set held together by ONE low-signal caption word", () => {
  it("is flagged widened and named in the scope note", async () => {
    // "gymshark" matches nothing; "studying" incidentally appears in the
    // highest-view caption, and the query is ordered by viewCount DESC — so
    // the corpus's biggest study video is returned as the answer to a question
    // about Gymshark.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("p1", "studying for finals", "hannah", 4_000_000),
    ]);
    const ctx = await retrieveAskContext("gymshark studying videos");
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.widened).toBe(true);
    expect(ctx.scopeNote).toContain('"studying"');
    expect(ctx.scopeNote).toMatch(/only inside video captions/i);
    expect(ctx.scopeNote).toMatch(/highest-VIEWED captions/);
  });

  it("leaves a multi-token match alone", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("p1", "studying with my notion setup", "hannah"),
    ]);
    const ctx = await retrieveAskContext("notion studying videos");
    expect(ctx.widened).toBe(false);
    expect(ctx.scopeNote).not.toMatch(/only inside video captions/i);
  });

  it("leaves a single-token question alone — one specific word IS the match", async () => {
    // "duolingo videos" offers exactly one usable token. Matching on it is
    // the intended behaviour, not a thin match, so the flag must not fire.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("p1", "duolingo owl streak bit", "langtok"),
    ]);
    const ctx = await retrieveAskContext("duolingo videos");
    expect(ctx.widened).toBe(false);
  });

  it("leaves a creator-handle match alone — the user named a creator", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("p1", "no keywords here", "studyhannah"),
    ]);
    const ctx = await retrieveAskContext("studyhannah zzzunmatchable videos");
    expect(ctx.widened).toBe(false);
  });
});

// ─── A fully-widened retrieval is distinguishable from a precise one ────────
describe("precise vs padded retrieval are distinguishable downstream", () => {
  /** Exactly what worker/inspiration-ask.ts feeds classifyAskModelTier. */
  const hasCorpusContext = (ctx: { videoBlocks: string[]; widened: boolean }) =>
    ctx.videoBlocks.length > 0 && !ctx.widened;

  it("a padded retrieval no longer suppresses the web tier", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1", 0.06)]);
    const q = "what's working for Duolingo currently?";
    const ctx = await retrieveAskContext(q);

    expect(ctx.citations.length).toBeGreaterThan(0);
    expect(hasCorpusContext(ctx)).toBe(false);
    expect(
      classifyAskModelTier(q, { hasCorpusContext: hasCorpusContext(ctx) }),
    ).toBe("generative");
  });

  it("a precise retrieval still suppresses it, exactly as #1208 requires", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1", 0.55)]);
    const q = "what's working for our study videos currently?";
    const ctx = await retrieveAskContext(q);

    expect(hasCorpusContext(ctx)).toBe(true);
    expect(
      classifyAskModelTier(q, { hasCorpusContext: hasCorpusContext(ctx) }),
    ).not.toBe("generative");
  });

  it("an explicit research demand still wins over a precise retrieval", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1", 0.55)]);
    const q = "search the web for what Duolingo just launched";
    const ctx = await retrieveAskContext(q);
    expect(
      classifyAskModelTier(q, { hasCorpusContext: hasCorpusContext(ctx) }),
    ).toBe("generative");
  });

  it("every retrieval states a boolean, including the empty one", async () => {
    const ctx = await retrieveAskContext("nothing here at all");
    expect(ctx.citations).toEqual([]);
    expect(ctx.widened).toBe(false);
  });
});

// ─── The question-frame stop words ──────────────────────────────────────────
describe("question-frame stop words", () => {
  const FRAME_WORDS = [
    "about",
    "make",
    "making",
    "work",
    "working",
    "doing",
    "good",
    "help",
    "use",
    "using",
  ];

  it("drops every frame word from both token streams", () => {
    const q =
      "what is good about making content and doing the work of using help";
    for (const w of FRAME_WORDS) {
      expect(ASK_STOP_WORDS.has(w)).toBe(true);
      expect(tokenizeAskQuestion(q)).not.toContain(w);
      expect(tokenizeAskQuestionForNames(q)).not.toContain(w);
    }
  });

  it("sees through an apostrophe so contractions stop leaking", () => {
    // "what's" cleared BOTH length floors and could substring-match a handle.
    expect(isAskStopWord("what's")).toBe(true);
    expect(isAskStopWord("that's")).toBe(true);
    expect(isAskStopWord("don't")).toBe(true);
    expect(tokenizeAskQuestionForNames("what's working for Duolingo")).toEqual([
      "duolingo",
    ]);
  });

  it("does not break ordinary token matching", () => {
    // The content words of a real ask survive untouched — the point is to drop
    // the frame, not to empty the query.
    const q = "how do I make good videos about note taking for studying";
    expect(tokenizeAskQuestion(q)).toEqual(["note", "taking", "studying"]);
    expect(tokenizeAskQuestionForNames(q)).toEqual(["note", "taking", "studying"]);
  });

  it("never strips a content word that merely CONTAINS a frame word", () => {
    // Stop-word removal is whole-token, so "workout" / "homework" survive.
    const q = "workout and homework routines for makeup creators";
    const tokens = tokenizeAskQuestion(q);
    expect(tokens).toContain("workout");
    expect(tokens).toContain("homework");
    expect(tokens).toContain("makeup");
  });

  it("still builds a caption predicate from the surviving tokens", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    await retrieveAskContext("how do I make videos about note taking");
    const where =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0].where;
    const predicates = JSON.stringify(where.OR ?? []);
    expect(predicates).toContain("note");
    expect(predicates).toContain("taking");
    expect(predicates).not.toContain('"about"');
    expect(predicates).not.toContain('"make"');
  });
});
