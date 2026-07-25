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
  requireSessionMock,
  checkRateLimitMock,
  transcribeQueueGetJobMock,
  enqueueTranscriptionMock,
  loadReferenceVideoMediaMock,
  persistTranscriptMock,
  downloadMediaBytesMock,
  transcribeBufferWithGroqMock,
  findCachedTranscriptMock,
  saveCachedTranscriptMock,
  reserveTranscriptionBudgetMock,
  releaseMock,
  reconcileMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
  transcribeQueueGetJobMock: vi.fn(),
  enqueueTranscriptionMock: vi.fn(),
  loadReferenceVideoMediaMock: vi.fn(),
  persistTranscriptMock: vi.fn(),
  downloadMediaBytesMock: vi.fn(),
  transcribeBufferWithGroqMock: vi.fn(),
  findCachedTranscriptMock: vi.fn(),
  saveCachedTranscriptMock: vi.fn(),
  reserveTranscriptionBudgetMock: vi.fn(),
  releaseMock: vi.fn(),
  reconcileMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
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
    downloadMediaBytes: downloadMediaBytesMock,
    transcribeBufferWithGroq: transcribeBufferWithGroqMock,
  };
});
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  findCachedTranscript: findCachedTranscriptMock,
  saveCachedTranscript: saveCachedTranscriptMock,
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
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
  transcribeQueueGetJobMock.mockResolvedValue(null);
  process.env.GROQ_API_KEY = "gsk_test";
  loadReferenceVideoMediaMock.mockResolvedValue({ ...VIDEO });
  findCachedTranscriptMock.mockResolvedValue(null);
  saveCachedTranscriptMock.mockResolvedValue(undefined);
  downloadMediaBytesMock.mockResolvedValue(new ArrayBuffer(8));
  transcribeBufferWithGroqMock.mockResolvedValue("fresh transcript");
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

    expect(transcribeBufferWithGroqMock).not.toHaveBeenCalled();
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
    expect(transcribeBufferWithGroqMock).not.toHaveBeenCalled();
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
    expect(transcribeBufferWithGroqMock).not.toHaveBeenCalled();
  });

  it("the ASR budget block happens AFTER the per-user rate limit passes, but BEFORE any ASR call/enqueue, and poisons nothing", async () => {
    reserveTranscriptionBudgetMock.mockRejectedValue(
      new AsrBudgetExhaustedError(new Date("2026-07-25T00:00:00.000Z")),
    );
    await POST(makeReq({ videoId: "v1" }));
    expect(checkRateLimitMock).toHaveBeenCalledTimes(1); // rate limit DID run
    expect(downloadMediaBytesMock).not.toHaveBeenCalled();
    expect(transcribeBufferWithGroqMock).not.toHaveBeenCalled();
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

  it("a genuine inline ASR failure releases the reservation and keeps the 502 shape UNCHANGED", async () => {
    transcribeBufferWithGroqMock.mockRejectedValue(new Error("groq blew up"));
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.error).toBe("Transcription failed: groq blew up");
    expect(json.code).toBeUndefined();
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(saveCachedTranscriptMock).not.toHaveBeenCalled();
    expect(persistTranscriptMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/transcribe — enqueue path", () => {
  it("enqueues and returns 202 without releasing the reservation on success", async () => {
    downloadMediaBytesMock.mockResolvedValue(null); // no inline bytes
    const res = await POST(makeReq({ videoId: "v1" }));
    expect(res.status).toBe(202);
    expect(enqueueTranscriptionMock).toHaveBeenCalledWith("v1", "PUBLIC_CREATOR_VIDEO");
    expect(releaseMock).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it("releases the reservation when enqueueTranscription itself throws", async () => {
    downloadMediaBytesMock.mockResolvedValue(null);
    enqueueTranscriptionMock.mockRejectedValue(new Error("redis down"));
    await expect(POST(makeReq({ videoId: "v1" }))).rejects.toThrow("redis down");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
