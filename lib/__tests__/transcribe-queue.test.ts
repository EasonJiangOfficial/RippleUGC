/**
 * Tests for transcribeJobId / enqueueTranscription (lib/queue.ts).
 *
 * Proves the jobId contract that keeps client polling idempotent AND keeps
 * de-dup working across the deploy boundary:
 *   - PUBLIC_CREATOR_VIDEO (or omitted referenceType) emits the EXACT legacy
 *     `transcribe-<videoId>` shape — jobs already sitting in Redis before
 *     this change must still be found by the same id.
 *   - TREND_VIDEO gets a namespaced `transcribe-TREND_VIDEO-<videoId>` id so a
 *     TrendVideo row can never collide with a PublicCreatorVideo row that
 *     happens to share a cuid.
 *
 * Mocks the entire `bullmq` module (per lib/__tests__/cancel-warmup-jobs.test.ts)
 * so no real Redis connection is attempted.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { ReferenceVideoType } from "@prisma/client";

// ─── Mock BullMQ and Redis before importing lib/queue ────────────────────────

vi.mock("bullmq", () => {
  // Must use a plain function (not arrow) so `new Queue(...)` works.
  function Queue() {
    // No per-instance state: the mocks below live on the PROTOTYPE, so every
    // queue constructed by lib/queue.ts shares one `add` / `getJob`. Fine here
    // because only enqueueTranscription calls `add` — a future test in this
    // file that enqueues on another queue would see cross-talk and must give
    // that queue its own instance mocks first.
  }
  Queue.prototype.getJob = vi.fn();
  Queue.prototype.add = vi.fn();
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

// lib/queue imports @/lib/inspiration/ask for a type only, but mock it
// defensively anyway (mirrors cancel-warmup-jobs.test.ts).
vi.mock("@/lib/inspiration/ask", () => ({}));

// Dynamic import so the mocks above are in place first.
const { transcribeQueue, transcribeJobId, enqueueTranscription } =
  await import("@/lib/queue");

describe("transcribeJobId", () => {
  it('emits the exact legacy "transcribe-<videoId>" shape when referenceType is omitted', () => {
    expect(transcribeJobId("abc")).toBe("transcribe-abc");
  });

  it('emits the exact legacy shape for PUBLIC_CREATOR_VIDEO explicitly', () => {
    expect(transcribeJobId("abc", ReferenceVideoType.PUBLIC_CREATOR_VIDEO)).toBe(
      "transcribe-abc",
    );
  });

  it("emits a namespaced id for TREND_VIDEO, distinct from the legacy id", () => {
    const trendId = transcribeJobId("abc", ReferenceVideoType.TREND_VIDEO);
    expect(trendId).toBe("transcribe-TREND_VIDEO-abc");
    expect(trendId).not.toBe(transcribeJobId("abc"));
  });
});

describe("enqueueTranscription", () => {
  let addMock: Mock;

  beforeEach(() => {
    addMock = transcribeQueue.add as Mock;
    addMock.mockReset();
    addMock.mockResolvedValue(undefined);
  });

  it("enqueues with the legacy jobId and a payload byte-identical to the pre-change one", async () => {
    await enqueueTranscription("vid1");

    expect(addMock).toHaveBeenCalledWith(
      "transcribe-video",
      { videoId: "vid1", referenceType: undefined },
      { jobId: "transcribe-vid1" },
    );

    // `toHaveBeenCalledWith` treats { videoId } and { videoId, referenceType:
    // undefined } as equal, so it alone cannot prove the payload is unchanged.
    // What actually reaches Redis is the JSON, and a worker running the OLD
    // code must see exactly the old shape — assert on the serialization.
    const payload = addMock.mock.calls[0][1] as unknown;
    expect(JSON.stringify(payload)).toBe(JSON.stringify({ videoId: "vid1" }));
  });

  it("carries the route's resolved url as hintMediaUrl in the payload; the jobId stays deterministic", async () => {
    await enqueueTranscription("vid3", ReferenceVideoType.TREND_VIDEO, {
      hintMediaUrl: "https://v16m.tiktokcdn-us.com/abc123/video.mp4",
    });
    expect(addMock).toHaveBeenCalledWith(
      "transcribe-video",
      {
        videoId: "vid3",
        referenceType: ReferenceVideoType.TREND_VIDEO,
        hintMediaUrl: "https://v16m.tiktokcdn-us.com/abc123/video.mp4",
      },
      { jobId: "transcribe-TREND_VIDEO-vid3" },
    );
  });

  it("enqueues with the namespaced jobId and referenceType for TREND_VIDEO", async () => {
    await enqueueTranscription("vid2", ReferenceVideoType.TREND_VIDEO);

    expect(addMock).toHaveBeenCalledWith(
      "transcribe-video",
      { videoId: "vid2", referenceType: ReferenceVideoType.TREND_VIDEO },
      { jobId: "transcribe-TREND_VIDEO-vid2" },
    );
  });
});
