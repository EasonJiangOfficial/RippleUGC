/**
 * The four Ask-agent scope invariants (owner report 2026-07-29).
 *
 * Reproduced failure, verbatim from the report — question:
 *   "What are the most popular vids for Phrasly right now?"
 * and the Sources row came back with FOUR heterogeneous cards: two videos from
 * creators unrelated to Phrasly, a CREATOR card for @steveknowsfr with a
 * "Gambling" niche chip, and the Phrasly creator. The prose answer recommended
 * viewlify.app and totalviews.co for view counts that were already on screen.
 *
 * Every test below asserts on the ACTUAL `where` object / call arguments the
 * production code builds, not on a mock's return value — a test that still
 * passes with the guard deleted proves nothing. Each was confirmed RED against
 * the pre-fix code (see the PR body for the guard removed per test).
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
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  retrieveAskContext,
  searchCreators,
  classifyAskModelTier,
  buildAskSystemPrompt,
  formatCreatorBlock,
} from "@/lib/inspiration/ask";
import {
  classifyAskEntityIntent,
  tokenizeAskQuestionForNames,
  tokenizeAskQuestion,
  matchAskCampaign,
  matchAskNiche,
  isCorpusAnswerableAsk,
  ASK_STOP_WORDS,
} from "@/lib/inspiration/ask-intent";

/** The exact question from the owner's report. */
const REPORTED_QUESTION = "What are the most popular vids for Phrasly right now?";

const videoRow = {
  id: "v1",
  nicheId: "n1",
  platform: "TIKTOK",
  creatorHandle: "phrasly_yaz",
  caption: "study hack",
  hook: "POV",
  format: "POV hook",
  thumbnailUrl: null,
  postUrl: "https://t/1",
  viewCount: 594_800,
  likeCount: 10,
  commentCount: 1,
  postedAt: new Date("2026-07-20"),
  similarity: 0.9,
};

const creatorRow = {
  id: "c1",
  platform: "TIKTOK",
  username: "phrasly_yaz",
  displayName: "Phrasly_yaz",
  profilePicUrl: null,
  followerCount: 1589,
  popularRank: 1,
  popularNiche: { name: "Study" },
  popularCampaign: { name: "Phrasly" },
  _count: { videos: 148 },
};

const formatRow = {
  id: "f1",
  name: "Talking head explainer",
  description: "a face-to-camera explainer",
  sortOrder: 0,
  niches: [{ niche: { name: "Study" } }],
  _count: { exampleVideos: 3 },
  exampleVideos: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
});

