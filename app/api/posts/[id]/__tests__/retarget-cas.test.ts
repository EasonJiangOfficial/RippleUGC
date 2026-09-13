/**
 * PATCH /api/posts/[id] — retarget CAS against a concurrent publish.
 *
 * These tests drive the REAL PATCH handler (heavy deps mocked) through the
 * accounts-only retarget path (`postToAccountIds`). They exercise the two harms
 * the fix defends against:
 *
 *   H2 (worse): the worker already PUBLISHED a target (PUBLISHED + providerPostId).
 *       The unguarded `deleteMany` would WIPE that live row. The fix must 409 and
 *       leave the row (and its providerPostId) intact.
 *   H1 (stuck): the parent flipped to PUBLISHING after the top-of-handler read.
 *       The unguarded swap strands the parent PUBLISHING forever. The fix must
 *       409 and leave targets untouched.
 *
 * Plus C2 (re-arm): a genuinely SCHEDULED post's retarget must mint a FRESH
 * publishJobId and enqueue exactly one replacement job at the existing
 * scheduledAt — and the double-post safety that follows from it.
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
  recordAlertMock,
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
  recordAlertMock: vi.fn(),
  prismaMock: {
    // The parent write for the retarget path is folded into the FOR UPDATE
    // transaction (tx.scheduledPost.update); the fresh-publishJobId enqueue write
    // is a CAS'd updateMany. Both are backed here.
    scheduledPost: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    // ⛳ Added for the V2 destination seam. The reschedule/re-arm branch now asks
    // `resolvePublishDestination` (lib/scheduling/destination.ts) whether the
    // fresh publish job is legitimate at all, or whether spec Q4 routes this
    // owner's post to the staff Sheet instead — and that reads the owner's four
    // effective-plan columns. Backed by a mock that answers "no such user", the
    // resolver's documented FAIL-SAFE (route to the publish queue, i.e. the
    // pre-V2 behaviour), which is exactly what every assertion in this file is
    // about. `plan-routed-retarget.test.ts` covers the EXTERNAL_SHEET arm.
    user: { findUnique: vi.fn(async () => null) },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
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
// ⚠️ `effectivePlan` is DERIVED from the row this test's prisma mock returns,
// never hardcoded. `PATCH /api/posts/[id]` gained a `requestEffectivePlan`
// read (the fix for three independent plan reads disagreeing), and a mock that
// pins a tier unrelated to the fixture user is not a stub — it is the exact
// defect that shipped in `create-sheet-handoff-response.test.ts`, where the
// charge saw LITE and the destination saw MAX and the disagreement therefore
// never went red. Deriving it means the two cannot drift apart.
// Here `user.findUnique` resolves null, so the route's own `owner ? … : null`
// branch yields a null plan — the free rail, which is what these retarget
// cases assume. Derived, not asserted, so seeding a user later just works.
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (user: { plan?: unknown } | null) =>
    (user?.plan as string | undefined) ?? null,
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
  }),
);

import { PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";
const IG_ID = "acct-ig";
const OLD_JOB = "post-post-1-1000000000000";

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });

/** A future publish time so the enqueue delay is a positive, assertable value. */
const FUTURE_AT = new Date(Date.now() + 60 * 60 * 1000);

/** The top-of-handler (stale) read at route.ts:1019. */
function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "a real post",
    videoId: "vid-1",
    campaignId: null,
    publishJobId: OLD_JOB,
    scheduledAt: FUTURE_AT,
    creativePhase: "IDEA",
    editorState: null,
    footageApprovedAt: null,
    editRevisionCount: 0,
    warmupScheduled: false,
    sortOrder: 0,
    manualPostUrls: null,
    publishTransport: null,
    ...overrides,
  };
}

/** The row returned by the scheduledPost.update at route.ts:1485. */
function makeUpdated(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    videoId: "vid-1",
    scheduledAt: FUTURE_AT,
    campaignId: null,
    warmupScheduled: false,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    description: "a real post",
    script: null,
    ...overrides,
  };
}

/**
 * Configure the retarget transaction's lock-held re-read + live-target scan.
 * `locked` is what tx.scheduledPost.findUnique returns under the FOR UPDATE lock;
 * `live` is the PUBLISHING/PUBLISHED target rows the guard scan finds.
 */
