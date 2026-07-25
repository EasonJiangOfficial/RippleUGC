/**
 * Tests for videoMirrorJobId / enqueueVideoMirror (lib/queue.ts).
 *
 * This is where the SINGLE-FLIGHT guarantee lives. The owner's requirement is
 * that ten people clicking the same trending video within a minute produce ONE
 * download, not ten. Nothing in the route can enforce that on its own — all ten
 * requests read the same not-yet-mirrored row before any job finishes — so the
 * de-dup is BullMQ's "add() with an existing jobId is a no-op" semantics, keyed
 * by a deterministic per-video jobId.
 *
 * The `bullmq` mock below therefore MODELS that semantic (a Map keyed by jobId)
 * rather than just counting calls: a test that only asserted `add` was called
 * once would pass even if the jobId were random, which is precisely the bug.
 *
 * Mocking style follows lib/__tests__/transcribe-queue.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/** Jobs "in Redis", keyed by jobId — shared by the mock Queue prototype. */
const stored = new Map<string, unknown>();
let addShouldThrow: Error | null = null;
/**
 * When true, `add()` returns a promise that NEVER settles — which is exactly
 * what the real producer connection does during a Redis outage (it has no
 * `maxRetriesPerRequest` and leaves ioredis's offline queue enabled, so the
 * command is buffered across reconnect attempts rather than rejected).
 */
let addShouldHang = false;

vi.mock("bullmq", () => {
  // Must be a plain function (not an arrow) so `new Queue(...)` works.
  function Queue() {}
  Queue.prototype.getJob = vi.fn();
  Queue.prototype.add = vi.fn(
    async (_name: string, data: unknown, opts?: { jobId?: string }) => {
      if (addShouldThrow) throw addShouldThrow;
      if (addShouldHang) return new Promise(() => {});
      const jobId = opts?.jobId ?? `auto-${stored.size}`;
      // The real BullMQ behavior we depend on: an existing jobId is a no-op,
      // the already-queued job is returned and NOTHING new is enqueued.
      if (stored.has(jobId)) return { id: jobId };
      stored.set(jobId, data);
      return { id: jobId };
    },
  );
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/inspiration/ask", () => ({}));

const { videoMirrorJobId, enqueueVideoMirror } = await import("@/lib/queue");

const CDN_URL = "https://scontent.cdninstagram.com/v/clip.mp4";

beforeEach(() => {
  stored.clear();
  addShouldThrow = null;
  addShouldHang = false;
});

describe("videoMirrorJobId", () => {
  it("is stable for the same video + source", () => {
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO")).toBe(
      videoMirrorJobId("vid-1", "TREND_VIDEO"),
    );
  });

  it("namespaces by source so a shared cuid cannot pin one table's video to another's job", () => {
    expect(videoMirrorJobId("same", "TREND_VIDEO")).not.toBe(
      videoMirrorJobId("same", "PUBLIC_CREATOR_VIDEO"),
    );
  });
});

describe("enqueueVideoMirror — single flight", () => {
  it("enqueues one job with the deterministic jobId", async () => {
    const ok = await enqueueVideoMirror({
      videoId: "vid-1",
      source: "TREND_VIDEO",
      sourceUrl: CDN_URL,
    });

    expect(ok).toBe(true);
    expect(stored.size).toBe(1);
    expect(stored.has("video-mirror-TREND_VIDEO-vid-1")).toBe(true);
    expect(stored.get("video-mirror-TREND_VIDEO-vid-1")).toEqual({
      videoId: "vid-1",
      source: "TREND_VIDEO",
      sourceUrl: CDN_URL,
    });
  });

  it("collapses TEN concurrent plays of the same video into ONE queued job", async () => {
    await Promise.all(
      Array.from({ length: 10 }, () =>
        enqueueVideoMirror({
          videoId: "vid-hot",
          source: "TREND_VIDEO",
          sourceUrl: CDN_URL,
        }),
      ),
    );

    expect(stored.size).toBe(1);
  });

  it("still enqueues separately for two DIFFERENT videos", async () => {
    await enqueueVideoMirror({ videoId: "a", source: "TREND_VIDEO", sourceUrl: CDN_URL });
    await enqueueVideoMirror({ videoId: "b", source: "TREND_VIDEO", sourceUrl: CDN_URL });

    expect(stored.size).toBe(2);
  });
});

describe("enqueueVideoMirror — never breaks playback", () => {
  it("returns false instead of throwing when Redis is down", async () => {
    addShouldThrow = new Error("ECONNREFUSED");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // The route awaits this on the success path. If it threw, a Redis outage
    // would turn a perfectly good 302 into a 500 — the exact regression the
    // "mirror is a side-effect" rule exists to prevent.
    await expect(
      enqueueVideoMirror({ videoId: "vid-1", source: "TREND_VIDEO", sourceUrl: CDN_URL }),
    ).resolves.toBe(false);

    warn.mockRestore();
  });

  it("gives up rather than HANGING when Redis never answers", async () => {
    // Regression test for a real defect caught by the full suite: the first
    // implementation simply `await`ed `queue.add()`. A throwing Redis was
    // handled, but an UNREACHABLE one does not throw — ioredis buffers the
    // command and keeps retrying, so the promise stays pending and the awaited
    // enqueue held the playback response open until the request timed out.
    // "Playback must never regress into being slower" makes a hang strictly
    // worse than a dropped mirror, so the enqueue is now time-boxed.
    addShouldHang = true;
    vi.useFakeTimers();

    try {
      const pending = enqueueVideoMirror({
        videoId: "vid-1",
        source: "TREND_VIDEO",
        sourceUrl: CDN_URL,
      });

      // Nothing but the timeout can settle this — `add()` never will.
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
