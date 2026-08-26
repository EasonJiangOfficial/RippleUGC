/**
 * Ask agent: THE FALLBACK LADDER.
 *
 * ─── The report ─────────────────────────────────────────────────────────────
 * The owner asked *"Add 7 videos to Phrasly from the top trending Ai tool
 * videos this week"* and got *"We have nothing from this week yet … I prepared
 * 7 older videos"* — retrieval had reached back to JUNE for a "this week"
 * question, and said so only in prose. The ruling asked for two ladders and a
 * partial-fill rule:
 *
 *   deal → niche → adapted scripts from OTHER niches
 *   day → week → 2 weeks → …
 *   "if theres some videos that meet qualificatoins but not enough vids, use
 *    the vids that do meet qualifications and the amount that dont do what i
 *    said earlier and expand the scope in whatever direction is needed"
 *
 * ─── What these tests assert, and what they refuse to assert ────────────────
 * Every rung test asserts on the QUERY — which scope filters actually reached
 * `searchTrendVideos` — and on the STRUCTURED report, never on prose alone. A
 * fallback that only appears in prompt text is the bug, not the fix: that is
 * exactly the shape of the original defect (a "this week" phrase that picked a
 * model tier and never became a WHERE clause), and a test reading only the
 * scope note would have passed on the broken code.
 *
 * The one prose assertion that IS load-bearing is the cross-niche instruction:
 * "adapt this" versus "here is an example from your niche" is the difference
 * between a useful answer and a false claim, and the model is the only thing
 * that can act on it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));

// No live embedding, and no live classifier: the ladder's shared-embedding
// hoist must not become a reason for a test to touch the network.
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
  ASK_MAX_LADDER_PROBES,
  ASK_TIME_LADDER_DAYS,
  askRungLabel,
  buildAskSubjectLadder,
  buildAskTimeLadder,
  isReportableAskFallback,
  type AskFallbackReport,
} from "@/lib/inspiration/ask-fallback";
import { parseAskTimeWindow } from "@/lib/inspiration/ask-time";
import { retrieveAskContext } from "@/lib/inspiration/ask";
import type { TrendVideoSearchResult } from "@/lib/inspiration/search";

/** A fixed THURSDAY, matching the sibling ask-time suite. */
const NOW = new Date("2026-08-20T12:00:00.000Z");
const WEEK_START = new Date("2026-08-17T00:00:00.000Z");

/** The niche the "Phrasly" deal's attached creators sit in. */
const AI_NICHE = "n-ai-tools";

function video(id: string, extra: Partial<TrendVideoSearchResult> = {}) {
  return {
    id,
    nicheId: AI_NICHE,
    platform: "TIKTOK",
    creatorHandle: `creator_${id}`,
    caption: "the ai tool that writes for you",
    hook: "POV: you found it",
    format: "POV hook",
    thumbnailUrl: null,
    postUrl: `https://tiktok.com/${id}`,
    viewCount: 500_000,
    likeCount: 10_000,
    commentCount: 100,
    postedAt: new Date("2026-08-18T09:00:00.000Z"),
    similarity: 0.8,
    ...extra,
  } satisfies TrendVideoSearchResult;
}

/** The scope every Phrasly ask carries once the route has resolved it. */
const PHRASLY = {
  campaignIds: ["camp-master"],
  campaignName: "Phrasly",
  consumedTokens: ["phrasly"],
  now: NOW,
} as const;

/** The owner's own question, verbatim. */
const OWNER_ASK =
  "Add 7 videos to Phrasly from the top trending Ai tool videos this week";

/** One `searchTrendVideos` call's scope, reduced to what the ladder controls. */
type ProbeFilters = {
  popularCampaignIds?: readonly string[];
  nicheId?: string;
  nicheIds?: readonly string[];
  excludeNicheIds?: readonly string[];
  postedAfter?: Date;
  postedBefore?: Date;
  requireTranscript?: boolean;
};

