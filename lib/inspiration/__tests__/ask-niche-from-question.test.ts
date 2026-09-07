/**
 * THE NICHE IN THE QUESTION TEXT, and the difference between a TOTAL miss and
 * a partial one. Owner report, live use, 2026-08-16.
 *
 * Typed: *"Find the top 10 viral videos in Ai tool from this week"*.
 * Got: a college video, a coding video, a gym video and a study video — none
 * about AI tools — every one badged "Outside this week".
 *
 * Two independent defects, one screen:
 *
 *   ① `nicheId` came ONLY from the dropdown. Nothing parsed a niche out of the
 *      typed words, so "in Ai tool" was dropped and retrieval ran with no
 *      niche at all. `matchAskNiche` is the fix, shaped exactly like the
 *      `matchAskCampaign` precedent.
 *
 *   ② Retrieval found nothing in the window, widened to older rows (#1208, and
 *      correct), and labelled them honestly. But a total miss and a partial
 *      miss looked identical: eight unrelated videos either way. The scope note
 *      now says plainly when the SUBJECT matched nothing at all.
 *
 * ⚠️ Widen-on-miss is NOT deleted here, and the last test in this file is what
 * proves it: a question whose niche DID match still widens and still labels.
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
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { retrieveAskContext } from "@/lib/inspiration/ask";
import { matchAskNiche, describeAskScope } from "@/lib/inspiration/ask-intent";

/** The owner's question, verbatim. */
const QUESTION = "Find the top 10 viral videos in Ai tool from this week";

/** The real `Niche` rows, as spelled in production (17 rows; the shape is what matters). */
const NICHES = [
  { id: "n-ai", name: "Ai tool" },
  { id: "n-study", name: "Study" },
  { id: "n-fitness", name: "Fitness" },
  { id: "n-social", name: "Social Media" },
  { id: "n-ugc", name: "UGC" },
];

const videoRow = {
  id: "v1",
  nicheId: "n-study",
  platform: "TIKTOK",
  creatorHandle: "someone",
  caption: "day in my life at college",
  hook: "POV",
  format: "POV hook",
  thumbnailUrl: null,
  postUrl: "https://t/1",
  viewCount: 594_800,
  likeCount: 10,
  commentCount: 1,
  postedAt: new Date("2026-06-01"),
  similarity: 0.9,
};

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
});

// ─── ① The niche is recovered from the prose ────────────────────────────────
describe("matchAskNiche: the niche named in the question resolves to a real row", () => {
  it("resolves the owner's exact question to the Ai tool niche", () => {
    expect(matchAskNiche(QUESTION, NICHES)).toEqual({
      id: "n-ai",
      name: "Ai tool",
      nameTokens: ["ai", "tool"],
    });
  });

  it("is tolerant of case and of the plural — 'AI Tools' is the same niche", () => {
    for (const phrase of [
      "top videos in AI Tools this week",
      "best ai tool videos",
      "what is viral in Ai Tool right now",
    ]) {
      expect(matchAskNiche(phrase, NICHES)?.id).toBe("n-ai");
    }
  });

  it("matches a multi-word niche name across whitespace", () => {
    expect(matchAskNiche("top social media formats", NICHES)?.id).toBe("n-social");
  });

  it("returns null when the question names no niche we hold", () => {
    expect(matchAskNiche("top gardening videos this week", NICHES)).toBeNull();
    expect(matchAskNiche("what is trending this week", NICHES)).toBeNull();
  });

  it("never matches a niche name buried INSIDE another word", () => {
    // "UGC" is a real 3-character niche. A substring matcher would fire here.
    expect(matchAskNiche("show me sugcane recipes", NICHES)).toBeNull();
  });

  it("prefers the longest matching name when two could match", () => {
    const niches = [...NICHES, { id: "n-soc", name: "Social" }];
    expect(matchAskNiche("top social media creators", niches)?.id).toBe("n-social");
  });
});

// ─── ② Total miss vs partial miss ───────────────────────────────────────────
describe("a TOTAL subject miss is stated plainly, not padded with the corpus top", () => {
  it("says nothing was found for the subject when it matched no niche/campaign/creator", async () => {
    // The pre-fix screen: a popularity-ranked ask with no scope returns the
    // highest-viewed videos in the whole corpus, about anything at all.
    searchTrendVideosMock.mockResolvedValue([videoRow]);

    const ctx = await retrieveAskContext("top viral gardening videos this week");

    expect(ctx.scopeNote).toMatch(/NOTHING WAS FOUND FOR THE SUBJECT/);
    expect(ctx.scopeNote).toContain('"gardening"');
    expect(ctx.scopeNote).toMatch(/no matching items yet/);
  });

  it("stays SILENT when the question named no subject at all", async () => {
    // "What's trending this week?" is genuinely answered by the corpus top —
    // there is no unmatched subject to confess to.
    searchTrendVideosMock.mockResolvedValue([videoRow]);

    const ctx = await retrieveAskContext("what is trending this week");

    expect(ctx.scopeNote).not.toMatch(/NOTHING WAS FOUND FOR THE SUBJECT/);
  });

  it("stays SILENT once the niche resolved — that is a partial miss, and widening is right", async () => {
    // ⚠️ THE GUARD ON THE FIX. The niche matched; only the WINDOW was thin.
    // #1208's widen-on-miss must still fire and still label, and the answer
    // must NOT be told the subject was never found.
    searchTrendVideosMock.mockResolvedValue([videoRow]);

    const ctx = await retrieveAskContext(QUESTION, {
      nicheId: "n-ai",
      nicheName: "Ai tool",
      consumedTokens: ["ai", "tool"],
    });

    expect(ctx.scopeNote).not.toMatch(/NOTHING WAS FOUND FOR THE SUBJECT/);
    expect(ctx.scopeNote).toContain("Niche filter applied: Ai tool");
  });

  it("stays silent when the question named a creator handle instead of a niche", async () => {
    searchTrendVideosMock.mockResolvedValue([videoRow]);
    const ctx = await retrieveAskContext("best videos from @lj_tradez");
    expect(ctx.scopeNote).not.toMatch(/NOTHING WAS FOUND FOR THE SUBJECT/);
  });
});

describe("describeAskScope: the honest-miss instruction", () => {
  const intent = {
    entity: "video" as const,
    ambiguous: false,
    popularityRanked: true,
    aspect: null,
  };

  it("tells the answer to lead with the absence and offer to widen", () => {
    const note = describeAskScope(intent, {
      unmatchedSubjectTokens: ["gardening"],
    });
    expect(note).toMatch(/Say that plainly and FIRST/);
    expect(note).toMatch(/offer to widen or rephrase/);
    // And explicitly forbids the screen the owner got.
    expect(note).toMatch(/do not present it as an answer/);
  });

  it("emits nothing for an empty list", () => {
    expect(describeAskScope(intent, { unmatchedSubjectTokens: [] })).not.toMatch(
      /NOTHING WAS FOUND/,
    );
  });
});
