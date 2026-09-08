/**
 * ⛔ M1 — DELETING A BOOSTED POST KEPT THE CREDITS.
 *
 * `DELETE /api/posts/[id]` retracts the staff-Sheet row (route.ts ~5246), so the
 * partner never does the work — and then hard-deletes the row without a single
 * refund call. The creator paid 0.5 credits per platform for a hand-posted video
 * that will never be posted, and the `ScheduledPost` row that carried the ledger
 * reference is gone, so nothing downstream can ever notice.
 *
 * The PATCH "move off boosted posting" exit already solved this, at route.ts
 * ~4380: `reconcilePremiumPostCharge({ …, targetCount: 0, onPremiumRail: false })`
 * reconciles the post's cost to ZERO, which IS the refund, expressed as the same
 * fixpoint arithmetic the retarget uses. This test pins the delete path onto that
 * one helper rather than a second, divergent refund.
 *
 * ⚠️ THE FREEZE OWNS THE OTHER HALF. Inside the 3-hour boosted window the delete
 * is REFUSED (`boostedChangeFrozenFrom`, route.ts ~5098) — a human may already be
 * holding the device. A refused delete must not refund: the post is still going
 * out. So the refund case is precisely the UN-frozen one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  deleteStorageObjectMock,
  publishPostEventMock,
  revokeReviewLinksMock,
  reconcileMock,
  retractRowsMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  deleteStorageObjectMock: vi.fn(),
  publishPostEventMock: vi.fn(),
  revokeReviewLinksMock: vi.fn(),
  reconcileMock: vi.fn(),
  retractRowsMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      // How many OTHER scheduled posts point at this post's video. The DELETE
      // handler counts it fresh before it may touch the Video row, because
      // `ScheduledPost.video` is `onDelete: Cascade` and deleting that row
      // takes every sibling post with it (publishing-07). These fixtures model
      // one post owning one video, so nothing else references it: 0.
      // A plain function, not `vi.fn()`, so `vi.clearAllMocks()` in beforeEach
      // cannot turn the answer into `undefined` — which would read as "no
      // sibling" and silently re-arm the cascade this guard exists to stop.
      count: async () => 0,
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    postTarget: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    postLog: { create: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    video: { findFirst: vi.fn(), delete: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), getJob: vi.fn(async () => null) },
  engagementQueue: { add: vi.fn(), getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: publishPostEventMock }));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: revokeReviewLinksMock,
  buildReviewLinkUrl: (t: string) => `https://app.test/review/${t}`,
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: deleteStorageObjectMock,
  // The Video's own object now goes through `deleteVideoObject` (the original
  // PLUS the derived Instagram-compat sibling that no column stores). Routed
  // to the SAME spy, so every assertion below still sees the original's key.
  deleteVideoObject: deleteStorageObjectMock,
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  EFFECTIVE_PLAN_SELECT: { plan: true },
  effectivePlan: () => "MAX",
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(),
  handleApprovalDecision: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
  createNotification: vi.fn(),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
// Refund cases below require a successfully read, confirmed-unanswered sheet.
// Unknown-state refusal is covered by boosted-staff-answered-gate.test.ts.
vi.mock("@/lib/sheets/handoff-config", () => ({ getHandoffSheetConfig: () => ({ configured: true, value: {} }) }));
vi.mock("@/lib/sheets/client", () => ({ getHandoffAccessToken: async () => ({ ok: true, value: "test-token" }) }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  fetchHandoffSheetRows: async () => ({ ok: true, value: [] }),
  writeScheduledPostToHandoffSheet: vi.fn(),
  retractHandoffSheetRowsForPost: retractRowsMock,
  syncHandoffSheetRowContent: vi.fn(),
  utcToEtCells: () => ({ date: "2026-08-20", time: "10:00" }),
}));
vi.mock("@/lib/ultra/pool", () => ({ voidPoolTaskForCancelledPost: vi.fn(async () => {}) }));
vi.mock("@/lib/scheduling/hooks", () => ({
  isScheduleCreditsRefusedError: () => false,
  premiumPostChargeState: vi.fn(async () => ({ paid: false, idempotencyKey: "k" })),
  reconcilePremiumPostCharge: reconcileMock,
  recordScheduledPostPublishable: vi.fn(),
  refundUnplaceableScheduledPost: vi.fn(),
}));

import { DELETE, PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";

type Row = Record<string, unknown> & {
  id: string;
  status: string;
  publishJobId: string | null;
  publishTransport?: null;
};

let currentRow: Row;

/** A REAL boosted post: a video, targets, a description (so the auto-shell
 *  soft-cancel branch cannot claim it), on the partner rail and already in the
 *  Sheet — and scheduled well OUTSIDE the 3-hour freeze. */
function boostedRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    creativePhase: "READY",
    publishJobId: "post-post-1-1000",
    premiumRail: true,
    publishHandoff: "SHEET_WRITTEN",
    campaignId: "camp-1",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishTransport: null,
    ...over,
  };
}

const params = Promise.resolve({ id: POST_ID });
const del = () =>
  DELETE(new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" }), {
    params,
  });
const cancel = () =>
  PATCH(
    new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "CANCELLED" }),
    }),
    { params },
  );

beforeEach(() => {
  vi.clearAllMocks();
  currentRow = boostedRow();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
    ...currentRow,
    video: { id: "vid-1", storagePath: "users/user-1/vid-1.mp4" },
    engagementSessions: [],
    _count: { targets: 3 },
  }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({ ...currentRow }));
  prismaMock.scheduledPost.update.mockImplementation(
    async (a: { data: Record<string, unknown> }) => {
      currentRow = { ...currentRow, ...a.data } as Row;
      return { ...currentRow };
    },
  );
  prismaMock.scheduledPost.updateMany.mockImplementation(
    async (a: { where?: Record<string, unknown>; data: Record<string, unknown> }) => {
      const where = a.where ?? {};
      const match =
        (!("id" in where) || where.id === currentRow.id) &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) || where.publishJobId === currentRow.publishJobId);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...a.data } as Row;
      return { count: 1 };
    },
  );
  prismaMock.scheduledPost.delete.mockResolvedValue({});
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.count.mockResolvedValue(0);
  prismaMock.postTarget.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.createMany.mockResolvedValue({ count: 0 });
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    userId: USER_ID,
    brandId: null,
    fulfilment: "BOOSTED",
  });
  prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "BOOSTED" });
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.postLog.create.mockResolvedValue({});
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  prismaMock.video.delete.mockResolvedValue({});
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "MAX" });
  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRaw: vi.fn(async () => []),
      scheduledPost: {
        findUnique: prismaMock.scheduledPost.findUnique,
        update: prismaMock.scheduledPost.update,
        updateMany: prismaMock.scheduledPost.updateMany,
      },
      postTarget: { findMany: prismaMock.postTarget.findMany },
    }),
  );
  deleteStorageObjectMock.mockResolvedValue(undefined);
  revokeReviewLinksMock.mockResolvedValue(undefined);
  retractRowsMock.mockResolvedValue({ ok: true });
  reconcileMock.mockResolvedValue({ charged: 0, refunded: 1.5, netCredits: 0 });
});

describe("⛔ M1 — deleting a boosted post gives the credits back", () => {
  it("refunds through the SAME helper the PATCH exit uses, reconciled to ZERO", async () => {
    const res = await del();

    expect(res.status).toBe(200);
    expect(
      reconcileMock,
      "the delete retracts the Sheet row, so the partner does no work — and the " +
        "creator is still charged for it. Nothing in deleteHandler refunds.",
    ).toHaveBeenCalledTimes(1);
    expect(reconcileMock.mock.calls[0][0]).toMatchObject({
      userId: USER_ID,
      postId: POST_ID,
      targetCount: 0,
      onPremiumRail: false,
    });
    // …and the row is genuinely gone afterwards.
    expect(prismaMock.scheduledPost.delete).toHaveBeenCalledTimes(1);
  });

  it("refunds BEFORE the destructive steps, so a refund failure leaves a retryable delete", async () => {
    reconcileMock.mockRejectedValue(new Error("ledger unavailable"));

    const res = await del();

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(
      prismaMock.scheduledPost.delete,
      "a post whose credits could not be returned must not be destroyed — the " +
        "ledger reference (SCHEDULED_POST, postId) dies with the row",
    ).not.toHaveBeenCalled();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.cancelled).toBe(true);
    expect(body.status).toBe("CANCELLED");
  });

  it("INSIDE the 3-hour boosted freeze the delete is refused and NOTHING is refunded", async () => {
    currentRow = boostedRow({ scheduledAt: new Date(Date.now() + 60 * 60 * 1000) });

    const res = await del();

    expect(res.status).toBe(409);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
  });

  it("GUARDS THE GUARD — an ordinary (non-boosted) delete still costs no ledger round-trip", async () => {
    currentRow = boostedRow({ premiumRail: false, publishHandoff: null });

    const res = await del();

    expect(res.status).toBe(200);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.delete).toHaveBeenCalledTimes(1);
  });
});

