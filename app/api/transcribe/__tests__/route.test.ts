/**
 * POST /api/transcribe — route contract tests.
 *
 * Covers the wiring this brief adds on top of the existing contract:
 *   - the cross-table cache check runs BEFORE the existing-job check and the
 *     rate limit, and short-circuits with zero ASR calls;
 *   - the per-user rate limit 429 body now carries `code: "rate_limited"`;
 *   - the ASR daily budget gate returns 429 `code: "asr_budget_exhausted"` +
 *     `retryAt`, is NOT the 502 shape, is NOT the rate-limit 429, and blocks
 *     BEFORE any ASR call (inline or enqueue);
 *   - on inline success the reservation is reconciled and the cross-table
 *     cache is written through; on inline ASR failure the reservation is
 *     released and the 502 shape is unchanged;
 *   - on the enqueue path the reservation is released only if enqueue itself
 *     throws.
 *
 * lib/inspiration/transcript-lookup and lib/transcribe-budget are mocked
 * directly here so each guard can be driven independently — the genuine
 * end-to-end cross-table reuse proof lives in
 * app/api/transcribe/__tests__/cross-table-cache.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireGateMock,
  checkRateLimitMock,
  transcribeQueueGetJobMock,
  enqueueTranscriptionMock,
  loadReferenceVideoMediaMock,
  persistTranscriptMock,
  resolveTranscriptionBytesMock,
  fetchNativeCaptionTranscriptMock,
  transcribeBufferWithGroqDetailedMock,
  findCachedTranscriptMock,
  saveCachedTranscriptMock,
  reserveTranscriptionBudgetMock,
  releaseMock,
  reconcileMock,
} = vi.hoisted(() => ({
  requireGateMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
  transcribeQueueGetJobMock: vi.fn(),
  enqueueTranscriptionMock: vi.fn(),
  loadReferenceVideoMediaMock: vi.fn(),
  persistTranscriptMock: vi.fn(),
  resolveTranscriptionBytesMock: vi.fn(),
  fetchNativeCaptionTranscriptMock: vi.fn(),
  transcribeBufferWithGroqDetailedMock: vi.fn(),
  findCachedTranscriptMock: vi.fn(),
  saveCachedTranscriptMock: vi.fn(),
  reserveTranscriptionBudgetMock: vi.fn(),
  releaseMock: vi.fn(),
  reconcileMock: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({ requireInspirationUser: requireGateMock }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
vi.mock("@/lib/queue", () => ({
  transcribeQueue: { getJob: transcribeQueueGetJobMock },
  transcribeJobId: (videoId: string, referenceType?: string) =>
    referenceType === "TREND_VIDEO"
      ? `transcribe-TREND_VIDEO-${videoId}`
      : `transcribe-${videoId}`,
  enqueueTranscription: enqueueTranscriptionMock,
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
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  findCachedTranscript: findCachedTranscriptMock,
  saveCachedTranscript: saveCachedTranscriptMock,
}));
vi.mock("@/lib/inspiration/native-captions", () => ({
  fetchNativeCaptionTranscript: fetchNativeCaptionTranscriptMock,
}));
vi.mock("@/lib/transcribe-budget", async () => {
  const actual = await vi.importActual<typeof import("@/lib/transcribe-budget")>(
    "@/lib/transcribe-budget",
  );
  return {
    ...actual,
    reserveTranscriptionBudget: reserveTranscriptionBudgetMock,
  };
});

import { POST } from "@/app/api/transcribe/route";
import { AsrBudgetExhaustedError } from "@/lib/transcribe-budget";
import { EmptyTranscriptError } from "@/lib/groq-transcription";
import {
  TRANSCRIBE_FAILURE_UNREACHABLE,
  TRANSCRIBE_FAILURE_NOT_FOUND,
  TRANSCRIBE_FAILURE_QUOTA,
  TRANSCRIBE_FAILURE_GENERIC,
} from "@/lib/inspiration/transcribe-failure-copy";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/transcribe", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const VIDEO = {
  mediaUrl: "https://cdn.example/clip.mp4",
  postUrl: "https://www.instagram.com/reel/ABC123/",
  transcript: null as string | null,
};

beforeEach(() => {
  vi.clearAllMocks();
  requireGateMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
  transcribeQueueGetJobMock.mockResolvedValue(null);
  process.env.GROQ_API_KEY = "gsk_test";
  loadReferenceVideoMediaMock.mockResolvedValue({ ...VIDEO });
  findCachedTranscriptMock.mockResolvedValue(null);
  saveCachedTranscriptMock.mockResolvedValue(undefined);
  // Default: no platform caption track (Instagram, and the ~50% of TikToks
  // with `subtitleInfos: []`), so every pre-existing test still exercises the
  // download → Groq path it was written for.
  fetchNativeCaptionTranscriptMock.mockResolvedValue(null);
  resolveTranscriptionBytesMock.mockResolvedValue({ bytes: new ArrayBuffer(8), rung: "mediaUrl", quotaRefusal: null });
  transcribeBufferWithGroqDetailedMock.mockResolvedValue({
    text: "fresh transcript",
    durationSec: 30,
  });
  persistTranscriptMock.mockResolvedValue(undefined);
  releaseMock.mockResolvedValue(undefined);
  reconcileMock.mockResolvedValue(undefined);
  reserveTranscriptionBudgetMock.mockResolvedValue({
    release: releaseMock,
    reconcile: reconcileMock,
  });
  enqueueTranscriptionMock.mockResolvedValue(undefined);
});

describe("POST /api/transcribe — cross-table cache ordering", () => {
  it("a cache hit returns 200 with ZERO ASR calls and runs BEFORE the existing-job check / rate limit", async () => {
    findCachedTranscriptMock.mockResolvedValue({
      transcript: "cached elsewhere",
      via: "cache-table",
    });
    const res = await POST(
      makeReq({ videoId: "v1", referenceType: "TREND_VIDEO" }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ transcript: "cached elsewhere" });

    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();
    expect(transcribeQueueGetJobMock).not.toHaveBeenCalled();
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(reserveTranscriptionBudgetMock).not.toHaveBeenCalled();
    expect(persistTranscriptMock).toHaveBeenCalledWith(
      "v1",
      "TREND_VIDEO",
      "cached elsewhere",
    );
  });

  it("a cache MISS falls through to the existing-job check and rate limit as before", async () => {
    findCachedTranscriptMock.mockResolvedValue(null);
    await POST(makeReq({ videoId: "v1" }));
    expect(transcribeQueueGetJobMock).toHaveBeenCalled();
    expect(checkRateLimitMock).toHaveBeenCalled();
  });
});

describe("POST /api/transcribe — rate limit vs budget: distinct codes", () => {
  it("the per-user rate limit 429 carries code: rate_limited", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 3600 });
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.code).toBe("rate_limited");
    expect(reserveTranscriptionBudgetMock).not.toHaveBeenCalled();
    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();
  });

  it("the ASR budget 429 carries code: asr_budget_exhausted + retryAt, and is NOT the rate-limit shape", async () => {
    const retryAt = new Date("2026-07-25T00:00:00.000Z");
    reserveTranscriptionBudgetMock.mockRejectedValue(
      new AsrBudgetExhaustedError(retryAt),
    );
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.code).toBe("asr_budget_exhausted");
    expect(json.retryAt).toBe(retryAt.toISOString());
    expect(json.code).not.toBe("rate_limited");
    expect(json.error).toContain("temporarily at capacity");
    // Never confusable with the 502 genuine-failure shape.
    expect(res.status).not.toBe(502);
    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();
  });

  it("the ASR budget block happens AFTER the per-user rate limit passes, but BEFORE any ASR call/enqueue, and poisons nothing", async () => {
    reserveTranscriptionBudgetMock.mockRejectedValue(
      new AsrBudgetExhaustedError(new Date("2026-07-25T00:00:00.000Z")),
    );
    await POST(makeReq({ videoId: "v1" }));
    expect(checkRateLimitMock).toHaveBeenCalledTimes(1); // rate limit DID run
    expect(resolveTranscriptionBytesMock).not.toHaveBeenCalled();
    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();
    expect(enqueueTranscriptionMock).not.toHaveBeenCalled();
    // Exhaustion must poison NOTHING: no cache write, no row mutation.
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
    expect(persistTranscriptMock).not.toHaveBeenCalled();
  });

  it("a non-budget error from reserveTranscriptionBudget propagates (not swallowed as a 429)", async () => {
    reserveTranscriptionBudgetMock.mockRejectedValue(new Error("redis exploded"));
    await expect(POST(makeReq({ videoId: "v1" }))).rejects.toThrow("redis exploded");
  });
});

describe("POST /api/transcribe — inline success reconciles + caches", () => {
  it("reconciles the reservation and write-throughs the cross-table cache on inline success", async () => {
    const res = await POST(makeReq({ videoId: "v1", referenceType: "TREND_VIDEO" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.transcript).toBe("fresh transcript");

    expect(saveCachedTranscriptMock).toHaveBeenCalledWith(
      VIDEO.postUrl,
      "fresh transcript",
      "TREND_VIDEO",
      "v1",
    );
    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("F5: reconciles to Groq's REAL reported duration, not the nominal placeholder", async () => {
    transcribeBufferWithGroqDetailedMock.mockResolvedValue({
      text: "fresh transcript",
      durationSec: 137,
    });
    await POST(makeReq({ videoId: "v1" }));
    // Groq reported 137s for this clip — reconciling to NOMINAL_ASR_SEC (60)
    // regardless of real length is exactly the bug this fixes (every
    // transcription would book 1 nominal minute no matter its true length).
    expect(reconcileMock).toHaveBeenCalledWith(137);
    expect(reconcileMock).not.toHaveBeenCalledWith(60);
  });

  it("F5: falls back to the nominal reservation when Groq omits a usable duration", async () => {
    transcribeBufferWithGroqDetailedMock.mockResolvedValue({
      text: "fresh transcript",
      durationSec: null,
    });
    await POST(makeReq({ videoId: "v1" }));
    expect(reconcileMock).toHaveBeenCalledWith(60);
  });

  it("a genuine inline ASR failure releases the reservation and keeps the 502 STATUS, without leaking the vendor error", async () => {
    transcribeBufferWithGroqDetailedMock.mockRejectedValue(new Error("groq blew up"));
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(502);
    const json = await res.json();
    // Terminal "stop polling", still not the budget 429 — unchanged.
    expect(json.code).toBeUndefined();
    // The vendor's words are a log line, not the creator's error message.
    expect(json.error).toBe(TRANSCRIBE_FAILURE_GENERIC);
    expect(json.error).not.toContain("groq blew up");
    expect(json.reference).toBe("v1");
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
    expect(persistTranscriptMock).not.toHaveBeenCalled();
  });

  it("books the minutes Groq processed when it found no speech (or the filter left nothing), instead of refunding them", async () => {
    transcribeBufferWithGroqDetailedMock.mockRejectedValue(new EmptyTranscriptError(125.02));
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(502);
    expect(reconcileMock).toHaveBeenCalledWith(125.02);
    expect(releaseMock).not.toHaveBeenCalled();
    expect((await res.json()).error).toBe("We couldn't hear any speech in this video.");
  });

  it("still refunds when Groq processed but reported no duration", async () => {
    transcribeBufferWithGroqDetailedMock.mockRejectedValue(new EmptyTranscriptError(null));
    await POST(makeReq({ videoId: "v1" }));
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).not.toHaveBeenCalled();
  });
});

/**
 * The two speed changes this route gained, both of which must obey the SAME
 * gates the old inline path did.
 */
