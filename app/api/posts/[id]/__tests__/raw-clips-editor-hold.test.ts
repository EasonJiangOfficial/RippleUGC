/**
 * P0 REGRESSION (PR #1349): raw, unedited clips must never be queued to publish.
 *
 * The auto-editing hand-off parks the creator's RAW footage in
 * `ScheduledPost.videoId` (by design — the editor's cut comes back on
 * `editedVideoId`) and only moves `creativePhase` → EDITING. Status stays
 * SCHEDULED, so the publish gate (SCHEDULED + videoId + >=1 target) was fully
 * satisfied and the raw clips published to the creator's real TikTok /
 * Instagram / YouTube accounts at the scheduled time.
 *
 * These drive the REAL PATCH handler (the composer's "Schedule it" request) and
 * assert the MECHANISM directly: whether a publish job is put on the queue.
 * The worker holds the same rows independently (worker/index.ts + the pin in
 * worker/__tests__/editor-hold-publish.test.ts).
 *
 * The inverses matter as much as the block: a plain planned post with no editor
 * involvement, and a post whose edit came back and was accepted (creativePhase
 * FEEDBACK — see lib/editor/workflow.ts FINISH), must still enqueue exactly as
 * before.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  txQueryRawMock,
  txLockedFindUniqueMock,
  txUpdateMock,
  txLiveFindManyMock,
  deleteManyMock,
  createManyMock,
  postQueueAddMock,
  postQueueGetJobMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  txQueryRawMock: vi.fn(),
  txLockedFindUniqueMock: vi.fn(),
  txUpdateMock: vi.fn(),
  txLiveFindManyMock: vi.fn(),
  deleteManyMock: vi.fn(),
  createManyMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  prismaMock: {
    scheduledPost: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    video: { findFirst: vi.fn(), delete: vi.fn() },
    postTarget: { findMany: vi.fn(), count: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: postQueueAddMock, getJob: postQueueGetJobMock },
  engagementQueue: { add: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
// PARTIAL. The route resolves the caller's EFFECTIVE plan now, and a
// whole-module factory carrying two exports made every case 500 on a missing
// `effectivePlan` before the editor hold — this file's actual subject — was
// ever reached. Only `canCreatePost` stays pinned; everything else is real.
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  canCreatePost: vi.fn(),
}));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

import { PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";
const IG_ID = "acct-ig";
const OLD_JOB = "post-post-1-1000000000000";
const RAW_CLIPS = "vid-raw-clips";
const EDITED_CUT = "vid-edited-cut";

const params = Promise.resolve({ id: POST_ID });
const FUTURE_AT = new Date(Date.now() + 6 * 60 * 60 * 1000);

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A handed-off row carries the named job's claim clock. Since 2026-10-13 the
 * Editing column alone is a planner label and holds nothing, so the "handed
 * off" fixtures say so with the clock HAND_OFF stamps.
 */
const CLAIM_DUE = new Date("2099-01-01T00:00:00Z");

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "a real post",
    videoId: RAW_CLIPS,
    campaignId: null,
    publishJobId: OLD_JOB,
    scheduledAt: FUTURE_AT,
    creativePhase: "EDITING",
    editClaimDueAt: CLAIM_DUE,
    editorState: "NOT_STARTED",
    editedVideoId: null,
    footageApprovedAt: null,
    editRevisionCount: 0,
    warmupScheduled: false,
    sortOrder: 0,
    manualPostUrls: null,
    creatorRequireApproval: false,
    vaGridManaged: false,
    publishTransport: null,
    ...overrides,
  };
}

function makeUpdated(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    videoId: RAW_CLIPS,
    scheduledAt: FUTURE_AT,
    campaignId: null,
    warmupScheduled: false,
    creativePhase: "EDITING",
    editClaimDueAt: CLAIM_DUE,
    sortOrder: 0,
    footageApprovedAt: null,
    description: "a real post",
    script: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost());
  prismaMock.scheduledPost.update.mockResolvedValue(makeUpdated());
  prismaMock.scheduledPost.findUnique.mockResolvedValue(makeUpdated());
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  txUpdateMock.mockResolvedValue(makeUpdated());
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { id: IG_ID, platform: "INSTAGRAM", username: "creator" },
  ]);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "PRO" });
  // The videoId attach re-reads the creator's own video row.
  prismaMock.video.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    userId: USER_ID,
    filename: "clip.mp4",
  }));
  prismaMock.postTarget.count.mockResolvedValue(1);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  postQueueGetJobMock.mockResolvedValue({ remove: vi.fn() });
  postQueueAddMock.mockResolvedValue(undefined);
  txLockedFindUniqueMock.mockResolvedValue({
    publishTransport: null,
    status: "SCHEDULED",
    publishJobId: OLD_JOB,
  });
  txLiveFindManyMock.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: txQueryRawMock,
        scheduledPost: {
          findUnique: txLockedFindUniqueMock,
          update: txUpdateMock,
        },
        postTarget: {
          count: prismaMock.postTarget.count,
          findMany: txLiveFindManyMock,
          deleteMany: deleteManyMock,
          createMany: createManyMock,
        },
      }),
  );
});

