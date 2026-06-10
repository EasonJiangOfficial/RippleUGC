/**
 * Tests for lib/inspiration/transcript-cache.ts — the cross-table cached
 * transcript lookup that prevents the enrichment pipeline from paying
 * the ASR provider twice for the same real-world video.
 *
 * The lookup uses Prisma's `$queryRaw` (the embedding column is
 * `Unsupported("vector(1536)")` so Prisma can't type it). Tests mock
 * `prisma.$queryRaw` and assert:
 *   - both tables empty → null (cache miss)
 *   - either table populated → that row's CachedEnrichment
 *   - both tables populated → the row with an embedding wins
 *   - same platformVideoId across different platforms → MUST miss
 *   - vector literal parser handles edge cases
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import {
  lookupCachedEnrichment,
  parseVectorLiteral,
} from "@/lib/inspiration/transcript-cache";

type RawRow = {
  transcript: string | null;
  hook: string | null;
  format: string | null;
  embedding: string | null;
};

/**
 * The lookup fires two parallel `$queryRaw` calls — TrendVideo first, then
 * PublicCreatorVideo. Tests configure each result via this helper to match
 * the call order set up by `Promise.all` in `lookupCachedEnrichment`.
 */
function mockTables(opts: {
  trend?: RawRow[] | null;
  publicCreator?: RawRow[] | null;
}): void {
  vi.mocked(prisma.$queryRaw)
    .mockResolvedValueOnce((opts.trend ?? []) as never)
    .mockResolvedValueOnce((opts.publicCreator ?? []) as never);
}

const SAMPLE_EMBEDDING = new Array(1536).fill(0.01);
const SAMPLE_EMBEDDING_LITERAL = `[${SAMPLE_EMBEDDING.join(",")}]`;

