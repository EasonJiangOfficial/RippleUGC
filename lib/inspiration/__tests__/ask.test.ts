import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Search mock ────────────────────────────────────────────────────────────
const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));

// ─── Prisma mock — used for the fallback text-search + creator + format paths
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findMany: vi.fn() },
    trendingFormatExampleVideo: { findMany: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  buildAskSystemPrompt,
  buildAskUserPrompt,
  classifyAskModelTier,
  formatVideoBlock,
  formatCreatorBlock,
  formatFormatBlock,
  retrieveAskContext,
  searchCreators,
  searchFormats,
  RETRIEVAL_K,
  ASK_NO_RESULTS_ANSWER,
  ASK_EMPTY_CORPUS_NOTE,
  type AskCreatorCitation,
  type AskFormatCitation,
} from "@/lib/inspiration/ask";

beforeEach(() => {
  vi.clearAllMocks();
  // All four retrieval paths default to empty so each test opts in to the
  // data shapes it cares about.
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
});

const sampleVideo = {
  id: "v1",
  nicheId: "n1",
  platform: "TIKTOK",
  creatorHandle: "alice",
  caption: "the best app i found",
  hook: "POV: you found the best app",
  format: "POV hook",
  thumbnailUrl: null,
  postUrl: "https://t/1",
  viewCount: 12_345,
  likeCount: 678,
  commentCount: 9,
  postedAt: new Date(),
  similarity: 0.9,
};

describe("formatVideoBlock", () => {
  it("renders a numbered block with hook, caption, format and stats", () => {
    const block = formatVideoBlock(sampleVideo, 1);
    expect(block).toContain("[1]");
    expect(block).toContain("@alice");
    expect(block).toContain("POV hook");
    expect(block).toContain("12,345 views");
  });

  it("falls back to placeholders for missing fields", () => {
    const block = formatVideoBlock(
      { ...sampleVideo, hook: null, caption: null, format: null },
      2,
    );
    expect(block).toContain("hook: (none)");
    expect(block).toContain("caption: (none)");
    expect(block).toContain("format: unknown");
  });
});

describe("formatCreatorBlock", () => {
  it("renders a numbered block with handle, platform, and stats", () => {
    const cite: AskCreatorCitation = {
      kind: "creator",
      index: 4,
      creatorId: "c1",
      platform: "TIKTOK",
      username: "studywithhannaah",
      displayName: "Hannah",
      profilePicUrl: null,
      followerCount: 1_200_000,
      videoCount: 142,
      nicheName: "Study",
    };
    const block = formatCreatorBlock(cite);
    expect(block).toContain("[4] Creator @studywithhannaah");
    expect(block).toContain("(TIKTOK)");
    expect(block).toContain("1,200,000 followers");
    expect(block).toContain("142 videos");
    expect(block).toContain("Study niche");
  });
});

describe("formatFormatBlock", () => {
  it("renders a numbered block with name, description, and niches", () => {
    const cite: AskFormatCitation = {
      kind: "format",
      index: 7,
      formatId: "f1",
      name: "Tier List",
      description: "You basically rank 5 things from worst to best.",
      nicheNames: ["Study", "Productivity"],
      exampleCount: 6,
      exampleVideos: [],
    };
    const block = formatFormatBlock(cite);
    expect(block).toContain('[7] Format "Tier List"');
    expect(block).toContain("rank 5 things");
    expect(block).toContain("Study, Productivity");
    expect(block).toContain("examples: 6");
  });
});