// ─── Defect 1 — intent routing ──────────────────────────────────────────────
describe("defect 1: intent routing returns ONLY the requested entity type", () => {
  it("the reported question is classified as a VIDEO ask", () => {
    const intent = classifyAskEntityIntent(REPORTED_QUESTION);
    expect(intent.entity).toBe("video");
    expect(intent.ambiguous).toBe(false);
    expect(intent.popularityRanked).toBe(true);
  });

  it("a video ask never QUERIES creators or formats, even when rows exist", async () => {
    searchTrendVideosMock.mockResolvedValue([videoRow]);
    // Both would happily return rows if asked — the point is they are not asked.
    prismaMock.publicCreator.findMany.mockResolvedValue([creatorRow]);
    prismaMock.trendingFormat.findMany.mockResolvedValue([formatRow]);

    const ctx = await retrieveAskContext(REPORTED_QUESTION);

    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
    expect(prismaMock.trendingFormat.findMany).not.toHaveBeenCalled();
    expect(ctx.citations.map((c) => c.kind)).toEqual(["video"]);
    // The prompt blocks the model sees carry no creator/format either.
    expect(ctx.contextBlocks.join("\n")).not.toContain("Creator");
    expect(ctx.contextBlocks.join("\n")).not.toContain("Format");
  });

  it("a creator ask never queries videos or formats", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([creatorRow]);
    const ctx = await retrieveAskContext("Who are the top creators for Phrasly?");
    expect(searchTrendVideosMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
    expect(prismaMock.trendingFormat.findMany).not.toHaveBeenCalled();
    expect(ctx.citations.map((c) => c.kind)).toEqual(["creator"]);
  });

  it("a format ask never queries videos or creators", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([formatRow]);
    const ctx = await retrieveAskContext("What formats are popular right now?");
    expect(searchTrendVideosMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
    expect(ctx.citations.map((c) => c.kind)).toEqual(["format"]);
  });

  it("a genuinely MIXED ask retrieves all three types", async () => {
    searchTrendVideosMock.mockResolvedValue([videoRow]);
    prismaMock.publicCreator.findMany.mockResolvedValue([creatorRow]);
    prismaMock.trendingFormat.findMany.mockResolvedValue([formatRow]);
    const ctx = await retrieveAskContext(
      "Show me the top creators, their videos, and the formats they use",
    );
    expect(ctx.citations.map((c) => c.kind)).toEqual([
      "video",
      "creator",
      "format",
    ]);
  });

  it("an AMBIGUOUS ask picks ONE type and says which in the scope note", async () => {
    searchTrendVideosMock.mockResolvedValue([videoRow]);
    prismaMock.publicCreator.findMany.mockResolvedValue([creatorRow]);
    const ctx = await retrieveAskContext("What is doing well for Phrasly?");
    expect(ctx.intent?.ambiguous).toBe(true);
    expect(ctx.citations.map((c) => c.kind)).toEqual(["video"]);
    expect(ctx.scopeNote).toMatch(/did not say which kind/i);
    expect(ctx.scopeNote).toMatch(/interpreted as a question about VIDEOS/);
  });
});

// ─── Defect 2 — popular-creator-only corpus, enforced in the query ──────────
describe("defect 2: the popular-creator gate lives in the retrieval query", () => {
  it("the pgvector video path is asked for popular creators ONLY", async () => {
    await retrieveAskContext(REPORTED_QUESTION);
    expect(searchTrendVideosMock).toHaveBeenCalledWith(
      REPORTED_QUESTION,
      expect.objectContaining({ popularCreatorsOnly: true }),
    );
  });

  it("the PublicCreatorVideo path filters creator.isPopular in the WHERE clause", async () => {
    await retrieveAskContext(REPORTED_QUESTION);
    const where = prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0].where;
    expect(where.creator.isPopular).toBe(true);
  });

  it("the creator path filters isPopular in the WHERE clause", async () => {
    await retrieveAskContext("Who are the top creators?");
    const where = prismaMock.publicCreator.findMany.mock.calls[0]![0].where;
    expect(where.isPopular).toBe(true);
  });

  it("TrendingFormatExampleVideo is NOT a standalone video source (it has no creator to trace)", async () => {
    await retrieveAskContext(REPORTED_QUESTION);
    expect(prismaMock.trendingFormatExampleVideo.findMany).not.toHaveBeenCalled();
  });

  it("a popularity-ranked ask orders videos by our own viewCount, not cosine distance", async () => {
    await retrieveAskContext(REPORTED_QUESTION);
    expect(searchTrendVideosMock).toHaveBeenCalledWith(
      REPORTED_QUESTION,
      expect.objectContaining({ orderBy: "viewCount" }),
    );
  });

  it("a non-ranking ask keeps semantic ordering", async () => {
    await retrieveAskContext("videos about note taking");
    expect(searchTrendVideosMock).toHaveBeenCalledWith(
      "videos about note taking",
      expect.objectContaining({ orderBy: "similarity" }),
    );
  });
});

