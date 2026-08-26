/**
 * Ask agent: TIME WINDOWS that actually filter, and SCRIPTS that are actually
 * scripts.
 *
 * ─── Defect 1: "this week" was decorative ───────────────────────────────────
 * A time phrase in an Ask question matched `SOFT_FRESHNESS_PATTERNS` in
 * ../ask.ts, and that list feeds `classifyAskModelTier` ONLY — it picks a
 * model tier and decides whether the web tool is granted. It never became a
 * predicate on retrieval. There was no `postedAfter` or `postedBefore`
 * anywhere in the retrieval path, so "what's trending this week" searched the
 * whole corpus and the model was left to guess recency from whatever it got.
 * The owner asked that exact question and got a two-month-old format back.
 *
 * The tests below therefore assert on the QUERY, not on the prompt. A filter
 * that only appears in prompt text is the bug, not the fix, and a test that
 * only checked the scope note would pass on the broken code.
 *
 * ─── Defect 2: Ask returned hooks when asked for scripts ────────────────────
 * Every retrieval path rendered a video as format + hook + a 300-char caption
 * (`formatVideoBlock`). The ASR transcript sitting on `TrendVideo.transcript`
 * and `PublicCreatorVideo.transcript` was never selected and never rendered,
 * so a question asking for scripts could only be answered with opening lines.
 *
 * ─── The empty window is the interesting case ───────────────────────────────
 * A week filter that leaves nothing has exactly one unacceptable outcome:
 * returning older videos as if they were this week's. The retrieval path
 * follows the WIDENED labelling mechanism ../ask.ts already uses for keyword
 * misses — results are never discarded, only marked — and the tests pin that
 * the marking really happens.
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
  parseAskTimeWindow,
  isWithinAskTimeWindow,
  describeAskTimeWindow,
  VAGUE_RECENCY_DAYS,
  ASK_TIME_WINDOW_NONE,
} from "@/lib/inspiration/ask-time";
import { isScriptAsk } from "@/lib/inspiration/ask-intent";
import { referencesSpecificVideos } from "@/lib/agent/ripple-agent-route";
import {
  retrieveAskContext,
  formatVideoBlock,
  ASK_SCRIPT_EXCERPT_CHARS,
} from "@/lib/inspiration/ask";
import type { TrendVideoSearchResult } from "@/lib/inspiration/search";

/**
 * A fixed THURSDAY. Every expected boundary below is written out as a literal
 * ISO instant rather than recomputed with the same arithmetic the
 * implementation uses — a test that recalculates the answer cannot catch a
 * wrong formula, it can only agree with it.
 */
const NOW = new Date("2026-08-20T12:00:00.000Z");

function video(
  id: string,
  extra: Partial<TrendVideoSearchResult> = {},
): TrendVideoSearchResult {
  return {
    id,
    nicheId: "n1",
    platform: "TIKTOK",
    creatorHandle: `creator_${id}`,
    caption: "study hack you need",
    hook: "POV: you tried this",
    format: "POV hook",
    thumbnailUrl: null,
    postUrl: `https://tiktok.com/${id}`,
    viewCount: 500_000,
    likeCount: 10_000,
    commentCount: 100,
    postedAt: new Date("2026-08-18T09:00:00.000Z"),
    similarity: 0.8,
    ...extra,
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
});

// ─── 1. Parsing: every supported phrase, to a documented window ─────────────