describe("buildAskSystemPrompt", () => {
  it("instructs the model to ground every claim and cite items", () => {
    const prompt = buildAskSystemPrompt();
    expect(prompt).toMatch(/cite/i);
    // The system prompt now covers Videos, Creators, and Formats — match on
    // the new umbrella wording.
    expect(prompt).toMatch(/retrieved items/i);
    expect(prompt).toMatch(/creator/i);
    expect(prompt).toMatch(/format/i);
  });

  describe("two-tier grounding (2026-07-23 — refusal-on-reasoning fix)", () => {
    it("names both tiers", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toMatch(/tier 1/i);
      expect(prompt).toMatch(/tier 2/i);
    });

    it("keeps Tier 1 strictly grounded — no invented facts", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toMatch(/never invent/i);
      expect(prompt).toMatch(/fabricate/i);
    });

    it("explicitly encourages Tier-2 reasoning/adaptation instead of refusing it", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toMatch(/encouraged/i);
      expect(prompt).toMatch(/adapt/i);
      // The owner's literal reproduction case: adapting a format to a
      // different tool must be framed as answerable, not a refusal.
      expect(prompt).toMatch(/not a refusal case/i);
    });

    it("reserves an actual clarifying question for genuine ambiguity, not a missing index entry", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toMatch(/clarifying question/i);
      expect(prompt).toMatch(/genuine ambiguity/i);
    });

    it("tells the model to cite user-provided videos by URL, not [n]", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toMatch(/user-provided video/i);
      expect(prompt).toMatch(/url/i);
    });
  });

  describe("world knowledge + no confinement (2026-07-24 — Higgsfield production fix)", () => {
    // Production bug: a user asked to adapt a source to "the higgsfield
    // campaign" and the agent refused, saying it had no information about
    // Higgsfield in the retrieved items and couldn't confirm anything
    // without that being stated in the retrieved data — a real, well-known
    // AI video tool, refused for the sole reason it wasn't in the index.
    // Owner verdict: it should KNOW what Higgsfield is, use trained
    // knowledge, search the web, and "act like an actual Claude Agent."
    it("does NOT confine the model to only the retrieved evidence", () => {
      for (const tier of ["lookup", "generative"] as const) {
        const prompt = buildAskSystemPrompt(tier);
        expect(prompt).not.toMatch(/must be grounded only/i);
        expect(prompt).not.toMatch(/grounded only in the evidence/i);
        expect(prompt).not.toMatch(
          /if the evidence doesn't cover a factual question, say so plainly instead of guessing/i,
        );
      }
    });

    it("instructs combining retrieved items with trained world knowledge, on both tiers", () => {
      for (const tier of ["lookup", "generative"] as const) {
        const prompt = buildAskSystemPrompt(tier);
        expect(prompt).toMatch(/trained world knowledge/i);
        expect(prompt).toMatch(/never the boundary/i);
      }
    });

    it("says a world-knowledge claim needs no citation (the [N]-only-for-retrieved convention)", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toMatch(/needs no citation/i);
      expect(prompt).toMatch(/cited inline like \[1\]/i);
    });

    it("never refuses, or asks the user to confirm, solely because an entity isn't in the retrieved items", () => {
      for (const tier of ["lookup", "generative"] as const) {
        const prompt = buildAskSystemPrompt(tier);
        expect(prompt).toMatch(/solely because/i);
        expect(prompt).toMatch(/not the same as it being unknown/i);
      }
    });

    it("generative tier uses web tools proactively — before concluding it lacks information, not as a last resort", () => {
      const prompt = buildAskSystemPrompt("generative");
      expect(prompt).toMatch(/proactively/i);
      expect(prompt).toMatch(/before concluding/i);
      expect(prompt).toMatch(/before asking the user to clarify/i);
    });

    it("keeps the web-tool names out of the lookup tier's prompt (it has no tool access)", () => {
      const prompt = buildAskSystemPrompt("lookup");
      expect(prompt).not.toMatch(/websearch/i);
      expect(prompt).not.toMatch(/webfetch/i);
    });
  });

  describe("per-tier prompts (2026-07-23 — web access + markdown for generative)", () => {
    it("defaults to the strictly-grounded lookup prompt (no web, no markdown)", () => {
      const prompt = buildAskSystemPrompt();
      expect(prompt).toBe(buildAskSystemPrompt("lookup"));
      expect(prompt).toMatch(/no markdown headings/i);
      expect(prompt).not.toMatch(/websearch/i);
      expect(prompt).not.toMatch(/webfetch/i);
    });

    it("generative prompt frames the corpus as one signal among several", () => {
      const prompt = buildAskSystemPrompt("generative");
      expect(prompt).toMatch(/one signal among several/i);
      expect(prompt).toMatch(/not the boundary of your knowledge/i);
    });

    it("generative prompt permits the web and requires URL citations for web facts", () => {
      const prompt = buildAskSystemPrompt("generative");
      expect(prompt).toMatch(/WebSearch/);
      expect(prompt).toMatch(/WebFetch/);
      expect(prompt).toMatch(/cited inline with the source URL/i);
      expect(prompt).toMatch(/never invent a URL/i);
      // Corpus [N] citations must survive alongside web URLs, un-renumbered.
      expect(prompt).toMatch(/never renumber/i);
    });

    it("generative prompt names the concrete deliverables (feedback, hooks, scripts)", () => {
      const prompt = buildAskSystemPrompt("generative");
      expect(prompt).toMatch(/feedback on each pasted video/i);
      expect(prompt).toMatch(/hook options/i);
      expect(prompt).toMatch(/script ideas/i);
      expect(prompt).toMatch(/always when video links were pasted/i);
    });

    describe("script ideas — one complete script per fenced code block (2026-07-24 — copy bubble)", () => {
      it("instructs putting each complete script in its own fenced code block", () => {
        const prompt = buildAskSystemPrompt("generative");
        expect(prompt).toMatch(/own fenced code block/i);
        expect(prompt).toMatch(/triple backticks/i);
      });

      it("instructs script-only content inside the fence, no meta-commentary or citations", () => {
        const prompt = buildAskSystemPrompt("generative");
        expect(prompt).toMatch(/only the script content itself/i);
        expect(prompt).toMatch(/no meta-commentary, beat labels, or citations/i);
        expect(prompt).toMatch(/outside the fence/i);
      });

      it("instructs a separate fence per script when multiple ideas are given", () => {
        const prompt = buildAskSystemPrompt("generative");
        expect(prompt).toMatch(/own separate fenced block/i);
        expect(prompt).toMatch(/never combine two scripts in one fence/i);
      });

      it("does not require fenced scripts on the lookup tier (no web/markdown deliverables there)", () => {
        const prompt = buildAskSystemPrompt("lookup");
        expect(prompt).not.toMatch(/own fenced code block/i);
      });
    });

    it("generative prompt allows markdown; the no-markdown rule is lookup-only", () => {
      const generative = buildAskSystemPrompt("generative");
      expect(generative).toMatch(/may use markdown/i);
      expect(generative).not.toMatch(/no markdown headings/i);
    });

    it("both tiers share the two-tier grounding core", () => {
      for (const tier of ["lookup", "generative"] as const) {
        const prompt = buildAskSystemPrompt(tier);
        expect(prompt).toMatch(/tier 1/i);
        expect(prompt).toMatch(/tier 2/i);
        expect(prompt).toMatch(/not a refusal case/i);
      }
    });
  });
});

