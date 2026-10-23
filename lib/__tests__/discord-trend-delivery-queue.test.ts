/**
 * Tests for discordTrendDeliveryJobId / enqueueTrendDelivery (lib/queue.ts).
 *
 * E-1 (Discord silent failures): `enqueueTrendDelivery` used `jobId =
 * deliveryId` on a queue with `removeOnComplete/removeOnFail: { count: 500 }`.
 * The "deliver" job runs a persist-and-end state machine (deliver.ts): a
 * 429/5xx sets `nextAttemptAt` and the job COMPLETES cleanly (it never
 * throws), so BullMQ retains that jobId in the completed set. A later
 * `add()` with the SAME id is a silent no-op (bullmq's `addStandardJob`
 * script only XADDs a `duplicated` event and returns — see
 * `videoMirrorJobId`'s doc comment in lib/queue.ts for the verbatim source
 * reference). That broke BOTH the every-5-minute resume cron
 * (worker/trending-drops.ts#runTrendingDropResumeSweep) AND the admin/brand
 * "Retry now" routes: `{success:true}`, and nothing ever runs again for that
 * delivery.
 *
 * The fix mirrors `videoMirrorJobId` exactly: a cooldown-bucketed id, so a
 * re-enqueue from a LATER point in time (the next resume-sweep tick) gets a
 * fresh id instead of colliding with the retained one.
 *
 * Mocking style follows lib/__tests__/video-mirror-queue.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

/** Jobs "in Redis", keyed by jobId — shared by the mock Queue prototype. */
const stored = new Map<string, unknown>();

vi.mock("bullmq", () => {
  // Must be a plain function (not an arrow) so `new Queue(...)` works.
  function Queue() {}
  Queue.prototype.add = vi.fn(
    async (_name: string, data: unknown, opts?: { jobId?: string }) => {
      const jobId = opts?.jobId ?? `auto-${stored.size}`;
      // The real BullMQ behavior this bug depended on: an existing jobId is
      // a no-op — the already-queued (or already-retained-completed) job is
      // returned and NOTHING new is enqueued.
      if (stored.has(jobId)) return { id: jobId };
      stored.set(jobId, data);
      return { id: jobId };
    },
  );
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/inspiration/ask", () => ({}));
vi.mock("@/lib/inspiration/video-mirror", () => ({
  MIRROR_FAILURE_COOLDOWN_MS: 24 * 60 * 60 * 1000,
}));

const {
  enqueueTrendDelivery,
  discordTrendDeliveryJobId,
  TREND_DELIVERY_RETRY_BUCKET_MS,
} = await import("@/lib/queue");

/** A time comfortably inside one retry bucket (not on a boundary). */
const T0 =
  Math.floor(1_800_000_000_000 / TREND_DELIVERY_RETRY_BUCKET_MS) *
    TREND_DELIVERY_RETRY_BUCKET_MS +
  5_000;

beforeEach(() => {
  stored.clear();
});

describe("discordTrendDeliveryJobId", () => {
  it("is stable for the same delivery within one retry bucket", () => {
    const start = discordTrendDeliveryJobId("del-1", T0);
    expect(discordTrendDeliveryJobId("del-1", T0 + 1_000)).toBe(start);
    expect(
      discordTrendDeliveryJobId("del-1", T0 + TREND_DELIVERY_RETRY_BUCKET_MS - 5_001),
    ).toBe(start);
  });

  it("rotates at exactly the retry bucket boundary", () => {
    const before = discordTrendDeliveryJobId("del-1", T0);
    const boundary = T0 - 5_000 + TREND_DELIVERY_RETRY_BUCKET_MS;
    expect(discordTrendDeliveryJobId("del-1", boundary - 1)).toBe(before);
    expect(discordTrendDeliveryJobId("del-1", boundary)).not.toBe(before);
  });

  it("uses a separate force- namespace, distinct from the normal bucket id", () => {
    const normal = discordTrendDeliveryJobId("del-1", T0);
    const forced = discordTrendDeliveryJobId("del-1", T0, { force: true });
    expect(forced).not.toBe(normal);
    expect(forced).toContain("force-");
    expect(normal).not.toContain("force-");
  });

  it("namespaces by deliveryId so two different deliveries never collide", () => {
    expect(discordTrendDeliveryJobId("del-1", T0)).not.toBe(
      discordTrendDeliveryJobId("del-2", T0),
    );
  });
});

describe("enqueueTrendDelivery — the resume-cron self-heal (E-1)", () => {
  it("RED-PROOF: a re-enqueue for a delivery whose earlier job completed (429/5xx, retained by removeOnComplete) actually runs a new job on the next resume-sweep tick", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    await enqueueTrendDelivery("del-1");
    expect(stored.size).toBe(1);

    // Simulate the resume cron's next tick, a full retry-bucket later — the
    // same situation as the every-5-minute cron re-enqueueing a RETRYABLE
    // row whose earlier "deliver" job persisted nextAttemptAt and completed.
    vi.setSystemTime(T0 + TREND_DELIVERY_RETRY_BUCKET_MS);
    await enqueueTrendDelivery("del-1");

    // With a static `jobId = deliveryId`, this would still be size 1 — the
    // retained completed job silently swallows the re-enqueue and the
    // delivery never advances. The fix must make this a genuinely new job.
    expect(stored.size).toBe(2);

    vi.useRealTimers();
  });

  it("still collapses a duplicate enqueue within the SAME bucket (single-flight preserved)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    await enqueueTrendDelivery("del-1");
    await enqueueTrendDelivery("del-1");
    expect(stored.size).toBe(1);
    vi.useRealTimers();
  });

  it("enqueueTrendDelivery({force}) gets a job the un-forced call would have swallowed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    await enqueueTrendDelivery("del-1");
    expect(stored.size).toBe(1);

    // Same instant, no force: the retry-bucket id is unchanged — this is the
    // exact trap an admin's "Retry now" click can land in if it happens
    // inside the same 5-minute window as the block.
    await enqueueTrendDelivery("del-1");
    expect(stored.size).toBe(1);

    // Forced: a real second job, even at the identical instant.
    await enqueueTrendDelivery("del-1", { force: true });
    expect(stored.size).toBe(2);

    vi.useRealTimers();
  });
});
