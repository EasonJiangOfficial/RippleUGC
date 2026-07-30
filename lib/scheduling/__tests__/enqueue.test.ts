/**
 * lib/scheduling/__tests__/enqueue.test.ts
 *
 * Pins the exact contract of `enqueueScheduledPublish` — the function that
 * replaced three hand-rolled copies of the "this post will publish" sequence.
 *
 * Every assertion here is a property the pre-refactor inline code had, and
 * getting any of them wrong is a silent production failure rather than an
 * error:
 *   • the jobId FORMAT (`post-<id>-<epochMs>`) is what makes a stale delayed
 *     job harmless — the worker aborts when `job.id !== post.publishJobId`;
 *   • the publishJobId write must land BEFORE `postQueue.add`, or a zero-delay
 *     job can be picked up before the row knows its own job id and abort;
 *   • the delay must CLAMP at 0 rather than go negative;
 *   • `enqueuePostReminder` must NOT be wrapped in `.catch` (all three call
 *     sites let a Redis blip propagate to their own outer try/catch, AFTER the
 *     publish job is already queued — that is what the drive-slot-fill
 *     "publish job goes stale" test depends on).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const order = vi.hoisted(() => ({ calls: [] as string[] }));

const db = vi.hoisted(() => ({
  scheduledPost: { update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const queue = vi.hoisted(() => ({
  add: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queue.add },
  enqueuePostReminder: queue.enqueuePostReminder,
}));

// The destination resolver is a pure function; it is mocked here ONLY so the
// fail-closed branch is reachable. Its real (inert) behaviour is pinned
// separately in ./destination.test.ts against the unmocked module.
const dest = vi.hoisted(() => ({
  resolve: vi.fn<() => "PUBLISH_QUEUE" | "EXTERNAL_SHEET">(() => "PUBLISH_QUEUE"),
}));
vi.mock("../destination", () => ({
  resolvePublishDestination: () => dest.resolve(),
}));

import { enqueueScheduledPublish } from "../enqueue";
import type { ScheduleIntent } from "../types";

const NOW = new Date("2026-08-01T12:00:00.000Z").getTime();
const SCHEDULED = new Date("2026-08-01T14:00:00.000Z"); // NOW + 2h

const INTENT: ScheduleIntent = {
  origin: "CREATOR_API",
  userId: "user-1",
  campaignId: "camp-1",
  hasVideo: true,
  hasTargets: true,
  willPublish: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  order.calls.length = 0;
  dest.resolve.mockReturnValue("PUBLISH_QUEUE");
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  db.scheduledPost.update.mockImplementation(async () => {
    order.calls.push("update");
    return {};
  });
  queue.add.mockImplementation(async () => {
    order.calls.push("queue.add");
    return {};
  });
  queue.enqueuePostReminder.mockImplementation(async () => {
    order.calls.push("reminder");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("enqueueScheduledPublish — the collapsed enqueue sequence", () => {
  it("mints post-<id>-<epochMs>, persists it, then enqueues with that jobId", async () => {
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });

    const expectedJobId = `post-post-1-${NOW}`;
    expect(result.jobId).toBe(expectedJobId);

    expect(db.scheduledPost.update).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.update.mock.calls[0][0]).toEqual({
      where: { id: "post-1" },
      data: { publishJobId: expectedJobId },
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: 2 * 60 * 60 * 1000, jobId: expectedJobId },
    ]);
  });

  it("writes publishJobId BEFORE adding the queue job, and reminds last", async () => {
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(order.calls).toEqual(["update", "queue.add", "reminder"]);
  });

  it("clamps the delay to 0 for an already-past scheduledAt (never negative)", async () => {
    const past = new Date(NOW - 60_000);
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: past,
      intent: INTENT,
    });
    expect(result.delayMs).toBe(0);
    expect(queue.add.mock.calls[0][2]).toEqual({
      delay: 0,
      jobId: `post-post-1-${NOW}`,
    });
  });

  it("passes (postId, scheduledAt) to enqueuePostReminder", async () => {
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(queue.enqueuePostReminder).toHaveBeenCalledTimes(1);
    expect(queue.enqueuePostReminder.mock.calls[0]).toEqual([
      "post-1",
      SCHEDULED,
    ]);
  });

  it("does NOT swallow a reminder failure — it propagates AFTER the job is queued", async () => {
    queue.enqueuePostReminder.mockRejectedValueOnce(new Error("redis blip"));

    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
      }),
    ).rejects.toThrow("redis blip");

    // The publish job WAS enqueued and the row WAS stamped — the caller's
    // rollback (nulling publishJobId) is what makes that job go stale.
    expect(db.scheduledPost.update).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("runs afterEnqueue LAST, with the enqueued job, and propagates its failure", async () => {
    const after = vi.fn(async () => {
      order.calls.push("after");
    });
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
      afterEnqueue: after,
    });

    expect(order.calls).toEqual(["update", "queue.add", "reminder", "after"]);
    expect(after).toHaveBeenCalledWith(result);
    expect(result).toEqual({
      postId: "post-1",
      jobId: `post-post-1-${NOW}`,
      scheduledAt: SCHEDULED,
      delayMs: 2 * 60 * 60 * 1000,
    });
  });

  it("propagates an afterEnqueue rejection (matches the pre-refactor inline await)", async () => {
    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
        afterEnqueue: async () => {
          throw new Error("warmup mint failed");
        },
      }),
    ).rejects.toThrow("warmup mint failed");
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("omitting afterEnqueue enqueues nothing extra", async () => {
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(order.calls).toEqual(["update", "queue.add", "reminder"]);
  });
});

describe("enqueueScheduledPublish — destination seam", () => {
  it("refuses (throws, writes nothing, enqueues nothing) for a destination with no delivery path", async () => {
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");

    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
      }),
    ).rejects.toThrow(/not implemented/i);

    // FAIL-CLOSED, and specifically not half-done: the row keeps its previous
    // publishJobId and no job exists. A post routed to a destination we cannot
    // yet deliver to must never end up silently queued for auto-publish.
    expect(db.scheduledPost.update).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.enqueuePostReminder).not.toHaveBeenCalled();
  });
});
