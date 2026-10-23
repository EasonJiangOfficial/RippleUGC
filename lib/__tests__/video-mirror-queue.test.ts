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
 * That same modelled semantic is what makes the COOLDOWN BUCKET testable. The
 * jobId is not static: "an existing jobId is a no-op" is keyed on the job's
 * hash key still existing in Redis, and `removeOnFail: { count: 500 }` retains
 * a job that exhausted its attempts — so a static id meant a failed video could
 * never be re-mirrored, no matter how long anyone waited. The id therefore
 * rotates on exactly the `MIRROR_FAILURE_COOLDOWN_MS` boundary that governs
 * retries, and both halves of that (stable within, fresh across) are asserted
 * below.
 *
 * Mocking style follows lib/__tests__/transcribe-queue.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/** One modelled job "in Redis" — its payload and its lifecycle state. */
interface JobRecord {
  data: unknown;
  state: "waiting" | "active" | "completed" | "failed";
}

/** Jobs "in Redis", keyed by jobId — shared by the mock Queue prototype. */
const stored = new Map<string, JobRecord>();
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
      // `state` models the half of that semantic which turns single-flight
      // into a dead end — a RETAINED terminal job (removeOnComplete /
      // removeOnFail keep the key) swallows the re-add exactly the same way a
      // still-waiting one does, but nothing will ever run it.
      if (!stored.has(jobId)) stored.set(jobId, { data, state: "waiting" });
      return {
        id: jobId,
        getState: async () => (stored.get(jobId) as JobRecord).state,
        remove: async () => {
          stored.delete(jobId);
        },
      };
    },
  );
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/inspiration/ask", () => ({}));

const { videoMirrorJobId, enqueueVideoMirror, VIDEO_MIRROR_FORCE_BUCKET_MS } =
  await import("@/lib/queue");
const { MIRROR_FAILURE_COOLDOWN_MS } = await import("@/lib/inspiration/video-mirror");

const CDN_URL = "https://scontent.cdninstagram.com/v/clip.mp4";

/** A time comfortably inside one cooldown bucket (not on a boundary). */
const T0 = Math.floor(1_800_000_000_000 / MIRROR_FAILURE_COOLDOWN_MS) * MIRROR_FAILURE_COOLDOWN_MS + 5_000;

beforeEach(() => {
  stored.clear();
  addShouldThrow = null;
  addShouldHang = false;
});

/**
 * The FORCED-retry id namespace — what makes the player's Retry button real.
 *
 * A `tiktok-mirror-failed` panel is shown for the whole 24h cooldown, and the
 * dominant cause of that failure is a TRANSIENT tiktok-api23 204 (measured
 * 2026-07-26: 5 of 6 posts whose resolve failed resolved fine within the next
 * minute). So Retry must be able to enqueue a genuinely new job — and the
 * cooldown-bucketed id CANNOT, because it is byte-identical to the retained
 * failed job's id and `add()` on an existing key is the documented silent
 * no-op. That is the exact trap this file already locks for the non-forced
 * path; these cases lock the escape hatch from it.
 */
