/**
 * Pre-warm on paste (lib/inspiration/prewarm-transcription.ts).
 *
 * The ONLY thing that makes starting work the user has not asked for safe is
 * that it passes the same gates as an explicit POST /api/transcribe, in the
 * same order and with the same keys. A paste able to transcribe outside the
 * per-user hourly limit or the shared daily ASR budget would be a way to get
 * free ASR by pasting instead of clicking. Each gate is asserted below, along
 * with the free short-circuits that stop it wasting a job on cached media.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ReferenceVideoType } from "@prisma/client";

const {
  checkRateLimitMock,
  loadReferenceVideoMediaMock,
  findCachedTranscriptMock,
  reserveTranscriptionBudgetMock,
  enqueueTranscriptionMock,
  releaseMock,
} = vi.hoisted(() => ({
  checkRateLimitMock: vi.fn(),
  loadReferenceVideoMediaMock: vi.fn(),
  findCachedTranscriptMock: vi.fn(),
  reserveTranscriptionBudgetMock: vi.fn(),
  enqueueTranscriptionMock: vi.fn(),
  releaseMock: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
vi.mock("@/lib/transcription", () => ({
  loadReferenceVideoMedia: loadReferenceVideoMediaMock,
}));
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  findCachedTranscript: findCachedTranscriptMock,
}));
vi.mock("@/lib/transcribe-budget", () => ({
  reserveTranscriptionBudget: reserveTranscriptionBudgetMock,
}));
vi.mock("@/lib/queue", () => ({ enqueueTranscription: enqueueTranscriptionMock }));

import { prewarmTranscription } from "@/lib/inspiration/prewarm-transcription";

const POST_URL = "https://www.instagram.com/reel/Cabc123/";

const run = () =>
  prewarmTranscription("v1", ReferenceVideoType.PUBLIC_CREATOR_VIDEO, "user-1");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GROQ_API_KEY = "gsk_test";
  loadReferenceVideoMediaMock.mockResolvedValue({
    mediaUrl: null,
    postUrl: POST_URL,
    transcript: null,
  });
  findCachedTranscriptMock.mockResolvedValue(null);
  releaseMock.mockResolvedValue(undefined);
  reserveTranscriptionBudgetMock.mockResolvedValue({
    release: releaseMock,
    reconcile: vi.fn(),
  });
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 19 });
  enqueueTranscriptionMock.mockResolvedValue(undefined);
});

describe("prewarmTranscription", () => {
  it("queues the job so the user's click is a cache hit", async () => {
    await run();
    expect(enqueueTranscriptionMock).toHaveBeenCalledWith(
      "v1",
      ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
    );
    // Admission hold only — the worker books the authoritative minutes, so
    // holding this one too would charge the day twice for one transcription.
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("spends the SAME per-user hourly key an explicit request spends", async () => {
    await run();
    expect(checkRateLimitMock).toHaveBeenCalledWith("transcribe:user-1", {
      maxRequests: 20,
      windowSec: 3600,
    });
  });

  it("does not pre-warm past the per-user hourly limit", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, remaining: 0 });
    await run();
    expect(reserveTranscriptionBudgetMock).not.toHaveBeenCalled();
    expect(enqueueTranscriptionMock).not.toHaveBeenCalled();
  });

  it("does not pre-warm when the shared daily ASR budget is spent", async () => {
    reserveTranscriptionBudgetMock.mockRejectedValue(
      new Error("asr budget exhausted"),
    );
    await expect(run()).resolves.toBeUndefined();
    expect(enqueueTranscriptionMock).not.toHaveBeenCalled();
  });

  it("does nothing for a row that already has a transcript", async () => {
    loadReferenceVideoMediaMock.mockResolvedValue({
      mediaUrl: null,
      postUrl: POST_URL,
      transcript: "already done",
    });
    await run();
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(enqueueTranscriptionMock).not.toHaveBeenCalled();
  });

  it("does nothing when the cross-table cache already holds the transcript", async () => {
    findCachedTranscriptMock.mockResolvedValue({ transcript: "cached" });
    await run();
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(enqueueTranscriptionMock).not.toHaveBeenCalled();
  });

  it("swallows an enqueue failure — a pre-warm never surfaces to the user", async () => {
    enqueueTranscriptionMock.mockRejectedValue(new Error("redis down"));
    await expect(run()).resolves.toBeUndefined();
    // The hold is still refunded on the way out.
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