// ─── Defect 2b — the @steveknowsfr substring leak ───────────────────────────
describe("defect 2b: the @steveknowsfr leak ('now' is a substring of 'knows')", () => {
  it("drops the popularity/freshness vocabulary from name tokens", () => {
    expect(tokenizeAskQuestionForNames(REPORTED_QUESTION)).toEqual(["phrasly"]);
  });

  it("keeps 'now', 'popular', 'most' and 'right' out of ANY token stream", () => {
    for (const junk of ["now", "popular", "most", "right", "vids", "top", "best"]) {
      expect(ASK_STOP_WORDS.has(junk)).toBe(true);
      expect(tokenizeAskQuestion(REPORTED_QUESTION)).not.toContain(junk);
    }
  });

  it("holds the 4-character floor for NAME columns independently of the stop list", () => {
    // "pen" and "cat" are NOT stop words — the only thing keeping a 3-letter
    // token out of a substring match against a handle is
    // ASK_NAME_TOKEN_MIN_LENGTH. This is the defence-in-depth guard: the stop
    // list is a blocklist and blocklists leak, so a short token must be
    // rejected on length alone. Captions keep the looser floor.
    const q = "top vids from pen and cat studios";
    expect(tokenizeAskQuestion(q)).toContain("pen");
    expect(tokenizeAskQuestion(q)).toContain("cat");
    expect(tokenizeAskQuestionForNames(q)).not.toContain("pen");
    expect(tokenizeAskQuestionForNames(q)).not.toContain("cat");
    expect(tokenizeAskQuestionForNames(q)).toContain("studios");
  });

  it("never builds a username predicate that could match steveknowsfr", async () => {
    await searchCreators(REPORTED_QUESTION);
    const where = prismaMock.publicCreator.findMany.mock.calls[0]![0].where;
    const predicates = JSON.stringify(where.OR ?? []);
    expect(predicates).toContain("phrasly");
    // The literal token that produced the Gambling creator.
    expect(predicates).not.toContain('"now"');
    // And no predicate short enough to substring-match inside a handle.
    for (const p of (where.OR ?? []) as Array<Record<string, { contains: string }>>) {
      const value = Object.values(p)[0]!.contains;
      expect(value.length).toBeGreaterThanOrEqual(4);
    }
  });

  it("a name-less creator ask still returns the TOP popular creators (not empty)", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([creatorRow]);
    const out = await searchCreators("Who are the most popular creators?");
    const where = prismaMock.publicCreator.findMany.mock.calls[0]![0].where;
    // No name predicate at all — but the popular gate is still there, and the
    // ranked list comes back rather than an empty result.
    expect(where.OR).toBeUndefined();
    expect(where.isPopular).toBe(true);
    expect(out.items).toHaveLength(1);
  });
});