describe("parseAskTimeWindow — each supported phrase resolves to a stated window", () => {
  const cases: Array<{
    phrase: string;
    kind: string;
    start: string;
    end: string;
    vague: boolean;
  }> = [
    // The week is MONDAY-based (ISO-8601), matching this repo's reporting-week
    // convention in lib/community/weekly-goals.ts#weekStartUtc — NOT the
    // Sunday grid in lib/calendar-grid.ts, which renders a date picker.
    // 2026-08-17 is the Monday of the week containing Thursday 2026-08-20.
    {
      phrase: "what videos are trending this week",
      kind: "this-week",
      start: "2026-08-17T00:00:00.000Z",
      end: "2026-08-24T00:00:00.000Z",
      vague: false,
    },
    {
      phrase: "what videos went viral last week",
      kind: "last-week",
      start: "2026-08-10T00:00:00.000Z",
      end: "2026-08-17T00:00:00.000Z",
      vague: false,
    },
    {
      phrase: "best videos this month",
      kind: "this-month",
      start: "2026-08-01T00:00:00.000Z",
      end: "2026-09-01T00:00:00.000Z",
      vague: false,
    },
    {
      phrase: "best videos last month",
      kind: "last-month",
      start: "2026-07-01T00:00:00.000Z",
      end: "2026-08-01T00:00:00.000Z",
      vague: false,
    },
    // Trailing N WHOLE days ENDING WITH TODAY — "past 3 days" is the 18th,
    // 19th and 20th. Not a rolling now-minus-72h, which would slice today in
    // half and answer the same question differently hour to hour.
    {
      phrase: "top videos from the past 3 days",
      kind: "last-n-days",
      start: "2026-08-18T00:00:00.000Z",
      end: "2026-08-21T00:00:00.000Z",
      vague: false,
    },
    {
      phrase: "top videos in the last 2 weeks",
      kind: "last-n-days",
      start: "2026-08-07T00:00:00.000Z",
      end: "2026-08-21T00:00:00.000Z",
      vague: false,
    },
    {
      phrase: "what videos are doing well today",
      kind: "today",
      start: "2026-08-20T00:00:00.000Z",
      end: "2026-08-21T00:00:00.000Z",
      vague: false,
    },
    {
      phrase: "what videos were posted yesterday",
      kind: "yesterday",
      start: "2026-08-19T00:00:00.000Z",
      end: "2026-08-20T00:00:00.000Z",
      vague: false,
    },
    // "recently" names no boundary, so this module picks one and SAYS SO via
    // `vague: true`. 30 days — see the VAGUE_RECENCY_DAYS assertion below.
    {
      phrase: "what videos have done well recently",
      kind: "vague",
      start: "2026-07-22T00:00:00.000Z",
      end: "2026-08-21T00:00:00.000Z",
      vague: true,
    },
  ];

  for (const c of cases) {
    it(`"${c.phrase}" → ${c.kind} [${c.start.slice(0, 10)}, ${c.end.slice(0, 10)})`, () => {
      const res = parseAskTimeWindow(c.phrase, { now: NOW });
      expect(res.stated).toBe(true);
      const w = res.window!;
      expect(w.kind).toBe(c.kind);
      expect(w.start.toISOString()).toBe(c.start);
      expect(w.end.toISOString()).toBe(c.end);
      expect(w.vague).toBe(c.vague);
    });
  }

  // The documented number behind a fuzzy word. 30 days matches the public
  // Inspiration page's own "Month" recency chip
  // (components/inspiration/TrendingFormatsSection.tsx#WINDOW_DAYS.month = 30),
  // so the agent and the page mean the same thing by "recent".
  it('"recently" is 30 days, and the constant says so out loud', () => {
    expect(VAGUE_RECENCY_DAYS).toBe(30);
    const w = parseAskTimeWindow("recently", { now: NOW }).window!;
    const days = (w.end.getTime() - w.start.getTime()) / 86_400_000;
    expect(days).toBe(30);
  });

  // The load-bearing negative. A question with no time cue must retrieve
  // exactly as it did before any of this existed — silently narrowing an
  // untimed question would be this feature's own bug, mirrored.
  it("a question with NO time phrase states no window at all", () => {
    for (const q of [
      "what are the best hooks for a skincare launch",
      "who are the biggest creators in my niche",
      "rewrite this hook for gym content",
    ]) {
      expect(parseAskTimeWindow(q, { now: NOW })).toEqual(ASK_TIME_WINDOW_NONE);
    }
  });

  // Most specific wins. "the latest formats this week" is a question about a
  // named week, not about the 30-day vague window "latest" would otherwise
  // buy — an explicit span is never widened into a soft cue.
  it("an explicit span beats a vague cue in the same sentence", () => {
    const w = parseAskTimeWindow("the latest videos this week", {
      now: NOW,
    }).window!;
    expect(w.kind).toBe("this-week");
    expect(w.vague).toBe(false);
  });

  // Half-open [start, end): adjacent windows never both claim one instant, so
  // a video cannot be evidence for both "this week" and "last week".
  it("windows are half-open, so adjacent weeks never overlap", () => {
    const thisWeek = parseAskTimeWindow("this week", { now: NOW }).window!;
    const lastWeek = parseAskTimeWindow("last week", { now: NOW }).window!;
    expect(lastWeek.end.getTime()).toBe(thisWeek.start.getTime());
    const boundary = thisWeek.start;
    expect(isWithinAskTimeWindow(boundary, thisWeek)).toBe(true);
    expect(isWithinAskTimeWindow(boundary, lastWeek)).toBe(false);
    // An undated item is evidence for no dated claim.
    expect(isWithinAskTimeWindow(null, thisWeek)).toBe(false);
  });

  it("describeAskTimeWindow names an INCLUSIVE last day, not the exclusive end", () => {
    const w = parseAskTimeWindow("this week", { now: NOW }).window!;
    // The window ends 2026-08-24T00:00 exclusive, so the last day inside it is
    // the 23rd. Printing "to 2026-08-24" would overstate the range by a day.
    expect(describeAskTimeWindow(w)).toBe("this week (2026-08-17 to 2026-08-23)");
  });
});