describe("⛔ B4 — cancelling a boosted post gives the credits back", () => {
  it("refunds through the SAME helper the delete path uses, reconciled to ZERO", async () => {
    const res = await cancel();

    expect(res.status).toBe(200);
    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock.mock.calls[0][0]).toMatchObject({
      userId: USER_ID,
      postId: POST_ID,
      targetCount: 0,
      onPremiumRail: false,
    });
    expect(currentRow.status).toBe("CANCELLED");
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
  });

  it("a refund failure is 502; the post stays CANCELLED and retryable", async () => {
    reconcileMock.mockRejectedValue(new Error("ledger unavailable"));

    const res = await cancel();

    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.cancelled).toBe(true);
    expect(body.status).toBe("CANCELLED");
    expect(currentRow.status).toBe("CANCELLED");
  });

  it("INSIDE the 3-hour boosted freeze the cancel is refused and NOTHING is refunded", async () => {
    currentRow = boostedRow({ scheduledAt: new Date(Date.now() + 60 * 60 * 1000) });

    const res = await cancel();

    expect(res.status).toBe(409);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("GUARDS THE GUARD — an ordinary (non-boosted) cancel still costs no ledger round-trip", async () => {
    currentRow = boostedRow({ premiumRail: false, publishHandoff: null });

    const res = await cancel();

    expect(res.status).toBe(200);
    expect(reconcileMock).not.toHaveBeenCalled();
  });
});

/**
 * ⛔ THE ABANDONED PLAN FLOW — the same "a delete must not lose money" rule,
 *    for the editing rail (reproduced live on localhost:3000, 2026-08-31).
 *
 * The composer's Plan path mints its planner row lazily and hands the clips to
 * Ripple's editor pool from the CLIPS step, three screens before the flow ends.
 * That hand-off charges 4 EDIT credits (`createEditRequest`) and deliberately
 * leaves `creativePhase` alone, so an abandoned flow left a row that was, column
 * for column, an untouched daily shell. The walk:
 *
 *   POST /api/posts/draft → PATCH { HAND_OFF, "ripple:pool" } → 4 credits
 *   → DELETE (the planner's row X) → {"dismissed":true}
 *   → GET /api/posts → the row is GONE, permanently
 *
 * `isAutoGeneratedShell` said yes, so the X soft-cancelled, and the GET's
 * hide-dismissed-shells clause then matched forever. Excluding the row from the
 * shell test ALONE swapped that for a HARD delete, which is worse:
 * `EditRequest.scheduledPostId` is `onDelete: SetNull`, so the paid job would
 * survive with nothing pointing back at it. So the delete REFUSES while a job is
 * live, and names the way out (cancel the job, which refunds).
 */
describe("⛔ a row whose clips are out at an editor may not be deleted", () => {
  it("refuses, destroys nothing, and says how to unblock it", async () => {
    prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
      ...currentRow,
      video: { id: "vid-1", storagePath: "users/user-1/vid-1.mp4" },
      engagementSessions: [],
      _count: { targets: 3, plannedEditRequests: 1 },
      plannedEditRequests: [{ id: "er-1" }],
    }));

    const res = await del();
    const body = (await res.json()) as { error?: string };

    expect(res.status).toBe(409);
    expect(body.error).toContain("cancel the editing job");
    // Nothing destructive ran, and no refund was faked on the boosted rail.
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ THE REFUSAL ABOVE MUST NOT BECOME A TRAP. The composer now autosaves the
   * caption as it is typed, so plenty of rows carry real content and no editing
   * job at all. A creator who typed something and changed their mind still owns
   * that row: the 409 is keyed on a LIVE `EditRequest` (paid work in flight),
   * never on the row merely having been touched.
   */
  it("a row the creator only typed into still deletes", async () => {
    prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
      ...currentRow,
      description: "serum routine take 3",
      hashtags: "#skincare",
      video: { id: "vid-1", storagePath: "users/user-1/vid-1.mp4" },
      engagementSessions: [],
      _count: { targets: 3, plannedEditRequests: 0 },
      plannedEditRequests: [],
    }));

    const res = await del();

    expect(res.status).toBe(200);
    expect(prismaMock.scheduledPost.delete).toHaveBeenCalledTimes(1);
  });

  it("still deletes normally once no job is live", async () => {
    prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
      ...currentRow,
      video: { id: "vid-1", storagePath: "users/user-1/vid-1.mp4" },
      engagementSessions: [],
      // The request was cancelled or delivered, so nothing is out any more.
      _count: { targets: 3, plannedEditRequests: 1 },
      plannedEditRequests: [],
    }));

    const res = await del();

    expect(res.status).toBe(200);
    expect(prismaMock.scheduledPost.delete).toHaveBeenCalledTimes(1);
  });
});
