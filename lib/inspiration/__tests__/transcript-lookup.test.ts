/**
 * Tests for lib/inspiration/transcript-lookup.ts — the cross-table
 * transcript cache read/write.
 *
 * Covers:
 *   - the durable TranscriptCache table short-circuits the harvest probe;
 *   - the harvest probe queries BOTH TrendVideo and PublicCreatorVideo with
 *     an EXACT `postUrl IN (...)` filter (never LIKE/contains);
 *   - the candidate-variant list generated per platform (Instagram: 4 path
 *     kinds × trailing-slash; TikTok/YouTube: the normalized URL + its
 *     trailing-slash pair);
 *   - the re-normalization VERIFICATION step rejects any candidate whose own
 *     postUrl doesn't produce the EXACT SAME key — this is what makes a false
 *     match structurally impossible, not merely unlikely;
 *   - a harvest hit writes through to TranscriptCache (best-effort);
 *   - saveCachedTranscript's no-op-on-null-key, update:{} stability, and
 *     never-write-empty-transcript rules.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  transcriptCache: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  trendVideo: {
    findFirst: vi.fn(),
  },
  publicCreatorVideo: {
    findFirst: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  findCachedTranscript,
  saveCachedTranscript,
  invalidateCachedTranscript,
  invalidateCachedTranscriptsForSource,
} from "@/lib/inspiration/transcript-lookup";

const IG_URL = "https://www.instagram.com/reel/ABC123/";
const IG_KEY = "INSTAGRAM:ABC123";
const TT_URL = "https://www.tiktok.com/@someuser/video/7123456789012345678";
const TT_KEY = "TIKTOK:7123456789012345678";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.transcriptCache.findUnique.mockResolvedValue(null);
  prismaMock.transcriptCache.upsert.mockResolvedValue({});
  prismaMock.transcriptCache.delete.mockResolvedValue({});
  prismaMock.transcriptCache.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.trendVideo.findFirst.mockResolvedValue(null);
  prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
});

describe("findCachedTranscript — uncacheable URL", () => {
  it("returns null immediately and touches NO table when the URL isn't cacheable", async () => {
    const result = await findCachedTranscript("https://example.com/nope");
    expect(result).toBeNull();
    expect(prismaMock.transcriptCache.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.trendVideo.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findFirst).not.toHaveBeenCalled();
  });
});

describe("findCachedTranscript — cache-table hit", () => {
  it("returns via 'cache-table' and never probes the harvest tables", async () => {
    prismaMock.transcriptCache.findUnique.mockResolvedValue({
      transcript: "cached transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toEqual({ transcript: "cached transcript", via: "cache-table" });
    expect(prismaMock.transcriptCache.findUnique).toHaveBeenCalledWith({
      where: { mediaKey: IG_KEY },
      select: { transcript: true },
    });
    expect(prismaMock.trendVideo.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.transcriptCache.upsert).not.toHaveBeenCalled();
  });
});

describe("findCachedTranscript — harvest candidate variant generation", () => {
  it("Instagram: probes all 4 path kinds × trailing-slash (8 variants)", async () => {
    await findCachedTranscript(IG_URL);
    const [trendArgs] = prismaMock.trendVideo.findFirst.mock.calls[0];
    const variants: string[] = trendArgs.where.postUrl.in;
    expect(new Set(variants)).toEqual(
      new Set([
        "https://www.instagram.com/reel/ABC123",
        "https://www.instagram.com/reel/ABC123/",
        "https://www.instagram.com/reels/ABC123",
        "https://www.instagram.com/reels/ABC123/",
        "https://www.instagram.com/p/ABC123",
        "https://www.instagram.com/p/ABC123/",
        "https://www.instagram.com/tv/ABC123",
        "https://www.instagram.com/tv/ABC123/",
      ]),
    );
    // Exact IN matching only — no LIKE / contains / wildcard.
    expect(trendArgs.where.postUrl).not.toHaveProperty("contains");
    expect(trendArgs.where.postUrl).not.toHaveProperty("startsWith");
  });

  it("TikTok: probes the canonical normalized URL + its trailing-slash pair (2 variants)", async () => {
    await findCachedTranscript(TT_URL);
    const [trendArgs] = prismaMock.trendVideo.findFirst.mock.calls[0];
    const variants: string[] = trendArgs.where.postUrl.in;
    expect(new Set(variants)).toEqual(
      new Set([TT_URL, `${TT_URL}/`]),
    );
  });

  it("queries BOTH TrendVideo and PublicCreatorVideo with transcript: { not: null }", async () => {
    await findCachedTranscript(IG_URL);
    expect(prismaMock.trendVideo.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ transcript: { not: null } }),
        select: { id: true, postUrl: true, transcript: true },
      }),
    );
    expect(prismaMock.publicCreatorVideo.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ transcript: { not: null } }),
        select: { id: true, postUrl: true, transcript: true },
      }),
    );
  });
});

describe("findCachedTranscript — harvest hit, verified", () => {
  it("TrendVideo candidate whose postUrl re-normalizes to the SAME key is trusted", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-1",
      postUrl: IG_URL,
      transcript: "trend transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toEqual({ transcript: "trend transcript", via: "harvest" });
  });

  it("writes the verified hit into TranscriptCache (best-effort write-through)", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-1",
      postUrl: IG_URL,
      transcript: "trend transcript",
    });
    await findCachedTranscript(IG_URL);
    expect(prismaMock.transcriptCache.upsert).toHaveBeenCalledWith({
      where: { mediaKey: IG_KEY },
      create: {
        mediaKey: IG_KEY,
        platform: "INSTAGRAM",
        transcript: "trend transcript",
        sourceType: "TREND_VIDEO",
        sourceId: "trend-1",
      },
      update: {},
    });
  });

  it("falls back to PublicCreatorVideo when only it has a verified hit", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue(null);
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue({
      id: "pcv-1",
      postUrl: IG_URL,
      transcript: "public creator transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toEqual({
      transcript: "public creator transcript",
      via: "harvest",
    });
    expect(prismaMock.transcriptCache.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ sourceType: "PUBLIC_CREATOR_VIDEO", sourceId: "pcv-1" }),
      }),
    );
  });

  it("prefers TrendVideo when BOTH tables have a verified hit", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-1",
      postUrl: IG_URL,
      transcript: "trend transcript",
    });
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue({
      id: "pcv-1",
      postUrl: IG_URL,
      transcript: "public creator transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result?.transcript).toBe("trend transcript");
  });

  it("a cache-write failure on a harvest hit does NOT fail the lookup", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-1",
      postUrl: IG_URL,
      transcript: "trend transcript",
    });
    prismaMock.transcriptCache.upsert.mockRejectedValue(new Error("db down"));
    const result = await findCachedTranscript(IG_URL);
    expect(result).toEqual({ transcript: "trend transcript", via: "harvest" });
  });
});

describe("findCachedTranscript — verification rejects a false-positive candidate", () => {
  it("rejects a TrendVideo row whose OWN postUrl re-normalizes to a DIFFERENT key, and returns null (no PublicCreatorVideo hit either)", async () => {
    // Simulated Prisma bug / mock drift: the row returned doesn't actually
    // match the requested media. The IN-list is only a candidate filter —
    // re-normalization is the authority, so this must be rejected.
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-wrong",
      postUrl: "https://www.instagram.com/reel/DIFFERENT999/",
      transcript: "wrong video's transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toBeNull();
    expect(prismaMock.transcriptCache.upsert).not.toHaveBeenCalled();
  });

  it("rejects a candidate with an unparseable postUrl", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-bad",
      postUrl: "not-a-url",
      transcript: "should not be trusted",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toBeNull();
  });

  it("falls through to a verified PublicCreatorVideo candidate when TrendVideo's candidate fails verification", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-wrong",
      postUrl: "https://www.instagram.com/reel/DIFFERENT999/",
      transcript: "wrong video's transcript",
    });
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue({
      id: "pcv-1",
      postUrl: IG_URL,
      transcript: "the real transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toEqual({ transcript: "the real transcript", via: "harvest" });
  });

  it("no candidates found anywhere → null", async () => {
    const result = await findCachedTranscript(IG_URL);
    expect(result).toBeNull();
    expect(prismaMock.transcriptCache.upsert).not.toHaveBeenCalled();
  });
});

describe("findCachedTranscript — FIX 4: a whitespace-only harvest candidate must not be promoted", () => {
  // The DB filter is only `transcript: { not: null }` — a whitespace-only
  // string satisfies that, so the application-level check here is the only
  // thing standing between a blank corpus row and a "cached transcript"
  // written into TranscriptCache (mirrors saveCachedTranscript's own
  // `!transcript.trim()` guard below).
  it("a whitespace-only TrendVideo transcript is rejected — not harvested, not written to the cache", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-blank",
      postUrl: IG_URL,
      transcript: "   \n\t  ",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toBeNull();
    expect(prismaMock.transcriptCache.upsert).not.toHaveBeenCalled();
  });

  it("falls through to a verified PublicCreatorVideo candidate when TrendVideo's transcript is whitespace-only", async () => {
    prismaMock.trendVideo.findFirst.mockResolvedValue({
      id: "trend-blank",
      postUrl: IG_URL,
      transcript: "   ",
    });
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue({
      id: "pcv-1",
      postUrl: IG_URL,
      transcript: "the real transcript",
    });
    const result = await findCachedTranscript(IG_URL);
    expect(result).toEqual({
      transcript: "the real transcript",
      via: "harvest",
    });
  });
});

describe("saveCachedTranscript", () => {
  it("no-ops (never invents a key) when the postUrl isn't cacheable", async () => {
    await saveCachedTranscript(
      "https://example.com/nope",
      "some transcript",
      "TREND_VIDEO",
      "id-1",
    );
    expect(prismaMock.transcriptCache.upsert).not.toHaveBeenCalled();
  });

  it("never writes an empty or whitespace-only transcript", async () => {
    await saveCachedTranscript(IG_URL, "", "TREND_VIDEO", "id-1");
    await saveCachedTranscript(IG_URL, "   ", "TREND_VIDEO", "id-1");
    expect(prismaMock.transcriptCache.upsert).not.toHaveBeenCalled();
  });

  it("upserts with update: {} so a later call can't churn an existing row", async () => {
    await saveCachedTranscript(IG_URL, "the transcript", "PUBLIC_CREATOR_VIDEO", "pcv-9");
    expect(prismaMock.transcriptCache.upsert).toHaveBeenCalledWith({
      where: { mediaKey: IG_KEY },
      create: {
        mediaKey: IG_KEY,
        platform: "INSTAGRAM",
        transcript: "the transcript",
        sourceType: "PUBLIC_CREATOR_VIDEO",
        sourceId: "pcv-9",
      },
      update: {},
    });
  });

  it("is best-effort — a Prisma failure does not throw", async () => {
    prismaMock.transcriptCache.upsert.mockRejectedValue(new Error("db down"));
    await expect(
      saveCachedTranscript(IG_URL, "the transcript", "TREND_VIDEO", "id-1"),
    ).resolves.toBeUndefined();
  });
});

describe("invalidateCachedTranscript", () => {
  it("deletes the row by mediaKey and returns true", async () => {
    prismaMock.transcriptCache.delete.mockResolvedValue({ mediaKey: IG_KEY });
    const result = await invalidateCachedTranscript(IG_KEY);
    expect(result).toBe(true);
    expect(prismaMock.transcriptCache.delete).toHaveBeenCalledWith({
      where: { mediaKey: IG_KEY },
    });
  });

  it("is idempotent — deleting an absent key returns false, never throws", async () => {
    prismaMock.transcriptCache.delete.mockRejectedValue(
      Object.assign(new Error("Record to delete does not exist."), { code: "P2025" }),
    );
    await expect(invalidateCachedTranscript(IG_KEY)).resolves.toBe(false);
  });

  it("a cache miss after invalidation re-fetches (harvest) rather than reusing the evicted value", async () => {
    // Seed a cache-table hit, confirm it short-circuits the harvest probe...
    prismaMock.transcriptCache.findUnique.mockResolvedValueOnce({
      transcript: "stale transcript",
    });
    const before = await findCachedTranscript(IG_URL);
    expect(before).toEqual({ transcript: "stale transcript", via: "cache-table" });
    expect(prismaMock.trendVideo.findFirst).not.toHaveBeenCalled();

    // ...evict it...
    await invalidateCachedTranscript(IG_KEY);

    // ...and the NEXT lookup, now a cache miss, falls through to the harvest
    // probe and picks up a fresh value instead of the evicted one.
    prismaMock.transcriptCache.findUnique.mockResolvedValueOnce(null);
    prismaMock.trendVideo.findFirst.mockResolvedValueOnce({
      id: "trend-fresh",
      postUrl: IG_URL,
      transcript: "fresh transcript",
    });
    const after = await findCachedTranscript(IG_URL);
    expect(after).toEqual({ transcript: "fresh transcript", via: "harvest" });
  });
});

describe("invalidateCachedTranscriptsForSource", () => {
  it("no-ops (touches no table) for an empty id list", async () => {
    const count = await invalidateCachedTranscriptsForSource("PUBLIC_CREATOR_VIDEO", []);
    expect(count).toBe(0);
    expect(prismaMock.transcriptCache.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes every TranscriptCache row sourced from the given ids and returns the count", async () => {
    prismaMock.transcriptCache.deleteMany.mockResolvedValue({ count: 2 });
    const count = await invalidateCachedTranscriptsForSource(
      "PUBLIC_CREATOR_VIDEO",
      ["pcv-1", "pcv-2"],
    );
    expect(count).toBe(2);
    expect(prismaMock.transcriptCache.deleteMany).toHaveBeenCalledWith({
      where: {
        sourceType: "PUBLIC_CREATOR_VIDEO",
        sourceId: { in: ["pcv-1", "pcv-2"] },
      },
    });
  });

  it("is best-effort — a Prisma failure returns 0 rather than throwing", async () => {
    prismaMock.transcriptCache.deleteMany.mockRejectedValue(new Error("db down"));
    await expect(
      invalidateCachedTranscriptsForSource("TREND_VIDEO", ["trend-1"]),
    ).resolves.toBe(0);
  });
});