function probes(): ProbeFilters[] {
  return searchTrendVideosMock.mock.calls.map(
    (c: unknown[]) => c[1] as ProbeFilters,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  // `deriveCampaignNicheScope` — the deal carries no niche of its own here, so
  // it falls back to its attached creators, who carry one niche.
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([
    { popularNicheId: AI_NICHE, popularNiche: { name: "AI Tools" } },
  ]);
});

// ─── 1. The two ladders, as pure functions ─────────────────────────────────

describe("buildAskTimeLadder — the creator's window is rung 0, widening after it", () => {
  it('"this week" widens to 2 weeks, a month, a quarter, a year, then no window', () => {
    const stated = parseAskTimeWindow("this week", { now: NOW }).window!;
    const ladder = buildAskTimeLadder(stated, { now: NOW });

    expect(ladder[0]).toBe(stated);
    // Never NARROWER than what was asked for: "this week" must not fall back
    // to "today". Only the entries strictly wider than 7 days are used.
    const spans = ladder
      .slice(1, -1)
      .map((w) => (w!.end.getTime() - w!.start.getTime()) / 86_400_000);
    expect(spans).toEqual(ASK_TIME_LADDER_DAYS.filter((d) => d > 7));
    // The last rung is no window at all — the pre-existing final fallback.
    expect(ladder[ladder.length - 1]).toBeNull();
  });

  it('"today" widens through the week, exactly as the owner described it', () => {
    const stated = parseAskTimeWindow("what went viral today", {
      now: NOW,
    }).window!;
    const ladder = buildAskTimeLadder(stated, { now: NOW });
    const spans = ladder
      .slice(1, -1)
      .map((w) => (w!.end.getTime() - w!.start.getTime()) / 86_400_000);
    // "if theres no vids within the day go to week, week go to 2 weeks, ect"
    expect(spans.slice(0, 2)).toEqual([7, 14]);
  });

  // THE load-bearing negative, and the reason the ladder cannot narrow anything
  // on its own: a question with no time cue must retrieve exactly as it always
  // did. A "today first" rung invented for it would be this feature's own bug.
  it("a question that named NO window gets a one-rung ladder holding null", () => {
    expect(buildAskTimeLadder(null, { now: NOW })).toEqual([null]);
  });

  // An EXPLICIT window the creator gave is their scope, not a rung — "since
  // July" is answered from July, and anything past it is a reported fallback.
  it('an explicit "since july" is rung 0, not something to re-derive', () => {
    const stated = parseAskTimeWindow("what worked since july", {
      now: NOW,
    }).window!;
    const ladder = buildAskTimeLadder(stated, { now: NOW });
    expect(ladder[0]).toBe(stated);
    expect(ladder[0]!.label).toBe("since July");
  });
});

describe("buildAskSubjectLadder — deal → niche → other niches", () => {
  it("a deal with a derivable niche gets all three rungs, tightest first", () => {
    expect(buildAskSubjectLadder({ hasDeal: true, hasNiche: true })).toEqual([
      "deal",
      "niche",
      "cross-niche",
    ]);
  });

  it("a niche named with no deal starts at the niche", () => {
    expect(buildAskSubjectLadder({ hasDeal: false, hasNiche: true })).toEqual([
      "niche",
      "cross-niche",
    ]);
  });

  // Nothing was narrowed, so there is nothing to widen — and calling a
  // corpus-wide sweep "adapted from other niches" would be a claim about a
  // comparison that was never made.
  it("a question that narrowed nothing has no ladder at all", () => {
    expect(buildAskSubjectLadder({ hasDeal: false, hasNiche: false })).toEqual([
      "any",
    ]);
  });
});

