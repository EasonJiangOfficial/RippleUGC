/**
 * Corpus-first grounding for the Ask agent (owner report 2026-07-31).
 *
 * Reproduced failure, verbatim — question:
 *   "what are the most pouplar phrasly formats"
 * (note the typo) came back as an essay about Phrasly.AI — an unrelated
 * third-party "AI humanizer" SaaS — with five generic UGC format ideas cited
 * to opus.pro and aitoolnet.com. ZERO of the platform's own 41 published
 * TrendingFormat rows appeared.
 *
 * Verified mechanism:
 *  1. "Phrasly" resolved to a campaign (matchAskCampaign) — fine so far.
 *  2. But the SAME token flowed on into `searchFormats` as a mandatory
 *     `name/description ILIKE '%phrasly%'` predicate (as did the typo
 *     "pouplar"), and no format text contains either string.
 *  3. Retrieval over a fully-populated catalogue returned ZERO rows.
 *  4. Zero citations → `corpusEmpty` → the web-enabled generative tier with
 *     ASK_EMPTY_CORPUS_NOTE.
 *  5. The web read "Phrasly" as the SaaS and answered about it.
 *
 * Guards below (each was confirmed RED with the guard inverted — see the PR
 * body for the per-test mutation):
 *  - scope-consumed tokens never become keyword predicates;
 *  - a keyword miss over a populated corpus WIDENS to the top of the scoped
 *    corpus instead of returning empty (and the scope note says so);
 *  - campaign-scoped FORMAT retrieval derives its niche scope from the
 *    campaign's attached creators (formats have no campaign link);
 *  - a retrieval that produced citations can never be soft-freshness-routed
 *    to the web tier;
 *  - the semantic (descriptionEmbedding) layer merges above a similarity
 *    floor and degrades to nothing on any failure.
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
    trendingFormat: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const { hasOpenAIKeyMock, embedTextMock } = vi.hoisted(() => ({
  hasOpenAIKeyMock: vi.fn(),
  embedTextMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/openai", () => ({
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
  hasOpenAIKey: hasOpenAIKeyMock,
  embedText: embedTextMock,
}));

import {
  retrieveAskContext,
  searchCreators,
  searchFormats,
  deriveCampaignNicheScope,
  classifyAskModelTier,
  formatFormatBlock,
  ASK_EMPTY_CORPUS_NOTE,
  FORMAT_SEMANTIC_SIMILARITY_FLOOR,
  type AskFormatCitation,
} from "@/lib/inspiration/ask";
import { askRungLabel } from "@/lib/inspiration/ask-fallback";
import {
  campaignNameTokens,
  describeAskScope,
  classifyAskEntityIntent,
  matchAskCampaign,
} from "@/lib/inspiration/ask-intent";

/** The exact question from the owner's 2026-07-31 report, typo included. */
const REPORTED_QUESTION = "what are the most pouplar phrasly formats";

/** Real published-format names from the production catalogue. */
const catalogue = [
  fmt("f1", "30 Day Challenge", "Document a 30-day transformation", 2_400_000),
  fmt("f2", "Just Eat Bro", "Deadpan food-reaction bit", 1_100_000),
  fmt("f3", "DM Challenge", "Challenge issued over DMs on screen", 3_800_000),
  fmt("f4", "Exposed Secrets", "Confession-style secret reveal", 900_000),
  fmt("f5", "Watch This Now", "Urgency hook demanding immediate attention", 500_000),
];

function fmt(
  id: string,
  name: string,
  description: string,
  peakViews: number,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    name,
    description,
    sortOrder: 0,
    lastTrendingAt: new Date("2026-07-30T12:00:00Z"),
    discoveredAt: new Date("2026-06-01T00:00:00Z"),
    createdAt: new Date("2026-05-01T00:00:00Z"),
    niches: [{ niche: { name: "Study" } }],
    _count: { exampleVideos: 4 },
    exampleVideos: [
      {
        id: `${id}-ex1`,
        platform: "TIKTOK",
        postUrl: `https://t/${id}`,
        thumbnailUrl: null,
        viewCount: peakViews,
      },
    ],
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  // Default: no campaign carries its own niche, so the creator-union fallback
  // is what runs — the pre-existing behaviour every other test here assumes.
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  // Semantic layer off by default — individual tests opt in.
  hasOpenAIKeyMock.mockReturnValue(false);
  embedTextMock.mockResolvedValue(null);
});

