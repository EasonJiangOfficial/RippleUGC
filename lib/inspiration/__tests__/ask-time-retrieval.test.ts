/**
 * The Ask agent's time window must reach the RETRIEVAL QUERY — the actual fix.
 *
 * ─── Reported failure (owner, 2026-08) ──────────────────────────────────────
 * *"What are the trending formats this week?"* → citation cards reading
 * **"trending 2mo ago"**, twice. `"this week"` WAS matched, at
 * lib/inspiration/ask.ts's `SOFT_FRESHNESS_PATTERNS`, but that list only feeds
 * `classifyAskModelTier` — it picks a model and a web grant. It never became a
 * predicate, so the phrase changed the ROUTING and left the WHERE clause
 * untouched, and the retriever returned a two-month-old format.
 *
 * Every assertion below is on the `where` object / call arguments the
 * production code actually builds, never on a mock's return value — a test
 * that still passes with the predicate deleted proves nothing. Each was
 * confirmed RED by the mutation named in its comment.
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

import { retrieveAskContext, formatFormatBlock } from "@/lib/inspiration/ask";
import { parseAskTimeWindow, type AskTimeWindow } from "@/lib/inspiration/ask-time";

/** The exact question from the report. */
const REPORTED_QUESTION = "What are the trending formats this week?";
/** Wednesday, mid-week — see ask-time.test.ts for why not a Monday. */
const NOW = new Date("2026-08-05T15:00:00.000Z");

function thisWeek(): AskTimeWindow {
  const res = parseAskTimeWindow(REPORTED_QUESTION, { now: NOW });
  expect(res.stated).toBe(true);
  return res.window!;
}

const WEEK_START = new Date("2026-08-03T00:00:00.000Z");
const WEEK_END = new Date("2026-08-10T00:00:00.000Z");

/** A published format row as `searchFormats` selects it. */
function fmt(id: string, lastTrendingAt: Date) {
  return {
    id,
    name: `Format ${id}`,
    description: "a format",
    sortOrder: 0,
    lastTrendingAt,
    discoveredAt: new Date("2026-01-01T00:00:00Z"),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    niches: [{ niche: { name: "Study" } }],
    _count: { exampleVideos: 3 },
    exampleVideos: [
      {
        id: `${id}-ex`,
        platform: "TIKTOK",
        postUrl: `https://t/${id}`,
        thumbnailUrl: null,
        viewCount: 100_000,
      },
    ],
  };
}

/** The format that produced "trending 2mo ago" on the card. */
const TWO_MONTHS_OLD = fmt("stale", new Date("2026-06-04T00:00:00.000Z"));
/** A format actually confirmed trending inside the asked-for week. */
const THIS_WEEK = fmt("fresh", new Date("2026-08-04T09:00:00.000Z"));

/** Did this `where` carry the trendingSince time predicate? */
function formatWhereHasWindow(where: {
  AND?: Array<{ OR?: unknown[] }>;
}): boolean {
  return Array.isArray(where.AND) && where.AND.length > 0;
}

type FormatRow = ReturnType<typeof fmt>;

/**
 * A deliberately REAL (if tiny) evaluator of the window predicate the
 * production code built, run against the fixture rows.
 *
 * A mock keyed only on "is there an AND clause" would answer identically for a
 * one-week window and a one-year one, which would make the "widen the window"
 * mutation silently green — i.e. a guard that cannot fail. This reads the
 * actual `gte`/`lt` out of the `where` the code under test constructed and
 * applies them, so widening the window really does change what comes back.
 */
function applyFormatWindow(
  where: { AND?: Array<{ OR?: Array<{ lastTrendingAt?: unknown }> }> },
  rows: FormatRow[],
): FormatRow[] {
  if (!formatWhereHasWindow(where)) return rows;
  const range = where.AND![0]!.OR![0]!.lastTrendingAt as {
    gte: Date;
    lt: Date;
  };
  return rows.filter(
    (r) =>
      r.lastTrendingAt.getTime() >= range.gte.getTime() &&
      r.lastTrendingAt.getTime() < range.lt.getTime(),
  );
}

const videoRow = {
  id: "v1",
  nicheId: "n1",
  platform: "TIKTOK",
  creatorHandle: "alice",
  caption: "a caption",
  hook: "POV",
  format: "POV hook",
  thumbnailUrl: null,
  postUrl: "https://t/v1",
  viewCount: 500,
  likeCount: 5,
  commentCount: 1,
  postedAt: new Date("2026-08-04T00:00:00Z"),
  similarity: 0.9,
};

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  hasOpenAIKeyMock.mockReturnValue(false);
  embedTextMock.mockResolvedValue(null);
});