describe("POST /api/transcribe — native captions rung", () => {
  it("returns the platform's own transcript with no download and no Groq call", async () => {
    fetchNativeCaptionTranscriptMock.mockResolvedValue("platform transcript");

    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transcript: "platform transcript" });

    // The whole point: neither half of the expensive path ran.
    expect(resolveTranscriptionBytesMock).not.toHaveBeenCalled();
    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();

    // Persisted on the row AND written through the cross-table cache, exactly
    // like an ASR result, so the next request for the same media is free.
    expect(persistTranscriptMock).toHaveBeenCalledWith(
      "v1",
      "PUBLIC_CREATOR_VIDEO",
      "platform transcript",
    );
    expect(saveCachedTranscriptMock).toHaveBeenCalled();
  });

  it("RELEASES the ASR reservation instead of reconciling it — no ASR ran", async () => {
    fetchNativeCaptionTranscriptMock.mockResolvedValue("platform transcript");
    await POST(makeReq({ videoId: "v1" }));
    // Booking minutes for a transcription that never happened would shrink
    // the shared daily ceiling for every other user.
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it("still runs AFTER the rate limit and the budget gate, never around them", async () => {
    fetchNativeCaptionTranscriptMock.mockResolvedValue("platform transcript");
    checkRateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });

    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("rate_limited");
    expect(fetchNativeCaptionTranscriptMock).not.toHaveBeenCalled();
  });

  it("falls through to the download ladder when there is no track", async () => {
    fetchNativeCaptionTranscriptMock.mockResolvedValue(null);
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(200);
    expect(resolveTranscriptionBytesMock).toHaveBeenCalled();
  });
});