/** trendingFormat.findMany that answers the widened (no-OR) query only —
 *  the shape of production for the reported question: token predicates match
 *  nothing, the catalogue itself is populated. */
function catalogueAnswersWidenedQueryOnly() {
  prismaMock.trendingFormat.findMany.mockImplementation(
    ({ where }: { where: { OR?: unknown[] } }) =>
      Promise.resolve(where.OR ? [] : catalogue),
  );
}

// ─── The reported failure, end to end through retrieval ─────────────────────
describe("the reported question retrieves OUR formats, never an empty set", () => {
  it("is classified as a FORMAT ask", () => {
    const intent = classifyAskEntityIntent(REPORTED_QUESTION);
    expect(intent.entity).toBe("format");
    expect(intent.ambiguous).toBe(false);
  });

  it("returns real catalogue formats despite 'phrasly' and the 'pouplar' typo matching no row text", async () => {
    catalogueAnswersWidenedQueryOnly();
    // The campaign's attached creators sit in the Study niche.
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { popularNicheId: "niche_study", popularNiche: { name: "Study" } },
    ]);

    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      campaignIds: ["camp_phrasly_master"],
      campaignName: "Phrasly",
      consumedTokens: ["phrasly"],
    });

    // The exact production failure was citations: [] → corpusEmpty → web.
    expect(ctx.citations.length).toBeGreaterThan(0);
    expect(ctx.citations.every((c) => c.kind === "format")).toBe(true);
    const names = ctx.citations.map((c) =>
      c.kind === "format" ? c.name : "",
    );
    expect(names).toContain("30 Day Challenge");
    expect(names).toContain("DM Challenge");
  });

  it("never builds a format predicate containing the consumed campaign token", async () => {
    catalogueAnswersWidenedQueryOnly();
    await searchFormats(REPORTED_QUESTION, {
      consumedTokens: ["phrasly"],
    });
    for (const call of prismaMock.trendingFormat.findMany.mock.calls) {
      expect(JSON.stringify(call[0].where.OR ?? [])).not.toContain("phrasly");
    }
  });

  it("states the widening honestly in the scope note (typo token, not silence)", async () => {
    catalogueAnswersWidenedQueryOnly();
    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      campaignIds: ["camp_phrasly_master"],
      campaignName: "Phrasly",
      consumedTokens: ["phrasly"],
    });
    expect(ctx.scopeNote).toMatch(/No corpus items matched/i);
    expect(ctx.scopeNote).toContain('"pouplar"');
    expect(ctx.scopeNote).toMatch(/unrelated web product/i);
  });

  it("with the campaign token consumed and correct spelling, no token predicate is built at all", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue(catalogue);
    const out = await searchFormats("what are the most popular phrasly formats", {
      consumedTokens: ["phrasly"],
    });
    // "most", "popular", "formats" are stop words; "phrasly" is consumed —
    // this is a plain top-of-catalogue request, one query, no OR.
    expect(prismaMock.trendingFormat.findMany).toHaveBeenCalledTimes(1);
    expect(
      prismaMock.trendingFormat.findMany.mock.calls[0]![0].where.OR,
    ).toBeUndefined();
    expect(out.items.length).toBeGreaterThan(0);
    expect(out.widenedTokens).toBeNull();
  });
});

// ─── Scope-token consumption ────────────────────────────────────────────────
describe("scope-consumed tokens never become keyword predicates", () => {
  it("matchAskCampaign reports the tokens it consumed", () => {
    const scope = matchAskCampaign(REPORTED_QUESTION, [
      { id: "a", name: "Phrasly", masterCampaignId: null },
    ]);
    expect(scope?.nameTokens).toEqual(["phrasly"]);
  });

  it("campaignNameTokens splits a multi-word name the same way matching does", () => {
    expect(campaignNameTokens("Phrasly Q3 Push")).toEqual([
      "phrasly",
      "q3",
      "push",
    ]);
  });

  it("searchCreators drops consumed tokens from name predicates", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);
    await searchCreators("best phrasly gaming creators", {
      consumedTokens: ["phrasly"],
    });
    const predicates = JSON.stringify(
      prismaMock.publicCreator.findMany.mock.calls[0]![0].where.OR ?? [],
    );
    expect(predicates).toContain("gaming");
    expect(predicates).not.toContain("phrasly");
  });

  it("the PublicCreatorVideo fallback drops consumed tokens too", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    await retrieveAskContext("phrasly study videos", {
      consumedTokens: ["phrasly"],
    });
    const predicates = JSON.stringify(
      prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0].where.OR ?? [],
    );
    expect(predicates).toContain("study");
    expect(predicates).not.toContain("phrasly");
  });
});