// ─── 1. The window becomes a real predicate ─────────────────────────────────
describe("the parsed window reaches the retrieval queries as a real predicate", () => {
  // MUTATION: delete `...trendingSinceWindowFilter(window)` from searchFormats'
  // runQuery → RED (no AND clause is built at all).
  it("FORMAT retrieval filters the last-confirmed-trending instant", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([THIS_WEEK]);

    await retrieveAskContext(REPORTED_QUESTION, { timeWindow: thisWeek() });

    const where = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    expect(formatWhereHasWindow(where)).toBe(true);
    const range = { gte: WEEK_START, lt: WEEK_END };
    // The COALESCE chain the CARD renders (`trendingSince` =
    // lastTrendingAt ?? discoveredAt ?? createdAt), spelled out in Prisma.
    expect(where.AND[0].OR).toEqual([
      { lastTrendingAt: range },
      { lastTrendingAt: null, discoveredAt: range },
      { lastTrendingAt: null, discoveredAt: null, createdAt: range },
    ]);
  });

  // The OTHER candidate column. Filtering example-video `postedAt` instead
  // would "look fixed and not be": production 2026-07-26 had ZERO example
  // videos posted in the previous 7 days across all 35 published formats while
  // discovery had published a brand-new format the day before — the public
  // page's Week tab read "No formats trending this week" for exactly that
  // reason (see TrendingFormat.lastTrendingAt's schema comment).
  it("does NOT filter the example videos' postedAt — that measures clip age, not format freshness", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([THIS_WEEK]);
    await retrieveAskContext(REPORTED_QUESTION, { timeWindow: thisWeek() });
    const where = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    // The example-video clause is still the ORIGINAL "must have an OK example"
    // gate and nothing else — no date predicate was smuggled onto it.
    expect(where.exampleVideos).toEqual({ some: { fetchStatus: "OK" } });
    expect(JSON.stringify(where.exampleVideos)).not.toContain("postedAt");
  });

  // MUTATION: drop `postedAfter`/`postedBefore` from runVideoRetrieval → RED.
  it("VIDEO vector retrieval carries the window as postedAt bounds", async () => {
    searchTrendVideosMock.mockResolvedValue([videoRow]);
    const w = parseAskTimeWindow("what videos are trending this week", {
      now: NOW,
    }).window!;

    await retrieveAskContext("what videos are trending this week", {
      timeWindow: w,
    });

    expect(searchTrendVideosMock).toHaveBeenCalledWith(
      "what videos are trending this week",
      expect.objectContaining({
        postedAfter: WEEK_START,
        postedBefore: WEEK_END,
      }),
    );
  });

  // MUTATION: drop `...postedAtWindowFilter(filters.timeWindow)` from
  // popularCreatorVideoSearch's runQuery → RED.
  it("the PublicCreatorVideo keyword fallback carries it too", async () => {
    searchTrendVideosMock.mockResolvedValue([]); // force the fallback path
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    const w = parseAskTimeWindow("what videos are trending this week", {
      now: NOW,
    }).window!;

    await retrieveAskContext("what videos are trending this week", {
      timeWindow: w,
    });

    const where = prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0].where;
    expect(where.postedAt).toEqual({ gte: WEEK_START, lt: WEEK_END });
    // …and the popular-creator gate is still in the same WHERE clause.
    expect(where.creator.isPopular).toBe(true);
  });

  // MUTATION: drop the `videos: { some: … }` clause from searchCreators → RED.
  it("CREATOR retrieval filters on having posted inside the window", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);
    const w = parseAskTimeWindow("who are the top creators this week", {
      now: NOW,
    }).window!;

    await retrieveAskContext("who are the top creators this week", {
      timeWindow: w,
    });

    const where = prismaMock.publicCreator.findMany.mock.calls[0]![0].where;
    expect(where.videos).toEqual({
      some: { postedAt: { gte: WEEK_START, lt: WEEK_END } },
    });
    expect(where.isPopular).toBe(true);
  });

  // The semantic top-up runs the SAME query through raw SQL; an unwindowed
  // top-up would smuggle out-of-window formats back in through the side door.
  it("the semantic format layer applies the window in its raw SQL too", async () => {
    hasOpenAIKeyMock.mockReturnValue(true);
    embedTextMock.mockResolvedValue(new Array(1536).fill(0.01));
    prismaMock.trendingFormat.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);

    await retrieveAskContext("confession style formats this week", {
      timeWindow: thisWeek(),
    });

    const sql = JSON.stringify(prismaMock.$queryRaw.mock.calls);
    expect(sql).toContain("lastTrendingAt");
    expect(sql).toContain("COALESCE");
  });
});