// ─── 2. The window reaches the QUERY, not merely the prompt ─────────────────

describe("the parsed window becomes a retrieval predicate", () => {
  it("pushes postedAfter/postedBefore into the video search filters", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1")]);

    await retrieveAskContext("what videos are trending this week", {
      now: NOW,
    });

    expect(searchTrendVideosMock).toHaveBeenCalledTimes(1);
    const filters = searchTrendVideosMock.mock.calls[0][1];
    // THE assertion this whole change exists for.
    expect(filters.postedAfter).toEqual(new Date("2026-08-17T00:00:00.000Z"));
    expect(filters.postedBefore).toEqual(new Date("2026-08-24T00:00:00.000Z"));
  });

  it("carries the window into the keyword FALLBACK query too", async () => {
    // Vector path empty → the ILIKE fallback runs. It must inherit the window;
    // otherwise a question whose keywords miss the vector index quietly
    // escapes the time filter through the back door.
    searchTrendVideosMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "p1",
        platformVideoId: "x",
        caption: "c",
        hook: "h",
        format: "f",
        thumbnailUrl: null,
        postUrl: "https://ig/p1",
        viewCount: 1,
        likeCount: 1,
        commentCount: 1,
        postedAt: new Date("2026-08-18T00:00:00.000Z"),
        transcript: null,
        creator: { platform: "INSTAGRAM", username: "someone" },
      },
    ]);

    await retrieveAskContext("what videos are trending this week", {
      now: NOW,
    });

    const where = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({
      gte: new Date("2026-08-17T00:00:00.000Z"),
      lt: new Date("2026-08-24T00:00:00.000Z"),
    });
  });

  it("a question with NO time phrase sends no date predicate", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1")]);

    await retrieveAskContext("what videos have the best hooks", { now: NOW });

    const filters = searchTrendVideosMock.mock.calls[0][1];
    expect(filters.postedAfter).toBeUndefined();
    expect(filters.postedBefore).toBeUndefined();
  });

  it("announces the applied window in the scope note as a FACT, not a hedge", async () => {
    searchTrendVideosMock.mockResolvedValue([video("v1")]);

    const ctx = await retrieveAskContext(
      "what videos are trending this week",
      { now: NOW },
    );

    expect(ctx.scopeNote).toContain("Time filter applied in the database query");
    expect(ctx.scopeNote).toContain("2026-08-17 to 2026-08-23");
    // A window that HELD is not padding — the retrieval genuinely answered.
    expect(ctx.widened).toBe(false);
  });
});

// ─── 3. The empty window is labelled, never silently widened ───────────────

