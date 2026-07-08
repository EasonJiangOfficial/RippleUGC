/**
 * Tests for lib/posts/cap-retry-sweep.ts — the cron that replays due cap-
 * deferred targets through retryPublishTarget.
 *
 * Decisive properties:
 *   - DOUBLE-FIRE SAFETY: a target is replayed only if THIS tick wins the
 *     atomic autoRetryAt→null claim (updateMany count 1); a lost claim (count 0)
 *     replays nothing.
 *   - Outcome tallying: republished / stillCapped (re-deferred) / gaveUp /
 *     otherFailure are derived from retryPublishTarget's result + the post-cap
 *     re-read of autoRetryAt.
 *   - A thrown replay is contained (counts as otherFailure, never aborts the sweep).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
    scheduledPost: {
      findUnique: vi.fn(),
    },
  },
  retryPublishTarget: vi.fn(),
  notifyCapRetryGaveUp: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/posts/retry-publish", () => ({
  retryPublishTarget: mocks.retryPublishTarget,
}));
vi.mock("@/lib/notification-service", () => ({
  notifyCapRetryGaveUp: mocks.notifyCapRetryGaveUp,
}));

import { recoverCapDeferredTargets } from "@/lib/posts/cap-retry-sweep";

const NOW = 1_700_000_000_000;

/** Default: every claim wins (count 1). Override per-test for the lost-claim case. */
beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 1 });
});

function due(...ids: string[]) {
  mocks.prisma.postTarget.findMany.mockResolvedValue(
    ids.map((id) => ({ id, scheduledPostId: `p-${id}` })),
  );
}