// ─── 2. No time cue → byte-identical behaviour ──────────────────────────────
describe("a question with NO time cue retrieves exactly as it did before", () => {
  // This is the reported bug MIRRORED — silently narrowing a question the user
  // never bounded. MUTATION: make postedAtWindowFilter default to a window
  // instead of `{}` → RED.
  it("adds no date key to ANY where clause", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    await retrieveAskContext("what hooks work best for a study niche");

    expect(searchTrendVideosMock.mock.calls[0]![1]).not.toHaveProperty(
      "postedAfter",
    );
    expect(searchTrendVideosMock.mock.calls[0]![1]).not.toHaveProperty(
      "postedBefore",
    );
    const where = prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0].where;
    expect(where).not.toHaveProperty("postedAt");
  });

  it("adds no AND clause to the format query", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([TWO_MONTHS_OLD]);
    const ctx = await retrieveAskContext("what are the trending formats");
    const where = prismaMock.trendingFormat.findMany.mock.calls[0]![0].where;
    expect(formatWhereHasWindow(where)).toBe(false);
    // A two-month-old format is a perfectly good answer to an UNTIMED
    // question, and comes back unflagged.
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).not.toHaveProperty("outsideRequestedWindow");
    expect(ctx.timeWindow ?? null).toBeNull();
  });

  it("adds no relation filter to the creator query", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValue([]);
    await retrieveAskContext("who are the top creators");
    const where = prismaMock.publicCreator.findMany.mock.calls[0]![0].where;
    expect(where).not.toHaveProperty("videos");
  });

  it("issues exactly ONE query per path — no speculative window retry", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([TWO_MONTHS_OLD]);
    await retrieveAskContext("what are the trending formats");
    expect(prismaMock.trendingFormat.findMany).toHaveBeenCalledTimes(1);
  });
});

// ─── 3. An out-of-window result can NEVER present as in-window ──────────────
describe("an empty window is stated honestly, never silently widened", () => {
  /** The corpus holds ONLY the two-month-old format — the reported shape.
   *  The window is genuinely EVALUATED (see applyFormatWindow), not merely
   *  detected, so widening it really does change the answer. */
  function corpusHasOnlyStaleFormats() {
    prismaMock.trendingFormat.findMany.mockImplementation(
      ({ where }: { where: Parameters<typeof applyFormatWindow>[0] }) =>
        Promise.resolve(applyFormatWindow(where, [TWO_MONTHS_OLD])),
    );
  }

  // MUTATION: return the widened rows without setting `outsideWindow` → RED.
  it("still returns the older material (corpus-first), but marks the window UNSATISFIED", async () => {
    corpusHasOnlyStaleFormats();

    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });

    expect(ctx.citations).toHaveLength(1);
    expect(ctx.timeWindow).toMatchObject({
      label: "this week",
      kind: "this-week",
      satisfied: false,
    });
  });

  // Rule 4 of the report: the CARD must not contradict the answer. A card
  // reading "trending 2mo ago" under a this-week answer is a lie regardless of
  // how the paragraph above it is worded.
  it("flags every returned citation as OUTSIDE the requested window", async () => {
    corpusHasOnlyStaleFormats();
    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });
    expect(ctx.citations[0]).toMatchObject({
      outsideRequestedWindow: true,
      requestedWindowLabel: "this week",
    });
  });

  it("puts the same warning in the PROMPT BLOCK the model reads per item", async () => {
    corpusHasOnlyStaleFormats();
    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });
    expect(ctx.contextBlocks[0]).toContain("OUTSIDE this week");
    expect(ctx.contextBlocks[0]).toContain("2026-06-04");
  });

  // MUTATION: drop the `timeWindow` branch from describeAskScope → RED.
  it("orders the ANSWER to say so first, in the scope note", async () => {
    corpusHasOnlyStaleFormats();
    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });
    expect(ctx.scopeNote).toMatch(/corpus has NOTHING in that window/i);
    expect(ctx.scopeNote).toMatch(/nothing trending in your niches this week/i);
    expect(ctx.scopeNote).toMatch(/never quietly widen the question/i);
  });

  // MUTATION: widen `thisWeek()` to a 6-month window → RED (the format now
  // falls INSIDE it, so nothing is flagged and `satisfied` flips to true).
  it("does NOT flag anything when the corpus DOES answer inside the window", async () => {
    prismaMock.trendingFormat.findMany.mockResolvedValue([THIS_WEEK]);

    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });

    expect(ctx.timeWindow).toMatchObject({ satisfied: true });
    expect(ctx.citations[0]).not.toHaveProperty("outsideRequestedWindow");
    expect(ctx.contextBlocks[0]).not.toContain("OUTSIDE");
    expect(ctx.scopeNote).toMatch(/retrieval was FILTERED to this week/i);
    expect(ctx.scopeNote).not.toMatch(/NOTHING in that window/i);
  });

  it("prefers ANY in-window item over an out-of-window one — the window retry is the OUTER one", async () => {
    // Both exist in the catalogue; only the fresh one satisfies the window.
    prismaMock.trendingFormat.findMany.mockImplementation(
      ({ where }: { where: Parameters<typeof applyFormatWindow>[0] }) =>
        Promise.resolve(applyFormatWindow(where, [TWO_MONTHS_OLD, THIS_WEEK])),
    );

    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });

    expect(ctx.citations.map((c) => (c as { formatId: string }).formatId)).toEqual([
      "fresh",
    ]);
    expect(ctx.timeWindow).toMatchObject({ satisfied: true });
  });

  it("the video path is flagged the same way when nothing was posted in the window", async () => {
    const w = parseAskTimeWindow("what videos are trending this week", {
      now: NOW,
    }).window!;
    // Vector search is empty in-window AND out-of-window; the PCV fallback
    // only answers the unwindowed query.
    searchTrendVideosMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockImplementation(
      ({ where }: { where: { postedAt?: unknown } }) =>
        Promise.resolve(
          where.postedAt
            ? []
            : [
                {
                  id: "pcv-old",
                  platformVideoId: "tt-1",
                  caption: "old",
                  hook: "old hook",
                  format: "POV",
                  thumbnailUrl: null,
                  postUrl: "https://t/old",
                  viewCount: 10,
                  likeCount: 1,
                  commentCount: 0,
                  postedAt: new Date("2026-06-01T00:00:00Z"),
                  creator: { platform: "TIKTOK", username: "bob" },
                },
              ],
        ),
    );

    const ctx = await retrieveAskContext("what videos are trending this week", {
      timeWindow: w,
    });

    expect(ctx.citations[0]).toMatchObject({
      kind: "video",
      outsideRequestedWindow: true,
      requestedWindowLabel: "this week",
    });
    expect(ctx.timeWindow).toMatchObject({ satisfied: false });
    expect(ctx.contextBlocks[0]).toContain("OUTSIDE this week");
  });
});

