/**
 * Tests for `publishFormatCandidate` (codex findings #5, #6, #10).
 *
 * Contract under test:
 *   - Success returns `{ ok: true, formatId }`.
 *   - P2002 on clusterHash returns `{ ok: false, kind: "duplicate" }`
 *     (codex #5 atomic claim — concurrent publisher already wrote the row).
 *   - Any other thrown error returns `{ ok: false, kind: "error", error }`
 *     so the caller can record an alert AND fail the BullMQ job (codex #10).
 *   - Centroid embedding update happens INSIDE the transaction so we never
 *     end up with a clusterHash row without an embedding (codex #6).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock ────────────────────────────────────────────────────────────

const { prismaMock, txMock } = vi.hoisted(() => {
  const txMock = {
    trendingFormat: { create: vi.fn() },
    trendingFormatNiche: { createMany: vi.fn() },
    trendingFormatExampleVideo: { createMany: vi.fn() },
    $executeRaw: vi.fn(),
  };
  return {
    prismaMock: {
      $transaction: vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) =>
        fn(txMock),
      ),
      $executeRaw: vi.fn(),
      trendVideo: { findMany: vi.fn().mockResolvedValue([]) },
      publicCreatorVideo: { findMany: vi.fn().mockResolvedValue([]) },
      trendingFormat: { findUnique: vi.fn() },
    },
    txMock,
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../openai", () => ({
  EMBEDDING_DIMENSIONS: 1536,
  embedText: vi.fn().mockResolvedValue(null),
}));

// Bug A: the auto-discovery path must mirror raw CDN thumbnails to durable
// storage before persisting them. Mock the mirror so we can assert it ran and
// that its durable URL (not the raw expiring CDN URL) lands on the row.
const { mirrorThumbnailMock } = vi.hoisted(() => ({
  mirrorThumbnailMock: vi.fn(),
}));
vi.mock("../thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (thumbnailMirrorFields) so the field mapping
  // under test is production code, not a re-implementation.
  const actual = await vi.importActual<
    typeof import("../thumbnail-mirror")
  >("../thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailMock };
});

// ─── Imports after vi.mock ──────────────────────────────────────────────────

import { Prisma } from "@prisma/client";
import {
  publishFormatCandidate,
  type ClusterCandidate,
} from "../format-discovery";

// ─── Fixture ────────────────────────────────────────────────────────────────

function buildCandidate(): ClusterCandidate {
  return {
    videoRefs: [
      { kind: "TREND_VIDEO", id: "v1", creatorHandle: "alice" },
      { kind: "TREND_VIDEO", id: "v2", creatorHandle: "bob" },
      { kind: "PUBLIC_CREATOR_VIDEO", id: "v3", creatorHandle: "carol" },
    ],
    currentNicheId: "niche_finance",
    experimentalNicheIds: ["niche_business"],
    centroid: new Array(1536).fill(0).map(() => Math.random()),
    avgCosineSimilarity: 0.91,
    topVideosByViews: [],
    topHooks: ["mock hook"],
    nicheDistribution: [
      { nicheId: "niche_finance", memberCount: 3, totalViews: 12_000 },
    ],
  };
}

const LLM_OUTPUT = { name: "Daily Habits", description: "a format" };

// ─── Tests ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
  );
  txMock.trendingFormat.create.mockResolvedValue({ id: "fmt_new" });
  txMock.trendingFormatNiche.createMany.mockResolvedValue({ count: 2 });
  txMock.trendingFormatExampleVideo.createMany.mockResolvedValue({ count: 0 });
  txMock.$executeRaw.mockResolvedValue(1);
  prismaMock.trendingFormat.findUnique.mockResolvedValue({ id: "fmt_existing" });
  // Default: mirror returns a durable URL for whatever raw URL it's given.
  mirrorThumbnailMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? {
              url: `https://media.rippleugc.com/mirror/${encodeURIComponent(it.url)}`,
              durable: true,
            }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
});

describe("publishFormatCandidate — success", () => {
  it("returns { ok: true, formatId } and writes the centroid inside the tx (codex #6)", async () => {
    const result = await publishFormatCandidate(buildCandidate(), LLM_OUTPUT);
    expect(result).toEqual({ ok: true, formatId: "fmt_new" });

    // The vector update is the tx-bound $executeRaw — NOT prisma-global.
    expect(txMock.$executeRaw).toHaveBeenCalled();
    expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
  });

  it("passes clusterHash into the row create so the UNIQUE constraint applies", async () => {
    await publishFormatCandidate(buildCandidate(), LLM_OUTPUT);
    const createArgs = txMock.trendingFormat.create.mock.calls[0]?.[0] as {
      data: { clusterHash?: string };
    };
    expect(createArgs?.data?.clusterHash).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("publishFormatCandidate — durable thumbnail mirroring (Bug A)", () => {
  it("mirrors raw CDN thumbnails and persists the durable URL, not the expiring one", async () => {
    const candidate = buildCandidate();
    // One TREND_VIDEO surfaces as a top example video.
    candidate.topVideosByViews = [{ kind: "TREND_VIDEO", id: "v1", viewCount: 100_000 }];
    const rawCdnUrl =
      "https://scontent.cdninstagram.com/v/t51/signed.jpg?_nc_ht=x&oh=abc&oe=DEAD";
    prismaMock.trendVideo.findMany.mockResolvedValueOnce([
      {
        id: "v1",
        platform: "INSTAGRAM",
        postUrl: "https://instagram.com/reel/v1",
        platformVideoId: "ig-v1",
        caption: "a finance hook",
        thumbnailUrl: rawCdnUrl,
        viewCount: 100_000,
        likeCount: 500,
        commentCount: 10,
        postedAt: new Date(),
      },
    ]);

    const result = await publishFormatCandidate(candidate, LLM_OUTPUT);
    expect(result).toEqual({ ok: true, formatId: "fmt_new" });

    // The raw expiring CDN URL must have been handed to the mirror...
    expect(mirrorThumbnailMock).toHaveBeenCalledWith([
      {
        key: expect.stringMatching(/^auto-[0-9a-f]{32}-0$/),
        url: rawCdnUrl,
      },
    ]);

    // ...and the row that gets inserted must carry the DURABLE mirrored URL,
    // never the raw expiring CDN URL.
    const createManyArgs = txMock.trendingFormatExampleVideo.createMany.mock
      .calls[0]?.[0] as { data: Array<{ thumbnailUrl: string | null }> };
    expect(createManyArgs.data).toHaveLength(1);
    expect(createManyArgs.data[0].thumbnailUrl).toBe(
      `https://media.rippleugc.com/mirror/${encodeURIComponent(rawCdnUrl)}`,
    );
    expect(createManyArgs.data[0].thumbnailUrl).not.toBe(rawCdnUrl);
  });
});

describe("publishFormatCandidate — duplicate clusterHash (codex #5)", () => {
  it("returns { ok: false, kind: 'duplicate' } on P2002", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "test",
    });
    prismaMock.$transaction.mockRejectedValueOnce(p2002);

    const result = await publishFormatCandidate(buildCandidate(), LLM_OUTPUT);
    expect(result).toEqual({
      ok: false,
      kind: "duplicate",
      existingFormatId: "fmt_existing",
    });
  });

  it("returns existingFormatId=null when the lookup fails (still benign)", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "test",
    });
    prismaMock.$transaction.mockRejectedValueOnce(p2002);
    prismaMock.trendingFormat.findUnique.mockRejectedValueOnce(
      new Error("read failed"),
    );

    const result = await publishFormatCandidate(buildCandidate(), LLM_OUTPUT);
    expect(result).toEqual({
      ok: false,
      kind: "duplicate",
      existingFormatId: null,
    });
  });
});

describe("publishFormatCandidate — real error (codex #10)", () => {
  it("returns { ok: false, kind: 'error', error } on a non-P2002 throw", async () => {
    const boom = new Error("DB connection refused");
    prismaMock.$transaction.mockRejectedValueOnce(boom);

    const result = await publishFormatCandidate(buildCandidate(), LLM_OUTPUT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("error");
      if (result.kind === "error") {
        expect(result.error).toBe(boom);
      }
    }
  });

  it("returns { ok: false, kind: 'error' } when the tx-bound vector UPDATE throws", async () => {
    // The centroid update is the last statement inside the transaction —
    // simulate it failing (e.g. pgvector extension unavailable) and verify
    // we surface a typed error rather than swallowing it (codex #10).
    const boom = new Error("pgvector update failed");
    txMock.$executeRaw.mockRejectedValueOnce(boom);
    prismaMock.$transaction.mockImplementationOnce(
      async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
    );

    const result = await publishFormatCandidate(buildCandidate(), LLM_OUTPUT);
    expect(result.ok).toBe(false);
    if (!result.ok && result.kind === "error") {
      expect(result.error).toBe(boom);
    } else {
      throw new Error(`expected error result, got ${JSON.stringify(result)}`);
    }
  });
});