describe("askRungLabel — one string, rendered the same everywhere", () => {
  it("names the deal, the niche, or the adaptation, plus the window", () => {
    const week = parseAskTimeWindow("this week", { now: NOW }).window!;
    expect(askRungLabel("deal", week, { dealName: "Phrasly" })).toBe(
      "Phrasly deal · this week",
    );
    expect(askRungLabel("niche", week, { nicheNames: ["AI Tools"] })).toBe(
      "AI Tools niche · this week",
    );
    expect(askRungLabel("cross-niche", null)).toBe(
      "adapted from other niches · any time",
    );
  });
});

describe("isReportableAskFallback — a ladder that never moved is not news", () => {
  const base: AskFallbackReport = {
    requested: 7,
    delivered: 7,
    rungs: [{ subject: "deal", time: null, label: "x", count: 7 }],
    short: false,
    adapted: false,
    relaxed: false,
    pastCreatorCap: 0,
  };
  it("rung 0 meeting the count reports nothing", () => {
    expect(isReportableAskFallback(base)).toBe(false);
  });
  it("a second rung, a widened single rung, or a short answer always reports", () => {
    expect(
      isReportableAskFallback({
        ...base,
        relaxed: true,
        rungs: [...base.rungs, { subject: "niche", time: null, label: "y", count: 1 }],
      }),
    ).toBe(true);
    // A single rung one step out is still a total fallback — the production
    // case where nothing was posted "today" and all 12 came from one wider
    // window. Reporting only on a second rung left those citations bare.
    expect(isReportableAskFallback({ ...base, relaxed: true })).toBe(true);
    expect(isReportableAskFallback({ ...base, delivered: 3, short: true })).toBe(
      true,
    );
  });
});

// ─── 2. Each rung transition, asserted on the QUERY ────────────────────────

describe("the TIME axis relaxes one documented rung at a time", () => {
  it("stays inside the deal and widens the window before touching the subject", async () => {
    // Nothing this week; the deal DOES have videos in the last fortnight.
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.popularCampaignIds &&
        f.postedAfter &&
        f.postedAfter.getTime() < WEEK_START.getTime()
          ? [video("v1")]
          : [],
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    const seen = probes();
    // ⛳ THE ORDERING RULE. Every probe up to and including the one that
    // answered is still scoped to the DEAL — a slightly older video from the
    // creator's own deal beats a fresh one from somebody else's.
    expect(seen[0]!.popularCampaignIds).toEqual(["camp-master"]);
    expect(seen[0]!.postedAfter).toEqual(WEEK_START);
    expect(seen[1]!.popularCampaignIds).toEqual(["camp-master"]);
    expect(seen[1]!.postedAfter!.getTime()).toBeLessThan(WEEK_START.getTime());
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({ subjectRung: "deal" });
  });
});

describe("the SUBJECT axis relaxes only after the whole time ladder", () => {
  it("drops the deal for the deal's NICHE, keeping the popular-creator gate", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.nicheIds?.includes(AI_NICHE) ? [video("n1")] : [],
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    const nicheProbe = probes().find((f) => f.nicheIds?.includes(AI_NICHE))!;
    expect(nicheProbe).toBeDefined();
    // The deal filter is GONE on this rung — that is what makes it wider — and
    // it was the LAST thing to go: every deal-scoped time rung ran first.
    expect(nicheProbe.popularCampaignIds).toBeUndefined();
    const firstNicheProbeIndex = probes().findIndex((f) =>
      f.nicheIds?.includes(AI_NICHE),
    );
    expect(
      probes()
        .slice(0, firstNicheProbeIndex)
        .every((f) => Boolean(f.popularCampaignIds)),
    ).toBe(true);
    expect(ctx.citations[0]).toMatchObject({
      subjectRung: "niche",
      rungLabel: "AI Tools niche · this week",
    });
  });

  it("falls back to OTHER niches last, and excludes the creator's own", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.excludeNicheIds?.includes(AI_NICHE)
          ? [video("x1", { nicheId: "n-fitness" })]
          : [],
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    const crossProbe = probes().find((f) =>
      f.excludeNicheIds?.includes(AI_NICHE),
    )!;
    expect(crossProbe).toBeDefined();
    // Without the exclusion this rung would re-return the niche rung's rows and
    // the "different niche" label would be false.
    expect(crossProbe.popularCampaignIds).toBeUndefined();
    expect(crossProbe.nicheId).toBeUndefined();
    expect(ctx.citations[0]).toMatchObject({ subjectRung: "cross-niche" });
    expect(ctx.fallback?.adapted).toBe(true);
  });

  it("tells the model to ADAPT cross-niche material, never to present it as the niche's", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.excludeNicheIds ? [video("x1", { nicheId: "n-fitness" })] : [],
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.scopeNote).toContain("adapted from other niches");
    expect(ctx.scopeNote).toContain("material to ADAPT");
    expect(ctx.scopeNote).toContain(
      "NOT examples from the creator's niche",
    );
  });

  // A deal whose attached creators carry no niche has no niche rung to widen
  // INTO. Dropping the deal filter and calling the result "your niche" would
  // relabel a corpus-wide sweep as something it is not.
  it("skips the niche rung entirely when the deal's creators carry no niche", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.popularCampaignIds ? [] : [video("x1")],
    );

    await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(probes().some((f) => f.nicheIds && f.nicheIds.length > 0)).toBe(
      false,
    );
  });
});