/** The composer's "Schedule it" PATCH — accounts + a future time + the video. */
function finishBody(videoId: string) {
  return {
    postToAccountIds: [IG_ID],
    scheduledAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
    videoId,
  };
}

describe("PATCH /api/posts/[id] — a row out at an editor never gets a publish job", () => {
  it("PLAN path (owner's exact report): clips uploaded, handed off, flow finished with targets + a future time → NO publish job", async () => {
    const res = await PATCH(makeReq(finishBody(RAW_CLIPS)), { params });
    expect(res.status).toBe(200);
    // THE assertion: nothing was queued, so the raw clips cannot go live.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("POST path equivalent: finished video uploaded, then handed off, then rescheduled → NO publish job", async () => {
    // Same row shape the Post path reaches (FILMING → HAND_OFF → EDITING); the
    // only difference is that the row already has targets, so the finish PATCH
    // is a plain reschedule.
    const res = await PATCH(
      makeReq({ scheduledAt: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("INVERSE: a normal planned post with a real video and no editor still enqueues exactly one job", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      makePost({ creativePhase: "FILMING", videoId: "vid-1", editClaimDueAt: null }),
    );
    const updated = makeUpdated({ creativePhase: "FILMING", videoId: "vid-1", editClaimDueAt: null });
    prismaMock.scheduledPost.update.mockResolvedValue(updated);
    prismaMock.scheduledPost.findUnique.mockResolvedValue(updated);
    txUpdateMock.mockResolvedValue(updated);

    const res = await PATCH(makeReq(finishBody("vid-1")), { params });
    expect(res.status).toBe(200);
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    expect(postQueueAddMock.mock.calls[0][0]).toBe("publish-post");
  });

  it("INVERSE: the edit came back and was accepted (FEEDBACK + the edited cut in videoId) → still publishes", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      makePost({
        creativePhase: "FEEDBACK",
        editorState: "DONE",
        editedVideoId: EDITED_CUT,
        videoId: EDITED_CUT,
        editClaimDueAt: null,
      }),
    );
    const updated = makeUpdated({ creativePhase: "FEEDBACK", videoId: EDITED_CUT, editClaimDueAt: null });
    prismaMock.scheduledPost.update.mockResolvedValue(updated);
    prismaMock.scheduledPost.findUnique.mockResolvedValue(updated);
    txUpdateMock.mockResolvedValue(updated);

    const res = await PATCH(makeReq(finishBody(EDITED_CUT)), { params });
    expect(res.status).toBe(200);
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
  });

  /**
   * ── REASON 3, AT THIS DOOR, AS BEHAVIOUR AND NOT AS A SOURCE PIN ──────────
   *
   * editing-assignment-14: the Ripple-pool rail deliberately moves NO column on
   * the post (`creativePhase` stays FILMING, `editedVideoId` stays null), so
   * reasons 1 and 2 are both inert and the ONLY fact that says "spoken for" is
   * the linked `EditRequest`. This is the row every other case here is the
   * inverse of, and it had no route-level test at all.
   *
   * ⚠️ IT ASSERTS 200 AS HARD AS IT ASSERTS THE EMPTY QUEUE. The first repair
   * answered this by splicing a `prisma.scheduledPost.count(...)` into
   * `canEnqueue`'s `&&` chain; against this same mocked client — which stubs no
   * `count` on `scheduledPost` — that call threw and the endpoint 500'd, on
   * every PATCH that was otherwise going to enqueue, editor or no editor. A
   * hold that answers 500 is not a hold, so both halves are the assertion.
   */
  it("the Ripple pool: a FILMING row with a CLAIMED paid edit is held — 200, and NO publish job", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      makePost({
        creativePhase: "FILMING",
        videoId: "vid-1",
        editClaimDueAt: null,
        // The relation the handler's own read carries; the hold rides on this.
        plannedEditRequests: [{ id: "er_1", status: "CLAIMED" }],
      }),
    );
    const updated = makeUpdated({ creativePhase: "FILMING", videoId: "vid-1", editClaimDueAt: null });
    prismaMock.scheduledPost.update.mockResolvedValue(updated);
    prismaMock.scheduledPost.findUnique.mockResolvedValue(updated);
    txUpdateMock.mockResolvedValue(updated);

    const res = await PATCH(makeReq(finishBody("vid-1")), { params });
    expect(res.status).toBe(200);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("…and AVAILABLE holds it too — the window is AVAILABLE..CLAIMED, not CLAIMED alone", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(
      makePost({
        creativePhase: "FILMING",
        videoId: "vid-1",
        editClaimDueAt: null,
        plannedEditRequests: [{ id: "er_2", status: "AVAILABLE" }],
      }),
    );
    const updated = makeUpdated({ creativePhase: "FILMING", videoId: "vid-1", editClaimDueAt: null });
    prismaMock.scheduledPost.update.mockResolvedValue(updated);
    prismaMock.scheduledPost.findUnique.mockResolvedValue(updated);
    txUpdateMock.mockResolvedValue(updated);

    const res = await PATCH(makeReq(finishBody("vid-1")), { params });
    expect(res.status).toBe(200);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});