describe("an empty time window widens LOUDLY", () => {
  /**
   * Nothing posted this week, plenty posted before it — the exact shape of the
   * owner's complaint. `searchTrendVideos` answers empty while the window is
   * on the filters, and answers with rows once it is dropped.
   */
  function corpusWithNothingThisWeek() {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: { postedAfter?: Date }) =>
        f.postedAfter ? [] : [video("old", { postedAt: new Date("2026-06-01") })],
    );
  }

  it("returns the older videos rather than nothing — results are never discarded", async () => {
    corpusWithNothingThisWeek();

    const ctx = await retrieveAskContext(
      "what videos are trending this week",
      { now: NOW },
    );

    expect(ctx.citations).toHaveLength(1);
    expect(ctx.videoBlocks).toHaveLength(1);
  });

  it("says the week is EMPTY and forbids presenting the old rows as this week's", async () => {
    corpusWithNothingThisWeek();

    const ctx = await retrieveAskContext(
      "what videos are trending this week",
      { now: NOW },
    );

    expect(ctx.scopeNote).toContain("NOTHING in the corpus was posted in");
    expect(ctx.scopeNote).toContain("WIDENED past the time filter");
    expect(ctx.scopeNote).toContain("OUTSIDE this week");
    expect(ctx.scopeNote).toContain("NEVER present these as this week's videos");
    // The one thing that must never happen: the widened case must NOT also
    // claim the filter was applied, or the note would contradict itself and
    // the model could read the older rows as this week's.
    expect(ctx.scopeNote).not.toContain("Time filter applied");
  });

  it("marks the retrieval widened so the pipeline stops reading it as an answer", async () => {
    corpusWithNothingThisWeek();

    const ctx = await retrieveAskContext(
      "what videos are trending this week",
      { now: NOW },
    );

    // `widened` is what stops the worker treating these citations as
    // "the corpus answered" (which would cancel the web grant) — see
    // AskRetrievalContext#widened.
    expect(ctx.widened).toBe(true);
  });

  it("only drops the window AFTER trying with it", async () => {
    corpusWithNothingThisWeek();

    await retrieveAskContext("what videos are trending this week", {
      now: NOW,
    });

    // The narrowed query runs FIRST — a single un-narrowed call would mean the
    // filter never ran at all — and the window is then WIDENED one documented
    // rung at a time (../ask-fallback.ts#ASK_TIME_LADDER_DAYS: 14 days, 30, 90,
    // 365) before it is dropped entirely. It used to jump straight from "this
    // week" to all of history, which is how a "this week" question came back
    // with June.
    const starts = searchTrendVideosMock.mock.calls.map(
      (c: unknown[]) => (c[1] as { postedAfter?: Date }).postedAfter,
    );
    expect(starts[0]).toEqual(new Date("2026-08-17T00:00:00.000Z"));
    // Each rung reaches strictly further back than the one before it.
    const bounded = starts.filter((d): d is Date => d instanceof Date);
    expect(bounded.length).toBeGreaterThan(1);
    for (let i = 1; i < bounded.length; i++) {
      expect(bounded[i]!.getTime()).toBeLessThan(bounded[i - 1]!.getTime());
    }
    // The LAST rung is no window at all — the pre-existing final fallback, kept
    // as a last resort rather than replaced by the 365-day rung.
    expect(starts[starts.length - 1]).toBeUndefined();
  });

  it("an EMPTY CORPUS overall claims no widening — nothing was retrieved to widen", async () => {
    searchTrendVideosMock.mockResolvedValue([]);

    const ctx = await retrieveAskContext(
      "what videos are trending this week",
      { now: NOW },
    );

    expect(ctx.citations).toEqual([]);
    // The pre-existing "no data" branch owns this case; the route's own
    // corpusEmpty flag routes it to the web tier. Claiming a widening here
    // would be its own small lie.
    expect(ctx.widened).toBe(false);
  });
});

// ─── 4. Scripts are scripts; hooks stay hooks ──────────────────────────────

describe("isScriptAsk separates a script request from a hook request", () => {
  it("matches real script asks", () => {
    for (const q of [
      "pull the scripts from the top videos",
      "give me the transcript of the best performing video",
      "what are they saying in these videos",
      "I want the script word for word",
      "show me the voiceover",
    ]) {
      expect(isScriptAsk(q)).toBe(true);
    }
  });

  // The asymmetry that keeps every answer from becoming a wall of transcript.
  it("does NOT match hook asks or ordinary questions", () => {
    for (const q of [
      "write me 10 hooks in this style",
      "what hooks are working best",
      "who are the biggest creators",
      "what formats are trending this week",
    ]) {
      expect(isScriptAsk(q)).toBe(false);
    }
  });
});