describe("recoverCapDeferredTargets", () => {
  it("replays a due target and counts a republish when the cap has cleared", async () => {
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({ ok: true, platformPostId: "pp1" });

    const res = await recoverCapDeferredTargets(NOW);

    expect(mocks.retryPublishTarget).toHaveBeenCalledWith({
      postId: "p-t1",
      targetId: "t1",
    });
    expect(res.attempted).toBe(1);
    expect(res.republished).toBe(1);
    expect(res.republishedTargetIds).toEqual(["t1"]);
  });

  it("DOUBLE-FIRE SAFETY: a lost claim (count 0) replays nothing", async () => {
    due("t1");
    mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 0 });

    const res = await recoverCapDeferredTargets(NOW);

    expect(mocks.retryPublishTarget).not.toHaveBeenCalled();
    expect(res.attempted).toBe(0);
    expect(res.republished).toBe(0);
  });

  it("still capped + re-deferred (autoRetryAt set again) → stillCapped", async () => {
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({
      ok: false,
      status: 429,
      error: "capped",
      code: "TIKTOK_RATE_CAP",
    });
    // retryPublishTarget's cap branch re-deferred → autoRetryAt is set on re-read.
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      autoRetryAt: new Date(NOW + 1000),
    });

    const res = await recoverCapDeferredTargets(NOW);

    expect(res.stillCapped).toBe(1);
    expect(res.gaveUp).toBe(0);
  });

  it("still capped but budget exhausted (autoRetryAt null) → gaveUp + notifies the creator once", async () => {
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({
      ok: false,
      status: 429,
      error: "capped",
      code: "TIKTOK_RATE_CAP",
    });
    mocks.prisma.postTarget.findUnique.mockResolvedValue({ autoRetryAt: null });
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue({ userId: "u1" });

    const res = await recoverCapDeferredTargets(NOW);

    expect(res.gaveUp).toBe(1);
    expect(res.stillCapped).toBe(0);
    // The creator is told once that the auto-retry exhausted (post id, not target id).
    expect(mocks.notifyCapRetryGaveUp).toHaveBeenCalledTimes(1);
    expect(mocks.notifyCapRetryGaveUp).toHaveBeenCalledWith({
      userId: "u1",
      postId: "p-t1",
    });
  });

  it("a still-capped re-deferral does NOT notify (only the final give-up does)", async () => {
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({
      ok: false,
      status: 429,
      error: "capped",
      code: "TIKTOK_RATE_CAP",
    });
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      autoRetryAt: new Date(NOW + 1000),
    });

    await recoverCapDeferredTargets(NOW);

    expect(mocks.notifyCapRetryGaveUp).not.toHaveBeenCalled();
  });

  it("a non-cap failure with no reschedule (e.g. disconnected account) → otherFailure, not re-deferred", async () => {
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({
      ok: false,
      status: 400,
      error: "Account is disconnected.",
    });
    // The re-read finds no reschedule: retryPublishTarget's transient branch
    // didn't fire (a 400 is permanent) → terminal failure.
    mocks.prisma.postTarget.findUnique.mockResolvedValue({ autoRetryAt: null });

    const res = await recoverCapDeferredTargets(NOW);

    expect(res.otherFailure).toBe(1);
    expect(res.redeferredTransient).toBe(0);
  });

  it("TRANSIENT: a replay that failed 5xx again and was re-deferred by retryPublishTarget → redeferredTransient, not otherFailure, no cap notify", async () => {
    due("t1");
    // Provider still down: retryPublishTarget marked FAILED and its transient
    // branch scheduled the next attempt (autoRetryAt set on re-read).
    mocks.retryPublishTarget.mockResolvedValue({
      ok: false,
      status: 500,
      error: "Request failed with status code 502",
    });
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      autoRetryAt: new Date(NOW + 20 * 60 * 1000),
    });

    const res = await recoverCapDeferredTargets(NOW);

    expect(res.redeferredTransient).toBe(1);
    expect(res.otherFailure).toBe(0);
    expect(res.gaveUp).toBe(0);
    expect(mocks.notifyCapRetryGaveUp).not.toHaveBeenCalled();
  });

  it("TRANSIENT: a 502-deferred target whose provider recovered is republished by the sweep", async () => {
    // The full auto-recovery: the target failed with a 502, transient-retry
    // stamped autoRetryAt, the sweep claims it and the replay now succeeds.
    due("t502");
    mocks.retryPublishTarget.mockResolvedValue({
      ok: true,
      platformPostId: "live_1",
    });

    const res = await recoverCapDeferredTargets(NOW);

    // Claimed by atomically clearing the due autoRetryAt…
    expect(mocks.prisma.postTarget.updateMany).toHaveBeenCalledWith({
      where: {
        id: "t502",
        status: "FAILED",
        autoRetryAt: { not: null, lte: new Date(NOW) },
      },
      data: { autoRetryAt: null },
    });
    // …and replayed through the same engine as the manual button.
    expect(mocks.retryPublishTarget).toHaveBeenCalledWith({
      postId: "p-t502",
      targetId: "t502",
    });
    expect(res.republished).toBe(1);
    expect(res.republishedTargetIds).toEqual(["t502"]);
  });

  it("DOUBLE-RUN SAFETY: two sweeps over the same due target replay it exactly once", async () => {
    // Both runs see the same due row (e.g. two replicas ticking together);
    // only the run that wins the autoRetryAt→null claim replays.
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({ ok: true, platformPostId: "pp1" });
    mocks.prisma.postTarget.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const first = await recoverCapDeferredTargets(NOW);
    due("t1"); // second run: the row is still returned by a stale read
    const second = await recoverCapDeferredTargets(NOW);

    expect(first.attempted).toBe(1);
    expect(second.attempted).toBe(0);
    expect(mocks.retryPublishTarget).toHaveBeenCalledTimes(1);
  });

  it("CAPPED: one tick claims at most the sweep batch (take: 50), oldest due first", async () => {
    due("t1");
    mocks.retryPublishTarget.mockResolvedValue({ ok: true, platformPostId: "pp1" });

    await recoverCapDeferredTargets(NOW);

    expect(mocks.prisma.postTarget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 50,
        orderBy: { autoRetryAt: "asc" },
        where: { status: "FAILED", autoRetryAt: { not: null, lte: new Date(NOW) } },
      }),
    );
  });

  it("contains a thrown replay (counts as otherFailure, keeps sweeping)", async () => {
    due("t1", "t2");
    mocks.retryPublishTarget
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ ok: true, platformPostId: "pp2" });

    const res = await recoverCapDeferredTargets(NOW);

    expect(res.attempted).toBe(2);
    expect(res.otherFailure).toBe(1);
    expect(res.republished).toBe(1); // t2 still processed after t1 threw
  });
});