describe("videoMirrorJobId — forced retries", () => {
  it("uses a SEPARATE id namespace, so a force can never collide with the retained failed job", () => {
    const normal = videoMirrorJobId("vid-1", "TREND_VIDEO", T0);
    const forced = videoMirrorJobId("vid-1", "TREND_VIDEO", T0, { force: true });
    expect(forced).not.toBe(normal);
    // A distinct PREFIX rather than merely a different bucket integer: two
    // bucket widths over the same clock can land on the same number, and a
    // collision here silently un-does the whole point.
    expect(forced).toContain("force-");
    expect(normal).not.toContain("force-");
  });

  it("still collapses button-mashing inside one force bucket into a single job", () => {
    const first = videoMirrorJobId("vid-1", "TREND_VIDEO", T0, { force: true });
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", T0 + 1_000, { force: true })).toBe(first);
    // T0 sits 5 s into its bucket (see its definition), so the last instant
    // still inside that bucket is -5_001 from the next boundary — the same
    // arithmetic the cooldown-bucket cases below use.
    expect(
      videoMirrorJobId("vid-1", "TREND_VIDEO", T0 + VIDEO_MIRROR_FORCE_BUCKET_MS - 5_001, {
        force: true,
      }),
    ).toBe(first);
  });

  it("rotates on the force bucket — far sooner than the 24h cooldown, which is the point", () => {
    const first = videoMirrorJobId("vid-1", "TREND_VIDEO", T0, { force: true });
    const later = videoMirrorJobId("vid-1", "TREND_VIDEO", T0 + VIDEO_MIRROR_FORCE_BUCKET_MS, {
      force: true,
    });
    expect(later).not.toBe(first);
    expect(VIDEO_MIRROR_FORCE_BUCKET_MS).toBeLessThan(MIRROR_FAILURE_COOLDOWN_MS);
  });

  it("enqueueVideoMirror({force}) actually stores a job the un-forced enqueue would have swallowed", async () => {
    const data = {
      videoId: "vid-1",
      source: "TREND_VIDEO" as const,
      pageUrl: "https://www.tiktok.com/@c/video/1",
      strategy: "yt-dlp" as const,
    };

    // A first, ordinary enqueue — this is the job that later failed and whose
    // key `removeOnFail` retained.
    await expect(enqueueVideoMirror(data)).resolves.toBe(true);
    expect(stored.size).toBe(1);

    // Retry WITHOUT force: the modelled BullMQ semantic makes this a no-op —
    // the button would appear to work and do nothing, for 24h.
    await enqueueVideoMirror(data);
    expect(stored.size).toBe(1);

    // Retry WITH force: a real second job.
    await expect(enqueueVideoMirror(data, { force: true })).resolves.toBe(true);
    expect(stored.size).toBe(2);
  });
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

  it("is IDENTICAL everywhere inside one cooldown window (single-flight is untouched)", () => {
    const start = videoMirrorJobId("vid-1", "TREND_VIDEO", T0);
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", T0 + 1)).toBe(start);
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", T0 + 60_000)).toBe(start);
    expect(
      videoMirrorJobId("vid-1", "TREND_VIDEO", T0 + MIRROR_FAILURE_COOLDOWN_MS - 5_001),
    ).toBe(start);
  });

  it("ROTATES at exactly the failure cooldown, so a retry-eligible play gets a fresh id", () => {
    // The bug this locks: `removeOnFail` retains a failed job's key, and
    // bullmq's add() on an existing key is a silent no-op (it never stores the
    // job and never pushes it onto wait). A static id therefore made the 24h
    // cooldown unreachable — the row's `videoMirrorAttemptedAt` aged out,
    // `shouldEnqueueVideoMirror` said yes forever, and every enqueue did
    // nothing. The id must change at the SAME instant the cooldown expires:
    // sooner would break burst dedup, later would leave a dead window.
    const before = videoMirrorJobId("vid-1", "TREND_VIDEO", T0);
    const boundary = T0 - 5_000 + MIRROR_FAILURE_COOLDOWN_MS;

    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", boundary - 1)).toBe(before);
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", boundary)).not.toBe(before);
  });

  it("keeps the video + source namespace intact across buckets", () => {
    const next = T0 + MIRROR_FAILURE_COOLDOWN_MS;
    // A rotated id must still not collide with another row's or table's id.
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", next)).not.toBe(
      videoMirrorJobId("vid-2", "TREND_VIDEO", next),
    );
    expect(videoMirrorJobId("vid-1", "TREND_VIDEO", next)).not.toBe(
      videoMirrorJobId("vid-1", "PUBLIC_CREATOR_VIDEO", next),
    );
  });
});

