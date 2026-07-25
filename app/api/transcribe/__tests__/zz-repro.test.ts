/**
 * ADVERSARIAL REPRO (verifier-owned, delete after): a budget denial that
 * happens on the WORKER (lib/transcription.ts's transcribeFromMedia) reaches
 * the client through the route's existing-job branch as a generic
 * 502 "job FAILED terminally — stop polling", with no machine-checkable code.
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
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
vi.mock("@/lib/queue", () => ({
  transcribeQueue: { getJob: transcribeQueueGetJobMock },
  transcribeJobId: (videoId: string) => `transcribe-${videoId}`,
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
  return { ...actual, reserveTranscriptionBudget: reserveTranscriptionBudgetMock };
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

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 19 });
  process.env.GROQ_API_KEY = "gsk_test";
  loadReferenceVideoMediaMock.mockResolvedValue({
    mediaUrl: null,
    postUrl: "https://www.instagram.com/reel/ABC123/",
    transcript: null,
  });
  findCachedTranscriptMock.mockResolvedValue(null);
});

describe("REPRO: worker-side budget denial surfaces as a terminal 502", () => {
  it("returns 502 with no machine-checkable code when the failed job's reason is the budget error", async () => {
    // What BullMQ stores after transcribeFromMedia throws AsrBudgetExhaustedError
    // twice (attempts: 2, fixed 5s backoff) while the day's budget is spent.
    const budgetErr = new AsrBudgetExhaustedError(
      new Date("2026-07-25T00:00:00.000Z"),
    );
    const removeMock = vi.fn().mockResolvedValue(undefined);
    transcribeQueueGetJobMock.mockResolvedValue({
      getState: async () => "failed",
      failedReason: budgetErr.message,
      remove: removeMock,
    });

    console.log("getJob mock returns:", await transcribeQueueGetJobMock());
    console.log("reserve mock returns:", await reserveTranscriptionBudgetMock().catch((e:any)=>"THREW "+e.name));
    const res = await POST(makeReq({ videoId: "v1" }));
    const json = await res.json();

    console.log("STATUS:", res.status, "BODY:", JSON.stringify(json));

    expect(res.status).toBe(502); // documented as "FAILED terminally. Stop polling."
    expect(json.code).toBeUndefined(); // NOT machine-distinguishable
    expect(json.retryAt).toBeUndefined();
    // The budget reserve gate never even runs on this path.
    expect(reserveTranscriptionBudgetMock).not.toHaveBeenCalled();
  });
});