// ─── Widen-on-miss (the corpus-first guarantee) ─────────────────────────────
describe("a keyword miss over a populated corpus widens instead of emptying", () => {
  it("searchFormats re-queries without token predicates and reports the tokens", async () => {
    catalogueAnswersWidenedQueryOnly();
    const out = await searchFormats("zzzunmatchable formats");
    expect(prismaMock.trendingFormat.findMany).toHaveBeenCalledTimes(2);
    const first = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    const second = prismaMock.trendingFormat.findMany.mock.calls[1]![0].where;
    expect(Array.isArray(first.OR)).toBe(true);
    expect(second.OR).toBeUndefined();
    // Scope filters survive the widening — only the token predicates go.
    expect(second.isPublished).toBe(true);
    expect(second.exampleVideos).toEqual({ some: { fetchStatus: "OK" } });
    expect(out.items.length).toBeGreaterThan(0);
    expect(out.widenedTokens).toContain("zzzunmatchable");
  });

  it("searchCreators widens the same way, keeping the popular gate", async () => {
    prismaMock.publicCreator.findMany.mockImplementation(
      ({ where }: { where: { OR?: unknown[] } }) =>
        Promise.resolve(
          where.OR
            ? []
            : [
                {
                  id: "c1",
                  platform: "TIKTOK",
                  username: "phrasly_yaz",
                  displayName: null,
                  profilePicUrl: null,
                  followerCount: 1589,
                  popularNiche: { name: "Study" },
                  popularCampaign: { name: "Phrasly" },
                  _count: { videos: 148 },
                },
              ],
        ),
    );
    const out = await searchCreators("who is creatorthatdoesnotexist");
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledTimes(2);
    expect(
      prismaMock.publicCreator.findMany.mock.calls[1]![0].where.isPopular,
    ).toBe(true);
    expect(out.items).toHaveLength(1);
    expect(out.widenedTokens).toContain("creatorthatdoesnotexist");
  });

  it("does NOT widen when there were no tokens to miss on", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([]);
    const out = await searchFormats("hi");
    expect(prismaMock.trendingFormat.findMany).toHaveBeenCalledTimes(1);
    expect(out.widenedTokens).toBeNull();
  });

  it("reports no widening when the widened query is also empty (genuinely empty corpus)", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([]);
    const out = await searchFormats("zzzunmatchable formats");
    expect(out.items).toEqual([]);
    expect(out.widenedTokens).toBeNull();
  });
});

