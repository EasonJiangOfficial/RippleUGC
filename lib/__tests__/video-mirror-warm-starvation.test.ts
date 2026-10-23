/**
 * THE starvation test: a user clicking play must be served at least as fast as
 * today, even while a large backfill is draining.
 *
 * This is the single most important correctness property of warm mirroring, and
 * it is the one that is easiest to get wrong in a way that looks right. The
 * tempting fix — give warm jobs a low BullMQ priority on the existing queue —
 * genuinely does fix the FETCH order, and a test that only asserted "the live
 * job is fetched before the warm ones" would pass on that design while the real
 * system got SLOWER for users. So this file models what actually determines
 * latency: SLOT OCCUPANCY.
 *
 * ## The BullMQ semantics being modelled (verified in the shipped Lua)
 *
 * bullmq 5.81.2, dist/cjs/scripts/moveToActive-11.js:
 *
 *     local jobId = rcall("RPOPLPUSH", waitKey, activeKey)
 *     ...
 *     if jobId then prepareJobForProcessing(...)
 *     else jobId = moveJobFromPrioritizedToActive(KEYS[3], activeKey, KEYS[10]) end
 *
 * An UNPRIORITIZED job lands on the `wait` LIST and is drained STRICTLY BEFORE
 * anything in the `prioritized` ZSET; within `prioritized`, lower numbers first
 * (BaseJobOptions.priority: "`0` means no explicit priority, and jobs with no
 * explicit priority are processed BEFORE prioritized jobs"). `enqueueVideoMirror`
 * passes no priority, so every live play is already unprioritized.
 *
 * The simulator below reproduces exactly that, plus the thing priority cannot
 * touch: a job already in a slot runs to completion. That is what makes the
 * SHARED-pool control case fail — and a control that fails is the only reason
 * to believe the passing case means anything.
 */
import { describe, it, expect, vi } from "vitest";

// lib/queue.ts constructs Queues at import time, which would open real Redis
// connections. Same mocking posture as lib/__tests__/video-mirror-queue.test.ts.
vi.mock("bullmq", () => {
  function Queue() {}
  Queue.prototype.add = vi.fn(async () => ({ id: "x" }));
  Queue.prototype.getJob = vi.fn();
  return { Queue };
});
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

const { VIDEO_MIRROR_WARM_PRIORITY, VIDEO_MIRROR_WARM_QUEUE_NAME } =
  await import("@/lib/queue");

// ─── A minimal, faithful model of BullMQ fetch + a worker's slots ───────────

interface SimJob {
  readonly id: string;
  readonly kind: "warm" | "live";
  /** 0 === unprioritized === the `wait` list. */
  readonly priority: number;
  /** How long this job holds a slot, in virtual ms. */
  readonly duration: number;
}

/** One BullMQ queue: an unprioritized FIFO list plus a prioritized ZSET. */
class SimQueue {
  private readonly wait: SimJob[] = [];
  private readonly prioritized: SimJob[] = [];

  add(job: SimJob): void {
    if (job.priority > 0) this.prioritized.push(job);
    else this.wait.push(job);
  }

  /** `moveToActive`: drain `wait` first, then the lowest-priority-number job. */
  next(): SimJob | undefined {
    if (this.wait.length > 0) return this.wait.shift();
    if (this.prioritized.length === 0) return undefined;
    this.prioritized.sort((a, b) => a.priority - b.priority);
    return this.prioritized.shift();
  }

  get depth(): number {
    return this.wait.length + this.prioritized.length;
  }
}

interface SimPool {
  readonly queue: SimQueue;
  readonly concurrency: number;
  /** Occupied slots: virtual ms at which each frees. */
  readonly busyUntil: number[];
}

function pool(concurrency: number): SimPool {
  return { queue: new SimQueue(), concurrency, busyUntil: [] };
}

