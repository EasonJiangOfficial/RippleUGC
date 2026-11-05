/**
 * `enqueueVideoMirrorWarm` — and the cross-queue interaction that is easy to
 * get silently wrong.
 *
 * The warm and live enqueues deliberately share `videoMirrorJobId`, so for the
 * same video they produce the SAME jobId string. That is safe only because
 * BullMQ namespaces every key by queue name (`bull:<queue>:<jobId>`). If the
 * two ever shared a queue, a warm job enqueued at ingest would make the user's
 * later play-click enqueue a silent no-op — `add()` with an existing jobId does
 * not run anything, it just XADDs a `duplicated` event (see the writeup on
 * `videoMirrorJobId` in lib/queue.ts). The user would then poll a "Preparing
 * this video…" spinner waiting on a paced, deprioritized warm job.
 *
 * The mock below is therefore keyed by (queueName, jobId), not by jobId alone —
 * a mock keyed only on jobId would pass while modelling exactly the bug.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/** Jobs "in Redis", keyed by `${queueName}::${jobId}` — the real key shape. */
const stored = new Map<string, { queue: string; data: unknown; opts: unknown }>();
let addShouldThrow: Error | null = null;
let addShouldHang = false;

vi.mock("bullmq", () => {
  function Queue(this: { name: string }, name: string) {
    this.name = name;
  }
  Queue.prototype.add = vi.fn(async function (
    this: { name: string },
    _jobName: string,
    data: unknown,
    opts?: { jobId?: string },
  ) {
    if (addShouldThrow) throw addShouldThrow;
    if (addShouldHang) return new Promise(() => {});
    const jobId = opts?.jobId ?? `auto-${stored.size}`;
    const key = `${this.name}::${jobId}`;
    if (stored.has(key)) return { id: jobId };
    stored.set(key, { queue: this.name, data, opts });
    return { id: jobId };
  });
  Queue.prototype.getJob = vi.fn();
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

const {
  enqueueVideoMirror,
  enqueueVideoMirrorWarm,
  videoMirrorJobId,
  VIDEO_MIRROR_WARM_QUEUE_NAME,
  VIDEO_MIRROR_WARM_PRIORITY,
} = await import("@/lib/queue");

const VIDEO = { videoId: "v1", source: "TREND_VIDEO" as const };
const TIKTOK = {
  ...VIDEO,
  pageUrl: "https://www.tiktok.com/@u/video/1",
  strategy: "yt-dlp" as const,
};

beforeEach(() => {
  stored.clear();
  addShouldThrow = null;
  addShouldHang = false;
  vi.clearAllMocks();
});

describe("enqueueVideoMirrorWarm", () => {
  it("stamps every warm job with warm:true and the warm budget tier", async () => {
    await enqueueVideoMirrorWarm(TIKTOK);
    const job = [...stored.values()][0];
    expect(job.data).toMatchObject({ warm: true, tier: "warm" });
  });

  it("puts warm jobs on the warm queue, at a non-zero priority", async () => {
    await enqueueVideoMirrorWarm(TIKTOK);
    const job = [...stored.values()][0];
    expect(job.queue).toBe(VIDEO_MIRROR_WARM_QUEUE_NAME);
    // Non-zero → the `prioritized` ZSET → drained only after `wait` is empty.
    expect(job.opts).toMatchObject({ priority: VIDEO_MIRROR_WARM_PRIORITY });
  });

  it("leaves live jobs unprioritized and untagged — byte-identical to before", async () => {
    await enqueueVideoMirror(TIKTOK);
    const job = [...stored.values()][0];
    expect(job.queue).toBe("inspiration-video-mirror");
    expect(job.data).not.toHaveProperty("warm");
    expect(job.data).not.toHaveProperty("tier");
    expect((job.opts as { priority?: number }).priority).toBeUndefined();
  });

  it("single-flights a burst of warm enqueues for the same video into ONE job", async () => {
    await Promise.all(Array.from({ length: 10 }, () => enqueueVideoMirrorWarm(TIKTOK)));
    expect(stored.size).toBe(1);
  });

  it("never throws and reports false when Redis rejects", async () => {
    addShouldThrow = new Error("redis down");
    await expect(enqueueVideoMirrorWarm(TIKTOK)).resolves.toBe(false);
  });

  it("never blocks longer than the enqueue timeout when Redis hangs", async () => {
    vi.useFakeTimers();
    addShouldHang = true;
    const p = enqueueVideoMirrorWarm(TIKTOK);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(p).resolves.toBe(false);
    vi.useRealTimers();
  });
});

describe("cross-queue independence — a pending warm job must not mute a real user", () => {
  it("a live enqueue still lands even when the SAME video is queued warm", async () => {
    // Ingest warms it…
    await enqueueVideoMirrorWarm(TIKTOK);
    expect(stored.size).toBe(1);

    // …then a user clicks play before the warm pool got to it.
    await enqueueVideoMirror(TIKTOK);

    // TWO jobs, one per queue. If these shared a queue the second add() would
    // have been a silent no-op and the user would poll a spinner forever.
    expect(stored.size).toBe(2);
    const queues = [...stored.values()].map((j) => j.queue).sort();
    expect(queues).toEqual([
      "inspiration-video-mirror",
      VIDEO_MIRROR_WARM_QUEUE_NAME,
    ]);
  });

  it("the shared jobId string really is identical — the queue name is what saves it", async () => {
    const now = Date.now();
    const id = videoMirrorJobId("v1", "TREND_VIDEO", now);
    await enqueueVideoMirrorWarm(TIKTOK);
    await enqueueVideoMirror(TIKTOK);
    // Same id, two distinct Redis key spaces.
    expect([...stored.keys()].sort()).toEqual(
      [`inspiration-video-mirror::${id}`, `${VIDEO_MIRROR_WARM_QUEUE_NAME}::${id}`].sort(),
    );
  });

  it("the live queue is unaffected by an arbitrarily deep warm backlog", async () => {
    for (let i = 0; i < 500; i++) {
      await enqueueVideoMirrorWarm({
        videoId: `w${i}`,
        source: "TREND_VIDEO",
        pageUrl: `https://www.tiktok.com/@u/video/${i}`,
        strategy: "yt-dlp",
      });
    }
    expect(stored.size).toBe(500);

    await enqueueVideoMirror(TIKTOK);
    const live = [...stored.values()].filter(
      (j) => j.queue === "inspiration-video-mirror",
    );
    expect(live).toHaveLength(1);
    expect((live[0].opts as { priority?: number }).priority).toBeUndefined();
  });
});

// Owner 2026-11-04: member posts are warmed ahead of the click (the
// member-video-warm cron). REPLACES the 2026-10-25 refusal.
describe("enqueueVideoMirrorWarm takes PLATFORM_POST", () => {
  it("lands on the WARM queue, flagged warm on the warm tier, under the deterministic jobId", async () => {
    await expect(
      enqueueVideoMirrorWarm({ videoId: "pp-1", source: "PLATFORM_POST", pageUrl: TIKTOK.pageUrl, strategy: "yt-dlp" }),
    ).resolves.toBe(true);
    const key = `${VIDEO_MIRROR_WARM_QUEUE_NAME}::${videoMirrorJobId("pp-1", "PLATFORM_POST", Date.now())}`;
    expect([...stored.keys()]).toEqual([key]);
    const job = stored.get(key)!;
    expect(job.data).toMatchObject({ videoId: "pp-1", source: "PLATFORM_POST", warm: true, tier: "warm" });
    expect((job.opts as { priority?: number }).priority).toBe(VIDEO_MIRROR_WARM_PRIORITY);
  });

  it("the live queue still takes a PLATFORM_POST job (the coach play path)", async () => {
    await expect(
      enqueueVideoMirror({ videoId: "pp-1", source: "PLATFORM_POST", pageUrl: TIKTOK.pageUrl, strategy: "yt-dlp" }),
    ).resolves.toBe(true);
    expect([...stored.keys()]).toEqual([
      `inspiration-video-mirror::${videoMirrorJobId("pp-1", "PLATFORM_POST", Date.now())}`,
    ]);
  });
});
