/**
 * PATCH /api/posts/[id] — the parent write is compare-and-set against a
 * concurrent publish.
 *
 * This is the regression suite for the live "published-but-still-SCHEDULED"
 * incident. A post that RippleUGC already published (target PUBLISHED, parent
 * rolled up to PUBLISHED by lib/posts/retry-publish.ts:466) was being overwritten
 * back to SCHEDULED by a concurrent reschedule PATCH whose parent write was an
 * unconditional `update({ where: { id } })`. The fix makes every parent-mutating
 * PATCH a compare-and-set on the (id, status, publishJobId) tuple read at the top
 * of the handler.
 *
 * The race is simulated HONESTLY, not asserted in prose: `currentRow` is the
 * actual DB row; `staleRead` is the (possibly older) snapshot the handler read at
 * the top. `scheduledPost.updateMany` implements the real CAS — it only writes
 * (and reports count 1) when the where-tuple still matches `currentRow`.
 *
 * SIMULATION CAVEAT: mocked Prisma cannot prove Postgres actually serializes the
 * updateMany the way this models it (row-level locking, isolation level, index
 * usage). It proves the HANDLER's control flow given a CAS that behaves as a CAS.
 * The worker claim used in the PATCH-first test is likewise a simulation of
 * worker/index.ts (a separate Railway process), not the real worker.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  updateManyMock,
  findUniqueMock,
  updateMock,
  postQueueAddMock,
  postQueueGetJobMock,
  postQueueRemoveMock,
  postTargetUpdateManyMock,
  postTargetCountMock,
  editRequestUpdateManyMock,
  refundEditRequestCreditsMock,
  notifyCreatorRequestCancelledMock,
  postNeedsApprovalMock,
  revokeLinksForVideoMock,
  txQueryRawMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  updateManyMock: vi.fn(),
  findUniqueMock: vi.fn(),
  updateMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  postQueueRemoveMock: vi.fn(),
  postTargetUpdateManyMock: vi.fn(),
  postTargetCountMock: vi.fn(),
  editRequestUpdateManyMock: vi.fn(),
  refundEditRequestCreditsMock: vi.fn(),
  notifyCreatorRequestCancelledMock: vi.fn(),
  postNeedsApprovalMock: vi.fn(),
  revokeLinksForVideoMock: vi.fn(),
  // The FOR UPDATE probe inside the F5/F7 locked transactions. Overriding it lets
  // a test inject a concurrent writer that committed just before the lock was
  // acquired (the locked re-read then sees the moved tuple).
  txQueryRawMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    postTarget: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    editRequest: { updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    // Re-hold / release / delete now run their target + job mutations inside a
    // `SELECT … FOR UPDATE` transaction. The mock delegates every tx method to the
    // SAME stateful prismaMock methods so `currentRow` stays the single source of
    // truth and the recording spies (updateManyMock, postTargetUpdateManyMock,
    // updateMock, findUniqueMock) still fire exactly as they do outside a tx.
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: postQueueAddMock, getJob: postQueueGetJobMock },
  engagementQueue: { add: vi.fn(), getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: revokeLinksForVideoMock,
  buildReviewLinkUrl: (t: string) => `https://app.test/review/${t}`,
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (u: { plan?: string } | null | undefined) => u?.plan ?? "FREE",
}));
// Non-managed row: keep the raw client time, never take the per-VA slot lock.
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/approval/gate", () => ({
  postNeedsApproval: (...a: unknown[]) => postNeedsApprovalMock(...a),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
}));
vi.mock("@/lib/editor/requests", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/requests")>();
  return {
    ...actual,
    refundEditRequestCredits: (...args: unknown[]) => refundEditRequestCreditsMock(...args),
    notifyCreatorRequestCancelled: (...args: unknown[]) => notifyCreatorRequestCancelledMock(...args),
  };
});
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

import { PATCH, DELETE } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";
const OLD_JOB = "post-post-1-1000000000000";
const NEWER_JOB = "post-post-1-2000000000000";

type Row = {
  id: string;
  userId: string;
  status: string;
  description: string;
  videoId: string | null;
  campaignId: string | null;
  scheduledAt: Date;
  publishJobId: string | null;
  creativePhase: string;
  editorState: string;
  editedVideoId: string | null;
  editedByUserId: string | null;
  editStartedAt: Date | null;
  editDoneAt: Date | null;
  editClaimDueAt: Date | null;
  editDeliveryDueAt: Date | null;
  plannedEditRequests: Array<{ id: string; status: string }>;
  sortOrder: number;
  footageApprovedAt: Date | null;
  manualPostUrls: unknown;
  publishTransport?: null;
};

const PAST = new Date(Date.now() - 60 * 60 * 1000);

function makeRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "FAILED",
    description: "a real post",
    videoId: "vid-1",
    campaignId: null,
    scheduledAt: PAST,
    publishJobId: OLD_JOB,
    creativePhase: "ERROR",
    editorState: "NOT_STARTED",
    editedVideoId: null,
    editedByUserId: null,
    editStartedAt: null,
    editDoneAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    plannedEditRequests: [],
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
    publishTransport: null,
    ...over,
  };
}

// The ACTUAL current DB row + the (possibly older) snapshot the handler reads.
let currentRow: Row;
let staleRead: Row;
let rejectScheduledPostAfterEditCancellation: boolean;

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });
const futureIso = (ms = 24 * 60 * 60 * 1000) => new Date(Date.now() + ms).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });

  // Default: no race — the row the handler reads IS the current row.
  currentRow = makeRow();
  staleRead = { ...currentRow };
  rejectScheduledPostAfterEditCancellation = false;

  prismaMock.scheduledPost.findFirst.mockImplementation(async () => staleRead);
  // The CAS: only writes (count 1) when the where-tuple still matches currentRow.
  prismaMock.scheduledPost.updateMany.mockImplementation(
    (a: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      updateManyMock(a);
      const { where, data } = a;
      if (rejectScheduledPostAfterEditCancellation && currentRow.plannedEditRequests.some(r => r.status === "CANCELLED")) {
        return Promise.resolve({ count: 0 });
      }
      // Compare ONLY the predicates the caller actually supplied — a real
      // `updateMany` filters on the keys in its `where`, not on a fixed tuple.
      // Every pre-existing test passes status + publishJobId, so their
      // behaviour is unchanged; this also lets the detach-disarm write (which
      // guards on publishJobId + videoId, deliberately NOT on status) be
      // modelled honestly instead of always missing.
      const match =
        where.id === currentRow.id &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) ||
          where.publishJobId === currentRow.publishJobId) &&
        (!("videoId" in where) || where.videoId === currentRow.videoId) &&
        (!("creativePhase" in where) || where.creativePhase === currentRow.creativePhase) &&
        (!("editorState" in where) || where.editorState === currentRow.editorState) &&
        (!("editedVideoId" in where) || where.editedVideoId === currentRow.editedVideoId) &&
        (!("editClaimDueAt" in where) || where.editClaimDueAt === currentRow.editClaimDueAt) &&
        (!("editDeliveryDueAt" in where) || where.editDeliveryDueAt === currentRow.editDeliveryDueAt) &&
        (!("plannedEditRequests" in where) ||
          !currentRow.plannedEditRequests.some(request => ["AVAILABLE", "CLAIMED"].includes(request.status))) &&
        (!("NOT" in where) ||
          !(currentRow.editClaimDueAt || currentRow.editDeliveryDueAt ||
            (currentRow.creativePhase === "EDITING" && currentRow.plannedEditRequests.length === 0)));
      if (!match) return Promise.resolve({ count: 0 });
      currentRow = { ...currentRow, ...data } as Row;
      return Promise.resolve({ count: 1 });
    },
  );
  prismaMock.scheduledPost.findUnique.mockImplementation(() => {
    findUniqueMock();
    return Promise.resolve({ ...currentRow });
  });
  // The reverted (unguarded) code path uses a plain update — model it as an
  // unconditional last-writer-wins so the self-mutation check goes red.
  prismaMock.scheduledPost.update.mockImplementation(
    (a: { where: { id: string }; data: Record<string, unknown> }) => {
      updateMock(a);
      currentRow = { ...currentRow, ...a.data } as Row;
      return Promise.resolve({ ...currentRow });
    },
  );

  prismaMock.campaign.findFirst.mockResolvedValue(null);
  prismaMock.campaign.findUnique.mockResolvedValue(null);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockImplementation((a: unknown) => {
    postTargetUpdateManyMock(a);
    return Promise.resolve({ count: 1 });
  });
  prismaMock.postTarget.count.mockImplementation(() => {
    postTargetCountMock();
    return Promise.resolve(1);
  });
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.editRequest.updateMany.mockImplementation((a: {
    where: { id?: { in?: string[] }; status?: string };
    data: { status?: string };
  }) => {
    editRequestUpdateManyMock(a);
    const ids = new Set(a.where.id?.in ?? []);
    let count = 0;
    currentRow = { ...currentRow, plannedEditRequests: currentRow.plannedEditRequests.map(request => {
      if (ids.has(request.id) && request.status === a.where.status) {
        count += 1;
        return { ...request, status: a.data.status ?? request.status };
      }
      return request;
    }) };
    return Promise.resolve({ count });
  });
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "FREE" });
  refundEditRequestCreditsMock.mockResolvedValue(4);
  notifyCreatorRequestCancelledMock.mockResolvedValue(undefined);

  postQueueGetJobMock.mockResolvedValue({ remove: postQueueRemoveMock });
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueRemoveMock.mockResolvedValue(undefined);
  postNeedsApprovalMock.mockReturnValue(false);

  // Default: the FOR UPDATE probe is a no-op (no concurrent writer). Tests that
  // model a race override it to mutate `currentRow` before the locked re-read.
  txQueryRawMock.mockResolvedValue([]);
  // Delegate every tx method to the same stateful prismaMock methods so the CAS,
  // the by-id job clear/flip, and the target demote/promote all operate on the one
  // `currentRow` and record on the same spies as the non-tx paths.
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => {
      const before = { ...currentRow, plannedEditRequests: currentRow.plannedEditRequests.map(r => ({ ...r })) };
      try {
        return await fn({
        $queryRaw: txQueryRawMock,
        editRequest: { updateMany: prismaMock.editRequest.updateMany },
        scheduledPost: {
          findUnique: prismaMock.scheduledPost.findUnique,
          update: prismaMock.scheduledPost.update,
          updateMany: prismaMock.scheduledPost.updateMany,
        },
        campaign: {
          findUnique: prismaMock.campaign.findUnique,
          findFirst: prismaMock.campaign.findFirst,
        },
        postTarget: {
          findMany: prismaMock.postTarget.findMany,
          updateMany: prismaMock.postTarget.updateMany,
          count: prismaMock.postTarget.count,
        },
        });
      } catch (error) {
        currentRow = before;
        throw error;
      }
    },
  );
});

/** publishJobId values written by ANY updateMany data payload, in order. */
function publishJobIdWrites(): string[] {
  return updateManyMock.mock.calls
    .map((c) => (c[0] as { data?: { publishJobId?: string } }).data?.publishJobId)
    .filter((v): v is string => typeof v === "string");
}
/** status values written by ANY updateMany data payload, in order. */
function statusWrites(): string[] {
  return updateManyMock.mock.calls
    .map((c) => (c[0] as { data?: { status?: string } }).data?.status)
    .filter((v): v is string => typeof v === "string");
}

