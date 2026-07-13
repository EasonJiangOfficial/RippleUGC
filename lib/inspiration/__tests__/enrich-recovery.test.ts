/**
 * End-to-end recovery test through the REAL chain: enrichVideo →
 * recoverAwareTranscribe → the real transcribeFromUrlWithOutcome → the real
 * isMediaFetchError → the (mocked) single-post scraper. Only fetch (Groq), the
 * RapidAPI single-post helper, prisma and OpenAI are mocked.
 *
 * This is the primary mutation-smoke target: break isMediaFetchError to treat
 * every failure as re-scrapeable and the "rate-limit does NOT re-scrape" test
 * flips RED.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    publicCreatorVideo: { update: vi.fn() },
  },
}));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: vi.fn(),
  hasOpenAIKey: () => false,
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
}));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: vi.fn(),
  scrapeInstagramViaRapidApi: vi.fn(),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(),
}));

import { prisma } from "@/lib/prisma";
import { fetchInstagramPostViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import {
  enrichVideo,
  type EnrichableVideo,
} from "@/lib/inspiration/enrich";
import { recoverAwareTranscribe } from "@/lib/inspiration/transcript-recovery";

const GROQ_KEY = "gsk_test";
const ORIG_GROQ = process.env.GROQ_API_KEY;
const ORIG_RAPID = process.env.RAPIDAPI_KEY;

function video(overrides: Partial<EnrichableVideo> = {}): EnrichableVideo {
  return {
    id: "row-1",
    caption: "POV: the CDN url expired",
    mediaUrl: "https://expired.cdn/v.mp4",
    transcript: null,
    platform: "INSTAGRAM",
    platformVideoId: "ig-123",
    postUrl: "https://www.instagram.com/reel/ABC123/",
    ...overrides,
  };
}

function persist() {
  return {
    persistScalars: vi.fn(async () => {}),
    persistEmbedding: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GROQ_API_KEY = GROQ_KEY;
  process.env.RAPIDAPI_KEY = "rapid_test";
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never); // cache miss
  vi.mocked(prisma.publicCreatorVideo.update).mockResolvedValue({} as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  if (ORIG_GROQ === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = ORIG_GROQ;
  if (ORIG_RAPID === undefined) delete process.env.RAPIDAPI_KEY;
  else process.env.RAPIDAPI_KEY = ORIG_RAPID;
});

function mockGroqSequence(responses: Response[]) {
  let i = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const r = responses[Math.min(i, responses.length - 1)];
    i++;
    return r;
  });
}

describe("enrichVideo + recovery (real detector chain)", () => {
  it("403 on stored URL → re-scrape → retry transcribes → transcript + mediaUrl persisted", async () => {
    mockGroqSequence([
      new Response("failed to retrieve media", { status: 403 }),
      new Response(JSON.stringify({ text: "RECOVERED TRANSCRIPT" }), { status: 200 }),
    ]);
    vi.mocked(fetchInstagramPostViaRapidApi).mockResolvedValue({
      platformVideoId: "ig-123",
      caption: null,
      thumbnailUrl: null,
      mediaUrl: "https://fresh.cdn/v.mp4",
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      postedAt: null,
    });

    const p = persist();
    const res = await enrichVideo(video(), p, {
      transcribe: (v) => recoverAwareTranscribe(v),
    });

    expect(res.enriched).toBe(true);
    expect(res.hasTranscript).toBe(true);

    // Single-post scrape used the row's postUrl at the "bulk" tier.
    expect(vi.mocked(fetchInstagramPostViaRapidApi)).toHaveBeenCalledWith(
      "https://www.instagram.com/reel/ABC123/",
      { tier: "bulk" },
    );

    // The recovered transcript was persisted…
    expect(p.persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: "RECOVERED TRANSCRIPT", enrichedAt: expect.any(Date) }),
    );
    // …and the fresh mediaUrl was written back to the row.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalledWith({
      where: { id: "row-1" },
      data: { mediaUrl: "https://fresh.cdn/v.mp4" },
    });
    // Exactly two ASR calls: stored (403) + fresh (ok). Never a third.
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(2);
  });

  it("re-scrape CONFIRMS the post is gone (permanent 404 throw) → row marked unEnrichable, no transcript", async () => {
    mockGroqSequence([new Response("failed to retrieve media", { status: 403 })]);
    // A positively-permanent scrape failure (real isPermanentScrapeError sees
    // "404"/"not found") is the ONLY thing that dead-letters through the real chain.
    vi.mocked(fetchInstagramPostViaRapidApi).mockRejectedValue(new Error("404 not found"));

    const p = persist();
    const res = await enrichVideo(video({ id: "dead-1" }), p, {
      transcribe: (v) => recoverAwareTranscribe(v),
    });

    expect(res.hasTranscript).toBe(false);
    // Marked unEnrichable so no loop re-attempts it.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "dead-1" },
        data: expect.objectContaining({ unEnrichable: true }),
      }),
    );
    // Only ONE ASR call (stored URL) — no retry against a dead post.
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
  });

  it("re-scrape returns an AMBIGUOUS null → row left recoverable, NOT dead-lettered (R5)", async () => {
    mockGroqSequence([new Response("failed to retrieve media", { status: 403 })]);
    // A bare null is indistinguishable from a transient 429/5xx/timeout, so the
    // row must NOT be dead-lettered — it stays retryable for a later pass.
    vi.mocked(fetchInstagramPostViaRapidApi).mockResolvedValue(null);

    const p = persist();
    const res = await enrichVideo(video({ id: "amb-1" }), p, {
      transcribe: (v) => recoverAwareTranscribe(v),
    });

    expect(res.hasTranscript).toBe(false);
    // The critical R5 assertion: no unEnrichable flip on an ambiguous null.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ unEnrichable: true }),
      }),
    );
    // enrichedAt still stamped with a null transcript — base behaviour unchanged.
    expect(p.persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: null, enrichedAt: expect.any(Date) }),
    );
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
  });

  it("non-403 error (rate-limit) does NOT re-scrape — mutation-smoke property", async () => {
    mockGroqSequence([new Response("rate limit exceeded", { status: 429 })]);
    vi.mocked(fetchInstagramPostViaRapidApi).mockResolvedValue({
      platformVideoId: "ig-123",
      caption: null,
      thumbnailUrl: null,
      mediaUrl: "https://fresh.cdn/v.mp4",
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      postedAt: null,
    });

    const p = persist();
    const res = await enrichVideo(video({ id: "rl-1" }), p, {
      transcribe: (v) => recoverAwareTranscribe(v),
    });

    expect(res.hasTranscript).toBe(false);
    // The re-scrape must NOT fire for a rate-limit.
    expect(vi.mocked(fetchInstagramPostViaRapidApi)).not.toHaveBeenCalled();
    // No mediaUrl write, no unEnrichable flip — the row stays retryable.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ mediaUrl: expect.any(String) }) }),
    );
    // enrichedAt still stamped with a null transcript (unchanged base behaviour).
    expect(p.persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: null, enrichedAt: expect.any(Date) }),
    );
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
  });
});