// ─── Campaign → attached creators → niches (the null-niche fallback chain) ──
describe("campaign-scoped format retrieval derives niches from attached creators", () => {
  it("deriveCampaignNicheScope reads distinct niches of ATTACHED popular creators", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { popularNicheId: "niche_study", popularNiche: { name: "Study" } },
      { popularNicheId: "niche_fitness", popularNiche: { name: "Fitness" } },
    ]);
    const scope = await deriveCampaignNicheScope(["camp_a", "camp_b"]);
    expect(scope.nicheIds).toEqual(["niche_study", "niche_fitness"]);
    expect(scope.nicheNames).toEqual(["Study", "Fitness"]);
    const args = prismaMock.publicCreator.findMany.mock.calls[0]![0];
    expect(args.where).toMatchObject({
      isPopular: true,
      popularCampaignId: { in: ["camp_a", "camp_b"] },
      popularNicheId: { not: null },
    });
    expect(args.distinct).toEqual(["popularNicheId"]);
  });

  it("prefers the campaign's OWN nicheId and ignores a mistagged creator", async () => {
    // Production 2026-08-24, Phrasly (cmr5dy6bd0001ky04iz1u5wn2): 15 attached
    // creators, 13 Study, plus @alexstudymode (Ai tool) and @kamil.learns
    // (Gambling). The union made the confirm card read "Gambling, Study, Ai
    // tool niche" for a deal whose own niche is, and always was, Study.
    prismaMock.campaign.findMany.mockResolvedValue([
      { nicheId: "niche_study", niche: { name: "Study" } },
    ]);
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { popularNicheId: "niche_study", popularNiche: { name: "Study" } },
      { popularNicheId: "niche_ai", popularNiche: { name: "Ai tool" } },
      { popularNicheId: "niche_gambling", popularNiche: { name: "Gambling" } },
    ]);
    const scope = await deriveCampaignNicheScope(["camp_phrasly_master"]);
    expect(scope.nicheIds).toEqual(["niche_study"]);
    expect(scope.nicheNames).toEqual(["Study"]);
    // The label the owner complained about names ONE niche now.
    expect(askRungLabel("niche", null, { nicheNames: scope.nicheNames })).toBe(
      "Study niche · any time",
    );
    // The creator union is not even queried when the column answers.
    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
  });

  it("still falls back to the creator union when the campaign has no niche", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([]);
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { popularNicheId: "niche_study", popularNiche: { name: "Study" } },
      { popularNicheId: "niche_fitness", popularNiche: { name: "Fitness" } },
    ]);
    const scope = await deriveCampaignNicheScope(["camp_no_niche"]);
    expect(scope.nicheIds).toEqual(["niche_study", "niche_fitness"]);
    expect(scope.nicheNames).toEqual(["Study", "Fitness"]);
  });

  it("scopes the format query to the derived niches", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([
      { popularNicheId: "niche_study", popularNiche: { name: "Study" } },
    ]);
    prismaMock.trendingFormat.findMany.mockResolvedValue(catalogue);
    const ctx = await retrieveAskContext(
      "what are the most popular phrasly formats",
      {
        campaignIds: ["camp_phrasly_master"],
        campaignName: "Phrasly",
        consumedTokens: ["phrasly"],
      },
    );
    const where = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    expect(where.niches).toEqual({
      some: { nicheId: { in: ["niche_study"] } },
    });
    expect(ctx.scopeNote).toMatch(/ATTACHED creators/);
    expect(ctx.scopeNote).toContain("Study");
  });

  it("falls back to the whole catalogue when attached creators carry no niches, and says so", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);
    prismaMock.trendingFormat.findMany.mockResolvedValue(catalogue);
    const ctx = await retrieveAskContext(
      "what are the most popular phrasly formats",
      {
        campaignIds: ["camp_phrasly_master"],
        campaignName: "Phrasly",
        consumedTokens: ["phrasly"],
      },
    );
    const where = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    expect(where.niches).toBeUndefined();
    expect(ctx.citations.length).toBeGreaterThan(0);
    expect(ctx.scopeNote).toMatch(/could not be narrowed/i);
    expect(ctx.scopeNote).toMatch(/platform-wide/i);
  });

  it("an explicitly requested nicheId wins over the derivation", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue(catalogue);
    await retrieveAskContext("what are the most popular phrasly formats", {
      nicheId: "niche_explicit",
      campaignIds: ["camp_phrasly_master"],
      campaignName: "Phrasly",
      consumedTokens: ["phrasly"],
    });
    // No derivation query at all…
    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
    // …and the explicit niche is the scope.
    const where = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    expect(where.niches).toEqual({ some: { nicheId: "niche_explicit" } });
  });
});

// ─── Popularity ranking over our own numbers ────────────────────────────────
describe("a 'most popular formats' ask ranks by our example-view numbers", () => {
  it("orders by peak example views, not catalogue sortOrder", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue(catalogue);
    const out = await searchFormats("most popular formats");
    expect(out.items.map((f) => f.name)).toEqual([
      "DM Challenge", // 3.8M
      "30 Day Challenge", // 2.4M
      "Just Eat Bro", // 1.1M
      "Exposed Secrets", // 900K
      "Watch This Now", // 500K
    ]);
    expect(out.items[0]!.peakExampleViews).toBe(3_800_000);
  });

  it("keeps catalogue order for a non-ranking ask", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue(catalogue);
    const out = await searchFormats("challenge formats");
    expect(out.items.map((f) => f.name)).toEqual([
      "30 Day Challenge",
      "Just Eat Bro",
      "DM Challenge",
      "Exposed Secrets",
      "Watch This Now",
    ]);
  });

  it("the prompt block carries the popularity evidence", () => {
    const cite: AskFormatCitation = {
      kind: "format",
      index: 1,
      formatId: "f3",
      name: "DM Challenge",
      description: "Challenge issued over DMs on screen",
      nicheNames: ["Study"],
      exampleCount: 4,
      exampleVideos: [],
      trendingSince: "2026-07-30T12:00:00.000Z",
      peakExampleViews: 3_800_000,
    };
    const block = formatFormatBlock(cite);
    expect(block).toContain("peak example views: 3,800,000");
    expect(block).toContain("last confirmed trending: 2026-07-30");
  });
});