// ─── Defect 4 — campaign + niche grounding ──────────────────────────────────
describe("defect 4: campaign + niche grounding", () => {
  it("restricts creators to the campaign they are ATTACHED to", async () => {
    await retrieveAskContext("Who are the top creators?", {
      campaignIds: ["camp_phrasly_master", "camp_phrasly_replica"],
    });
    const where = prismaMock.publicCreator.findMany.mock.calls[0]![0].where;
    // A SET, because the attachment is recorded on the MASTER campaign while
    // the asking creator owns a same-named replica (production-verified).
    expect(where.popularCampaignId).toEqual({
      in: ["camp_phrasly_master", "camp_phrasly_replica"],
    });
  });

  it("restricts the video corpus to the campaign's attached creators", async () => {
    await retrieveAskContext(REPORTED_QUESTION, {
      campaignIds: ["camp_phrasly_master"],
    });
    expect(searchTrendVideosMock).toHaveBeenCalledWith(
      REPORTED_QUESTION,
      expect.objectContaining({ popularCampaignIds: ["camp_phrasly_master"] }),
    );
    const where = prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0].where;
    expect(where.creator.popularCampaignId).toEqual({
      in: ["camp_phrasly_master"],
    });
  });

  it("puts the campaign name on the creator citation and in the prompt block", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([creatorRow]);
    const out = await searchCreators("Who are the top creators for Phrasly?");
    expect(out.items[0]!.campaignName).toBe("Phrasly");
    expect(out.items[0]!.nicheName).toBe("Study");
    const block = formatCreatorBlock({ ...out.items[0]!, index: 1 });
    expect(block).toContain("campaign: Phrasly");
    expect(block).toContain("niche: Study");
  });

  it("states the campaign scope in the note the model reads", async () => {
    searchTrendVideosMock.mockResolvedValue([videoRow]);
    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      campaignIds: ["camp_phrasly_master"],
      campaignName: "Phrasly",
    });
    expect(ctx.scopeNote).toContain('"Phrasly" campaign');
    expect(ctx.scopeNote).toMatch(/POPULAR \(trending\) creator/);
  });

  describe("matchAskCampaign — recovering the campaign from free text", () => {
    const campaigns = [
      { id: "a", name: "Phrasly", masterCampaignId: null },
      { id: "b", name: "Phrasly Q3 Push", masterCampaignId: null },
      { id: "c", name: "AI", masterCampaignId: null },
    ];

    it("resolves a campaign named in the question", () => {
      const scope = matchAskCampaign(REPORTED_QUESTION, campaigns);
      expect(scope?.name).toBe("Phrasly");
      expect(scope?.ids).toEqual(["a"]);
    });

    it("prefers the LONGEST (most specific) matching name", () => {
      const scope = matchAskCampaign("top vids for Phrasly Q3 Push", campaigns);
      expect(scope?.name).toBe("Phrasly Q3 Push");
      expect(scope?.ids).toEqual(["b"]);
    });

    // The production shape: the owner has BOTH a master "Phrasly" (which the
    // 15 creators are attached to) and a separate non-master "Phrasly" with no
    // attachments. Resolving to only one of them scoped retrieval to nothing.
    it("returns EVERY same-named campaign id, plus each row's master", () => {
      const scope = matchAskCampaign("top vids for Phrasly", [
        { id: "replica", name: "Phrasly", masterCampaignId: "master" },
        { id: "orphan", name: "Phrasly", masterCampaignId: null },
        { id: "other", name: "Gamble Guru", masterCampaignId: null },
      ]);
      expect(scope?.ids.slice().sort()).toEqual(["master", "orphan", "replica"]);
      expect(scope?.ids).not.toContain("other");
    });

    it("matches whole tokens only — never a substring of another word", () => {
      // "Phrasly" must not be found inside "phraslyisms".
      expect(matchAskCampaign("what about phraslyisms", campaigns)).toBeNull();
    });

    it("ignores a campaign name too short to disambiguate", () => {
      // A campaign literally named "AI" must not match the word "ai" in prose.
      expect(matchAskCampaign("what ai tools are trending", campaigns)).toBeNull();
    });

    it("returns null when no campaign is named", () => {
      expect(matchAskCampaign("what videos are doing well", campaigns)).toBeNull();
    });
  });
});

