/**
 * Tests for the cached-transcript short-circuit inside `enrichVideo`.
 *
 * The interesting branch: when `lookupCachedEnrichment` returns a hit,
 * `enrichVideo` MUST:
 *   - skip `transcribeFromUrl` (Deepgram)
 *   - skip the OpenAI format-classifier call
 *   - reuse the cached embedding when present
 *   - regenerate ONLY the embedding (cheaply) when the cached row lacked one
 *   - persist transcript / hook / format / enrichedAt to the target row
 *   - return `skippedReason: "cached"`
 *
 * The regression branch: when there is no cached transcript, the existing
 * transcribe → hook → classify → embed pipeline still runs unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    trendVideo: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/inspiration/deepgram", () => ({
  transcribeFromUrl: vi.fn(),
  hasDeepgramKey: () => true,
}));

vi.mock("@/lib/inspiration/openai", () => ({
  embedText: vi.fn(),
  hasOpenAIKey: () => true,
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
}));

import { prisma } from "@/lib/prisma";
import { transcribeFromUrl } from "@/lib/inspiration/deepgram";
import { embedText } from "@/lib/inspiration/openai";
import {
  enrichVideo,
  type EnrichableVideo,
  type EnrichPersist,
} from "@/lib/inspiration/enrich";

const SAMPLE_EMBEDDING = new Array(1536).fill(0.01);
const SAMPLE_EMBEDDING_LITERAL = `[${SAMPLE_EMBEDDING.join(",")}]`;

type RawRow = {
  transcript: string | null;
  hook: string | null;
  format: string | null;
  embedding: string | null;
};

function mockCacheTables(opts: {
  trend?: RawRow[];
  publicCreator?: RawRow[];
}): void {
  vi.mocked(prisma.$queryRaw)
    .mockResolvedValueOnce((opts.trend ?? []) as never)
    .mockResolvedValueOnce((opts.publicCreator ?? []) as never);
}

function fakeVideo(overrides: Partial<EnrichableVideo> = {}): EnrichableVideo {
  return {
    id: "v1",
    caption: "POV: the cache hit you didn't know you needed",
    mediaUrl: "https://cdn.example.com/v1.mp4",
    transcript: null,
    platform: "INSTAGRAM",
    platformVideoId: "ig_123",
    ...overrides,
  };
}

interface FakePersist extends EnrichPersist {
  persistScalars: EnrichPersist["persistScalars"] &
    ReturnType<typeof vi.fn>;
  persistEmbedding: EnrichPersist["persistEmbedding"] &
    ReturnType<typeof vi.fn>;
}

function fakePersist(): FakePersist {
  return {
    persistScalars: vi.fn(async () => {}),
    persistEmbedding: vi.fn(async () => {}),
  } as FakePersist;
}

describe("enrichVideo — cached-transcript path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(transcribeFromUrl).mockResolvedValue("FRESH TRANSCRIPT");
    vi.mocked(embedText).mockResolvedValue(SAMPLE_EMBEDDING);
  });

  it("skips Deepgram + classify when a cached transcript exists (with embedding)", async () => {
    mockCacheTables({
      publicCreator: [
        {
          transcript: "CACHED transcript from PublicCreatorVideo.",
          hook: "Cached hook",
          format: "POV hook",
          embedding: SAMPLE_EMBEDDING_LITERAL,
        },
      ],
    });

    const persist = fakePersist();
    const res = await enrichVideo(fakeVideo(), persist);

    expect(res.enriched).toBe(true);
    expect(res.skippedReason).toBe("cached");
    expect(res.hasTranscript).toBe(true);
    expect(res.hasEmbedding).toBe(true);

    // No Deepgram call.
    expect(vi.mocked(transcribeFromUrl)).not.toHaveBeenCalled();
    // No embedding regen — the cached row already had one.
    expect(vi.mocked(embedText)).not.toHaveBeenCalled();

    // Persisted the cached values verbatim.
    expect(persist.persistScalars).toHaveBeenCalledWith({
      transcript: "CACHED transcript from PublicCreatorVideo.",
      hook: "Cached hook",
      format: "POV hook",
      enrichedAt: expect.any(Date),
    });
    expect(persist.persistEmbedding).toHaveBeenCalledWith(SAMPLE_EMBEDDING);
  });

  it("regenerates the embedding when the cached row had none, but still skips Deepgram", async () => {
    mockCacheTables({
      trend: [
        {
          transcript: "Cached but no embedding.",
          hook: "Old hook",
          format: "Tutorial / how-to",
          embedding: null,
        },
      ],
    });

    const persist = fakePersist();
    const res = await enrichVideo(fakeVideo({ id: "v2" }), persist);

    expect(res.skippedReason).toBe("cached");
    expect(res.hasTranscript).toBe(true);
    expect(res.hasEmbedding).toBe(true);

    expect(vi.mocked(transcribeFromUrl)).not.toHaveBeenCalled();
    // Cheap embedding regen runs.
    expect(vi.mocked(embedText)).toHaveBeenCalledTimes(1);
    expect(persist.persistEmbedding).toHaveBeenCalledWith(SAMPLE_EMBEDDING);
  });

  it("falls through to the full pipeline when no cached transcript exists", async () => {
    mockCacheTables({}); // both empty

    const persist = fakePersist();
    const res = await enrichVideo(fakeVideo({ id: "fresh" }), persist);

    expect(res.enriched).toBe(true);
    expect(res.skippedReason).toBeUndefined();

    // Regression: Deepgram + embedText still fire on a non-cached row.
    expect(vi.mocked(transcribeFromUrl)).toHaveBeenCalledWith(
      "https://cdn.example.com/v1.mp4",
    );
    expect(vi.mocked(embedText)).toHaveBeenCalledTimes(1);

    expect(persist.persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: "FRESH TRANSCRIPT",
        enrichedAt: expect.any(Date),
      }),
    );
    expect(persist.persistEmbedding).toHaveBeenCalledWith(SAMPLE_EMBEDDING);
  });

  it("skips the cache lookup entirely when no platform identifiers are supplied", async () => {
    // No mocks consumed → if the lookup fired we'd run out of mocks and hit
    // an undefined response. This asserts the cache query is never issued.
    const persist = fakePersist();

    const res = await enrichVideo(
      fakeVideo({
        id: "no-ids",
        platform: null,
        platformVideoId: null,
      }),
      persist,
    );

    expect(res.enriched).toBe(true);
    expect(res.skippedReason).toBeUndefined();
    // No cache queries at all.
    expect(vi.mocked(prisma.$queryRaw)).not.toHaveBeenCalled();
    // Pipeline still ran.
    expect(vi.mocked(transcribeFromUrl)).toHaveBeenCalled();
  });

  it("skips the cache lookup when the row already carries its own transcript", async () => {
    // A prior partial run produced a local transcript — no need to look
    // cross-table; reuse and run the rest of the pipeline.
    const persist = fakePersist();

    await enrichVideo(
      fakeVideo({
        id: "local-transcript",
        transcript: "ALREADY transcribed locally.",
      }),
      persist,
    );

    expect(vi.mocked(prisma.$queryRaw)).not.toHaveBeenCalled();
    expect(vi.mocked(transcribeFromUrl)).not.toHaveBeenCalled();
    expect(persist.persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: "ALREADY transcribed locally.",
      }),
    );
  });
});