// ─── 3. The partial fill — the important part ──────────────────────────────

describe("PARTIAL FILL: keep what qualifies, draw the rest from the next rung", () => {
  /**
   * The owner's exact shape: 7 asked for, 3 in the deal this week, the rest
   * from the deal's niche in the same week.
   */
  function threeInDealFourInNiche() {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) => {
        if (f.popularCampaignIds && f.postedAfter?.getTime() === WEEK_START.getTime()) {
          return [video("d1"), video("d2"), video("d3")];
        }
        if (f.nicheIds?.includes(AI_NICHE) && f.postedAfter?.getTime() === WEEK_START.getTime()) {
          return [video("n1"), video("n2"), video("n3"), video("n4")];
        }
        return [];
      },
    );
  }

  it("returns all 7 — 3 that qualified plus 4 from one rung out", async () => {
    threeInDealFourInNiche();

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.citations).toHaveLength(7);
    expect(ctx.videoBlocks).toHaveLength(7);
  });

  it("carries the rung on EVERY item as data, not only in prose", async () => {
    threeInDealFourInNiche();

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    const rungs = ctx.citations.map((c) =>
      c.kind === "video" ? c.subjectRung : null,
    );
    // Tightest first: the three that actually qualified lead the list.
    expect(rungs).toEqual([
      "deal",
      "deal",
      "deal",
      "niche",
      "niche",
      "niche",
      "niche",
    ]);
    expect(
      ctx.citations
        .filter((c) => c.kind === "video")
        .map((c) => (c as { rungLabel?: string }).rungLabel),
    ).toEqual([
      "Phrasly deal · this week",
      "Phrasly deal · this week",
      "Phrasly deal · this week",
      "AI Tools niche · this week",
      "AI Tools niche · this week",
      "AI Tools niche · this week",
      "AI Tools niche · this week",
    ]);
  });

  it("reports the breakdown as a STRUCTURED count, readable without prose", async () => {
    threeInDealFourInNiche();

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.fallback).toMatchObject({
      requested: 7,
      delivered: 7,
      short: false,
      adapted: false,
    });
    expect(ctx.fallback!.rungs).toEqual([
      {
        subject: "deal",
        time: "this week (2026-08-17 to 2026-08-23)",
        label: "Phrasly deal · this week",
        count: 3,
      },
      {
        subject: "niche",
        time: "this week (2026-08-17 to 2026-08-23)",
        label: "AI Tools niche · this week",
        count: 4,
      },
    ]);
  });

  it("says the same thing in the scope note the model actually reads", async () => {
    threeInDealFourInNiche();

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.scopeNote).toContain("FELL BACK");
    // The window is named ONCE, with its exact dates — not the short label AND
    // the dated one nested inside each other.
    expect(ctx.scopeNote).toContain(
      "3 of 7 from Phrasly deal · this week (2026-08-17 to 2026-08-23)",
    );
    expect(ctx.scopeNote).toContain(
      "4 of 7 from AI Tools niche · this week (2026-08-17 to 2026-08-23)",
    );
    expect(ctx.scopeNote).not.toContain("this week (this week");
  });

  // A partial fill is not padding. The corpus genuinely answered — it just did
  // not answer ENOUGH — and marking it widened would hand the question to the
  // web tier and let outside content crowd out citations that are exactly
  // right. `fallback` is the honesty channel for a mixed set.
  it("does NOT mark the retrieval widened when the tightest rung really answered", async () => {
    threeInDealFourInNiche();

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.widened).toBe(false);
  });

  it("never counts one video twice when two rungs both return it", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) => {
        if (f.popularCampaignIds) return [video("shared")];
        if (f.nicheIds) return [video("shared"), video("n2")];
        return [];
      },
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    const ids = ctx.citations.map((c) =>
      c.kind === "video" ? c.trendVideoId : null,
    );
    expect(new Set(ids).size).toBe(ids.length);
    // Attributed to the rung that found it FIRST — the tighter, truer one.
    expect(ctx.citations[0]).toMatchObject({
      trendVideoId: "shared",
      subjectRung: "deal",
    });
  });

  it("admits a SHORT answer instead of padding it", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.popularCampaignIds ? [video("d1"), video("d2")] : [],
    );

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.citations).toHaveLength(2);
    expect(ctx.fallback).toMatchObject({ requested: 7, delivered: 2, short: true });
    expect(ctx.scopeNote).toContain("only 2 of the 7 videos asked for");
  });
});