// ─── 4. The tier/web-grant logic is NOT collateral damage ───────────────────
describe("time-widening does not touch the corpus-answerable / soft-cue tier logic", () => {
  // `widened` feeds `hasCorpusContext` in worker/inspiration-ask.ts, which
  // decides whether the WEB TOOL is granted. Folding time-widening into it
  // would hand a web grant to corpus questions the 2026-07-29 fix took it away
  // from (the viewlify.app / totalviews.co answer). Being out of date is a
  // LABELLING problem, not a reason to go to the web.
  it("an out-of-window retrieval reports widened === false", async () => {
    prismaMock.trendingFormat.findMany.mockImplementation(
      ({ where }: { where: Parameters<typeof applyFormatWindow>[0] }) =>
        Promise.resolve(applyFormatWindow(where, [TWO_MONTHS_OLD])),
    );

    const ctx = await retrieveAskContext(REPORTED_QUESTION, {
      timeWindow: thisWeek(),
    });

    // Out of window, yes. Padding/unmatched, no — the items DID match the
    // question, they are simply older than asked for.
    expect(ctx.timeWindow).toMatchObject({ satisfied: false });
    expect(ctx.widened).toBe(false);
  });

  it("a token-widened retrieval still reports widened === true (the pre-existing guard is intact)", async () => {
    prismaMock.trendingFormat.findMany.mockImplementation(
      ({
        where,
      }: {
        where: Parameters<typeof applyFormatWindow>[0] & { OR?: unknown[] };
      }) =>
        Promise.resolve(where.OR ? [] : applyFormatWindow(where, [THIS_WEEK])),
    );

    const ctx = await retrieveAskContext(
      "what are the trending pouplar formats this week",
      { timeWindow: thisWeek() },
    );

    expect(ctx.widened).toBe(true);
  });
});

// ─── 5. formatFormatBlock renders the marker for any caller ─────────────────
describe("formatFormatBlock", () => {
  it("appends nothing at all for an in-window (or unwindowed) citation", () => {
    const block = formatFormatBlock({
      kind: "format",
      index: 1,
      formatId: "f1",
      name: "Talking head",
      description: "d",
      nicheNames: [],
      exampleCount: 1,
      exampleVideos: [],
      trendingSince: "2026-08-04T00:00:00.000Z",
    });
    expect(block).not.toContain("OUTSIDE");
  });

  it("appends the dated warning when the citation is out of window", () => {
    const block = formatFormatBlock({
      kind: "format",
      index: 1,
      formatId: "f1",
      name: "Talking head",
      description: "d",
      nicheNames: [],
      exampleCount: 1,
      exampleVideos: [],
      trendingSince: "2026-06-04T00:00:00.000Z",
      outsideRequestedWindow: true,
      requestedWindowLabel: "this week",
    });
    expect(block).toContain("OUTSIDE this week");
    expect(block).toContain("dated 2026-06-04");
  });
});