/**
 * Run every pool to completion on a virtual clock, recording when each job
 * STARTED. Returns id → start time.
 *
 * `enqueueAt` lets a test drop a live job in after the backfill is already
 * queued and (crucially) already occupying slots.
 */
function simulate(
  pools: readonly SimPool[],
  later: readonly { at: number; poolIndex: number; job: SimJob }[] = [],
): Map<string, number> {
  const startedAt = new Map<string, number>();
  const pendingEvents = [...later].sort((a, b) => a.at - b.at);
  let clock = 0;

  for (let guard = 0; guard < 100_000; guard++) {
    // Deliver any enqueue events that are due.
    while (pendingEvents.length > 0 && pendingEvents[0].at <= clock) {
      const ev = pendingEvents.shift()!;
      pools[ev.poolIndex].queue.add(ev.job);
    }

    // Fill every free slot in every pool.
    let dispatched = false;
    for (const p of pools) {
      // Free finished slots.
      for (let i = p.busyUntil.length - 1; i >= 0; i--) {
        if (p.busyUntil[i] <= clock) p.busyUntil.splice(i, 1);
      }
      while (p.busyUntil.length < p.concurrency) {
        const job = p.queue.next();
        if (!job) break;
        startedAt.set(job.id, clock);
        p.busyUntil.push(clock + job.duration);
        dispatched = true;
      }
    }
    if (dispatched) continue;

    // Nothing runnable now — advance to the next interesting instant.
    const nextFree = pools
      .flatMap((p) => p.busyUntil)
      .filter((t) => t > clock)
      .sort((a, b) => a - b)[0];
    const nextEvent = pendingEvents[0]?.at;
    const candidates = [nextFree, nextEvent].filter(
      (t): t is number => typeof t === "number" && t > clock,
    );
    if (candidates.length === 0) break;
    clock = Math.min(...candidates);
  }

  return startedAt;
}

/**
 * A TikTok mirror job's realistic slot-hold time. Since #1101 a job makes up to
 * five in-process resolve attempts (~0.43 s each) with ~1.2 s decorrelating
 * gaps, then downloads the bytes — so the worst case is ~7 s of blocking wait
 * plus the transfer. This is the number that makes head-of-line blocking matter.
 */
const TIKTOK_JOB_MS = 8_000;

const BACKFILL_SIZE = 500;

function backfillJobs(): SimJob[] {
  return Array.from({ length: BACKFILL_SIZE }, (_, i) => ({
    id: `warm-${i}`,
    kind: "warm" as const,
    priority: VIDEO_MIRROR_WARM_PRIORITY,
    duration: TIKTOK_JOB_MS,
  }));
}

const LIVE_JOB: SimJob = {
  id: "live-play",
  kind: "live",
  // `enqueueVideoMirror` passes no priority — this is the real value.
  priority: 0,
  duration: TIKTOK_JOB_MS,
};