describe("POST /api/transcribe — inline resolve without yt-dlp", () => {
  it("asks the shared ladder for bytes with yt-dlp DISABLED (no binary on Vercel), capped at Groq's 24 MB direct-upload limit", async () => {
    await POST(makeReq({ videoId: "v1" }));
    // Moved 2026-10-13: the call used to pass `{ allowYtDlp: false }` only, so
    // the inline path downloaded up to MAX_MEDIA_BYTES (100 MB) and uploaded
    // all of it; Groq resets anything over 25 MB.
    expect(resolveTranscriptionBytesMock).toHaveBeenCalledWith(
      expect.objectContaining({ postUrl: VIDEO.postUrl }),
      { allowYtDlp: false, maxBytes: 24 * 1024 * 1024 },
    );
  });

  it("hands media over the 24 MB limit to the worker (202 + enqueue) instead of uploading it", async () => {
    // What the ladder returns when Content-Length (or the streamed total) is
    // over the cap: no bytes, oversize. Measured: a 31.9 MB / 92 MB mp4
    // upload is reset by Groq (ERR_HTTP2_STREAM_ERROR), which used to reach
    // the creator as a 502.
    resolveTranscriptionBytesMock.mockResolvedValue({
      bytes: null,
      rung: "none",
      quotaRefusal: null,
      oversize: true,
    });
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "processing" });
    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();
    expect(enqueueTranscriptionMock).toHaveBeenCalledWith("v1", "PUBLIC_CREATOR_VIDEO");
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).not.toHaveBeenCalled();
    // No fresh url was resolved: no hint, the payload is the plain one.
    expect(enqueueTranscriptionMock.mock.calls[0]).toHaveLength(2);
  });

  it("hands the FRESH url a paid rung resolved to the worker in the JOB DATA, never onto the row", async () => {
    const play = "https://v16m.tiktokcdn-us.com/abc123/video.mp4";
    loadReferenceVideoMediaMock.mockResolvedValue({
      ...VIDEO,
      mediaUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/7536363030020361527",
    });
    resolveTranscriptionBytesMock.mockResolvedValue({
      bytes: null,
      rung: "none",
      quotaRefusal: null,
      oversize: true,
      sourceUrl: play,
    });

    const res = await POST(makeReq({ videoId: "v1", referenceType: "TREND_VIDEO" }));

    expect(res.status).toBe(202);
    expect(enqueueTranscriptionMock).toHaveBeenCalledWith("v1", "TREND_VIDEO", {
      hintMediaUrl: play,
    });
    // The row is never written: no expiring CDN url leaks into videos-list,
    // reference snapshots, or URL-path enrichment, and a good stored
    // mediaUrl is never overwritten.
    expect(persistTranscriptMock).not.toHaveBeenCalled();
  });

  it("sends no hint when the oversize answer came from the row's own stored mediaUrl", async () => {
    resolveTranscriptionBytesMock.mockResolvedValue({
      bytes: null,
      rung: "none",
      quotaRefusal: null,
      oversize: true,
      sourceUrl: VIDEO.mediaUrl,
    });
    await POST(makeReq({ videoId: "v1" }));
    expect(enqueueTranscriptionMock).toHaveBeenCalledWith("v1", "PUBLIC_CREATOR_VIDEO");
    expect(enqueueTranscriptionMock.mock.calls[0]).toHaveLength(2);
  });

  it("finishes a pasted Instagram reel on the FIRST request when a fresh URL yields bytes", async () => {
    // The stored Instagram CDN mediaUrl is always expired by click time, so
    // rung 1 gives nothing and the fresh-URL rung is what produces the bytes.
    // Before this change the same case could only ever return 202.
    resolveTranscriptionBytesMock.mockResolvedValue({
      bytes: new ArrayBuffer(64),
      rung: "ig-rapidapi",
      quotaRefusal: null,
    });
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transcript: "fresh transcript" });
    expect(enqueueTranscriptionMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/transcribe — enqueue path", () => {
  it("enqueues, returns 202, and RELEASES the admission hold so the worker's own reservation isn't double-counted", async () => {
    resolveTranscriptionBytesMock.mockResolvedValue({ bytes: null, rung: "none", quotaRefusal: null }); // no inline bytes
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(202);
    expect(enqueueTranscriptionMock).toHaveBeenCalledWith("v1", "PUBLIC_CREATOR_VIDEO");

    // The route's reservation is only an ADMISSION CHECK (fail fast with 429
    // instead of queueing work that provably can't run). The worker books the
    // authoritative minutes right before its real Groq call, so holding the
    // route's reservation too would charge the day TWICE for one
    // transcription — halving the effective ceiling and manufacturing
    // "temporarily at capacity" denials out of an accounting error.
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it("releases the reservation when enqueueTranscription itself throws", async () => {
    resolveTranscriptionBytesMock.mockResolvedValue({ bytes: null, rung: "none", quotaRefusal: null });
    enqueueTranscriptionMock.mockRejectedValue(new Error("redis down"));
    await expect(POST(makeReq({ videoId: "v1" }))).rejects.toThrow("redis down");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * The dead-job branch is where the looter2 bug would otherwise reappear: the
 * WORKER is denied ASR budget, throws, BullMQ exhausts `attempts: 2` (both
 * retries hit the same exhausted budget), and the job lands in `failed`. All
 * that survives into this route is BullMQ's `failedReason` STRING — the typed
 * error is long gone — so without the marker token a budget denial would be
 * reported through the generic 502 "stop polling" contract, i.e. recorded
 * identically to "this video is permanently untranscribable".
 */
describe("POST /api/transcribe — a worker job that died on BUDGET is not a terminal failure", () => {
  function deadJob(failedReason: string) {
    return {
      getState: vi.fn().mockResolvedValue("failed"),
      failedReason,
      remove: vi.fn().mockResolvedValue(undefined),
    };
  }

  it("reports a budget-exhausted dead job as 429 asr_budget_exhausted, NOT 502", async () => {
    const retryAt = new Date(Date.UTC(2026, 6, 25));
    const job = deadJob(new AsrBudgetExhaustedError(retryAt).message);
    transcribeQueueGetJobMock.mockResolvedValue(job);

    const res = await POST(makeReq({ videoId: "v1" }));

    expect(res.status).toBe(429);
    expect(res.status).not.toBe(502); // the whole point
    const json = await res.json();
    expect(json.code).toBe("asr_budget_exhausted");
    expect(json.retryAt).toBeTruthy();
    // Never the language of permanent failure.
    expect(json.error).toContain("temporarily at capacity");
    expect(json.error).not.toMatch(/failed|unavailable/i);
    // The dead job is still cleared so a later POST can retry from scratch.
    expect(job.remove).toHaveBeenCalled();
    // And nothing was poisoned: no transcript written, no ASR attempted.
    expect(persistTranscriptMock).not.toHaveBeenCalled();
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
    expect(transcribeBufferWithGroqDetailedMock).not.toHaveBeenCalled();
  });

  it("still reports a GENUINE terminal failure as 502, in creator-facing words", async () => {
    const job = deadJob("yt-dlp could not download the video");
    transcribeQueueGetJobMock.mockResolvedValue(job);

    const res = await POST(makeReq({ videoId: "v1" }));

    expect(res.status).toBe(502);
    const json = await res.json();
    // Still the terminal "stop polling" shape — never the budget 429.
    expect(json.code).toBeUndefined();
    // The internal reason is no longer the message; the mapped copy is.
    expect(json.error).toBe(TRANSCRIBE_FAILURE_UNREACHABLE);
    expect(json.error).not.toContain("yt-dlp");
    // …but the failure stays diagnosable: the row id rides the body.
    expect(json.reference).toBe("v1");
  });

  /**
   * THE OWNER'S BUG, 2026-08-31. Pasting a real Instagram link into the
   * "Get the script from any link" panel rendered, as the entire error:
   *
   *     Video not found: cmti7epkg01bks5qait9jyghh
   *
   * The cuid is one of OUR row ids. It reached the screen because this branch
   * returned BullMQ's `failedReason` verbatim and the panel prints `error`
   * unchanged. The underlying job really did fail (a worker that could not see
   * that row), but a creator cannot act on a cuid and support cannot look up a
   * string that is only a message. Both halves are asserted here: the message
   * is words, and the id survives as a field.
   */
  it("never renders a raw `Video not found: <cuid>` as the user's message", async () => {
    const videoId = "cmti7epkg01bks5qait9jyghh";
    transcribeQueueGetJobMock.mockResolvedValue(
      deadJob(`Video not found: ${videoId}`),
    );

    const res = await POST(makeReq({ videoId }));

    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.error).toBe(TRANSCRIBE_FAILURE_NOT_FOUND);
    expect(json.error).not.toContain(videoId);
    expect(json.error).not.toMatch(/\bcm[a-z0-9]{20,}\b/); // no cuid, ever
    expect(json.reference).toBe(videoId);
  });

  /**
   * The same leak on a different reason. `checkTikTokDownloadBudget` throws
   * "tiktok-api23 download-endpoint quota exhausted for tier=…" — our vendor's
   * name and OUR billing tier, which no creator should ever be shown.
   */
  it("never leaks a vendor quota line to the user", async () => {
    transcribeQueueGetJobMock.mockResolvedValue(
      deadJob(
        "tiktok-api23 download-endpoint quota exhausted for tier=basic (resets 2026-09-01)",
      ),
    );

    const res = await POST(makeReq({ videoId: "v1" }));

    const json = await res.json();
    expect(res.status).toBe(502);
    expect(json.error).toBe(TRANSCRIBE_FAILURE_QUOTA);
    expect(json.error).not.toMatch(/tiktok-api23|tier=|rapidapi/i);
  });
});