describe("buildAskUserPrompt", () => {
  it("includes the retrieved blocks and the question", () => {
    const prompt = buildAskUserPrompt("What hooks work?", ["[1] foo", "[2] bar"]);
    expect(prompt).toContain("[1] foo");
    expect(prompt).toContain("[2] bar");
    expect(prompt).toContain("Question: What hooks work?");
  });

  it("handles an empty retrieval gracefully", () => {
    const prompt = buildAskUserPrompt("Anything?", []);
    expect(prompt).toContain("no items were retrieved");
    expect(prompt).toContain("Question: Anything?");
  });

  it("omits the user-provided-videos section when there are no links", () => {
    const prompt = buildAskUserPrompt("Anything?", ["[1] foo"]);
    expect(prompt).not.toMatch(/user-provided videos/i);
  });

  it("adds a user-provided-videos section alongside the corpus context (mixed corpus + links)", () => {
    const prompt = buildAskUserPrompt(
      "What do you think of this video?",
      ["[1] a corpus video"],
      ["[Provided video 1] a pasted link with a transcript"],
    );
    expect(prompt).toContain("[1] a corpus video");
    expect(prompt).toMatch(/user-provided videos/i);
    expect(prompt).toContain("[Provided video 1] a pasted link with a transcript");
    // Order: corpus, then user videos, then the question.
    const corpusIdx = prompt.indexOf("[1] a corpus video");
    const userIdx = prompt.indexOf("[Provided video 1]");
    const questionIdx = prompt.indexOf("Question:");
    expect(corpusIdx).toBeLessThan(userIdx);
    expect(userIdx).toBeLessThan(questionIdx);
  });

  it("still works with zero corpus hits but a real pasted link (not limited to the corpus)", () => {
    const prompt = buildAskUserPrompt(
      "What do you think of this video?",
      [],
      ["[Provided video 1] a pasted link with a transcript"],
    );
    expect(prompt).toContain("no items were retrieved");
    expect(prompt).toContain("[Provided video 1] a pasted link with a transcript");
  });

  describe("contextNote (2026-07-24 security-fix follow-up, verifier M1)", () => {
    it("omits the context note section when none is passed (existing 2-3 arg callers unaffected)", () => {
      const prompt = buildAskUserPrompt("Anything?", ["[1] foo"], []);
      expect(prompt).not.toContain(ASK_EMPTY_CORPUS_NOTE);
    });

    it("threads a 4th contextNote argument into the prompt, between the retrieved items and any user videos", () => {
      const prompt = buildAskUserPrompt(
        "What's trending?",
        [],
        [],
        ASK_EMPTY_CORPUS_NOTE,
      );
      expect(prompt).toContain(ASK_EMPTY_CORPUS_NOTE);
      expect(prompt).toContain("no items were retrieved");
      expect(prompt).toContain("Question: What's trending?");
      const retrievedIdx = prompt.indexOf("Retrieved items:");
      const noteIdx = prompt.indexOf(ASK_EMPTY_CORPUS_NOTE);
      const questionIdx = prompt.indexOf("Question:");
      expect(retrievedIdx).toBeLessThan(noteIdx);
      expect(noteIdx).toBeLessThan(questionIdx);
    });

    it("orders the context note before the user-provided-videos section when both are present", () => {
      const prompt = buildAskUserPrompt(
        "What do you think of this video?",
        [],
        ["[Provided video 1] a pasted link with a transcript"],
        ASK_EMPTY_CORPUS_NOTE,
      );
      const noteIdx = prompt.indexOf(ASK_EMPTY_CORPUS_NOTE);
      const userIdx = prompt.indexOf("[Provided video 1]");
      expect(noteIdx).toBeGreaterThan(-1);
      expect(noteIdx).toBeLessThan(userIdx);
    });
  });
});