describe("PATCH /api/posts/[id] — parent write CAS against a concurrent publish", () => {
  it("cancels a staged post that is not with an editor", async () => {
    currentRow = makeRow({ status: "SCHEDULED", creativePhase: "FILMING" });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("CANCELLED");
  });

  it("atomically cancels and refunds an unclaimed pool request with its post", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      creativePhase: "FILMING",
      plannedEditRequests: [{ id: "request-1", status: "AVAILABLE" }],
    });
    staleRead = { ...currentRow, plannedEditRequests: [...currentRow.plannedEditRequests] };

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ status: "CANCELLED", editingCreditsRefunded: 4 });
    expect(currentRow.plannedEditRequests).toEqual([{ id: "request-1", status: "CANCELLED" }]);
    expect(refundEditRequestCreditsMock).toHaveBeenCalledWith("request-1", USER_ID);
  });

  it("refuses cancellation after a pool editor claims the request", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      creativePhase: "FILMING",
      plannedEditRequests: [{ id: "request-1", status: "CLAIMED" }],
    });
    staleRead = { ...currentRow, plannedEditRequests: [...currentRow.plannedEditRequests] };

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "EDITOR_JOB_ACTIVE" });
    expect(editRequestUpdateManyMock).not.toHaveBeenCalled();
  });

  it("rolls the request withdrawal back when the post cancellation CAS loses", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      creativePhase: "FILMING",
      plannedEditRequests: [{ id: "request-1", status: "AVAILABLE" }],
    });
    staleRead = { ...currentRow, plannedEditRequests: [...currentRow.plannedEditRequests] };
    rejectScheduledPostAfterEditCancellation = true;

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.plannedEditRequests).toEqual([{ id: "request-1", status: "AVAILABLE" }]);
    expect(refundEditRequestCreditsMock).not.toHaveBeenCalled();
  });

  it("cancels a named job that the editor has not started and clears its hold", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      creativePhase: "EDITING",
      editedByUserId: "editor-1",
      editClaimDueAt: new Date(Date.now() + 60_000),
    });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow).toMatchObject({
      status: "CANCELLED",
      creativePhase: "FILMING",
      editedByUserId: null,
      editClaimDueAt: null,
      editDeliveryDueAt: null,
    });
  });

  it("refuses cancellation while a named editor is working", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      creativePhase: "EDITING",
      editorState: "IN_PROGRESS",
      editDeliveryDueAt: new Date(Date.now() + 60_000),
    });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "EDITOR_JOB_ACTIVE" });
  });

  it("REGRESSION (roll-up first): a retry that already rolled the parent up to PUBLISHED is NOT overwritten back to SCHEDULED — 409, no job, no target writes", async () => {
    // The handler read the row while it was still FAILED (its own top-of-handler
    // read is stale). By the time it writes, a concurrent retry has published the
    // one target and rolled the parent up to PUBLISHED under a NEWER publish job.
    staleRead = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    currentRow = makeRow({
      status: "PUBLISHED",
      publishJobId: NEWER_JOB,
      scheduledAt: PAST,
      creativePhase: "POSTED",
    });

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.reason).toBe("stale-write");

    // The published row is untouched: still PUBLISHED, still the newer job, still
    // NOT moved to the future time the PATCH asked for. (currentRow is the source
    // of truth — the CAS returned count 0, so its data payload never landed.)
    expect(currentRow.status).toBe("PUBLISHED");
    expect(currentRow.publishJobId).toBe(NEWER_JOB);
    expect(currentRow.scheduledAt).toBe(PAST);
    // The parent write was attempted as a CAS on the STALE tuple the handler read
    // (FAILED / OLD_JOB) and lost — there was no second write of any kind.
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    expect(updateManyMock.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ id: POST_ID, status: "FAILED", publishJobId: OLD_JOB }),
    );
    // Nothing enqueued, no stale-target reset (we 409'd before it), no job write.
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(postTargetUpdateManyMock).not.toHaveBeenCalled();
    expect(publishJobIdWrites()).toHaveLength(0);
  });

  it("REGRESSION (worker roll-up as the winner): parent flipped to PUBLISHED with the SAME publishJobId → still 409, still no overwrite", async () => {
    // The worker's own roll-up flips status to PUBLISHED but does NOT change
    // publishJobId — the status half of the CAS must catch it on its own.
    staleRead = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    currentRow = makeRow({ status: "PUBLISHED", publishJobId: OLD_JOB });

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(409);
    // The write never landed — the row is still PUBLISHED (not overwritten).
    expect(currentRow.status).toBe("PUBLISHED");
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    expect(updateManyMock.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ id: POST_ID, status: "FAILED", publishJobId: OLD_JOB }),
    );
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("races a concurrent CANCELLED: the row was cancelled underneath the edit → 409, nothing enqueued", async () => {
    // The handler reads a SCHEDULED post; a concurrent CANCEL lands before the
    // write. The CAS status half rejects it.
    staleRead = makeRow({ status: "SCHEDULED", publishJobId: OLD_JOB, scheduledAt: new Date(Date.now() + 60 * 60 * 1000) });
    currentRow = makeRow({ status: "CANCELLED", publishJobId: OLD_JOB });

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("CANCELLED");
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(publishJobIdWrites()).toHaveLength(0);
  });

  it("no race: a clean FAILED reschedule writes the parent exactly once, enqueues exactly one job, and rotates publishJobId exactly once", async () => {
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(200);
    // Parent moved to SCHEDULED (exactly one SCHEDULED status write).
    expect(currentRow.status).toBe("SCHEDULED");
    expect(statusWrites().filter((s) => s === "SCHEDULED")).toHaveLength(1);
    // Exactly one publish job enqueued, at a versioned id ≠ the old one.
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    const [, , opts] = postQueueAddMock.mock.calls[0] as [unknown, unknown, { jobId: string }];
    expect(opts.jobId).toMatch(/^post-post-1-\d+$/);
    expect(opts.jobId).not.toBe(OLD_JOB);
    // publishJobId rotated exactly once, to the enqueued job, and the old job was
    // removed from BullMQ exactly once.
    expect(publishJobIdWrites()).toEqual([opts.jobId]);
    expect(currentRow.publishJobId).toBe(opts.jobId);
    expect(postQueueGetJobMock).toHaveBeenCalledWith(OLD_JOB);
    expect(postQueueRemoveMock).toHaveBeenCalledTimes(1);
  });

  it("double-submit (two concurrent PATCHes off the same read): exactly one wins, the loser 409s, and exactly ONE job exists afterwards", async () => {
    // Both requests read the same FAILED/OLD_JOB snapshot.
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    const snapshot = { ...currentRow };

    staleRead = { ...snapshot };
    const res1 = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    // The second request still holds the pre-first snapshot (FAILED/OLD_JOB), but
    // the row is now SCHEDULED with a fresh job — its CAS must miss.
    staleRead = { ...snapshot };
    const res2 = await PATCH(makeReq({ scheduledAt: futureIso(2 * 24 * 60 * 60 * 1000) }), { params });

    const codes = [res1.status, res2.status].sort();
    expect(codes).toEqual([200, 409]);
    // Exactly one publish job was ever enqueued.
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    // The winner's job is the one persisted.
    const [, , opts] = postQueueAddMock.mock.calls[0] as [unknown, unknown, { jobId: string }];
    expect(currentRow.publishJobId).toBe(opts.jobId);
    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("approval-required reschedule still re-holds to PENDING_APPROVAL and enqueues nothing (requeueStatus preserved through the CAS)", async () => {
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB, campaignId: "cmp-1" });
    staleRead = { ...currentRow };
    prismaMock.campaign.findUnique.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: true,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    });
    postNeedsApprovalMock.mockReturnValue(true);

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(200);
    // The parent re-enters PENDING_APPROVAL — NEVER SCHEDULED — and no job runs.
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(statusWrites()).toContain("PENDING_APPROVAL");
    expect(statusWrites()).not.toContain("SCHEDULED");
    expect(postQueueAddMock).not.toHaveBeenCalled();
    // Held targets are pinned to PENDING_APPROVAL so the worker never claims them.
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PENDING_APPROVAL" }) }),
    );
  });

  it("no leaked job: a publish that lands AFTER the parent CAS wins but BEFORE the enqueue makes the fresh-publishJobId CAS miss → no delayed job is queued, old job untouched", async () => {
    // The reschedule wins its parent CAS (FAILED → SCHEDULED). Then, in the window
    // before the enqueue's fresh-publishJobId CAS, a concurrent retry publishes the
    // post. The canEnqueue target-count read is the last DB touch before that CAS,
    // so land the publish there. The enqueue CAS (status+publishJobId) must MISS
    // and queue NOTHING — this is what stops a phantom delayed job from leaking.
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    staleRead = { ...currentRow };
    prismaMock.postTarget.count.mockImplementationOnce(() => {
      currentRow = { ...currentRow, status: "PUBLISHED", creativePhase: "POSTED" };
      return Promise.resolve(1);
    });

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    // The parent write itself succeeded — the reschedule is a legitimate 200 —
    // but the enqueue CAS refused to stamp a fresh job id over the PUBLISHED row.
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PUBLISHED");
    // No delayed job queued (no leak) and the old job was never even removed.
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(postQueueRemoveMock).not.toHaveBeenCalled();
    // publishJobId was NOT rotated — the enqueue CAS matched 0 rows.
    expect(currentRow.publishJobId).toBe(OLD_JOB);
  });

  it("PATCH-first order: the reschedule wins its CAS, then a later roll-up stamps PUBLISHED — the phantom job it left behind cannot re-publish", async () => {
    // No publish has landed YET, so the PATCH's CAS legitimately succeeds.
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });
    expect(res.status).toBe(200);

    // The PATCH re-armed the post: SCHEDULED + a fresh delayed job.
    expect(currentRow.status).toBe("SCHEDULED");
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    const [, , opts] = postQueueAddMock.mock.calls[0] as [unknown, unknown, { jobId: string }];
    const phantomJobId = opts.jobId;
    expect(currentRow.publishJobId).toBe(phantomJobId);

    // NOW the concurrent retry's roll-up lands AFTER the PATCH: it unconditionally
    // stamps PUBLISHED (lib/posts/retry-publish.ts:466 is by design last-writer-
    // wins so the parent reflects the published reality). The target is PUBLISHED.
    currentRow = { ...currentRow, status: "PUBLISHED", creativePhase: "POSTED" };
    const targetStatusAfterRollup = "PUBLISHED";

    // The phantom delayed job (phantomJobId) later fires. SIMULATE the worker's
    // atomic claims (worker/index.ts:699-707 parent claim; :986-990 per-target
    // claim). Neither can claim a PUBLISHED row → no double-post.
    const workerParentClaim = (jobId: string) =>
      currentRow.publishJobId === jobId &&
      ["SCHEDULED", "PUBLISHING"].includes(currentRow.status)
        ? 1
        : 0;
    const workerTargetClaim = (targetStatus: string) =>
      ["SCHEDULED", "FAILED"].includes(targetStatus) ? 1 : 0;

    // End state is correct (PUBLISHED reflects reality) and the phantom job is
    // defanged at BOTH the parent-claim and per-target-claim layers.
    expect(currentRow.status).toBe("PUBLISHED");
    expect(workerParentClaim(phantomJobId)).toBe(0);
    expect(workerTargetClaim(targetStatusAfterRollup)).toBe(0);
  });

  it("RE-HOLD clobber (F5-B): a brand /approve that released the held post under a fresh job before the re-hold acquired its FOR UPDATE lock → the locked re-read 409s BEFORE any target demote, the approve's job + fresh targets survive", async () => {
    // Approval-required reschedule of a FAILED post → the parent write re-holds it
    // to PENDING_APPROVAL. The re-hold's target demote + stale-job clear now run in
    // a `SELECT … FOR UPDATE` tx. Concurrently the brand /approve releases the post
    // to SCHEDULED under a FRESH job. Model it committing just before the re-hold
    // acquires the lock (the FOR UPDATE probe): the locked re-read sees the moved
    // tuple and 409s WITHOUT demoting a single target (the old unfiltered demote
    // would have stomped the approve's fresh SCHEDULED targets and its job).
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB, campaignId: "cmp-1" });
    staleRead = { ...currentRow };
    prismaMock.campaign.findUnique.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: true,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    });
    postNeedsApprovalMock.mockReturnValue(true);
    // The brand /approve commits exactly as the re-hold tx takes the row lock: the
    // row is now SCHEDULED under a NEWER job with SCHEDULED targets.
    txQueryRawMock.mockImplementation(async () => {
      currentRow = { ...currentRow, status: "SCHEDULED", publishJobId: NEWER_JOB };
      return [];
    });

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(409);
    // The approve's fresh job is intact — the re-hold refused to null it.
    expect(currentRow.publishJobId).toBe(NEWER_JOB);
    expect(currentRow.status).toBe("SCHEDULED");
    // NO target was demoted — the tx rolled back before the demote (the F5-B fix:
    // never stomp a concurrently-released post's fresh targets).
    expect(postTargetUpdateManyMock).not.toHaveBeenCalled();
    // Nothing was queued over the released post.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("RELEASE clobber (F5-C): a worker that published the just-released post before the release tx took its lock is NOT re-timed/re-jobbed — the locked re-read 409s, no promote, no phantom delayed job", async () => {
    // A HELD (PENDING_APPROVAL) post is moved onto a non-approval campaign. The
    // release now flips status → SCHEDULED, promotes the targets, and mints the
    // fresh job ALL inside a `SELECT … FOR UPDATE` tx (the parent write no longer
    // flips the status). Concurrently a worker claims the row and publishes it.
    // Model it committing just before the release tx takes the lock: the locked
    // re-read sees PUBLISHED ≠ PENDING_APPROVAL and 409s BEFORE any promote/enqueue,
    // so no phantom delayed job is queued over the live post.
    currentRow = makeRow({ status: "PENDING_APPROVAL", publishJobId: OLD_JOB, campaignId: "cmp-old" });
    staleRead = { ...currentRow };
    prismaMock.campaign.findFirst.mockResolvedValue({ id: "cmp-new" });
    prismaMock.campaign.findUnique.mockResolvedValue({
      id: "cmp-new",
      brandId: "brand-1",
      requireApproval: false,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    });
    postNeedsApprovalMock.mockReturnValue(false);
    // The worker publishes exactly as the release tx takes the row lock.
    txQueryRawMock.mockImplementation(async () => {
      currentRow = {
        ...currentRow,
        status: "PUBLISHED",
        publishJobId: NEWER_JOB,
        creativePhase: "POSTED",
      };
      return [];
    });

    const res = await PATCH(makeReq({ campaignId: "cmp-new" }), { params });

    expect(res.status).toBe(409);
    // The published row keeps its own job and is not re-timed to the future.
    expect(currentRow.status).toBe("PUBLISHED");
    expect(currentRow.publishJobId).toBe(NEWER_JOB);
    // No target was promoted (the tx rolled back before the promote).
    expect(postTargetUpdateManyMock).not.toHaveBeenCalled();
    // No delayed publish job leaked over the live post.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("DELETE dismiss clobber: an auto-shell that a concurrent publish flipped to PUBLISHED between the read and the soft-cancel is NOT clobbered to CANCELLED — 409", async () => {
    // DELETE soft-cancels an empty auto-generated planner shell. A shell has no
    // video and no targets so it is not itself publishable, but a TOCTOU (video +
    // targets attached, then published, between the read and the write) would let
    // the OLD unconditional update stamp CANCELLED over a PUBLISHED row — strictly
    // worse than the bug this PR fixes. The CAS refuses (409).
    prismaMock.scheduledPost.findFirst.mockResolvedValueOnce({
      id: POST_ID,
      userId: USER_ID,
      status: "SCHEDULED",
      publishJobId: null,
      videoId: null,
      creativePhase: "NOT_STARTED",
      description: "",
      video: null,
      engagementSessions: [],
      _count: { targets: 0 }, publishTransport: null,
    });
    // By the time the soft-cancel writes, the row is live (PUBLISHED under a job).
    currentRow = makeRow({ status: "PUBLISHED", publishJobId: NEWER_JOB, creativePhase: "POSTED" });

    const req = new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" });
    const res = await DELETE(req, { params });

    expect(res.status).toBe(409);
    // The live row was NOT clobbered back to CANCELLED.
    expect(currentRow.status).toBe("PUBLISHED");
    expect(currentRow.publishJobId).toBe(NEWER_JOB);
  });

  // ══ TOMBSTONE + INVERSION (2026-08-08) ═════════════════════════════════════
  //
  // TWO cases lived here: "INVARIANT (warmup clear, reschedule path)" and
  // "INVARIANT (warmup clear, CANCELLED path)". Both pinned an UN-CAS'd by-id
  // `scheduledPost.update` whose payload was EXACTLY `{ warmupScheduled: false }`
  // — deliberately left un-CAS'd, and safe ONLY because it touched nothing but
  // that boolean, so it could never manufacture the published-but-SCHEDULED
  // class this whole file exists to prevent.
  //
  // `ScheduledPost.warmupScheduled` was dropped with the in-app warmup product,
  // so both writes are gone. The INVARIANT THEY PROTECTED IS NOT — it is now
  // stronger and asserted directly: the reschedule and CANCELLED paths must make
  // NO un-CAS'd by-id parent write at all.
  it("INVARIANT (reschedule path): makes NO un-CAS'd by-id parent write at all", async () => {
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(200);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("INVARIANT (CANCELLED path): makes NO un-CAS'd by-id parent write at all", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      publishJobId: OLD_JOB,
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ status: "CANCELLED" }), { params });

    expect(res.status).toBe(200);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("INVARIANT (parent write): the reschedule parent-write payload carries NO publishJobId key — the reHold/release CAS predicates depend on it", async () => {
    // reHold/release CAS on `publishJobId: post.publishJobId` ASSUMES the parent
    // write never changes publishJobId (baseUpdateData omits it). If a future edit
    // adds publishJobId to baseUpdateData, those predicates go stale and every
    // reHold/release 409s forever. Pin it: the status-bearing parent write must
    // carry no publishJobId key. Self-mutating baseUpdateData to add one reddens.
    currentRow = makeRow({ status: "FAILED", publishJobId: OLD_JOB });
    staleRead = { ...currentRow };

    const res = await PATCH(makeReq({ scheduledAt: futureIso() }), { params });

    expect(res.status).toBe(200);
    // The parent write is the CAS whose data carries the resolved status; the
    // fresh-job enqueue CAS carries publishJobId and NO status — never confuse them.
    const dataPayloads = updateManyMock.mock.calls.map(
      (c) => (c[0] as { data: Record<string, unknown> }).data,
    );
    const parentData = dataPayloads.find((d) => "status" in d);
    expect(parentData).toBeDefined();
    expect(parentData?.status).toBe("SCHEDULED");
    expect(Boolean(parentData && "publishJobId" in parentData)).toBe(false);
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * DETACHING THE VIDEO MUST DISARM THE ROW (cross-review finding, 2026-07-30)
 *
 * `videoId: null` became persistable (zod `.nullable()` + the `!== undefined`
 * write), which fixed the silent-drop bug but left a SCHEDULED row with no
 * video and its delayed BullMQ job STILL ARMED: `baseUpdateData` never touches
 * `publishJobId`, and the only code that clears it is gated on
 * `reHoldForApproval`, which a plain detach does not trigger.
 *
 * Left unfixed, at `scheduledAt` the retained job claims the post, flips it to
 * PUBLISHING, finds no video, and marks it FAILED — a self-inflicted failure on
 * a row the user deliberately emptied.
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("detach (videoId: null) disarms the row", () => {
  it("revokes the review link, clears publishJobId, and removes the queued job", async () => {
    currentRow = makeRow({
      status: "SCHEDULED",
      publishJobId: OLD_JOB,
      videoId: "vid-1",
      creativePhase: "NOT_STARTED", publishTransport: null,
    });
    staleRead = { ...currentRow };
    postQueueGetJobMock.mockResolvedValue({ remove: postQueueRemoveMock });

    const res = await PATCH(makeReq({ videoId: null }), { params });
    expect(res.status).toBe(200);

    // (1) the link for the DETACHED video is revoked — by that videoId, so a
    // different video's link cannot be collateral damage.
    expect(revokeLinksForVideoMock).toHaveBeenCalledWith("vid-1");

    // (2) publishJobId cleared, so the worker's own guard aborts even if the
    // job survives in Redis.
    expect(currentRow.publishJobId).toBeNull();

    // (3) the queued job is actually gone from BullMQ.
    expect(postQueueGetJobMock).toHaveBeenCalledWith(OLD_JOB);
    expect(postQueueRemoveMock).toHaveBeenCalledTimes(1);

    // ...and nothing was re-enqueued: a detached row must not be scheduled.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("does NOT disarm when the PATCH leaves the video alone", async () => {
    currentRow = makeRow({ status: "SCHEDULED", publishJobId: OLD_JOB, videoId: "vid-1", publishTransport: null });
    staleRead = { ...currentRow };

    await PATCH(makeReq({ description: "just a caption edit" }), { params });

    expect(revokeLinksForVideoMock).not.toHaveBeenCalled();
    expect(currentRow.publishJobId).toBe(OLD_JOB);
  });

  it("is a no-op on a row that had no video to begin with", async () => {
    currentRow = makeRow({
      status: "SCHEDULED", publishJobId: OLD_JOB, videoId: null,
      creativePhase: "NOT_STARTED", publishTransport: null,
    });
    staleRead = { ...currentRow };

    await PATCH(makeReq({ videoId: null }), { params });

    // Nothing to revoke — there was never an attached video for this token.
    expect(revokeLinksForVideoMock).not.toHaveBeenCalled();
  });
});