// ─── Semantic layer over descriptionEmbedding ───────────────────────────────
describe("semantic format retrieval (descriptionEmbedding)", () => {
  const vector = Array.from({ length: 1536 }, () => 0.01);

  it("tops up keyword misses with vector matches above the similarity floor", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(vector);
    // Keyword query finds nothing; semantic ranks two candidates, one below
    // the floor.
    prismaMock.trendingFormat.findMany
      .mockResolvedValueOnce([]) // keyword pass
      .mockResolvedValueOnce([catalogue[3]!]); // hydration of semantic ids
    prismaMock.$queryRaw.mockResolvedValue([
      { id: "f4", distance: 1 - (FORMAT_SEMANTIC_SIMILARITY_FLOOR + 0.1) },
      { id: "f5", distance: 1 - (FORMAT_SEMANTIC_SIMILARITY_FLOOR - 0.1) },
    ]);

    const out = await searchFormats("confession style secret reveals");
    expect(out.items.map((f) => f.formatId)).toEqual(["f4"]);
    // Semantic answered, so no widening happened and none is reported.
    expect(out.widenedTokens).toBeNull();
    // Hydration only asked for the ids that cleared the floor.
    const hydrationWhere =
      prismaMock.trendingFormat.findMany.mock.calls[1]![0].where;
    expect(hydrationWhere.id).toEqual({ in: ["f4"] });
    // The empty-shell gate applies to semantic hits too.
    expect(hydrationWhere.exampleVideos).toEqual({
      some: { fetchStatus: "OK" },
    });
  });

  it("degrades to the keyword+widen path when embedding fails", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockRejectedValue(new Error("embeddings down"));
    catalogueAnswersWidenedQueryOnly();
    const out = await searchFormats("zzzunmatchable formats");
    expect(out.items.length).toBeGreaterThan(0);
    expect(out.widenedTokens).toContain("zzzunmatchable");
  });

  it("never runs without an OpenAI key", async () => {
    hasOpenAIKeyMock.mockReturnValue(false);
    catalogueAnswersWidenedQueryOnly();
    await searchFormats("zzzunmatchable formats");
    expect(embedTextMock).not.toHaveBeenCalled();
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });
});

// ─── Tier routing: the corpus answer keeps the web grant off ────────────────
describe("retrieved corpus context blocks the soft-freshness web grant", () => {
  // The typo matters: "pouplar" defeats the wording-based corpus-answerable
  // check, so before this fix the soft cue "right now" bought a web grant even
  // when retrieval had succeeded.
  const TYPO_FRESHNESS_ASK = "the most pouplar phrasly formats right now";

  it("routes away from the web tier when retrieval produced citations", () => {
    expect(
      classifyAskModelTier(TYPO_FRESHNESS_ASK, { hasCorpusContext: true }),
    ).not.toBe("generative");
  });

  it("without corpus context the same wording still reaches the web tier", () => {
    expect(classifyAskModelTier(TYPO_FRESHNESS_ASK)).toBe("generative");
  });

  it("an explicit research demand overrides corpus context (web wins)", () => {
    expect(
      classifyAskModelTier("search the web for new tiktok formats", {
        hasCorpusContext: true,
      }),
    ).toBe("generative");
  });

  it("emptyCorpus still forces the web tier regardless", () => {
    expect(
      classifyAskModelTier(TYPO_FRESHNESS_ASK, {
        emptyCorpus: true,
        hasCorpusContext: false,
      }),
    ).toBe("generative");
  });
});

// ─── Honesty when the corpus genuinely has nothing ──────────────────────────
describe("empty-corpus honesty", () => {
  it("the empty-corpus note requires saying the platform has nothing before substituting", () => {
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/own corpus has nothing matching/i);
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(
      /never present web content as if it came from the platform/i,
    );
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/do not reinterpret that name/i);
    // The pre-existing contract stays intact.
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/trained knowledge/i);
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/web research/i);
    expect(ASK_EMPTY_CORPUS_NOTE).toMatch(/do not cite corpus items/i);
  });

  it("describeAskScope renders the widened-tokens honesty note", () => {
    const note = describeAskScope(classifyAskEntityIntent("top formats"), {
      widenedTokens: ["pouplar"],
    });
    expect(note).toContain('"pouplar"');
    expect(note).toMatch(/No corpus items matched/);
    expect(note).toMatch(/Do NOT treat the keyword miss as "no data"/);
  });
});