function setTx(opts: {
  locked: { status: string; publishJobId: string | null;
} | null;
  live?: Array<{ status: string; connectedAccount: { platform: string } }>;
}) {
  txLockedFindUniqueMock.mockResolvedValue(opts.locked && { publishTransport: null, ...opts.locked });
  txLiveFindManyMock.mockResolvedValue(opts.live ?? []);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });

  prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost());
  prismaMock.scheduledPost.update.mockResolvedValue(makeUpdated());
  // Parent write folded into the retarget transaction.
  txUpdateMock.mockResolvedValue(makeUpdated());
  // Fresh-publishJobId enqueue CAS (C2 re-arm) — default a winning update.
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { id: IG_ID, platform: "INSTAGRAM", username: "creator" },
  ]);
  // Non-tx carry-over queries (TikTok / IG-trial) — no prior settings.
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  // canEnqueue target count (> 0).
  prismaMock.postTarget.count.mockResolvedValue(1);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  postQueueGetJobMock.mockResolvedValue({ remove: vi.fn() });
  postQueueAddMock.mockResolvedValue(undefined);

  // Default tx state: a clean SCHEDULED post owned by OLD_JOB, no live targets.
  setTx({ locked: { status: "SCHEDULED", publishJobId: OLD_JOB } });
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: txQueryRawMock,
        scheduledPost: {
          findUnique: txLockedFindUniqueMock,
          update: txUpdateMock,
        },
        campaign: {
          findUnique: async () => null,
          findFirst: async () => null,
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

describe("PATCH /api/posts/[id] — retarget CAS against a concurrent publish", () => {
  it("H2: refuses (409) and does NOT delete a target already PUBLISHED with a providerPostId", async () => {
    // The worker published this target: it is live on-platform, carrying the
    // providerPostId retry/dedup/analytics depend on.
    setTx({
      locked: { status: "SCHEDULED", publishJobId: OLD_JOB },
      live: [{ status: "PUBLISHED", connectedAccount: { platform: "INSTAGRAM" } }],
    });

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(409);
    // The live target row is NEVER deleted — its providerPostId survives.
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(createManyMock).not.toHaveBeenCalled();
    // An operator trail was left (C3).
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0]).toMatchObject({
      code: "POST_RETARGET_PUBLISH_CONFLICT",
      entityId: POST_ID,
    });
  });

  it("H2 variant: refuses (409) when a target is mid-flight PUBLISHING", async () => {
    setTx({
      locked: { status: "SCHEDULED", publishJobId: OLD_JOB },
      live: [{ status: "PUBLISHING", connectedAccount: { platform: "TIKTOK" } }],
    });

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(409);
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it("H1: refuses (409) when the parent flipped to PUBLISHING after the initial read", async () => {
    // Top-of-handler read still says SCHEDULED (stale). Under the lock the
    // worker's claim is visible: the parent is PUBLISHING.
    setTx({ locked: { status: "PUBLISHING", publishJobId: OLD_JOB } });

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(409);
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(createManyMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
  });

  it("refuses (409) when publishJobId changed between the read and the write", async () => {
    // A newer job owns the row now.
    setTx({ locked: { status: "SCHEDULED", publishJobId: "post-post-1-9999999999999" } });

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(409);
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(createManyMock).not.toHaveBeenCalled();
  });

  it("happy path: replaces targets, mints a FRESH publishJobId, and enqueues exactly one job at the existing scheduledAt", async () => {
    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(200);
    // Targets were swapped.
    expect(deleteManyMock).toHaveBeenCalledTimes(1);
    expect(createManyMock).toHaveBeenCalledTimes(1);
    // Exactly one publish job enqueued.
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    const [jobName, jobData, jobOpts] = postQueueAddMock.mock.calls[0];
    expect(jobName).toBe("publish-post");
    expect(jobData).toEqual({ scheduledPostId: POST_ID });
    // A FRESH, versioned publishJobId (≠ the old one) was minted...
    const newJobId = jobOpts.jobId as string;
    expect(newJobId).toMatch(/^post-post-1-\d+$/);
    expect(newJobId).not.toBe(OLD_JOB);
    // ...and persisted to the row via the CAS'd enqueue write (updateMany).
    const jobIdWrites = prismaMock.scheduledPost.updateMany.mock.calls
    .map((c) => (c[0] as { data?: { publishJobId?: string } }).data?.publishJobId)
      .filter((v): v is string => typeof v === "string");
    expect(jobIdWrites).toContain(newJobId);
    // Scheduled at the EXISTING time (delay ≈ 1h, never negative).
    expect(jobOpts.delay).toBeGreaterThan(0);
    expect(jobOpts.delay).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it("double-post safety: after C2 re-arms, the OLD job's parent claim fails (count 0) and only the NEW job can claim", async () => {
    await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });
    const newJobId = postQueueAddMock.mock.calls[0][2].jobId as string;

    // Model the worker's parent-claim CAS (worker/index.ts:697-704):
    //   updateMany WHERE id=post AND publishJobId=<job> AND status ∈ {SCHEDULED,PUBLISHING}
    // against the row state AFTER C2 overwrote publishJobId to the new id.
    // NOTE: this is a SIMULATION of the worker claim, not the real worker
    // (which runs in a separate Railway process against Redis/Postgres).
    const rowAfterRearm = { publishJobId: newJobId, status: "SCHEDULED" };
    const claimCount = (loadedJobId: string) =>
      rowAfterRearm.publishJobId === loadedJobId &&
      ["SCHEDULED", "PUBLISHING"].includes(rowAfterRearm.status)
        ? 1
        : 0;

    // The stale job (loaded publishJobId = OLD_JOB) can no longer claim → aborts
    // before ANY publish, so it can never re-post the replacement target set.
    expect(claimCount(OLD_JOB)).toBe(0);
    // Only the freshly-enqueued job claims — exactly once.
    expect(claimCount(newJobId)).toBe(1);
  });

  it("boundary: a post with zero existing targets retargets cleanly (no spurious 409)", async () => {
    setTx({ locked: { status: "SCHEDULED", publishJobId: OLD_JOB }, live: [] });

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(200);
    expect(deleteManyMock).toHaveBeenCalledTimes(1);
    expect(createManyMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("editable non-SCHEDULED (FAILED) still retargets, but does NOT re-arm a publish job", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost({ status: "FAILED" }));
    // The retarget parent write is folded into the FOR UPDATE transaction, so the
    // returned (updated) row comes from tx.scheduledPost.update — it must reflect
    // the still-FAILED status so the C2 re-arm (SCHEDULED-only) does NOT fire.
    txUpdateMock.mockResolvedValue(makeUpdated({ status: "FAILED" }));
    setTx({ locked: { status: "FAILED", publishJobId: OLD_JOB } });

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(200);
    expect(deleteManyMock).toHaveBeenCalledTimes(1);
    // No fresh publish job — a FAILED post is not re-armed by an accounts edit.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("a post already PUBLISHING at the initial read is rejected (409) before reaching the retarget", async () => {
    prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost({ status: "PUBLISHING" }));

    const res = await PATCH(makeReq({ postToAccountIds: [IG_ID] }), { params });

    expect(res.status).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it("single source of truth: the resolved status drives BOTH the parent write AND the new target rows", async () => {
    // A FAILED post retargeted WITH a new time is a reschedule → resolvedStatus =
    // requeueStatus = SCHEDULED. That ONE derivation feeds BOTH the folded parent
    // write (baseUpdateData.status) and every new target row (targetRows.status),
    // so parent and targets can never be written to divergent statuses. Mutating
    // the single status derivation reddens BOTH assertions below together.
    prismaMock.scheduledPost.findFirst.mockResolvedValue(makePost({ status: "FAILED" }));
    txUpdateMock.mockResolvedValue(makeUpdated({ status: "SCHEDULED" }));
    setTx({ locked: { status: "FAILED", publishJobId: OLD_JOB } });

    const res = await PATCH(
      makeReq({ postToAccountIds: [IG_ID], scheduledAt: FUTURE_AT.toISOString() }),
      { params },
    );

    expect(res.status).toBe(200);
    // The folded FOR UPDATE parent write AND every new target row read the SAME
    // single derivation. Asserting both halves in ONE toEqual means a change to
    // that derivation reddens the parent-write status and the target-row status
    // TOGETHER — the divergence the two-sources-of-truth bug could hide.
    const parentData = txUpdateMock.mock.calls[0][0].data as { status?: string };
    const createdRows = createManyMock.mock.calls[0][0].data as Array<{ status: string }>;
    expect(createdRows).toHaveLength(1);
    expect({
      parentWriteStatus: parentData.status,
      targetRowStatuses: createdRows.map((r) => r.status),
    }).toEqual({
      parentWriteStatus: "SCHEDULED",
      targetRowStatuses: ["SCHEDULED"],
    });
  });
});