describe("classifyAskModelTier (2026-07-23 — model routing)", () => {
  it.each([
    "How can I adapt this format for Higgsfield?",
    "Adapt this hook for my niche please",
    "Write me 5 hooks in this style",
    "Can you rewrite this script for a skincare niche?",
    "Help me write a script for my channel",
    "What hooks would work for a fitness creator?",
    "Give me some script ideas based on this format",
    "How can I turn this into a video for my niche?",
    "How do I adapt this trend for my brand?",
    "Rewrite this caption to fit my audience",
    "Write a hook that adapts this format for my niche",
    "How might I adapt the acceptance-rate format for a study niche?",
  ])("routes a generative ask to the generative tier: %s", (question) => {
    expect(classifyAskModelTier(question)).toBe("generative");
  });

  it.each([
    "Show me trending product unboxing videos",
    "What formats are trending this week?",
    "Find creators posting about skincare",
    "What's trending right now?",
    "What are the stats on this format?",
    "Show me the top creators in this niche",
    "List the trending formats this month",
    "What's the trending format for study accounts?",
    "Find the top videos from this week",
    "Show stats for this creator",
    "What formats are trending in fitness?",
    "List trending videos in skincare",
  ])("routes a plain lookup ask to the lookup tier: %s", (question) => {
    expect(classifyAskModelTier(question)).toBe("lookup");
  });

  it("routes a mixed lookup+generative phrasing to generative (generative wins)", () => {
    expect(classifyAskModelTier("Show me how to write a hook like this")).toBe(
      "generative",
    );
  });

  it("defaults an ambiguous question (no pattern matches either way) to generative", () => {
    expect(classifyAskModelTier("Interesting, tell me more")).toBe("generative");
  });

  it("always routes generative when a user-provided video link is present, even for lookup phrasing", () => {
    expect(
      classifyAskModelTier("What's trending here?", { hasVideoLinks: true }),
    ).toBe("generative");
  });

  it("always routes generative when emptyCorpus is set (2026-07-24 security-fix follow-up, verifier M1) — the lookup tier has no web tools to answer from otherwise", () => {
    expect(
      classifyAskModelTier("What's trending here?", { emptyCorpus: true }),
    ).toBe("generative");
    // Even a plain lookup-phrased question, with neither option set, still
    // routes lookup — proves emptyCorpus (not just the question text) is
    // what forces the override above.
    expect(classifyAskModelTier("What's trending here?")).toBe("lookup");
  });
});

