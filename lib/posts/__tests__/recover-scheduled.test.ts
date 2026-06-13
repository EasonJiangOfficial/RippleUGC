/**
 * Tests for lib/posts/recover-scheduled.ts — the overdue-SCHEDULED recovery
 * sweep + its CAS-safe re-enqueue helper, plus the worker's "fired too early"
 * timing boundary.
 *
 * The decisive property under test is DOUBLE-POST SAFETY: re-enqueue is a
 * compare-and-swap on publishJobId (`updateMany where { status: SCHEDULED,
 * publishJobId: <observed> }`), and a lost CAS (count 0) MUST enqueue nothing.
 * Combined with the worker's publishJobId-gated publish claim, that makes a
 * duplicate post impossible.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    postLog: { create: vi.fn() },
  },
  postQueue: { add: vi.fn() },
  enqueuePostReminder: vi.fn(),
}));

/**
 * The sweep issues TWO findMany reads: (1) the recoverable window
 * [floor, cutoff], (2) a separate ancient read (scheduledAt < floor). This
 * helper installs both by predicate so tests can drive them independently.
 */
function installFindMany(opts: {
  recoverable?: ReturnType<typeof overdueRow>[];
  ancient?: { id: string }[];
}) {
  mocks.prisma.scheduledPost.findMany.mockImplementation(async (args: {
    where: { scheduledAt?: { gte?: Date; lt?: Date } };
  }) => {
    // The ancient read is the one with a bare `lt` (and no `gte`).
    const sa = args.where.scheduledAt ?? {};
    const isAncientRead = sa.lt !== undefined && sa.gte === undefined;
    return isAncientRead ? (opts.ancient ?? []) : (opts.recoverable ?? []);
  });
}

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/queue", () => ({
  postQueue: mocks.postQueue,
  enqueuePostReminder: mocks.enqueuePostReminder,
}));

import {
  reEnqueueScheduledPublish,
  recoverOverdueScheduledPosts,
  OVERDUE_GRACE_MS,
  MAX_OVERDUE_MS,
  EARLY_REENQUEUE_BUFFER_MS,
} from "@/lib/posts/recover-scheduled";

const NOW = new Date("2026-06-13T12:00:00.000Z").getTime();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.postLog.create.mockResolvedValue({});
  mocks.postQueue.add.mockResolvedValue({});
  mocks.enqueuePostReminder.mockResolvedValue(undefined);
});

// ─── reEnqueueScheduledPublish — the CAS-safe primitive ─────────────────────

describe("reEnqueueScheduledPublish", () => {
  it("claims via a CAS on (status SCHEDULED, the observed publishJobId) and enqueues a fresh job", async () => {
    const scheduledAt = new Date(NOW - 10 * 60 * 1000); // 10 min overdue
    const won = await reEnqueueScheduledPublish({
      postId: "p1",
      expectedPublishJobId: "old-job-1",
      scheduledAt,
      now: NOW,
      reason: "overdue recovery sweep",
    });

    expect(won).toBe(true);
    const cas = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    expect(cas.where).toEqual({
      id: "p1",
      status: "SCHEDULED",
      publishJobId: "old-job-1",
    });
    const newJobId = cas.data.publishJobId;
    expect(newJobId).toBe(`post-p1-recover-${NOW}`);

    // Enqueues the publish job under the NEW id (so the old job goes stale).
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
    const [name, data, opts] = mocks.postQueue.add.mock.calls[0];
    expect(name).toBe("publish-post");
    expect(data).toEqual({ scheduledPostId: "p1" });
    expect(opts.jobId).toBe(newJobId);
    expect(opts.delay).toBe(0); // already overdue → fire now
  });

  it("CAS on a NULL publishJobId row (phantom/never-enqueued) is supported", async () => {
    await reEnqueueScheduledPublish({
      postId: "p2",
      expectedPublishJobId: null,
      scheduledAt: new Date(NOW - 5 * 60 * 1000),
      now: NOW,
      reason: "overdue recovery sweep",
    });
    expect(mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].where.publishJobId).toBeNull();
  });

  it("LOST CAS (count 0 — another tick/worker already moved it) enqueues NOTHING and returns false", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    const won = await reEnqueueScheduledPublish({
      postId: "p1",
      expectedPublishJobId: "old-job-1",
      scheduledAt: new Date(NOW - 10 * 60 * 1000),
      now: NOW,
      reason: "overdue recovery sweep",
    });
    expect(won).toBe(false);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
    expect(mocks.enqueuePostReminder).not.toHaveBeenCalled();
  });

  it("a FUTURE scheduledAt enqueues with delay = scheduledAt - now (re-enqueue for the correct time)", async () => {
    const scheduledAt = new Date(NOW + 30 * 60 * 1000); // 30 min out
    await reEnqueueScheduledPublish({
      postId: "p3",
      expectedPublishJobId: "old-job-3",
      scheduledAt,
      now: NOW,
      reason: "publish job fired before scheduledAt",
    });
    expect(mocks.postQueue.add.mock.calls[0][2].delay).toBe(30 * 60 * 1000);
    // The warm-up reminder is re-armed for the corrected time.
    expect(mocks.enqueuePostReminder).toHaveBeenCalledWith("p3", scheduledAt, NOW);
  });

  it("a queue add never throws away the claim — reminder failure is swallowed", async () => {
    mocks.enqueuePostReminder.mockRejectedValue(new Error("redis blip"));
    const won = await reEnqueueScheduledPublish({
      postId: "p4",
      expectedPublishJobId: "j",
      scheduledAt: new Date(NOW - 60_000),
      now: NOW,
      reason: "overdue recovery sweep",
    });
    expect(won).toBe(true);
  });
});

