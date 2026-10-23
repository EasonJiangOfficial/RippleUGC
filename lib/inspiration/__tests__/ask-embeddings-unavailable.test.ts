/**
 * The ask survives an embedding provider it cannot reach.
 *
 * ─── The defect ─────────────────────────────────────────────────────────────
 * `searchTrendVideos` throws whenever the query cannot be embedded, and the
 * video path called it unguarded. On a machine whose OpenAI-compatible
 * endpoint has no embedding model, every ask on /inspiration died:
 *
 *   [inspiration/ask] Failed: Error: OpenAI embeddings 401: {...}
 *       at async retrieveVideosOnce (lib/inspiration/ask.ts)
 *   POST /api/inspiration/ask 500
 *
 * …and the UI said "The Ask assistant failed to start. Please try again."
 * Retrying never helped: the endpoint is not flaky, it simply has no
 * embedding model. Meanwhile the FORMAT path, hitting the same dead endpoint
 * in the same request, already degraded quietly ("[ask] semantic format
 * retrieval skipped"). One path 500-ing the whole agent while its sibling
 * shrugged is the asymmetry these tests close.
 *
 * The embedding only RANKS videos. The keyword + view-count retrieval over
 * `PublicCreatorVideo` needs no vector at all and was already the fallback
 * for an empty vector result, so a failed embed takes that same exit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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

// The provider itself is what fails — NOT `searchTrendVideos`, which stays
// real here so the throw travels the exact path production takes.
const { embedTextMock, hasOpenAIKeyMock } = vi.hoisted(() => ({
  embedTextMock: vi.fn(),
  hasOpenAIKeyMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: embedTextMock,
  hasOpenAIKey: hasOpenAIKeyMock,
  EMBEDDING_DIMENSIONS: 1536,
  EMBEDDING_MODEL: "text-embedding-3-small",
}));

import { retrieveAskContext } from "@/lib/inspiration/ask";

/** The real shape thrown by lib/inspiration/openai.ts#embedText on a 401. */
function embeddings401(): Error {
  return Object.assign(
    new Error(
      'OpenAI embeddings 401 at api.openai.com: {"error":{"message":"Incorrect API key provided"}}',
    ),
    { status: 401 },
  );
}

/** One PublicCreatorVideo row for the keyword (non-semantic) path. */
function pcv(id: string, caption: string, username: string, viewCount = 90_000) {
  return {
    id,
    platformVideoId: id,
    caption,
    hook: null,
    format: null,
    thumbnailUrl: null,
    postUrl: `https://t/${id}`,
    viewCount,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-08-20"),
    creator: { platform: "TIKTOK", username },
  };
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  // A key IS configured — this is not the missing-key case. The endpoint the
  // key points at simply refuses to embed.
  hasOpenAIKeyMock.mockReturnValue(true);
  embedTextMock.mockRejectedValue(embeddings401());
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
});

const skipLines = () =>
  warnSpy.mock.calls.filter(
    (c: unknown[]) => c[0] === "[ask] semantic video retrieval skipped:",
  );

describe("ask retrieval when the embedding endpoint is unavailable", () => {
  it("resolves with the keyword-path videos instead of throwing", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("v1", "study hooks that work", "creator_a", 500_000),
      pcv("v2", "another study hook", "creator_b", 200_000),
    ]);

    const ctx = await retrieveAskContext("what study hooks work?");

    expect(ctx.citations.length).toBeGreaterThan(0);
    expect(ctx.citations.map((c) => c.kind)).toContain("video");
    expect(ctx.videoBlocks.length).toBeGreaterThan(0);
  });

  it("logs the skip once, with the status and the host that refused", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv("v1", "study hooks that work", "creator_a"),
    ]);

    await retrieveAskContext("what study hooks work?");

    expect(skipLines()).toHaveLength(1);
    // The endpoint, not just the bare status — otherwise a 401 reads as a
    // dead credential and the next person hunts the wrong thing.
    expect(String(skipLines()[0][1])).toContain("401");
    expect(String(skipLines()[0][1])).toContain("api.openai.com");
  });

  it("still says it once when the fallback ladder probes several rungs", async () => {
    // A deal-scoped, time-scoped ask builds a multi-rung ladder, and every
    // rung hits the same dead endpoint. One fault, one line.
    await retrieveAskContext("what worked this week?", {
      campaignIds: ["c1"],
      nicheId: "n1",
    });

    // More than one probe actually ran: the shared up-front embed, plus one
    // self-embed inside each rung's `searchTrendVideos`.
    expect(embedTextMock.mock.calls.length).toBeGreaterThan(2);
    expect(skipLines()).toHaveLength(1);
  });

  it("never puts the API key or a raw provider body in the log line", async () => {
    await retrieveAskContext("what study hooks work?");
    for (const call of skipLines()) {
      expect(String(call[1])).not.toMatch(/Bearer|sk-/);
    }
  });
});

// ─── The helper's own message ───────────────────────────────────────────────
describe("embedText's error names the endpoint that refused", () => {
  it("carries the host, the status, and never the key", async () => {
    // The REAL helper — the module mock above stands in for it everywhere
    // else in this file, so reach past it deliberately.
    const { embedText } = await vi.importActual<
      typeof import("@/lib/inspiration/openai")
    >("@/lib/inspiration/openai");

    const priorKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-test-not-a-real-key";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"error":{"message":"Incorrect API key provided"}}', {
        status: 401,
      }),
    );
    try {
      await expect(embedText("hooks that work")).rejects.toThrow(
        /OpenAI embeddings 401 at api\.openai\.com:/,
      );
      const err = await embedText("hooks that work").catch((e) => e);
      expect(err.status).toBe(401);
      expect(String(err.message)).not.toContain("sk-test-not-a-real-key");
    } finally {
      fetchSpy.mockRestore();
      if (priorKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = priorKey;
    }
  });
});