describe("searchCreators", () => {
  it("returns empty when the question has no usable tokens", async () => {
    const out = await searchCreators("hi");
    expect(out).toEqual([]);
    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
  });

  it("queries popular creators with token ILIKE and scopes by niche", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      {
        id: "c1",
        platform: "TIKTOK",
        username: "studywithhannaah",
        displayName: "Hannah",
        profilePicUrl: null,
        followerCount: 1_200_000,
        popularRank: 1,
        popularNiche: { name: "Study" },
        _count: { videos: 42 },
      },
    ]);

    const out = await searchCreators("show me study creators", { nicheId: "n1" });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "creator",
      index: 1,
      creatorId: "c1",
      platform: "TIKTOK",
      username: "studywithhannaah",
      followerCount: 1_200_000,
      videoCount: 42,
      nicheName: "Study",
    });

    const args = prismaMock.publicCreator.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      isPopular: true,
      popularNicheId: "n1",
    });
    expect(Array.isArray(args.where.OR)).toBe(true);
  });
});

describe("searchFormats", () => {
  it("returns empty when the question has no usable tokens", async () => {
    const out = await searchFormats("hi");
    expect(out).toEqual([]);
    expect(prismaMock.trendingFormat.findMany).not.toHaveBeenCalled();
  });

  it("queries published formats with token ILIKE and scopes by niche", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      {
        id: "f1",
        name: "Tier List",
        description: "rank 5 things",
        sortOrder: 0,
        niches: [
          { niche: { name: "Study" } },
          { niche: { name: "Productivity" } },
        ],
        _count: { exampleVideos: 6 },
        exampleVideos: [],
      },
    ]);

    const out = await searchFormats("what tier list formats are working", {
      nicheId: "n1",
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "format",
      index: 1,
      formatId: "f1",
      name: "Tier List",
      exampleCount: 6,
      exampleVideos: [],
    });
    expect(out[0].nicheNames).toEqual(["Study", "Productivity"]);

    const args = prismaMock.trendingFormat.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      isPublished: true,
      niches: { some: { nicheId: "n1" } },
    });
    expect(Array.isArray(args.where.OR)).toBe(true);
    // Sources-carousel fix: example videos are now fetched (view-ranked,
    // OK-only) so the citation card can render real thumbnails instead of
    // leaving dead space.
    expect(args.include.exampleVideos).toMatchObject({
      where: { fetchStatus: "OK" },
      orderBy: { viewCount: "desc" },
      take: 3,
    });
  });

  it("maps example videos onto the citation for the Sources-carousel thumbnails", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      {
        id: "f1",
        name: "Tier List",
        description: "rank 5 things",
        sortOrder: 0,
        niches: [],
        _count: { exampleVideos: 2 },
        exampleVideos: [
          {
            id: "ex1",
            platform: "TIKTOK",
            postUrl: "https://t/ex1",
            thumbnailUrl: "https://cdn/ex1.jpg",
            viewCount: 5000,
          },
          {
            id: "ex2",
            platform: "INSTAGRAM",
            postUrl: "https://t/ex2",
            thumbnailUrl: null,
            viewCount: 1000,
          },
        ],
      },
    ]);

    const out = await searchFormats("tier list");
    expect(out[0].exampleVideos).toEqual([
      { id: "ex1", platform: "TIKTOK", postUrl: "https://t/ex1", thumbnailUrl: "https://cdn/ex1.jpg", viewCount: 5000 },
      { id: "ex2", platform: "INSTAGRAM", postUrl: "https://t/ex2", thumbnailUrl: null, viewCount: 1000 },
    ]);
  });
});