describe("lookupCachedEnrichment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when neither table has a transcript (cache miss)", async () => {
    mockTables({ trend: [], publicCreator: [] });

    const out = await lookupCachedEnrichment("INSTAGRAM", "ig_123");

    expect(out).toBeNull();
  });

  it("returns TrendVideo's row when only TrendVideo has a transcript", async () => {
    mockTables({
      trend: [
        {
          transcript: "Trend transcript here.",
          hook: "Trend hook",
          format: "POV hook",
          embedding: SAMPLE_EMBEDDING_LITERAL,
        },
      ],
      publicCreator: [],
    });

    const out = await lookupCachedEnrichment("INSTAGRAM", "ig_abc");

    expect(out).not.toBeNull();
    expect(out!.transcript).toBe("Trend transcript here.");
    expect(out!.hook).toBe("Trend hook");
    expect(out!.format).toBe("POV hook");
    expect(out!.source).toBe("TREND_VIDEO");
    expect(out!.embedding).toHaveLength(1536);
  });

  it("returns PublicCreatorVideo's row when only PublicCreatorVideo has a transcript", async () => {
    mockTables({
      trend: [],
      publicCreator: [
        {
          transcript: "Public creator transcript.",
          hook: "Creator hook",
          format: "Tutorial / how-to",
          embedding: SAMPLE_EMBEDDING_LITERAL,
        },
      ],
    });

    const out = await lookupCachedEnrichment("TIKTOK", "tt_xyz");

    expect(out).not.toBeNull();
    expect(out!.transcript).toBe("Public creator transcript.");
    expect(out!.hook).toBe("Creator hook");
    expect(out!.format).toBe("Tutorial / how-to");
    expect(out!.source).toBe("PUBLIC_CREATOR_VIDEO");
  });

  it("prefers the row with an embedding when both tables have transcripts", async () => {
    // TrendVideo has the embedding, PublicCreatorVideo does not → TrendVideo wins.
    mockTables({
      trend: [
        {
          transcript: "Trend with embedding.",
          hook: "T",
          format: "POV hook",
          embedding: SAMPLE_EMBEDDING_LITERAL,
        },
      ],
      publicCreator: [
        {
          transcript: "Public without embedding.",
          hook: "P",
          format: "POV hook",
          embedding: null,
        },
      ],
    });

    const out = await lookupCachedEnrichment("INSTAGRAM", "shared_id");

    expect(out).not.toBeNull();
    expect(out!.source).toBe("TREND_VIDEO");
    expect(out!.embedding).toHaveLength(1536);
  });

  it("prefers PublicCreatorVideo when both rows have embeddings (deterministic tie-break)", async () => {
    mockTables({
      trend: [
        {
          transcript: "Trend.",
          hook: null,
          format: null,
          embedding: SAMPLE_EMBEDDING_LITERAL,
        },
      ],
      publicCreator: [
        {
          transcript: "Public.",
          hook: null,
          format: null,
          embedding: SAMPLE_EMBEDDING_LITERAL,
        },
      ],
    });

    const out = await lookupCachedEnrichment("INSTAGRAM", "both_have");

    expect(out!.source).toBe("PUBLIC_CREATOR_VIDEO");
  });

  it("scopes by platform (filter is applied in the SQL params)", async () => {
    mockTables({ trend: [], publicCreator: [] });

    await lookupCachedEnrichment("INSTAGRAM", "shared_numeric_id");

    // Two raw queries fired — one per table. Each must include both the
    // platform and the platformVideoId in its bound parameters.
    expect(vi.mocked(prisma.$queryRaw)).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(prisma.$queryRaw).mock.calls) {
      const sql = call[0] as { values?: unknown[] };
      const values = sql?.values ?? [];
      expect(values).toContain("INSTAGRAM");
      expect(values).toContain("shared_numeric_id");
    }
  });

  it("returns null with an empty platform or platformVideoId (defensive)", async () => {
    const a = await lookupCachedEnrichment("", "ig_123");
    const b = await lookupCachedEnrichment("INSTAGRAM", "");

    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(vi.mocked(prisma.$queryRaw)).not.toHaveBeenCalled();
  });

  it("returns embedding=null when the cached row has no embedding (older row)", async () => {
    mockTables({
      trend: [],
      publicCreator: [
        {
          transcript: "Old row without embedding column populated.",
          hook: "h",
          format: "POV hook",
          embedding: null,
        },
      ],
    });

    const out = await lookupCachedEnrichment("INSTAGRAM", "old_row");

    expect(out).not.toBeNull();
    expect(out!.embedding).toBeNull();
    expect(out!.transcript).toMatch(/Old row/);
  });

  it("skips a row whose transcript is null (defensive — should be SQL-filtered already)", async () => {
    // Even if a malformed row leaks through, the helper drops it.
    mockTables({
      trend: [
        {
          transcript: null,
          hook: null,
          format: null,
          embedding: null,
        },
      ],
      publicCreator: [],
    });

    const out = await lookupCachedEnrichment("INSTAGRAM", "leaky");

    expect(out).toBeNull();
  });
});

describe("parseVectorLiteral", () => {
  it("parses a real pgvector literal", () => {
    const parsed = parseVectorLiteral("[0.1,0.2,0.3]");
    expect(parsed).toEqual([0.1, 0.2, 0.3]);
  });

  it("returns null for null input", () => {
    expect(parseVectorLiteral(null)).toBeNull();
  });

  it("returns null for the empty string", () => {
    expect(parseVectorLiteral("")).toBeNull();
  });

  it("returns null for a malformed literal", () => {
    expect(parseVectorLiteral("not a vector")).toBeNull();
    expect(parseVectorLiteral("[1, NaN, 3]")).toBeNull();
  });

  it("handles a 1536-dim vector", () => {
    const big = `[${new Array(1536).fill(0.001).join(",")}]`;
    const out = parseVectorLiteral(big);
    expect(out).not.toBeNull();
    expect(out!.length).toBe(1536);
    expect(out![0]).toBe(0.001);
  });
});