// ─── 4. The ladder stays OFF when nobody asked it to climb ─────────────────

describe("the ladder climbs for a STATED count, never for the default K", () => {
  // RETRIEVAL_K is a ceiling, not a target. Almost every ask retrieves fewer
  // than eight items, so treating 8 as a goal would fire the whole ladder — and
  // its queries — on essentially every question in the product.
  it("a question with no count stops at the first rung that returns anything", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1")]);

    const ctx = await retrieveAskContext(
      "what videos are trending this week for Phrasly",
      PHRASLY,
    );

    expect(searchTrendVideosMock).toHaveBeenCalledTimes(1);
    expect(ctx.fallback).toBeNull();
    // No fallback happened, so no citation carries a chip.
    expect(ctx.citations[0]).not.toHaveProperty("rungLabel");
  });

  it("a count that the tightest rung already meets reports no fallback", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: ProbeFilters) =>
        f.popularCampaignIds && f.postedAfter
          ? [video("d1"), video("d2")]
          : [],
    );

    const ctx = await retrieveAskContext(
      "Add 2 videos to Phrasly from this week",
      PHRASLY,
    );

    expect(searchTrendVideosMock).toHaveBeenCalledTimes(1);
    expect(ctx.fallback).toBeNull();
  });

  it("never spends more than the declared probe budget on one ask", async () => {
    searchTrendVideosMock.mockResolvedValue([]);

    await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(searchTrendVideosMock.mock.calls.length).toBeLessThanOrEqual(
      ASK_MAX_LADDER_PROBES,
    );
  });

  // An empty corpus is the pre-existing "no data" case, and the route's own
  // corpusEmpty flag owns it. Claiming a fallback here would be its own lie.
  it("an empty corpus everywhere reports no fallback at all", async () => {
    searchTrendVideosMock.mockResolvedValue([]);

    const ctx = await retrieveAskContext(OWNER_ASK, PHRASLY);

    expect(ctx.citations).toEqual([]);
    expect(ctx.fallback).toBeNull();
    expect(ctx.widened).toBe(false);
  });
});