describe("a script question returns the stored transcript, attributed to its video", () => {
  const TRANSCRIPT =
    "So I tried this for thirty days and here is exactly what happened to my skin.";

  it("requires a transcript in the retrieval query", async () => {
    searchTrendVideosMock.mockResolvedValue([
      video("v1", { transcript: TRANSCRIPT }),
    ]);

    await retrieveAskContext("pull me the scripts from these videos", {
      now: NOW,
    });

    expect(searchTrendVideosMock.mock.calls[0][1].requireTranscript).toBe(true);
  });

  it("renders the transcript in the prompt block, under its numbered video", async () => {
    searchTrendVideosMock.mockResolvedValue([
      video("v1", { transcript: TRANSCRIPT }),
    ]);

    const ctx = await retrieveAskContext(
      "pull me the scripts from these videos",
      { now: NOW },
    );

    const block = ctx.videoBlocks[0]!;
    expect(block).toContain(TRANSCRIPT);
    // Attribution: the block is numbered [1] and names the creator, and the
    // matching citation carries the URL the UI renders. Without this the
    // script is an unsourced quote.
    expect(block).toContain("[1]");
    expect(block).toContain("creator_v1");
    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      index: 1,
      postUrl: "https://tiktok.com/v1",
      creatorHandle: "creator_v1",
    });
  });

  it("a HOOK question gets no transcript, even when the row has one", async () => {
    searchTrendVideosMock.mockResolvedValue([
      video("v1", { transcript: TRANSCRIPT }),
    ]);

    const ctx = await retrieveAskContext("what hooks are working best", {
      now: NOW,
    });

    expect(searchTrendVideosMock.mock.calls[0][1].requireTranscript).toBe(false);
    expect(ctx.videoBlocks[0]).not.toContain(TRANSCRIPT);
    expect(ctx.videoBlocks[0]).toContain("hook: POV: you tried this");
  });

  it("labels a truncated transcript instead of passing it off as complete", () => {
    const long = "x".repeat(ASK_SCRIPT_EXCERPT_CHARS + 500);
    const block = formatVideoBlock(video("v1", { transcript: long }), 1, {
      includeTranscript: true,
    });
    expect(block).toContain("script (transcript, truncated)");
    expect(block).not.toContain("x".repeat(ASK_SCRIPT_EXCERPT_CHARS + 1));
  });

  // ~24% of recent corpus rows have no transcript (measured 2026-08-22), so
  // this is a real branch, not a hypothetical one.
  it("says a video has no transcript rather than rendering an empty script", () => {
    const block = formatVideoBlock(video("v1", { transcript: "   " }), 1, {
      includeTranscript: true,
    });
    expect(block).toContain("(no transcript stored for this video)");
  });

  it("widens past the transcript requirement, and admits it, when nothing has one", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: { requireTranscript?: boolean }) =>
        f.requireTranscript ? [] : [video("v1", { transcript: null })],
    );

    const ctx = await retrieveAskContext("pull me the scripts", { now: NOW });

    expect(ctx.citations).toHaveLength(1);
    expect(ctx.scopeNote).toContain("no retrieved video in this scope");
    expect(ctx.scopeNote).toContain("Do not invent a transcript");
    expect(ctx.widened).toBe(true);
  });

  // Order of relaxation: our INFERENCE (that "scripts" needs a transcript)
  // yields before the user's literal words (the week they named).
  it("drops the transcript requirement BEFORE dropping the time window", async () => {
    searchTrendVideosMock.mockImplementation(
      async (_q: string, f: { requireTranscript?: boolean }) =>
        f.requireTranscript ? [] : [video("v1")],
    );

    await retrieveAskContext("pull me the scripts from this week", {
      now: NOW,
    });

    expect(searchTrendVideosMock).toHaveBeenCalledTimes(2);
    const [first, second] = searchTrendVideosMock.mock.calls.map((c) => c[1]);
    expect(first.requireTranscript).toBe(true);
    expect(first.postedAfter).toBeDefined();
    // Second attempt: transcript requirement gone, the user's week INTACT.
    expect(second.requireTranscript).toBe(false);
    expect(second.postedAfter).toEqual(new Date("2026-08-17T00:00:00.000Z"));
  });
});

// ─── 5. The link-only skip still wins over a time phrase ───────────────────

describe("a link-only ask is unaffected by time parsing", () => {
  const IG = "https://www.instagram.com/p/DcUI7_MSZJ0/";

  // PR #1420 made a link-only ask skip corpus retrieval entirely. Time
  // parsing must not reopen that door. These two facts are independent by
  // construction — `referencesSpecificVideos` reads the prose, `parseAskTimeWindow` reads
  // the prose, and neither consults the other — and this pins that they stay
  // independent. The route-level proof (retrieval is never even called) lives
  // in app/api/inspiration/ask/__tests__/route.test.ts.
  it("stays link-only when the question also names a time", () => {
    const q = `can you give me the transcript of this video from yesterday ${IG}`;
    expect(referencesSpecificVideos(q)).toBe(true);
    // And the phrase really does resolve — so this is a genuine overlap, not a
    // case that passes because the parser ignored the word.
    expect(parseAskTimeWindow(q, { now: NOW }).stated).toBe(true);
  });

  // "this week" used to VETO the scope (it was in CORPUS_REFERENCE_PATTERNS),
  // which sent a referenced ask back through full retrieval and put seven
  // strangers beside the referenced video. Since 2026-08-23 a reference wins
  // over every freshness word; the time phrase still parses, it just has no
  // retrieval left to narrow.
  it("a freshness word no longer widens a referenced ask", () => {
    const q = `transcript of this video this week ${IG}`;
    expect(referencesSpecificVideos(q)).toBe(true);
    expect(parseAskTimeWindow(q, { now: NOW }).stated).toBe(true);
  });
});
