/**
 * ⛔ M4 — THE RECOVERY SWEEP WAS RAIL-BLIND AND FREE-PUBLISHED A POST THE
 *    CREATOR PAID FOR.
 *
 * `recoverOverdueScheduledPosts` re-enqueues onto `postQueue` with NO rail check
 * and NO destination re-resolution. Its one exclusion is `NOT_HANDED_OFF_WHERE`
 * — literally `publishHandoff: null`.
 *
 * That is EXACTLY the state of a boosted row whose Sheet handoff never landed:
 *   · the marker write itself failed (nothing was ever persisted), or
 *   · `refundUnplaceableScheduledPost` refunded best-effort and its own catch
 *     swallowed a failure, leaving the row CHARGED at `publishHandoff: null`.
 *
 * So the creator pays for a hand-posted video on a real device, the handoff
 * fails, and ~2 minutes later this sweep publishes it free on the API rail —
 * the exact downgrade `resolvePublishDestination` exists to decide, taken by a
 * sweep that never asks it.
 *
 * ═══ THE FIX, AND WHY IT IS RE-RESOLUTION RATHER THAN EXCLUSION ═════════════
 * `premiumRail: false` on the query is one line and it is WRONG: a premium row
 * legitimately downgrades all the time (plan lapsed, campaign un-boosted, the
 * Sheet unconfigured — the majority state on a deployment with no Sheet), and
 * `recoverPendingSheetHandoffs` owns only the `SHEET_PENDING` set, so a
 * `publishHandoff: null` premium row would then belong to NOBODY. That trades a
 * wrong publish for a silent content loss.
 *
 * So the sweep asks the ONE shared question every other re-enqueue site already
 * asks. `EXTERNAL_SHEET` ⇒ leave it alone; a human owns it (it surfaces through
 * the STRANDED alert once it ages past the floor). Anything else ⇒ the post
 * genuinely belongs on the API rail and is recovered exactly as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    postLog: { create: vi.fn() },
    systemAlert: { findUnique: vi.fn() },
  },
  postQueue: { add: vi.fn() },
  enqueuePostReminder: vi.fn(),
  recordAlert: vi.fn(),
  resolveAlert: vi.fn(),
  resolvePublishDestination: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/queue", () => ({
  postQueue: mocks.postQueue,
  enqueuePostReminder: mocks.enqueuePostReminder,
}));
vi.mock("@/lib/alerts/record", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alerts/record")>(
    "@/lib/alerts/record",
  );
  return { ...actual, recordAlert: mocks.recordAlert, resolveAlert: mocks.resolveAlert };
});
// The exclusion fragment stays REAL — it is the thing under test. Only the
// destination question is observable.
vi.mock("@/lib/scheduling/destination", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scheduling/destination")>(
    "@/lib/scheduling/destination",
  );
  return { ...actual, resolvePublishDestination: mocks.resolvePublishDestination };
});

import { recoverOverdueScheduledPosts } from "../recover-scheduled";

const NOW = Date.UTC(2026, 7, 15, 12, 0, 0);

type Overdue = {
  id: string;
  publishJobId: string | null;
  scheduledAt: Date;
  premiumRail?: boolean;
  userId?: string;
  videoId?: string | null;
  campaignId?: string | null;
};

/** Recoverable-window rows the sweep will consider re-enqueuing. */
let recoverable: Overdue[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  recoverable = [];
  mocks.prisma.systemAlert.findUnique.mockResolvedValue(null);
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.postLog.create.mockResolvedValue({});
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.postQueue.add.mockResolvedValue({});
  mocks.enqueuePostReminder.mockResolvedValue(undefined);
  // The recoverable read is the only one this file drives; every sample read
  // (ancient / abandoned / targetless) is empty because their counts are 0.
  mocks.prisma.scheduledPost.findMany.mockImplementation(
    async (args: { where?: Record<string, unknown> }) => {
      const w = args.where ?? {};
      const isRecoverable =
        typeof w.scheduledAt === "object" &&
        w.scheduledAt !== null &&
        "gte" in (w.scheduledAt as object);
      return isRecoverable ? recoverable : [];
    },
  );
  mocks.resolvePublishDestination.mockResolvedValue("PUBLISH_QUEUE");
});

afterEach(() => {
  vi.useRealTimers();
});

function row(over: Partial<Overdue> & { id: string }): Overdue {
  return {
    publishJobId: `job-${over.id}`,
    scheduledAt: new Date(NOW - 30 * 60 * 1000),
    premiumRail: false,
    userId: "u1",
    videoId: `vid-${over.id}`,
    campaignId: "camp-1",
    ...over,
  };
}

describe("⛔ M4 — the sweep asks which rail a post belongs on before publishing it", () => {
  it("does NOT re-enqueue a boosted post that still resolves to the partner rail", async () => {
    recoverable = [row({ id: "p-boosted", premiumRail: true })];
    mocks.resolvePublishDestination.mockResolvedValue("EXTERNAL_SHEET");

    const res = await recoverOverdueScheduledPosts();

    expect(
      mocks.postQueue.add,
      "the creator paid for a hand-posted video; the Sheet write failed, and this " +
        "sweep publishes it free on the API rail two minutes later",
    ).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(res.reEnqueued).toBe(0);
    expect(res.recoveredIds).toEqual([]);
  });

  it("asks the SHARED predicate, with the row's real rail and campaign", async () => {
    recoverable = [
      row({ id: "p-boosted", premiumRail: true, userId: "u9", campaignId: "camp-9" }),
    ];
    mocks.resolvePublishDestination.mockResolvedValue("EXTERNAL_SHEET");

    await recoverOverdueScheduledPosts();

    expect(mocks.resolvePublishDestination).toHaveBeenCalledTimes(1);
    expect(mocks.resolvePublishDestination.mock.calls[0][0]).toMatchObject({
      userId: "u9",
      premiumRail: true,
      campaignId: "camp-9",
      hasVideo: true,
      willPublish: true,
    });
  });

  it("STILL recovers a boosted row that legitimately downgraded — no silent loss", async () => {
    // Plan lapsed / campaign un-boosted / Sheet unconfigured. The post belongs
    // on the API rail and was never charged for the partner; stranding it would
    // trade one bug for a worse one.
    recoverable = [row({ id: "p-downgraded", premiumRail: true })];
    mocks.resolvePublishDestination.mockResolvedValue("PUBLISH_QUEUE");

    const res = await recoverOverdueScheduledPosts();

    expect(res.reEnqueued).toBe(1);
    expect(res.recoveredIds).toEqual(["p-downgraded"]);
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
  });

  it("costs an ORDINARY post nothing — no destination read for a non-premium row", async () => {
    recoverable = [row({ id: "p1" }), row({ id: "p2" })];

    const res = await recoverOverdueScheduledPosts();

    expect(res.reEnqueued).toBe(2);
    expect(
      mocks.resolvePublishDestination,
      "every row in production today is premiumRail:false — the sweep must not " +
        "grow a per-row user+campaign read for a question whose answer cannot change",
    ).not.toHaveBeenCalled();
  });

  it("mixes: the boosted-and-still-partner row is skipped, its neighbours are not", async () => {
    recoverable = [
      row({ id: "p1" }),
      row({ id: "p-boosted", premiumRail: true }),
      row({ id: "p2" }),
    ];
    mocks.resolvePublishDestination.mockResolvedValue("EXTERNAL_SHEET");

    const res = await recoverOverdueScheduledPosts();

    expect(res.recoveredIds).toEqual(["p1", "p2"]);
    expect(res.reEnqueued).toBe(2);
  });
});