describe("videoMirrorJobId — the retained-failed-job dead end", () => {
  /**
   * Models the ACTUAL bullmq semantic that caused the bug: a job that failed
   * its last attempt stays in Redis under `removeOnFail: { count: 500 }`, and
   * `add()` with that same id returns successfully having done NOTHING.
   * `stored` here is that retention set.
   */
  function addWithDedup(jobId: string): "enqueued" | "silently-dropped" {
    if (stored.has(jobId)) return "silently-dropped";
    // A RETAINED FAILED job, which is the whole point of this helper: it is
    // what `removeOnFail: { count: 500 }` leaves in Redis, and it is what makes
    // the next `add()` with the same id a silent no-op.
    stored.set(jobId, { data: null, state: "failed" });
    return "enqueued";
  }

  it("re-enqueues a video whose earlier mirror job FAILED and was retained", () => {
    const failedAt = T0;
    const firstId = videoMirrorJobId("vid-dead", "TREND_VIDEO", failedAt);
    expect(addWithDedup(firstId)).toBe("enqueued");
    // The job fails twice and is retained — its key is still in Redis.

    // A play 1h later is still inside the cooldown; the route would not even
    // call this. But a play AFTER the cooldown must actually run something.
    const retryAt = failedAt + MIRROR_FAILURE_COOLDOWN_MS;
    const secondId = videoMirrorJobId("vid-dead", "TREND_VIDEO", retryAt);

    expect(secondId).not.toBe(firstId);
    expect(addWithDedup(secondId)).toBe("enqueued");
  });

  it("still drops a duplicate within the same window, retained job or not", () => {
    const id = videoMirrorJobId("vid-hot", "TREND_VIDEO", T0);
    expect(addWithDedup(id)).toBe("enqueued");
    expect(addWithDedup(videoMirrorJobId("vid-hot", "TREND_VIDEO", T0 + 1_000))).toBe(
      "silently-dropped",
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
    // The id carries the current cooldown bucket, so it is asserted through the
    // helper rather than hardcoded — see `videoMirrorJobId` for why a static id
    // is a bug, and the bucket tests above for the rotation contract.
    const jobId = videoMirrorJobId("vid-1", "TREND_VIDEO");
    expect(jobId).toMatch(/^video-mirror-TREND_VIDEO-vid-1-\d+$/);
    expect(stored.has(jobId)).toBe(true);
    expect(stored.get(jobId)?.data).toEqual({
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

describe("enqueueVideoMirror — a RETAINED TERMINAL job must never wedge a row", () => {
  /**
   * The production defect this locks (diagnosed 2026-08-23).
   *
   * Single-flight by deterministic jobId only holds while the retained job is
   * still WORK. Once it is `completed` or `failed` the key stays in Redis
   * (`removeOnComplete: { count: 200 }` / `removeOnFail: { count: 500 }`) and
   * re-adding that id does NOTHING — `add()` resolves, `enqueueVideoMirror`
   * returns `true`, no warning is logged, and no worker will ever see a job.
   *
   * That is only survivable when the terminal job also stamped the row's
   * `videoMirrorAttemptedAt`, because the play route then answers
   * `tiktok-mirror-failed` instead of `preparing`. A job can reach a retained
   * terminal state WITHOUT stamping anything:
   *
   *   - BullMQ's stalled checker fails the job itself past `maxStalledCount`
   *     and the processor never runs (recorded in production `SystemAlert`,
   *     source `worker/video-mirror`, code `WORKER_STALLED`);
   *   - `recordVideoMirrorOutcome`'s DB write fails and is swallowed by design.
   *
   * The row then has no key and no stamp, `shouldEnqueueVideoMirror` says yes
   * on every play, and every play lands on the dead key: the player is told
   * "Preparing this video…", polls its ~58 s ceiling against a job that does
   * not exist, and fails — for the rest of the 24 h id bucket. Retry cannot
   * escape it either, because the route's `retry=1` force path is gated on
   * `!shouldEnqueueVideoMirror(row)`, which is false here.
   */
  const data = {
    videoId: "vid-wedged",
    source: "TREND_VIDEO" as const,
    pageUrl: "https://www.tiktok.com/@c/video/1",
    strategy: "yt-dlp" as const,
  };

  it.each(["failed", "completed"] as const)(
    "replaces a retained %s job so the next play actually queues work",
    async (terminal) => {
      await expect(enqueueVideoMirror(data)).resolves.toBe(true);
      const jobId = [...stored.keys()][0];

      // The job reached a terminal state without the row ever being stamped.
      stored.get(jobId)!.state = terminal;

      await expect(enqueueVideoMirror(data)).resolves.toBe(true);

      // There must now be REAL pending work under that id — not a corpse.
      expect(stored.get(jobId)?.state).toBe("waiting");
    },
  );

  it("still single-flights a job that is genuinely in progress", async () => {
    for (const live of ["waiting", "active"] as const) {
      stored.clear();
      await enqueueVideoMirror(data);
      const jobId = [...stored.keys()][0];
      stored.get(jobId)!.state = live;

      await enqueueVideoMirror(data);

      expect(stored.size).toBe(1);
      expect(stored.get(jobId)?.state).toBe(live);
    }
  });
});