describe("retrieveAskContext", () => {
  it("builds numbered video citations from search results", async () => {
    searchTrendVideosMock.mockResolvedValue([
      sampleVideo,
      { ...sampleVideo, id: "v2", creatorHandle: "bob", postUrl: "https://t/2" },
    ]);

    const ctx = await retrieveAskContext("hooks", { nicheId: "n1" });
    expect(ctx.citations).toHaveLength(2);
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      index: 1,
      trendVideoId: "v1",
      source: "TREND_VIDEO",
    });
    expect(ctx.citations[1]).toMatchObject({
      kind: "video",
      index: 2,
      trendVideoId: "v2",
    });
    expect(ctx.videoBlocks).toHaveLength(2);
    expect(ctx.contextBlocks).toBe(ctx.videoBlocks);
    expect(ctx.videoBlocks[0]).toContain("[1]");

    // Retrieval is capped at the top-K constant.
    expect(searchTrendVideosMock).toHaveBeenCalledWith("hooks", {
      nicheId: "n1",
      limit: RETRIEVAL_K,
    });
  });

  it("returns empty context when all three retrieval paths find nothing", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    // All four prisma mocks default to [] in beforeEach.
    const ctx = await retrieveAskContext("nothing here");
    expect(ctx.citations).toEqual([]);
    expect(ctx.videoBlocks).toEqual([]);
    expect(ctx.contextBlocks).toEqual([]);
  });

  it("falls back to PublicCreatorVideo when TrendVideo retrieval is empty", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv1",
        caption: "POV: best app for X",
        postUrl: "https://t/pcv1",
        thumbnailUrl: null,
        viewCount: 100_000,
        likeCount: 200,
        commentCount: 8,
        postedAt: new Date(),
        creator: { platform: "TIKTOK", username: "alice" },
      },
    ]);

    const ctx = await retrieveAskContext("POV best app", { nicheId: "n1" });
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      index: 1,
      trendVideoId: "pcv1",
      source: "PUBLIC_CREATOR_VIDEO",
      creatorHandle: "alice",
    });
    expect(ctx.videoBlocks[0]).toContain("[1]");
    expect(ctx.videoBlocks[0]).toContain("@alice");

    // Niche filter is forwarded to the fallback query.
    const fbArgs = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(fbArgs.where.creator).toMatchObject({
      isPopular: true,
      popularNicheId: "n1",
    });
  });

  it("merges PublicCreatorVideo + TrendingFormatExampleVideo when both have hits", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv-lo",
        caption: "low",
        postUrl: "https://t/pcv-lo",
        thumbnailUrl: null,
        viewCount: 10_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
        creator: { platform: "TIKTOK", username: "alice" },
      },
    ]);
    prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([
      {
        id: "tfe-hi",
        platform: "INSTAGRAM",
        caption: "high",
        postUrl: "https://t/tfe-hi",
        thumbnailUrl: null,
        viewCount: 500_000,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
        format: { name: "POV hook" },
      },
    ]);

    const ctx = await retrieveAskContext("hooks");
    expect(ctx.citations).toHaveLength(2);
    // Ranked by viewCount desc — example video (500k) outranks public (10k).
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "tfe-hi",
      source: "TRENDING_FORMAT_EXAMPLE",
      format: "POV hook",
    });
    expect(ctx.citations[1]).toMatchObject({
      kind: "video",
      trendVideoId: "pcv-lo",
      source: "PUBLIC_CREATOR_VIDEO",
    });
  });

  it("does NOT invoke the video fallback when TrendVideo retrieval succeeds", async () => {
    searchTrendVideosMock.mockResolvedValue([sampleVideo]);
    const ctx = await retrieveAskContext("hooks");
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      trendVideoId: "v1",
      source: "TREND_VIDEO",
    });
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
    expect(prismaMock.trendingFormatExampleVideo.findMany).not.toHaveBeenCalled();
  });

  it("mixes video, creator, and format citations into one numbered list", async () => {
    searchTrendVideosMock.mockResolvedValue([sampleVideo]);
    prismaMock.publicCreator.findMany.mockResolvedValue([
      {
        id: "c1",
        platform: "TIKTOK",
        username: "alice",
        displayName: null,
        profilePicUrl: null,
        followerCount: 100_000,
        popularRank: 1,
        popularNiche: null,
        _count: { videos: 12 },
      },
    ]);
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      {
        id: "f1",
        name: "Tier List",
        description: "rank 5 things",
        sortOrder: 0,
        niches: [{ niche: { name: "Study" } }],
        _count: { exampleVideos: 6 },
        exampleVideos: [],
      },
    ]);

    const ctx = await retrieveAskContext("show me alice's tier list videos");
    expect(ctx.citations).toHaveLength(3);
    // Default bias is video-first.
    expect(ctx.citations.map((c) => c.kind)).toEqual([
      "video",
      "creator",
      "format",
    ]);
    expect(ctx.citations.map((c) => c.index)).toEqual([1, 2, 3]);
    expect(ctx.videoBlocks).toHaveLength(3);
    expect(ctx.videoBlocks[0]).toContain("[1]");
    expect(ctx.videoBlocks[1]).toContain("[2] Creator @alice");
    expect(ctx.videoBlocks[2]).toContain('[3] Format "Tier List"');
  });

  it("pushes formats first when the question mentions 'formats'", async () => {
    searchTrendVideosMock.mockResolvedValue([sampleVideo]);
    prismaMock.publicCreator.findMany.mockResolvedValue([
      {
        id: "c1",
        platform: "TIKTOK",
        username: "alice",
        displayName: null,
        profilePicUrl: null,
        followerCount: 1,
        popularRank: 1,
        popularNiche: null,
        _count: { videos: 1 },
      },
    ]);
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      {
        id: "f1",
        name: "Tier List",
        description: "rank",
        sortOrder: 0,
        niches: [],
        _count: { exampleVideos: 1 },
        exampleVideos: [],
      },
    ]);

    const ctx = await retrieveAskContext("what formats are trending?");
    expect(ctx.citations.map((c) => c.kind)).toEqual([
      "format",
      "creator",
      "video",
    ]);
  });

  it("pushes creators first when the question mentions 'creators'", async () => {
    searchTrendVideosMock.mockResolvedValue([sampleVideo]);
    prismaMock.publicCreator.findMany.mockResolvedValue([
      {
        id: "c1",
        platform: "TIKTOK",
        username: "alice",
        displayName: null,
        profilePicUrl: null,
        followerCount: 1,
        popularRank: 1,
        popularNiche: null,
        _count: { videos: 1 },
      },
    ]);
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      {
        id: "f1",
        name: "Tier List",
        description: "rank",
        sortOrder: 0,
        niches: [],
        _count: { exampleVideos: 1 },
        exampleVideos: [],
      },
    ]);

    const ctx = await retrieveAskContext("which creators are blowing up?");
    expect(ctx.citations.map((c) => c.kind)).toEqual([
      "creator",
      "format",
      "video",
    ]);
  });

  it("propagates errors from the search layer", async () => {
    searchTrendVideosMock.mockRejectedValue(new Error("no openai key"));
    await expect(retrieveAskContext("q")).rejects.toThrow(/openai/i);
  });
});

describe("ASK_NO_RESULTS_ANSWER (2026-07-24: kept exported, no longer wired into the live route)", () => {
  it("is a non-empty grounded fallback string, mentioning the missing corpus", () => {
    expect(ASK_NO_RESULTS_ANSWER.length).toBeGreaterThan(20);
    expect(ASK_NO_RESULTS_ANSWER).toMatch(/couldn't find/i);
  });
});

describe("ASK_EMPTY_CORPUS_NOTE (2026-07-24 security-fix follow-up, verifier M1)", () => {
  it("tells the agent to answer from trained knowledge + web research and not cite corpus items", () => {
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/trained knowledge/i);
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/web research/i);
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/do not cite corpus items/i);
  });
});