// ─── recoverOverdueScheduledPosts — the sweep ───────────────────────────────

function overdueRow(id: string, minutesOverdue: number, publishJobId: string | null = `job-${id}`) {
  return {
    id,
    publishJobId,
    scheduledAt: new Date(NOW - minutesOverdue * 60 * 1000),
  };
}

describe("recoverOverdueScheduledPosts", () => {
  it("queries the RECOVERABLE window [floor, cutoff] at the DB level (ancient rows can't occupy the cap), oldest first, capped", async () => {
    await recoverOverdueScheduledPosts(NOW);
    const q = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(q.where.status).toBe("SCHEDULED");
    // Upper bound: past the grace window.
    expect(q.where.scheduledAt.lte).toEqual(new Date(NOW - OVERDUE_GRACE_MS));
    // Lower bound (the starvation fix): ancient rows are excluded by the query,
    // not by an in-loop filter, so they never fill the SWEEP_BATCH cap.
    expect(q.where.scheduledAt.gte).toEqual(new Date(NOW - MAX_OVERDUE_MS));
    expect(q.orderBy).toEqual({ scheduledAt: "asc" });
    expect(typeof q.take).toBe("number");
  });

  it("only re-enqueues PUBLISHABLE posts — the query requires a video AND >=1 target (no looping on empty shells)", async () => {
    await recoverOverdueScheduledPosts(NOW);
    const q = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(q.where.videoId).toEqual({ not: null });
    expect(q.where.targets).toEqual({ some: {} });
  });

  it("counts (but never re-enqueues) overdue shells with no video/targets", async () => {
    installFindMany({ recoverable: [overdueRow("ok", 20)] });
    mocks.prisma.scheduledPost.count.mockResolvedValue(6); // 6 unpublishable shells
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.reEnqueued).toBe(1);
    expect(res.skippedUnpublishable).toBe(6);
    // The shells are NOT enqueued — only the one publishable row is.
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
    // The unpublishable count query targets in-window rows missing a video or targets.
    const countWhere = mocks.prisma.scheduledPost.count.mock.calls[0][0].where;
    expect(countWhere.status).toBe("SCHEDULED");
    expect(countWhere.OR).toEqual([{ videoId: null }, { targets: { none: {} } }]);
  });

  it("re-enqueues every overdue row and reports the ids", async () => {
    installFindMany({ recoverable: [overdueRow("a", 15), overdueRow("b", 90)] });
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.scanned).toBe(2);
    expect(res.reEnqueued).toBe(2);
    expect(res.recoveredIds).toEqual(["a", "b"]);
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(2);
  });

  it("SURFACES (counts) ancient posts via a separate read but never re-enqueues them", async () => {
    installFindMany({
      recoverable: [overdueRow("fresh", 30)],
      ancient: [{ id: "old-1" }, { id: "old-2" }],
    });
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.reEnqueued).toBe(1);
    expect(res.recoveredIds).toEqual(["fresh"]);
    expect(res.skippedAncient).toBe(2);
    // Only the recoverable row was enqueued — ancient rows are surfaced, not published.
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
    // The ancient read filters on a bare `lt` floor (no gte).
    const ancientCall = mocks.prisma.scheduledPost.findMany.mock.calls.find(
      (c) => c[0].where.scheduledAt?.lt !== undefined && c[0].where.scheduledAt?.gte === undefined,
    );
    expect(ancientCall?.[0].where.scheduledAt.lt).toEqual(new Date(NOW - MAX_OVERDUE_MS));
  });

  it("a LOST CAS on a row is not counted as re-enqueued", async () => {
    installFindMany({ recoverable: [overdueRow("a", 15), overdueRow("b", 20)] });
    mocks.prisma.scheduledPost.updateMany
      .mockResolvedValueOnce({ count: 1 }) // a wins
      .mockResolvedValueOnce({ count: 0 }); // b lost (a concurrent tick took it)
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.reEnqueued).toBe(1);
    expect(res.recoveredIds).toEqual(["a"]);
  });

  it("empty backlog → all-zero result, no writes", async () => {
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res).toEqual({
      scanned: 0,
      reEnqueued: 0,
      skippedAncient: 0,
      skippedUnpublishable: 0,
      recoveredIds: [],
    });
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
  });
});

// ─── Worker "fired too early" timing boundary (mirrors worker/index.ts) ─────
//
// The worker guard re-enqueues instead of publishing when a still-SCHEDULED
// post's scheduledAt is more than EARLY_REENQUEUE_BUFFER_MS in the future.
// Mirrored here (the worker module can't be imported — import side effects).

function firedTooEarly(scheduledAt: Date, now: number): boolean {
  return scheduledAt.getTime() > now + EARLY_REENQUEUE_BUFFER_MS;
}

describe("worker too-early timing boundary", () => {
  it("treats a job that fired well before scheduledAt as mistimed", () => {
    expect(firedTooEarly(new Date(NOW + 60 * 60 * 1000), NOW)).toBe(true); // 1h early
  });

  it("does NOT trip on a job firing at (or just after) scheduledAt — normal jitter", () => {
    expect(firedTooEarly(new Date(NOW), NOW)).toBe(false);
    expect(firedTooEarly(new Date(NOW - 5_000), NOW)).toBe(false); // 5s late
    expect(firedTooEarly(new Date(NOW + EARLY_REENQUEUE_BUFFER_MS), NOW)).toBe(false); // exactly at buffer
  });

  it("trips just past the buffer", () => {
    expect(firedTooEarly(new Date(NOW + EARLY_REENQUEUE_BUFFER_MS + 1), NOW)).toBe(true);
  });
});
