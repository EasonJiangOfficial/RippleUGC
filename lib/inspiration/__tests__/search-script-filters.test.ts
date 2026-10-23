/**
 * The two `SearchFilters` predicates script retrieval needed and the corpus
 * could not express.
 *
 * Before this, "get me @x's top 10" was inexpressible: the only handle match
 * in the codebase was a fuzzy `creator.username contains <token>` buried
 * inside `popularCreatorVideoSearch` (lib/inspiration/ask.ts), which matches
 * @x, @x_official and @notx alike. And nothing anywhere could ask for "rows
 * that actually have a transcript" — about a quarter of recent rows have none.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const { embedTextMock, hasOpenAIKeyMock } = vi.hoisted(() => ({
  embedTextMock: vi.fn(),
  hasOpenAIKeyMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: embedTextMock,
  hasOpenAIKey: hasOpenAIKeyMock,
  EMBEDDING_DIMENSIONS: 1536,
}));

import { searchTrendVideos } from "@/lib/inspiration/search";

beforeEach(() => {
  vi.clearAllMocks();
  hasOpenAIKeyMock.mockReturnValue(true);
  embedTextMock.mockResolvedValue(new Array(1536).fill(0.01));
  prismaMock.$queryRaw.mockResolvedValue([]);
});

/** Flatten the tagged-template Sql the mock received into inspectable text. */
function lastQuery(): { sql: string; values: unknown[] } {
  const arg = prismaMock.$queryRaw.mock.calls.at(-1)![0];
  return { sql: String(arg.sql ?? arg.text ?? ""), values: arg.values ?? [] };
}

describe("creatorHandles", () => {
  it("adds an exact, case-folded handle predicate", async () => {
    await searchTrendVideos("hooks", { creatorHandles: ["@LJ_Tradez"] });

    const { sql, values } = lastQuery();
    expect(sql).toContain(`LOWER("creatorHandle")`);
    // Equality against a canonical list — NOT `contains`, which is what let
    // "@x" pull in "@x_official".
    expect(sql).not.toContain("ILIKE");
    expect(values).toContain("lj_tradez");
  });

  it("canonicalises every handle it is given", async () => {
    await searchTrendVideos("hooks", {
      creatorHandles: ["@One", " two ", "THREE"],
    });
    const { values } = lastQuery();
    expect(values).toEqual(
      expect.arrayContaining(["one", "two", "three"]),
    );
  });

  it("is absent when the caller passes none", async () => {
    await searchTrendVideos("hooks", {});
    expect(lastQuery().sql).not.toContain(`LOWER("creatorHandle")`);
  });

  it("is absent for an empty list rather than matching nothing", async () => {
    await searchTrendVideos("hooks", { creatorHandles: [] });
    expect(lastQuery().sql).not.toContain(`LOWER("creatorHandle")`);
  });
});

describe("hasTranscript", () => {
  it("requires a non-empty transcript when asked", async () => {
    await searchTrendVideos("hooks", { hasTranscript: true });
    const { sql } = lastQuery();
    expect(sql).toContain(`"transcript" IS NOT NULL`);
    // A row enriched with an empty string has no script in it.
    expect(sql).toContain(`btrim("transcript") <> ''`);
  });

  it("adds no predicate when not asked — the default corpus is unchanged", async () => {
    await searchTrendVideos("hooks", {});
    const { sql } = lastQuery();
    // The WHERE clause only. See the note below for why the SELECT list is no
    // longer this file's business.
    expect(sql.slice(sql.indexOf("FROM"))).not.toContain(`"transcript"`);
  });

  /**
   * ⚠️ THE GUARANTEE MOVED — IT DID NOT GO AWAY. READ THIS BEFORE WIDENING IT.
   *
   * These two assertions used to also require that the SELECT list never
   * mention `transcript`. The projection WAS the guarantee that spoken words
   * could not reach a prompt that never asked for them.
   *
   * `formatVideoBlock` has since grown an `includeTranscript` option, set ONLY
   * for a script question (`isScriptAsk`), and `TrendVideoSearchResult` gained
   * an optional `transcript` to feed it. So the column is now always selected
   * and the gate is enforced one step later, at RENDER.
   *
   * That is a deliberate design change, not drift — but it means the old
   * assertion pinned the mechanism instead of the property. The property is
   * still pinned, in the file that now owns it:
   * `lib/inspiration/__tests__/ask-time-and-scripts.test.ts` asserts a
   * non-script ask's video block does NOT contain the transcript, and that a
   * script ask's does. Do not re-add a SELECT-list assertion here; assert
   * against the rendered block there, where a real leak would actually show.
   */
  it("is a corpus filter — it constrains WHICH rows come back, not what is read", async () => {
    await searchTrendVideos("hooks", { hasTranscript: true });
    const { sql } = lastQuery();
    const where = sql.slice(sql.indexOf("FROM"));
    expect(where).toContain(`"transcript" IS NOT NULL`);
    expect(where).toContain(`btrim("transcript") <> ''`);
  });
});
