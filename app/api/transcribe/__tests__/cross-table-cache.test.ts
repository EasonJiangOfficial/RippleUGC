/**
 * Integration proof for the cross-table transcript cache at the ROUTE level
 * (POST /api/transcribe) — the headline scenario from the design brief:
 *
 *   Request 1 for a TREND_VIDEO row transcribes (one ASR call) and writes
 *   the cache. Request 2 for a PUBLIC_CREATOR_VIDEO row — a DIFFERENT row in
 *   a DIFFERENT table, but the SAME underlying media (same Instagram
 *   shortcode) — serves the cached transcript with ZERO additional ASR
 *   calls.
 *
 * Deliberately uses the REAL lib/inspiration/transcript-lookup.ts,
 * lib/inspiration/media-key.ts, and lib/transcribe-budget.ts (backed by a
 * harmless in-memory Redis fake) so this is a genuine integration test of the
 * wiring, not just a unit test of one module in isolation. Only the true
 * external boundaries are mocked: auth, rate limit, the BullMQ queue, Prisma,
 * and the Groq ASR call itself.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  checkRateLimitMock,
  transcribeQueueGetJobMock,
  loadReferenceVideoMediaMock,
  persistTranscriptMock,
  resolveTranscriptionBytesMock,
  fetchNativeCaptionTranscriptMock,
  transcribeBufferWithGroqDetailedMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
  transcribeQueueGetJobMock: vi.fn(),
  loadReferenceVideoMediaMock: vi.fn(),
  persistTranscriptMock: vi.fn(),
  resolveTranscriptionBytesMock: vi.fn(),
  fetchNativeCaptionTranscriptMock: vi.fn(),
  transcribeBufferWithGroqDetailedMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
vi.mock("@/lib/queue", () => ({
  transcribeQueue: { getJob: transcribeQueueGetJobMock },
  transcribeJobId: (videoId: string, referenceType?: string) =>
    referenceType === "TREND_VIDEO"
      ? `transcribe-TREND_VIDEO-${videoId}`
      : `transcribe-${videoId}`,
  enqueueTranscription: vi.fn(),
}));
vi.mock("@/lib/transcription", async () => {
  const actual = await vi.importActual<typeof import("@/lib/transcription")>(
    "@/lib/transcription",
  );
  return {
    ...actual,
    loadReferenceVideoMedia: loadReferenceVideoMediaMock,
    persistTranscript: persistTranscriptMock,
    resolveTranscriptionBytes: resolveTranscriptionBytesMock,
    transcribeBufferWithGroqDetailed: transcribeBufferWithGroqDetailedMock,
  };
});
vi.mock("@/lib/inspiration/native-captions", () => ({
  fetchNativeCaptionTranscript: fetchNativeCaptionTranscriptMock,
}));

// In-memory TranscriptCache fake — the whole point is proving state actually
// carries across the two requests via the REAL transcript-lookup module.
const transcriptCacheStore = new Map<string, { transcript: string }>();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    transcriptCache: {
      findUnique: vi.fn(async ({ where }: { where: { mediaKey: string } }) => {
        const row = transcriptCacheStore.get(where.mediaKey);
        return row ? { transcript: row.transcript } : null;
      }),
      upsert: vi.fn(async ({ where, create }: { where: { mediaKey: string }; create: { transcript: string } }) => {
        if (!transcriptCacheStore.has(where.mediaKey)) {
          transcriptCacheStore.set(where.mediaKey, { transcript: create.transcript });
        }
        return {};
      }),
    },
    // Harvest probe hits these — empty corpus for this test (cache-table only).
    trendVideo: { findFirst: vi.fn().mockResolvedValue(null) },
    publicCreatorVideo: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

// Harmless in-memory Redis fake so the ASR daily budget always allows and the
// alert-dedupe SET never matters for this test.
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    zadd: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    zrange: vi.fn().mockResolvedValue(["m", "1"]),
    zrem: vi.fn().mockResolvedValue(1),
    set: vi.fn().mockResolvedValue("OK"),
  }),
}));

// ⚠️ EVERY export the module has, even the ones this suite never asserts on.
// A hand-written factory is an EXHAUSTIVE substitute: an export it omits is a
// hard "No X export is defined on the mock" throw the moment any code on the
// path calls it — which is how #1444's `resolveAlert` turned this suite red
// without touching it. `resolveAlert` is `.catch()`-ed at the call site, so it
// must return a promise, not bare undefined.
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
    resolveAlert: vi.fn(async () => 0),
    resolveAlertClass: vi.fn(async () => 0),
  }),
);

import { POST } from "@/app/api/transcribe/route";

const IG_SHORTCODE = "Cx1Reel9zZ";
const TREND_POST_URL = `https://www.instagram.com/reel/${IG_SHORTCODE}/`;
// Same shortcode, different (but equally valid) canonical path kind — proves
// the cache reuses across genuine URL-form variation too, not just identical
// strings.
const PCV_POST_URL = `https://www.instagram.com/p/${IG_SHORTCODE}`;

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/transcribe", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  transcriptCacheStore.clear();
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
  transcribeQueueGetJobMock.mockResolvedValue(null);
  process.env.GROQ_API_KEY = "gsk_test";
  // No platform caption track — this file is about the ASR path's cache.
  fetchNativeCaptionTranscriptMock.mockResolvedValue(null);
  resolveTranscriptionBytesMock.mockResolvedValue({ bytes: new ArrayBuffer(8), rung: "mediaUrl", quotaRefusal: null });
  transcribeBufferWithGroqDetailedMock.mockResolvedValue({
    text: "the shared transcript",
    durationSec: 22,
  });
  persistTranscriptMock.mockResolvedValue(undefined);
});

describe("cross-table transcript cache — zero ASR calls on the second request", () => {
  it("TrendVideo transcribes; PublicCreatorVideo (same media, different table+row) is served from cache with NO new ASR call", async () => {
    // ── Request 1: TREND_VIDEO row, no transcript yet ──
    loadReferenceVideoMediaMock.mockResolvedValueOnce({
      mediaUrl: "https://cdn.example/trend-clip.mp4",
      postUrl: TREND_POST_URL,
      transcript: null,
    });

    const res1 = await POST(
      makeReq({ videoId: "trend-1", referenceType: "TREND_VIDEO" }),
    );
    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.transcript).toBe("the shared transcript");
    expect(transcribeBufferWithGroqDetailedMock).toHaveBeenCalledTimes(1);

    // The row was persisted, and the cross-table cache was written through.
    expect(persistTranscriptMock).toHaveBeenCalledWith(
      "trend-1",
      "TREND_VIDEO",
      "the shared transcript",
    );
    expect(transcriptCacheStore.size).toBe(1);

    // Reset the ASR mock's call count so the second request's assertion is
    // unambiguous — literally zero calls happen for request 2.
    transcribeBufferWithGroqDetailedMock.mockClear();
    persistTranscriptMock.mockClear();
    resolveTranscriptionBytesMock.mockClear();

    // ── Request 2: A DIFFERENT row in a DIFFERENT table, SAME underlying
    //    media (same Instagram shortcode, different canonical path kind) ──
    loadReferenceVideoMediaMock.mockResolvedValueOnce({
      mediaUrl: "https://cdn.example/public-creator-clip.mp4",
      postUrl: PCV_POST_URL,
      transcript: null,
    });

    const res2 = await POST(
      makeReq({ videoId: "pcv-1", referenceType: "PUBLIC_CREATOR_VIDEO" }),
    );
    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.transcript).toBe("the shared transcript");

    // THE key assertion: zero ASR calls on the second request.
    expect(transcribeBufferWithGroqDetailedMock.mock.calls.length).toBe(0);
    // The cache hit short-circuits BEFORE the mediaUrl download is ever
    // attempted — no bytes were downloaded either.
    expect(resolveTranscriptionBytesMock).not.toHaveBeenCalled();

    // Cache hit was persisted onto the SECOND row too (best-effort).
    expect(persistTranscriptMock).toHaveBeenCalledWith(
      "pcv-1",
      "PUBLIC_CREATOR_VIDEO",
      "the shared transcript",
    );
  });
});