// ─── Defect 3 — answer from our data, not the open web ──────────────────────
describe("defect 3: a corpus-answerable question must not get the web grant", () => {
  it("the reported question is corpus-answerable", () => {
    expect(isCorpusAnswerableAsk(REPORTED_QUESTION)).toBe(true);
  });

  it("routes the reported question AWAY from the web-enabled tier", () => {
    // Pre-fix this returned "generative" because of /\bright now\b/, which is
    // what granted OpenAI web_search and produced the viewlify.app answer.
    expect(classifyAskModelTier(REPORTED_QUESTION)).not.toBe("generative");
  });

  it.each([
    "What are the most popular videos right now?",
    "Who are the top creators currently?",
    "What are the best formats today?",
    "Which videos have the most views this week?",
  ])("keeps the web grant off for the corpus lookup %j", (q) => {
    expect(classifyAskModelTier(q)).not.toBe("generative");
  });

  it.each([
    "search the web for the newest TikTok trends",
    "google it and tell me what changed",
    "TikTok just announced a new feature — what does it mean for us",
    "research this for me",
  ])("still grants the web for the EXPLICIT research request %j", (q) => {
    expect(classifyAskModelTier(q)).toBe("generative");
  });

  it("still grants the web for a soft-freshness question our tables cannot answer", () => {
    expect(
      classifyAskModelTier("what changed in the TikTok algorithm recently"),
    ).toBe("generative");
  });

  it("an empty corpus still routes generative (unchanged)", () => {
    expect(
      classifyAskModelTier(REPORTED_QUESTION, { emptyCorpus: true }),
    ).toBe("generative");
  });

  describe("every tier's prompt forbids the third-party-analytics answer", () => {
    it.each(["lookup", "creative", "generative"] as const)(
      "%s tier",
      (tier) => {
        const prompt = buildAskSystemPrompt(tier);
        expect(prompt).toMatch(/OUR STATS ARE AUTHORITATIVE/);
        // The two products the agent actually recommended, named so the rule
        // cannot be softened into vagueness without this failing.
        expect(prompt).toContain("Viewlify");
        expect(prompt).toContain("TotalViews");
        expect(prompt).toMatch(/never recommend a third-party analytics/i);
        expect(prompt).toMatch(/isn't readily accessible/);
      },
    );

    it.each(["lookup", "creative", "generative"] as const)(
      "%s tier carries the entity-scope discipline",
      (tier) => {
        expect(buildAskSystemPrompt(tier)).toMatch(/SCOPE DISCIPLINE/);
      },
    );
  });
});

/**
 * NICHE SCOPE FROM PROSE — the gap campaigns did not have.
 *
 * Niche scope reached retrieval ONLY as an explicit `nicheId` posted by the
 * inspiration page's filter UI. The agent panel posts free text with no ids,
 * so *"pull 5 trending hooks from my finance niche"* was retrieved with NO
 * niche filter — silently, because nothing in the answer states which scope
 * was applied. Campaigns have been recovered from prose since 2026-07-29.
 */
describe("matchAskNiche", () => {
  const NICHES = [
    { id: "n1", name: "Finance" },
    { id: "n2", name: "Personal Finance" },
    { id: "n3", name: "Skincare" },
    { id: "n4", name: "AI" },
  ];

  it("recovers a niche the creator named in prose", () => {
    expect(matchAskNiche("pull 5 trending hooks from my finance niche", NICHES))
      .toMatchObject({ id: "n1", name: "Finance" });
  });

  it("prefers the MORE SPECIFIC name when both appear", () => {
    // Same longest-first rule as campaigns: "Personal Finance" is what the
    // creator meant, and "Finance" is a substring of it.
    expect(
      matchAskNiche("whats working in personal finance", NICHES),
    ).toMatchObject({ id: "n2" });
  });

  it("matches whole tokens only", () => {
    // "financed" is not "Finance", and a substring match would scope the whole
    // retrieval to the wrong niche while looking perfectly plausible.
    expect(matchAskNiche("how do i get this financed", NICHES)).toBeNull();
  });

  it("skips names too short to be safe", () => {
    // "AI" is 2 characters. A wrong scope is worse than none — none still
    // leaves the popular-creator gate intact.
    expect(matchAskNiche("what did ai say about this", NICHES)).toBeNull();
  });

  it("returns the matched name's tokens so they never re-enter keyword search", () => {
    // A token that resolved to a platform entity is a SCOPE, not a keyword.
    // Leaving it in is what zeroed format retrieval on 2026-07-31.
    expect(matchAskNiche("best skincare hooks", NICHES)?.nameTokens).toEqual([
      "skincare",
    ]);
  });

  it("is null when no niche is named", () => {
    expect(matchAskNiche("what should i post tomorrow", NICHES)).toBeNull();
  });
});