describe("warm mirror starvation prevention", () => {
  it("SHIPPED DESIGN (separate queues): a live play starts immediately behind a 500-job backfill", () => {
    const livePool = pool(4); // worker/video-mirror.ts
    const warmPool = pool(2); // worker/video-mirror.ts warm pool

    for (const job of backfillJobs()) warmPool.queue.add(job);

    // The user clicks play well after the backfill has saturated the warm pool.
    const started = simulate([livePool, warmPool], [
      { at: 3_000, poolIndex: 0, job: LIVE_JOB },
    ]);

    // ZERO queueing delay: the live pool's 4 slots are structurally incapable
    // of holding warm work, so the job starts the instant it is enqueued.
    expect(started.get("live-play")).toBe(3_000);

    // And it is genuinely ahead of the backlog: at that instant only the warm
    // pool's 2 slots have started, so 498 warm jobs are still waiting.
    const warmStartedByThen = [...started.entries()].filter(
      ([id, t]) => id.startsWith("warm-") && t <= 3_000,
    ).length;
    expect(warmStartedByThen).toBe(2);
  });

  it("CONTROL — a shared pool starves the same live play even WITH correct priority", () => {
    // This is the design this feature deliberately did NOT ship: one queue, one
    // worker at concurrency 4, warm jobs correctly deprioritized. The fetch
    // order is right and it still loses, because priority cannot evict a job
    // that already holds a slot.
    const shared = pool(4);
    for (const job of backfillJobs()) shared.queue.add(job);

    const started = simulate([shared], [{ at: 3_000, poolIndex: 0, job: LIVE_JOB }]);

    // The live job is fetched BEFORE every remaining warm job (priority works!)
    // …but it still cannot start until one of the 4 occupied slots frees.
    expect(started.get("live-play")).toBe(TIKTOK_JOB_MS);
    expect(started.get("live-play")!).toBeGreaterThan(3_000);

    // The delay is the regression this test exists to forbid: 5 s of added
    // latency on top of the ~10.3 s first-play path #1101 just bought.
    const shippedDelay = 0;
    const sharedDelay = started.get("live-play")! - 3_000;
    expect(sharedDelay).toBeGreaterThan(shippedDelay);
    expect(sharedDelay).toBe(5_000);
  });

  it("CONTROL — a shared pool with NO priority is worse still: the live play waits for the whole backlog", () => {
    // The naive version: warm jobs enqueued unprioritized onto the live queue.
    // They land on the same `wait` FIFO, so the live play is behind all 500.
    const shared = pool(4);
    for (const job of backfillJobs()) {
      shared.queue.add({ ...job, priority: 0 });
    }

    const started = simulate([shared], [{ at: 3_000, poolIndex: 0, job: LIVE_JOB }]);

    // 500 jobs, 4 at a time, 8 s each = 1,000 s of backlog ahead of the user.
    expect(started.get("live-play")).toBe((BACKFILL_SIZE / 4) * TIKTOK_JOB_MS);
    expect(started.get("live-play")!).toBeGreaterThan(900_000);
  });

  it("the warm pool's depth never affects live-play start time (property over many depths)", () => {
    for (const depth of [0, 1, 10, 500, 5_000]) {
      const livePool = pool(4);
      const warmPool = pool(2);
      for (let i = 0; i < depth; i++) {
        warmPool.queue.add({
          id: `warm-${i}`,
          kind: "warm",
          priority: VIDEO_MIRROR_WARM_PRIORITY,
          duration: TIKTOK_JOB_MS,
        });
      }
      const started = simulate([livePool, warmPool], [
        { at: 1_000, poolIndex: 0, job: LIVE_JOB },
      ]);
      expect(started.get("live-play")).toBe(1_000);
    }
  });

  it("four concurrent live plays all start immediately behind a full backfill", () => {
    // The live worker's concurrency is 4; all four must be servable at once
    // even with the warm pool saturated, otherwise the backfill has quietly
    // reduced the live pool's effective width.
    const livePool = pool(4);
    const warmPool = pool(2);
    for (const job of backfillJobs()) warmPool.queue.add(job);

    const plays = Array.from({ length: 4 }, (_, i) => ({
      at: 3_000,
      poolIndex: 0,
      job: { ...LIVE_JOB, id: `live-${i}` },
    }));
    const started = simulate([livePool, warmPool], plays);

    for (let i = 0; i < 4; i++) {
      expect(started.get(`live-${i}`)).toBe(3_000);
    }
  });

  it("the constants the design depends on are the ones the queue module exports", () => {
    // Guards against a later refactor silently merging the queues or zeroing
    // the priority — either would invalidate every assertion above.
    expect(VIDEO_MIRROR_WARM_QUEUE_NAME).toBe("inspiration-video-mirror-warm");
    expect(VIDEO_MIRROR_WARM_QUEUE_NAME).not.toBe("inspiration-video-mirror");
    // Non-zero === lands in the `prioritized` ZSET === drained after `wait`.
    expect(VIDEO_MIRROR_WARM_PRIORITY).toBeGreaterThan(0);
  });
});
