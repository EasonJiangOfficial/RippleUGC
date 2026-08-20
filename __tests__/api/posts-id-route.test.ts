/**
 * Tests for /api/posts/[id] — PATCH + DELETE handlers.
 *
 * The route is heavy (864 lines) so this test file covers the highest-
 * value branches that have been breaking lately:
 *
 *   PATCH:
 *     - 401 on missing session.
 *     - 404 on cross-user post id (ownership scoping).
 *     - 400 on invalid scheduledAt format.
 *     - 409 when editing non-editable status (e.g. PUBLISHED) with a
 *       non-creative-phase field.
 *     - 200 with creativePhase-only update on a PUBLISHED post
 *       (creative-phase bypass).
 *     - 200 with scheduledAt update on a SCHEDULED post in the future.
 *     - 400 when scheduledAt is inside the 30s buffer.
 *
 *   DELETE:
 *     - 401 on missing session.
 *     - 404 on cross-user post id.
 *     - 200 on owned post (queue removal failures are non-fatal).
 *
 * External deps mocked: requireSession, prisma, queue, redis-pubsub, storage.
 * The test does NOT exercise SSE event publication or BullMQ wiring — those
 * are integration concerns covered separately.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const scheduledPostFindFirstMock = vi.fn();
const scheduledPostUpdateMock = vi.fn();
// The parent write is now a compare-and-set: `prisma.scheduledPost.updateMany`
// on the (id, status, publishJobId) tuple read at the top of the handler,
// followed by a `findUnique` refetch to load the written row. The fresh
// publishJobId enqueue write is ALSO a CAS'd updateMany. These mocks back both.
const scheduledPostUpdateManyMock = vi.fn();
const scheduledPostFindUniqueMock = vi.fn();
// The retarget path folds its parent write INTO the FOR UPDATE transaction, so
// the tx client exposes `scheduledPost.update` too.
const scheduledPostTxUpdateMock = vi.fn();
const scheduledPostDeleteMock = vi.fn();
// Captured so the `findUnique` refetch (and the in-tx retarget update) return a
// row reflecting BOTH the per-test post (findFirst) and the parent-write data —
// mirroring how Postgres returns the post-write row.
let capturedPostRead: Record<string, unknown> | null = null;
let capturedParentData: Record<string, unknown> = {};
// Narrow shape of the Prisma-style write arg the mocks below destructure — a
// row-keyed `where` plus an opaque `data` payload (no `any`).
interface MockWriteArg {
  where: { id: string };
  data: Record<string, unknown>;
}
// The retarget now re-reads the parent UNDER a `SELECT … FOR UPDATE` lock and
// CAS-checks status + publishJobId before the delete+createMany. These two
// mocks back the in-transaction lock read; defaulted (see beforeEach) to an
// EDITABLE, unclaimed re-read so the atomic replacement still runs for these
// (editable, unclaimed) posts — the CAS-rejection paths are covered in
// app/api/posts/[id]/__tests__/retarget-cas.test.ts.
const scheduledPostTxFindUniqueMock = vi.fn();
const txQueryRawMock = vi.fn();
const videoFindFirstMock = vi.fn();
const videoDeleteMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
const postTargetCreateMock = vi.fn();
const postTargetFindManyMock = vi.fn();
const postTargetCreateManyMock = vi.fn();
const postTargetDeleteManyMock = vi.fn();
const postTargetUpdateManyMock = vi.fn();
const postTargetCountMock = vi.fn();
const engagementSessionFindManyMock = vi.fn();
const engagementSessionUpdateManyMock = vi.fn();
const postQueueGetJobMock = vi.fn();
const postQueueAddMock = vi.fn();
const engagementQueueGetJobMock = vi.fn();
const publishPostEventMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const campaignFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const userFindUniqueMock = vi.fn();
const postNeedsApprovalMock = vi.fn();
const notifyApprovalRequestMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

// The route now wraps the deleteMany + createMany target replacement in a
// single interactive prisma.$transaction(async (tx) => ...). The mock invokes
// the callback with a `tx` object that proxies postTarget operations to the
// same per-operation mocks so the existing assertions keep working and the
// all-or-nothing semantics can be exercised. When deleteMany or createMany
// rejects, the awaited callback rejects and $transaction propagates it —
// matching Prisma's rollback-then-throw behavior for the partial-target test.
const prismaTransactionMock = vi.fn(async (arg: unknown) => {
  if (typeof arg === "function") {
    const tx = {
      // The retarget takes the parent row's write lock (raw SELECT … FOR UPDATE)
      // then re-reads status + publishJobId before delete+createMany.
      $queryRaw: (...a: unknown[]) => txQueryRawMock(...a),
      scheduledPost: {
        findUnique: (a: unknown) => scheduledPostTxFindUniqueMock(a),
        // Retarget folds the parent write into the FOR UPDATE transaction.
        update: (a: unknown) => scheduledPostTxUpdateMock(a),
      },
      postTarget: {
        create: (a: unknown) => postTargetCreateMock(a),
        createMany: (a: unknown) => postTargetCreateManyMock(a),
        deleteMany: (a: unknown) => postTargetDeleteManyMock(a),
        updateMany: (a: unknown) => postTargetUpdateManyMock(a),
        count: (a: unknown) => postTargetCountMock(a),
        findMany: (a: unknown) => postTargetFindManyMock(a),
      },
    };
    return (arg as (tx: unknown) => unknown)(tx);
  }
  return undefined;
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (arg: unknown) => prismaTransactionMock(arg),
    scheduledPost: {
      // Capture the read so the refetch merges the parent-write data onto the
      // SAME row the handler read (per test), not a fixed fixture.
      findFirst: async (args: unknown) => {
        const r = await scheduledPostFindFirstMock(args);
        capturedPostRead = r as Record<string, unknown> | null;
        return r;
      },
      update: (args: unknown) => scheduledPostUpdateMock(args),
      updateMany: (args: unknown) => scheduledPostUpdateManyMock(args),
      findUnique: (args: unknown) => scheduledPostFindUniqueMock(args),
      delete: (args: unknown) => scheduledPostDeleteMock(args),
    },
    video: {
      findFirst: (args: unknown) => videoFindFirstMock(args),
      delete: (args: unknown) => videoDeleteMock(args),
    },
    connectedAccount: {
      findMany: (args: unknown) => connectedAccountFindManyMock(args),
    },
    postTarget: {
      create: (args: unknown) => postTargetCreateMock(args),
      createMany: (args: unknown) => postTargetCreateManyMock(args),
      deleteMany: (args: unknown) => postTargetDeleteManyMock(args),
      updateMany: (args: unknown) => postTargetUpdateManyMock(args),
      count: (args: unknown) => postTargetCountMock(args),
      // The target-recreate path now loads existing IG trial-reel flags
      // (prisma.postTarget.findMany) before delete+createMany — the mock
      // must provide it or every accounts-update test TypeErrors.
      findMany: (args: unknown) => postTargetFindManyMock(args),
    },
    engagementSession: {
      findMany: (args: unknown) => engagementSessionFindManyMock(args),
      updateMany: (args: unknown) => engagementSessionUpdateManyMock(args),
    },
    campaign: {
      findUnique: (args: unknown) => campaignFindUniqueMock(args),
      findFirst: (args: unknown) => campaignFindFirstMock(args),
    },
    user: {
      findUnique: (args: unknown) => userFindUniqueMock(args),
    },
  },
}));

// Auto Feedback gate + notify (Codex F2). The gate decides whether a re-queue
// re-enters PENDING_APPROVAL; default OFF so unrelated reschedule tests publish
// normally. notifyApprovalRequest is fire-and-forget; mock as a no-op.
vi.mock("@/lib/approval/gate", () => ({
  postNeedsApproval: (...args: unknown[]) => postNeedsApprovalMock(...args),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: (...args: unknown[]) => notifyApprovalRequestMock(...args),
}));

// The adoption hold notifies the ORG on-site — the only signal a held row gets
// when approvalMode is not DISCORD/SLACK (nothing sweeps stale PENDING_APPROVAL).
const createNotificationMock = vi.fn();
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) => createNotificationMock(...args),
}));

const cancelWarmupJobsMock = vi.fn();
const cancelPostReminderJobMock = vi.fn();
const enqueuePostReminderMock = vi.fn();

vi.mock("@/lib/queue", () => ({
  postQueue: {
    getJob: (id: string) => postQueueGetJobMock(id),
    add: (...args: unknown[]) => postQueueAddMock(...args),
  },
  engagementQueue: {
    getJob: (id: string) => engagementQueueGetJobMock(id),
  },
  // Reschedule/cancel/delete side-effects — the route awaits these. Mock as
  // resolved no-ops so the enqueue/cancel branches can run in tests.
  cancelWarmupJobs: (...args: unknown[]) => cancelWarmupJobsMock(...args),
  cancelPostReminderJob: (...args: unknown[]) => cancelPostReminderJobMock(...args),
  enqueuePostReminder: (...args: unknown[]) => enqueuePostReminderMock(...args),
}));

// Plan gating — only invoked on the draft → real-post (null videoId →
// non-null videoId) transition; default to allowed so unrelated paths pass.
const canCreatePostMock = vi.fn();
vi.mock("@/lib/plan", () => ({
  canCreatePost: (...args: unknown[]) => canCreatePostMock(...args),
  // The reschedule path selects the creator's effective plan to decide whether
  // the row is VA-grid managed (D1).
  EFFECTIVE_PLAN_SELECT: {},
  // scheduleVaWarmupRemindersForUltraPost (lib/va/warmup-reminder.ts:124) reads
  // the creator's effective plan and no-ops for non-ULTRA creators. Every post
  // in this suite is a plain (non-managed, non-ULTRA) creator whose user row
  // carries no plan field, so resolve to the stored plan (defaulting FREE) —
  // never ULTRA — and the warmup path returns before touching the vaAssignment
  // delegate (which this prisma mock intentionally does not model).
  effectivePlan: (user: { plan?: string } | null | undefined) =>
    user?.plan ?? "FREE",
}));

// D1: every row in this suite is a plain (non-managed) post, so the PATCH must
// keep the raw client time and never take the per-VA slot lock. Stub the snap
// module NON-managed — a managed reschedule is covered by
// app/api/posts/[id]/__tests__/managed-reschedule.adversarial.test.ts.
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));

vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...args: unknown[]) => publishPostEventMock(...args),
}));

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn().mockResolvedValue("https://signed/url"),
  deleteStorageObject: (k: string) => deleteStorageObjectMock(k),
  getPublicUrl: (k: string) => `https://public/${k}`,
}));

// Money helpers are pure — pass through the real impl.
vi.mock("@/lib/money", async () => {
  const actual = await vi.importActual<typeof import("@/lib/money")>(
    "@/lib/money",
  );
  return actual;
});

import {
  PATCH,
  DELETE,
  resolveRate,
  alignRevenueWithAggregate,
} from "@/app/api/posts/[id]/route";
import { Prisma } from "@prisma/client";

function makePatch(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function makeDelete(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${id}`, {
    method: "DELETE",
  });
}

const SCHEDULED_POST = {
  id: "post-1",
  userId: "user-1",
  status: "SCHEDULED",
  creativePhase: "NOT_STARTED",
  scheduledAt: new Date("2026-12-01T12:00:00Z"),
  description: "Test post",
  videoId: null,
  campaignId: "cmp-1",
  // Versioned publish job id — every enqueue site stores `post-<id>-<ts>`.
  // The cancel/reschedule/delete paths must look the job up by THIS id, not
  // the un-versioned `post-<id>` (hardening MEDIUM).
  publishJobId: "post-1-1690000000000",
  video: null,
  engagementSessions: [],
  _count: { targets: 0 },
};

const PUBLISHED_POST = {
  ...SCHEDULED_POST,
  id: "post-2",
  status: "PUBLISHED",
  creativePhase: "POSTED",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  capturedPostRead = SCHEDULED_POST;
  capturedParentData = {};
  scheduledPostFindFirstMock.mockResolvedValue(SCHEDULED_POST);
  scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
    Promise.resolve({ ...SCHEDULED_POST, ...data, id: where.id }),
  );
  // Parent CAS: default to a winning compare-and-set (count 1). Capture the
  // written data so the refetch reflects it. The concurrent-publish rejection
  // paths (count 0) are covered in the patch-parent-cas race suite.
  scheduledPostUpdateManyMock.mockImplementation(({ data }: MockWriteArg) => {
    capturedParentData = { ...capturedParentData, ...data };
    return Promise.resolve({ count: 1 });
  });
  // Refetch after the parent CAS: the row the handler wrote (base read + data).
  scheduledPostFindUniqueMock.mockImplementation(() =>
    Promise.resolve({ ...(capturedPostRead ?? SCHEDULED_POST), ...capturedParentData }),
  );
  // Retarget parent write, folded into the FOR UPDATE transaction.
  scheduledPostTxUpdateMock.mockImplementation(({ where, data }: MockWriteArg) =>
    Promise.resolve({ ...(capturedPostRead ?? SCHEDULED_POST), ...data, id: where.id }),
  );
  scheduledPostDeleteMock.mockResolvedValue(SCHEDULED_POST);
  postQueueGetJobMock.mockResolvedValue(null);
  postQueueAddMock.mockResolvedValue(undefined);
  engagementQueueGetJobMock.mockResolvedValue(null);
  publishPostEventMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  connectedAccountFindManyMock.mockResolvedValue([]);
  postTargetDeleteManyMock.mockResolvedValue({ count: 0 });
  postTargetCreateMock.mockResolvedValue({});
  postTargetCreateManyMock.mockResolvedValue({ count: 0 });
  postTargetUpdateManyMock.mockResolvedValue({ count: 0 });
  postTargetCountMock.mockResolvedValue(0);
  postTargetFindManyMock.mockResolvedValue([]);
  // In-tx lock read (retarget re-read AND the F5/F7 re-hold/release/delete
  // re-reads). It must reflect the SAME committed state the handler's other reads
  // see: the base row merged with whatever the #752 parent CAS just wrote — so a
  // re-hold sees PENDING_APPROVAL, a release sees the still-PENDING_APPROVAL row,
  // and a retarget (no plain-CAS write, capturedParentData stays {}) sees the
  // editable base read. Mirrors scheduledPostFindUniqueMock above so every locked
  // tuple check passes for these editable, unclaimed posts (the rejection paths
  // are covered in retarget-cas / rehold-release-delete-atomicity). The raw FOR
  // UPDATE lock is a no-op in the mock.
  txQueryRawMock.mockResolvedValue([]);
  scheduledPostTxFindUniqueMock.mockImplementation(() => {
    const merged = { ...(capturedPostRead ?? SCHEDULED_POST), ...capturedParentData };
    return Promise.resolve({
      status: merged.status,
      publishJobId: merged.publishJobId,
    });
  });
  engagementSessionFindManyMock.mockResolvedValue([]);
  engagementSessionUpdateManyMock.mockResolvedValue({ count: 0 });
  cancelWarmupJobsMock.mockResolvedValue(undefined);
  cancelPostReminderJobMock.mockResolvedValue(undefined);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  canCreatePostMock.mockResolvedValue({ allowed: true });
  campaignFindUniqueMock.mockResolvedValue(null);
  campaignFindFirstMock.mockResolvedValue({ id: "cmp-1" });
  userFindUniqueMock.mockResolvedValue({ name: "Creator", email: "c@x.com" });
  // Default: the campaign does NOT require approval, so re-queues publish
  // normally. Individual F2 tests flip this on.
  postNeedsApprovalMock.mockReturnValue(false);
  notifyApprovalRequestMock.mockResolvedValue({ sent: [], skipped: [], failed: [] });
  createNotificationMock.mockResolvedValue({ ok: true });
});

// ─── PATCH — auth + ownership ──────────────────────────────────────────────

describe("PATCH /api/posts/[id] — auth + ownership", () => {
  it("returns 401 when the session is missing", async () => {
    requireSessionMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });
    const res = await PATCH(makePatch("post-1", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 when the post is not owned by the session user", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(null);
    const res = await PATCH(makePatch("post-1", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(404);
    // Verify the lookup was scoped by userId.
    expect(scheduledPostFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "post-1", userId: "user-1" },
      }),
    );
  });
});

// ─── PATCH — schema ────────────────────────────────────────────────────────

describe("PATCH /api/posts/[id] — schema", () => {
  it("returns 400 on an invalid scheduledAt format", async () => {
    const res = await PATCH(makePatch("post-1", { scheduledAt: "not-a-date" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 on a status outside the user-allowed enum", async () => {
    const res = await PATCH(makePatch("post-1", { status: "PUBLISHED" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 on an unknown creativePhase value", async () => {
    const res = await PATCH(makePatch("post-1", { creativePhase: "INVENTED" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });
});

// ─── PATCH — malformed request body ────────────────────────────────────────
//
// Regression coverage for the "Unexpected end of JSON input" schedule toast:
// `req.json()` used to throw uncaught on a malformed/empty body, which
// escaped PATCH entirely (no boundary existed) and produced a bodyless 500.

describe("PATCH /api/posts/[id] — malformed request body", () => {
  it("returns 400 with { error: \"Invalid JSON body\" } on unparseable JSON", async () => {
    const req = new NextRequest("http://localhost/api/posts/post-1", {
      method: "PATCH",
      body: "{not valid json,,,",
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "post-1" }) });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("returns 400 with { error: \"Invalid JSON body\" } on a completely empty body", async () => {
    const req = new NextRequest("http://localhost/api/posts/post-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "post-1" }) });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });
});

// ─── PATCH — internal error boundary ───────────────────────────────────────
//
// Regression test for the empty-body-500 bug: any throw that escapes the
// handler (a Prisma call mid-PATCH here) must come back as a real JSON
// envelope with server-side logging, never a bodyless response.

describe("PATCH /api/posts/[id] — internal error boundary", () => {
  it("returns 500 with { error: \"Internal server error\" } and logs server-side when a prisma call throws mid-handler", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    scheduledPostFindFirstMock.mockRejectedValueOnce(new Error("connection reset by peer"));

    const res = await PATCH(makePatch("post-1", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-1" }),
    });

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });
});

// ─── PATCH — editable-status guard ────────────────────────────────────────

describe("PATCH /api/posts/[id] — editable-status guard", () => {
  it("returns 409 when editing description on a PUBLISHED post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(
      makePatch("post-2", { description: "new copy" }),
      { params: Promise.resolve({ id: "post-2" }) },
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/scheduled, pending, failed, or rejected/i);
  });

  it("ALLOWS a creativePhase-only update on a PUBLISHED post (bypass)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(makePatch("post-2", { creativePhase: "FILMING" }), {
      params: Promise.resolve({ id: "post-2" }),
    });
    expect(res.status).toBe(200);
    // The parent write is now a CAS: updateMany on the (id, status, publishJobId)
    // tuple read at the top of the handler, with the same data payload.
    expect(scheduledPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "post-2" }),
        data: expect.objectContaining({ creativePhase: "FILMING" }),
      }),
    );
  });
});

// ─── PATCH — time buffer ──────────────────────────────────────────────────

describe("PATCH /api/posts/[id] — scheduledAt time buffer", () => {
  it("rejects a scheduledAt inside the 30-second SCHEDULED buffer", async () => {
    const tenSecondsAhead = new Date(Date.now() + 10_000).toISOString();
    const res = await PATCH(makePatch("post-1", { scheduledAt: tenSecondsAhead }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/30 seconds in the future/i);
  });

  it("accepts a scheduledAt well in the future", async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(makePatch("post-1", { scheduledAt: future }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    expect(scheduledPostUpdateManyMock).toHaveBeenCalled();
  });
});

// ─── PATCH — postToAccountIds ownership (security) ─────────────────────────

describe("PATCH /api/posts/[id] — postToAccountIds ownership", () => {
  it("returns 400 when one or more accounts do not belong to the user", async () => {
    // The caller asks to attach two accounts, but only one is owned by
    // the session user. The handler MUST reject the whole request.
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "acct-owned" },
      // Note: acct-stolen is NOT returned — owner mismatch.
    ]);

    const res = await PATCH(
      makePatch("post-1", {
        postToAccountIds: ["acct-owned", "acct-stolen"],
      }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/one or more accounts/i);

    // CRITICAL: no targets were deleted or created.
    expect(postTargetDeleteManyMock).not.toHaveBeenCalled();
    expect(postTargetCreateMock).not.toHaveBeenCalled();
  });

  it("scopes the ownership query by session userId", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([{ id: "acct-1" }]);

    await PATCH(
      makePatch("post-1", { postToAccountIds: ["acct-1"] }),
      { params: Promise.resolve({ id: "post-1" }) },
    );

    // The find query MUST include the session user id — without it, any
    // account in the table could be attached cross-account.
    expect(connectedAccountFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["acct-1"] }, userId: "user-1" },
      }),
    );
  });

  it("replaces targets atomically when ownership passes (deleteMany + bulk createMany inside one transaction)", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "acct-1" },
      { id: "acct-2" },
    ]);

    const res = await PATCH(
      makePatch("post-1", { postToAccountIds: ["acct-1", "acct-2"] }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);

    // The replacement runs inside a single interactive transaction.
    expect(prismaTransactionMock).toHaveBeenCalledTimes(1);

    // Old targets cleared.
    expect(postTargetDeleteManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-1" },
    });

    // New targets bulk-inserted in ONE createMany — one row per account.
    expect(postTargetCreateManyMock).toHaveBeenCalledTimes(1);
    const createManyArgs = postTargetCreateManyMock.mock.calls[0][0];
    expect(createManyArgs.data).toHaveLength(2);
    expect(createManyArgs.data.map((r: { connectedAccountId: string }) => r.connectedAccountId)).toEqual([
      "acct-1",
      "acct-2",
    ]);
    // The legacy per-account create path is no longer used.
    expect(postTargetCreateMock).not.toHaveBeenCalled();
  });
});

// ─── Codex review regressions ─────────────────────────────────────────────

describe("PATCH /api/posts/[id] — Codex review regressions", () => {
  // CRITICAL 1: youtubeSettingsMap mutation
  it("CRITICAL 1: does not mutate the parsed youtubeSettings record with server defaults", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "yt-acct", platform: "YOUTUBE", username: "creator" },
    ]);
    const sentSettings: Record<string, unknown> = {};
    const res = await PATCH(
      makePatch("post-1", {
        postToAccountIds: ["yt-acct"],
        youtubeSettings: sentSettings,
      }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);
    // The caller's settings record must NOT have been mutated to include
    // a server-injected default for the YouTube account.
    expect(sentSettings).toEqual({});
  });

  // HIGH 3: postNow / campaignId hit editsOtherFields
  it("HIGH 3a: returns 409 when PATCHing postNow on a PUBLISHED post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(
      makePatch("post-2", {
        postNow: true,
        scheduledAt: new Date(Date.now() + 60 * 1000).toISOString(),
      }),
      { params: Promise.resolve({ id: "post-2" }) },
    );
    expect(res.status).toBe(409);
  });

  it("HIGH 3b: returns 409 when reassigning campaignId on a PUBLISHED post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await PATCH(
      makePatch("post-2", { campaignId: "cmp-2" }),
      { params: Promise.resolve({ id: "post-2" }) },
    );
    expect(res.status).toBe(409);
  });

  // HIGH 4: description code path uses `!== undefined` (mirrors hashtags/script
  // pattern below). Note the zod schema separately enforces min(1), so an
  // explicit empty string can't reach the update layer through the public
  // route today — this asserts the in-route persistence guard is correct
  // even if the schema is relaxed (e.g. to allow clearing description).
  it("HIGH 4: PATCH includes `description` in the update payload whenever it is provided", async () => {
    const res = await PATCH(makePatch("post-1", { description: "new" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    const updateArgs = scheduledPostUpdateManyMock.mock.calls[0][0];
    expect(Object.prototype.hasOwnProperty.call(updateArgs.data, "description")).toBe(true);
    expect(updateArgs.data.description).toBe("new");
  });
});

// ─── Hardening: transactional PostTarget re-create (HIGH) ──────────────────

describe("PATCH /api/posts/[id] — transactional target re-create", () => {
  it("does NOT commit a partial target set when an insert fails mid-replacement", async () => {
    // A duplicate accountId hitting the @@unique([scheduledPostId,
    // connectedAccountId]) constraint raises P2002 on createMany. The
    // replacement must roll back as a unit: because deleteMany + createMany
    // run inside ONE $transaction, a failed insert means the old targets are
    // NOT wiped (the throw aborts the whole transaction before commit) and
    // the route surfaces an error instead of stranding a partial/empty set.
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "acct-1" },
      { id: "acct-2" },
    ]);
    // Simulate the unique-constraint failure on the bulk insert.
    postTargetCreateManyMock.mockRejectedValueOnce(
      new Error("Unique constraint failed (P2002)"),
    );

    // Previously this uncaught throw escaped PATCH entirely (a rejected
    // promise — in production, an empty-body 500 that made the client's
    // `res.json()` throw "Unexpected end of JSON input"). The route-wide
    // JSON error boundary now catches it and returns a proper 500 envelope
    // instead — the atomicity guarantee below (transaction called once, no
    // enqueue) is what actually matters and is unchanged by the boundary.
    const res = await PATCH(
      makePatch("post-1", { postToAccountIds: ["acct-1", "acct-2"] }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });

    // The replacement was attempted inside a single transaction…
    expect(prismaTransactionMock).toHaveBeenCalledTimes(1);
    // …and the publish job was NEVER enqueued off a half-written target set.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("carries youtubeCategoryId through the target-recreate path", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "yt-acct", platform: "YOUTUBE", username: "creator" },
    ]);

    const res = await PATCH(
      makePatch("post-1", {
        postToAccountIds: ["yt-acct"],
        youtubeSettings: {
          "yt-acct": {
            title: "My video",
            privacy: "public",
            categoryId: "27",
            madeForKids: false,
          },
        },
      }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);

    expect(postTargetCreateManyMock).toHaveBeenCalledTimes(1);
    const rows = postTargetCreateManyMock.mock.calls[0][0].data;
    expect(rows).toHaveLength(1);
    expect(rows[0].youtubeCategoryId).toBe("27");
    expect(rows[0].youtubeTitle).toBe("My video");
    expect(rows[0].youtubePrivacy).toBe("public");
  });

  it("omits youtubeCategoryId when the caller did not provide one", async () => {
    connectedAccountFindManyMock.mockResolvedValueOnce([
      { id: "yt-acct", platform: "YOUTUBE", username: "creator" },
    ]);

    const res = await PATCH(
      makePatch("post-1", {
        postToAccountIds: ["yt-acct"],
        youtubeSettings: {
          "yt-acct": {
            title: "No category",
            privacy: "unlisted",
            madeForKids: false,
          },
        },
      }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);

    const rows = postTargetCreateManyMock.mock.calls[0][0].data;
    // No category key written — the field stays undefined rather than null,
    // so the DB default ("24" = Entertainment) applies downstream.
    expect("youtubeCategoryId" in rows[0]).toBe(false);
  });
});

// ─── Hardening: correct versioned publish-job lookup (MEDIUM) ──────────────

describe("publish job lookup uses the versioned publishJobId", () => {
  it("PATCH reschedule removes the job by the stored versioned id, not post-<id>", async () => {
    const removeMock = vi.fn().mockResolvedValue(undefined);
    postQueueGetJobMock.mockResolvedValue({ remove: removeMock });

    // A SCHEDULED post WITH a real video + a stored versioned publishJobId,
    // and one existing target so canEnqueue passes.
    const versionedId = "post-1-1700000000000";
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      videoId: "vid-1",
      publishJobId: versionedId,
    });
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({
        ...SCHEDULED_POST,
        videoId: "vid-1",
        ...data,
        id: where.id,
      }),
    );
    postTargetCountMock.mockResolvedValue(1);

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(makePatch("post-1", { scheduledAt: future }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);

    // The lookup MUST use the versioned id; the old un-versioned `post-1`
    // would never match the enqueued job.
    expect(postQueueGetJobMock).toHaveBeenCalledWith(versionedId);
    expect(postQueueGetJobMock).not.toHaveBeenCalledWith("post-1");
    expect(removeMock).toHaveBeenCalledTimes(1);
  });

  it("PATCH reschedule skips removal cleanly when publishJobId is null (no un-versioned lookup)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      videoId: "vid-1",
      publishJobId: null,
    });
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({
        ...SCHEDULED_POST,
        videoId: "vid-1",
        ...data,
        id: where.id,
      }),
    );
    postTargetCountMock.mockResolvedValue(1);

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(makePatch("post-1", { scheduledAt: future }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    // With no stored id there is nothing to remove — and crucially we never
    // fall back to the bogus un-versioned `post-1` lookup.
    expect(postQueueGetJobMock).not.toHaveBeenCalledWith("post-1");
  });

  it("DELETE removes the publish job by the stored versioned id", async () => {
    const removeMock = vi.fn().mockResolvedValue(undefined);
    postQueueGetJobMock.mockResolvedValue({ remove: removeMock });

    const versionedId = "post-1-1700000000000";
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      publishJobId: versionedId,
    });

    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    expect(postQueueGetJobMock).toHaveBeenCalledWith(versionedId);
    expect(postQueueGetJobMock).not.toHaveBeenCalledWith("post-1");
    expect(removeMock).toHaveBeenCalledTimes(1);
  });

  it("DELETE skips the publish-job lookup entirely when publishJobId is null", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      publishJobId: null,
    });

    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    // No publish-job lookup at all (engagement jobs are looked up via a
    // different mock), so the publish queue getJob is never the bogus id.
    expect(postQueueGetJobMock).not.toHaveBeenCalledWith("post-1");
  });
});

// ─── Auto Feedback security — PENDING_APPROVAL is system-owned (F1/F2) ──────

describe("PATCH /api/posts/[id] — Auto Feedback PENDING_APPROVAL guards", () => {
  const HELD_POST = {
    ...SCHEDULED_POST,
    id: "post-held",
    status: "PENDING_APPROVAL",
    videoId: "vid-held",
  };
  const FAILED_POST = {
    ...SCHEDULED_POST,
    id: "post-failed",
    status: "FAILED",
    videoId: "vid-failed",
  };

  it("F1: a creator CANNOT set PENDING_APPROVAL via PATCH — zod rejects the status (400)", async () => {
    // PENDING_APPROVAL is no longer in the user-settable status enum, so the
    // schema rejects it before any transition logic runs.
    const res = await PATCH(
      makePatch("post-1", { status: "PENDING_APPROVAL" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(400);
    // No write, no enqueue.
    expect(scheduledPostUpdateManyMock).not.toHaveBeenCalled();
    expect(scheduledPostUpdateMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("F2: a creator CANNOT release a held post (PENDING_APPROVAL → SCHEDULED) — 409, no publish", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(HELD_POST);
    const res = await PATCH(
      makePatch("post-held", { status: "SCHEDULED" }),
      { params: Promise.resolve({ id: "post-held" }) },
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.phase).toBe("status-transition");
    expect(body.from).toBe("PENDING_APPROVAL");
    expect(body.to).toBe("SCHEDULED");
    // Critically: the post was NOT released and NO publish job was enqueued —
    // only the brand's /approve can release a held post.
    expect(scheduledPostUpdateManyMock).not.toHaveBeenCalled();
    expect(scheduledPostUpdateMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("F2: a creator CAN still drop a held post (PENDING_APPROVAL → CANCELLED)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(HELD_POST);
    scheduledPostUpdateMock.mockImplementationOnce(({ where, data }: any) =>
      Promise.resolve({ ...HELD_POST, ...data, id: where.id }),
    );
    const res = await PATCH(
      makePatch("post-held", { status: "CANCELLED" }),
      { params: Promise.resolve({ id: "post-held" }) },
    );
    expect(res.status).toBe(200);
    const updateArgs = scheduledPostUpdateManyMock.mock.calls[0][0];
    expect(updateArgs.data.status).toBe("CANCELLED");
    // Dropping a held post never enqueues a publish job.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("F2 re-hold: rescheduling a FAILED post on an approval-required campaign RE-ENTERS PENDING_APPROVAL (no publish job)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(FAILED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...FAILED_POST, ...data, id: where.id }),
    );
    // The destination campaign force-enables approval.
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: true,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    });
    postNeedsApprovalMock.mockReturnValue(true);
    postTargetCountMock.mockResolvedValue(1);

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(
      makePatch("post-failed", { scheduledAt: future }),
      { params: Promise.resolve({ id: "post-failed" }) },
    );
    expect(res.status).toBe(200);

    // The persisted status is PENDING_APPROVAL — NOT SCHEDULED.
    const statusWrites = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(statusWrites).toContain("PENDING_APPROVAL");
    expect(statusWrites).not.toContain("SCHEDULED");

    // The held post does NOT get a publish job — only the brand's /approve does.
    expect(postQueueAddMock).not.toHaveBeenCalled();
    // Targets are pinned back to PENDING_APPROVAL so the worker never claims them.
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "PENDING_APPROVAL" }),
      }),
    );
  });

  it("re-queue WITHOUT an approval campaign still publishes normally (gate OFF ⇒ SCHEDULED + enqueue)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(FAILED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...FAILED_POST, ...data, id: where.id }),
    );
    postNeedsApprovalMock.mockReturnValue(false); // own/non-approval campaign
    postTargetCountMock.mockResolvedValue(1);

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(
      makePatch("post-failed", { scheduledAt: future }),
      { params: Promise.resolve({ id: "post-failed" }) },
    );
    expect(res.status).toBe(200);

    const statusWrites = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(statusWrites).toContain("SCHEDULED");
    expect(statusWrites).not.toContain("PENDING_APPROVAL");
    // Normal publish path enqueues the job.
    expect(postQueueAddMock).toHaveBeenCalled();
  });
});

// ─── Re-queue resets stale (FAILED/REJECTED) targets ──────────────────────
//
// Bugbot finding: after a brand REJECT, every PostTarget is REJECTED. When a
// creator re-queues a REJECTED post (REJECTED → SCHEDULED), the parent becomes
// SCHEDULED but the targets used to stay REJECTED — a SCHEDULED post whose
// targets never publish. The reset must (a) cover REJECTED (not just FAILED),
// (b) fire on the REJECTED → SCHEDULED re-queue (not only the FAILED
// reschedule), and (c) re-hold to PENDING_APPROVAL when the campaign requires
// approval. Targets and parent must stay consistent.
describe("PATCH /api/posts/[id] — re-queue resets stale targets", () => {
  const REJECTED_POST = {
    ...SCHEDULED_POST,
    id: "post-rej",
    status: "REJECTED",
    videoId: "vid-rej",
  };
  const FAILED_POST = {
    ...SCHEDULED_POST,
    id: "post-failed",
    status: "FAILED",
    videoId: "vid-failed",
  };

  it("REJECTED → SCHEDULED is REFUSED even on a NON-approval campaign", async () => {
    // 2026-07-31 — owner: "if a reviewer denied it, it shouldnt be allowed to
    // be scheduled". This case used to assert the OPPOSITE: parent to
    // SCHEDULED, targets reset to SCHEDULED, nobody re-reviewing. On a
    // non-approval campaign the gate returned false, so the post simply went
    // back on the schedule. `USER_TRANSITIONS.REJECTED` is now `[]`, so the
    // move is refused before any write. (The FAILED-post case below still
    // covers the stale-target reset, which is unchanged for that path.)
    scheduledPostFindFirstMock.mockResolvedValueOnce(REJECTED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...REJECTED_POST, ...data, id: where.id }),
    );
    postNeedsApprovalMock.mockReturnValue(false); // not held — and it no longer matters
    postTargetCountMock.mockResolvedValue(1);

    const res = await PATCH(
      makePatch("post-rej", { status: "SCHEDULED" }),
      { params: Promise.resolve({ id: "post-rej" }) },
    );
    expect(res.status).toBe(409);

    // Refused BEFORE any write — no parent status move, no target touch.
    const statusWrites = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(statusWrites).not.toContain("SCHEDULED");
    expect(postTargetUpdateManyMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("the explicit RESUBMIT holds a denied post and pins its targets", async () => {
    // The replacement path. `postNeedsApproval` returns FALSE here — the hold
    // is asserted by the route, not derived from campaign policy, which is
    // exactly the hole the case above used to document.
    scheduledPostFindFirstMock.mockResolvedValueOnce(REJECTED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...REJECTED_POST, ...data, id: where.id }),
    );
    postNeedsApprovalMock.mockReturnValue(false);
    postTargetCountMock.mockResolvedValue(1);

    const res = await PATCH(
      makePatch("post-rej", { resubmitForReview: true }),
      { params: Promise.resolve({ id: "post-rej" }) },
    );
    expect(res.status).toBe(200);

    const statusWrites = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(statusWrites).toContain("PENDING_APPROVAL");
    expect(statusWrites).not.toContain("SCHEDULED");
    expect(postQueueAddMock).not.toHaveBeenCalled();

    // Every target pinned to PENDING_APPROVAL so the worker never claims one.
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-rej" },
      data: { status: "PENDING_APPROVAL" },
    });
  });

  it("RESUBMIT on an APPROVAL-required campaign: re-holds to PENDING_APPROVAL, ALL targets pinned to PENDING_APPROVAL", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(REJECTED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...REJECTED_POST, ...data, id: where.id }),
    );
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: true,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    });
    postNeedsApprovalMock.mockReturnValue(true); // re-held
    postTargetCountMock.mockResolvedValue(1);

    const res = await PATCH(
      makePatch("post-rej", { resubmitForReview: true }),
      { params: Promise.resolve({ id: "post-rej" }) },
    );
    expect(res.status).toBe(200);

    // Parent re-enters PENDING_APPROVAL, never SCHEDULED, and never enqueues.
    const statusWrites = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(statusWrites).toContain("PENDING_APPROVAL");
    expect(statusWrites).not.toContain("SCHEDULED");
    expect(postQueueAddMock).not.toHaveBeenCalled();

    // ALL targets pinned to PENDING_APPROVAL (re-hold block), so the worker
    // never claims them — and the SCHEDULED reset never runs.
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-rej" },
      data: { status: "PENDING_APPROVAL" },
    });
    const resetToScheduled = postTargetUpdateManyMock.mock.calls.some(
      (c) => c[0]?.data?.status === "SCHEDULED",
    );
    expect(resetToScheduled).toBe(false);
  });

  // Bugbot (HIGH — "Campaign move bypasses approval"): a creator could PATCH
  // `campaignId` to MOVE an already-SCHEDULED post onto a brand campaign that
  // force-enables approval WITHOUT touching status or scheduledAt. The re-hold
  // gate used to fire only on a FAILED reschedule or an explicit → SCHEDULED
  // re-queue, so the moved post stayed SCHEDULED and its existing publish job
  // still ran — publishing past the brand's gate. The move must now re-hold.
  it("bare campaign MOVE of a SCHEDULED post onto an approval-required campaign re-holds to PENDING_APPROVAL + cancels the publish job", async () => {
    const SCHEDULED_WITH_VIDEO = {
      ...SCHEDULED_POST,
      id: "post-move",
      status: "SCHEDULED",
      videoId: "vid-move",
      campaignId: "cmp-old", // currently in a non-approval campaign
      publishJobId: "post-move-1690000000000",
    };
    scheduledPostFindFirstMock.mockResolvedValueOnce(SCHEDULED_WITH_VIDEO);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...SCHEDULED_WITH_VIDEO, ...data, id: where.id }),
    );
    // Ownership check on the destination campaign passes.
    campaignFindFirstMock.mockResolvedValue({ id: "cmp-new" });
    // Re-hold gate loads the destination campaign — it requires approval.
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-new",
      brandId: "brand-1",
      requireApproval: true,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    });
    postNeedsApprovalMock.mockReturnValue(true); // held by the gate
    postTargetCountMock.mockResolvedValue(1);
    // The stale publish job exists and must be removed.
    const removeMock = vi.fn().mockResolvedValue(undefined);
    postQueueGetJobMock.mockResolvedValue({ remove: removeMock });

    // No status, no scheduledAt — ONLY a campaign move.
    const res = await PATCH(
      makePatch("post-move", { campaignId: "cmp-new" }),
      { params: Promise.resolve({ id: "post-move" }) },
    );
    expect(res.status).toBe(200);

    // Parent is pinned to PENDING_APPROVAL (never left SCHEDULED) and never
    // enqueues a new publish job.
    const statusWrites = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(statusWrites).toContain("PENDING_APPROVAL");
    expect(statusWrites).not.toContain("SCHEDULED");
    expect(postQueueAddMock).not.toHaveBeenCalled();

    // The existing publish job is cancelled so the worker can't pick it up,
    // and ALL targets are pinned to PENDING_APPROVAL.
    expect(removeMock).toHaveBeenCalled();
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-move" },
      data: { status: "PENDING_APPROVAL" },
    });
  });

  // Bugbot (MEDIUM — "Campaign move leaves held posts stuck"): the SYMMETRIC
  // case of the re-hold gate above. A creator MOVES an already-HELD post
  // (PENDING_APPROVAL) onto a campaign that NO LONGER needs approval (own /
  // community / non-approval brand). Before the fix, nothing cleared the hold:
  // the post stayed PENDING_APPROVAL with held targets, no brand approve path,
  // and no publish job → permanently stuck. The move must now RELEASE it to
  // SCHEDULED, flip the held targets to SCHEDULED, and enqueue a publish job
  // against the post's existing scheduledAt (5-min buffer if already passed).
  it("bare campaign MOVE of a HELD post onto a NON-approval campaign RELEASES it to SCHEDULED + enqueues a publish job", async () => {
    const futureScheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const HELD_POST = {
      ...SCHEDULED_POST,
      id: "post-release",
      status: "PENDING_APPROVAL",
      videoId: "vid-release",
      campaignId: "cmp-brand", // currently in an approval campaign
      publishJobId: "post-release-1690000000000",
      scheduledAt: futureScheduledAt,
    };
    scheduledPostFindFirstMock.mockResolvedValueOnce(HELD_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...HELD_POST, ...data, id: where.id }),
    );
    // Ownership check on the destination campaign passes.
    campaignFindFirstMock.mockResolvedValue({ id: "cmp-own" });
    // Re-hold gate loads the destination campaign — it does NOT require approval.
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-own",
      brandId: null,
      requireApproval: false,
      approvalMode: "NONE",
      brand: null,
    });
    postNeedsApprovalMock.mockReturnValue(false); // destination clears the hold
    postTargetCountMock.mockResolvedValue(1);
    // The stale held-life publish job exists and must be removed before re-mint.
    const removeMock = vi.fn().mockResolvedValue(undefined);
    postQueueGetJobMock.mockResolvedValue({ remove: removeMock });

    // No status, no scheduledAt — ONLY a campaign move off the approval campaign.
    const res = await PATCH(
      makePatch("post-release", { campaignId: "cmp-own" }),
      { params: Promise.resolve({ id: "post-release" }) },
    );
    expect(res.status).toBe(200);

    // Parent is released to SCHEDULED (never stays PENDING_APPROVAL). Under the F5
    // fix this flip happens INSIDE the release's FOR UPDATE tx
    // (tx.scheduledPost.update), together with the fresh job — so the row is never
    // observable as (SCHEDULED, stale-job). The plain #752 parent write
    // (updateMany) deliberately carries NO status for a release: the row stays
    // PENDING_APPROVAL until the locked tx flips it.
    const txStatusWrites = scheduledPostTxUpdateMock.mock.calls
      .map((c) => (c[0] as { data?: { status?: string } }).data?.status)
      .filter(Boolean);
    expect(txStatusWrites).toContain("SCHEDULED");
    const parentUpdateManyStatuses = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0].data?.status)
      .filter(Boolean);
    expect(parentUpdateManyStatuses).not.toContain("PENDING_APPROVAL");

    // Held targets are flipped to SCHEDULED so the worker can claim them.
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-release", status: "PENDING_APPROVAL" },
      data: { status: "SCHEDULED" },
    });

    // The stale job is removed and a fresh publish job is enqueued against the
    // still-future scheduledAt (no buffer needed since it hasn't passed).
    expect(removeMock).toHaveBeenCalled();
    expect(postQueueAddMock).toHaveBeenCalledWith(
      "publish-post",
      { scheduledPostId: "post-release" },
      expect.objectContaining({ jobId: expect.stringContaining("post-release-") }),
    );
  });

  it("bare campaign MOVE of a HELD post with a PASSED scheduledAt releases with a 5-min publish buffer", async () => {
    const pastScheduledAt = new Date(Date.now() - 60 * 60 * 1000); // 1h ago
    const HELD_PAST = {
      ...SCHEDULED_POST,
      id: "post-release-past",
      status: "PENDING_APPROVAL",
      videoId: "vid-past",
      campaignId: "cmp-brand",
      publishJobId: null,
      scheduledAt: pastScheduledAt,
    };
    scheduledPostFindFirstMock.mockResolvedValueOnce(HELD_PAST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...HELD_PAST, ...data, id: where.id }),
    );
    campaignFindFirstMock.mockResolvedValue({ id: "cmp-own" });
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-own",
      brandId: null,
      requireApproval: false,
      approvalMode: "NONE",
      brand: null,
    });
    postNeedsApprovalMock.mockReturnValue(false);
    postTargetCountMock.mockResolvedValue(1);

    const res = await PATCH(
      makePatch("post-release-past", { campaignId: "cmp-own" }),
      { params: Promise.resolve({ id: "post-release-past" }) },
    );
    expect(res.status).toBe(200);

    // A passed-due release uses the 5-min buffer delay (never a negative delay).
    expect(postQueueAddMock).toHaveBeenCalledWith(
      "publish-post",
      { scheduledPostId: "post-release-past" },
      expect.objectContaining({ delay: 5 * 60 * 1000 }),
    );
  });

  it("FAILED reschedule resets BOTH FAILED and REJECTED targets (consistency)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(FAILED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...FAILED_POST, ...data, id: where.id }),
    );
    postNeedsApprovalMock.mockReturnValue(false);
    postTargetCountMock.mockResolvedValue(1);

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(
      makePatch("post-failed", { scheduledAt: future }),
      { params: Promise.resolve({ id: "post-failed" }) },
    );
    expect(res.status).toBe(200);

    // The reset now covers REJECTED too — previously it was FAILED-only, so a
    // FAILED post carrying a REJECTED target left it stranded.
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith({
      where: {
        scheduledPostId: "post-failed",
        status: { in: ["FAILED", "REJECTED"] },
      },
      data: { status: "SCHEDULED" },
    });
  });

  it("re-queue with postToAccountIds does NOT run the stale-target reset (targets were just recreated at the new status)", async () => {
    // Fixtured on the FAILED reschedule rather than a denied post: after
    // 2026-07-31 a denied post cannot reach SCHEDULED at all, and the ONE path
    // out of REJECTED always re-holds — so `isRequeueToScheduled &&
    // !reHoldForApproval`, the branch this test is about, is now reachable only
    // from FAILED. The behaviour under test is unchanged.
    scheduledPostFindFirstMock.mockResolvedValueOnce(FAILED_POST);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: any) =>
      Promise.resolve({ ...FAILED_POST, ...data, id: where.id }),
    );
    postNeedsApprovalMock.mockReturnValue(false);
    postTargetCountMock.mockResolvedValue(1);
    connectedAccountFindManyMock.mockResolvedValue([
      { id: "acct-1", platform: "INSTAGRAM", username: "ig" },
    ]);

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await PATCH(
      makePatch("post-failed", {
        scheduledAt: future,
        postToAccountIds: ["acct-1"],
      }),
      { params: Promise.resolve({ id: "post-failed" }) },
    );
    expect(res.status).toBe(200);

    // The target set was fully recreated (deleteMany + createMany) at the
    // parent's new status, so the stale-status reset must NOT run.
    const ranStaleReset = postTargetUpdateManyMock.mock.calls.some((c) =>
      Array.isArray(c[0]?.where?.status?.in),
    );
    expect(ranStaleReset).toBe(false);
    expect(postTargetCreateManyMock).toHaveBeenCalled();
  });
});

// ─── Defect 2 (independent review): `videoId: null` must actually detach ───
// "Remove uploaded video" in PlannerSlideout used to only clear local state,
// leaving the row's videoId (and its early-attach-minted public review link,
// #1160) live server-side. The schema now accepts `videoId: null` (was
// non-nullable optional) and the update-data builder uses `!== undefined`
// (was truthy) so an explicit null persists instead of being silently
// dropped — mirrors the existing nextCampaignId "pass null to detach"
// pattern. See lib/review-link/auto-mint.ts / surface.ts (untouched, both
// already handle a nulled videoId correctly: eligibility requires a
// non-null videoId, so the derived reviewLink surface recomputes to null
// the instant the row's videoId is nulled, even though the token row itself
// is left in place rather than revoked).
describe("PATCH /api/posts/[id] — videoId: null detach (defect 2)", () => {
  const ATTACHED_POST = {
    ...SCHEDULED_POST,
    videoId: "vid-attached",
    reviewPublicId: "existing-token",
    reviewLinkVideoId: "vid-attached",
    reviewLinkExpiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
    reviewLinkRevokedAt: null,
    autoFeedbackOverride: null,
    user: { reviewLinksDisabled: false },
  };

  it("persists videoId: null (does not silently drop it) and the response's derived reviewLink recomputes to null", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(ATTACHED_POST);

    const res = await PATCH(makePatch("post-1", { videoId: null }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);

    // The CAS write actually carried `videoId: null` — the bug this
    // regression guards against is the truthy check silently omitting it
    // from `data`, leaving the prior videoId (and its live review link)
    // attached.
    // Locate the write by WHAT IT CARRIES, not by call order: a detach now also
    // issues a follow-up disarm write (`{ publishJobId: null }`, which clears
    // the retained BullMQ job — see "detach disarms the row" in
    // app/api/posts/[id]/__tests__/patch-parent-cas.test.ts), so `.at(-1)` is
    // no longer the CAS and asserting on it tested the wrong call.
    const casCall = scheduledPostUpdateManyMock.mock.calls
      .map((c) => c[0])
      .find((a) => a?.data && "videoId" in a.data);
    expect(casCall).toBeDefined();
    expect(casCall!.data).toHaveProperty("videoId", null);

    const body = await res.json();
    expect(body.videoId).toBeNull();
    // Not eligible without a video — the derived surface is null, not a
    // stale/"NONE" state and not the raw bearer token.
    expect(body.reviewLink).toBeNull();
    // The raw link columns are stripped off the response regardless.
    expect(body.reviewPublicId).toBeUndefined();
    expect(body.reviewLinkVideoId).toBeUndefined();
  });

  it("a PATCH that never mentions videoId does not touch it or derive a reviewLink field at all", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(ATTACHED_POST);

    const res = await PATCH(
      makePatch("post-1", { description: "unrelated edit" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);

    const casCall = scheduledPostUpdateManyMock.mock.calls.at(-1)?.[0];
    expect(casCall.data).not.toHaveProperty("videoId");

    const body = await res.json();
    // Gated on `videoId !== undefined` — a non-attach PATCH keeps the prior
    // (no derived field) response shape rather than recomputing one.
    expect(body).not.toHaveProperty("reviewLink");
  });
});

// ─── DELETE ────────────────────────────────────────────────────────────────

describe("DELETE /api/posts/[id]", () => {
  it("returns 401 when the session is missing", async () => {
    requireSessionMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(401);
  });


  it("returns 409 for PARTIALLY_PUBLISHED posts (live content)", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      status: "PARTIALLY_PUBLISHED",
      creativePhase: "ERROR",
    });
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(409);
    expect(scheduledPostDeleteMock).not.toHaveBeenCalled();
  });

  it("returns 409 for PUBLISHED posts", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(PUBLISHED_POST);
    const res = await DELETE(makeDelete("post-2"), {
      params: Promise.resolve({ id: "post-2" }),
    });
    expect(res.status).toBe(409);
    expect(scheduledPostDeleteMock).not.toHaveBeenCalled();
  });

  it("returns 404 on a non-owned post", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce(null);
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(404);
    expect(scheduledPostDeleteMock).not.toHaveBeenCalled();
  });

  it("returns 500 with { error: \"Internal server error\" } and logs server-side when a prisma call throws mid-handler", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    scheduledPostFindFirstMock.mockRejectedValueOnce(new Error("connection reset by peer"));

    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("deletes the post + returns { success: true } on the happy path", async () => {
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ success: true });
    expect(scheduledPostDeleteMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "post-1" } }),
    );
  });

  it("does NOT crash when BullMQ getJob throws (queue unavailable)", async () => {
    // The route logs a console.warn for queue-cleanup failures. Stub it
    // so CI output stays clean; the test asserts the warn fired so the
    // operator-side visibility is still validated.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    postQueueGetJobMock.mockRejectedValueOnce(new Error("Redis down"));
    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);
    // The delete still ran despite the queue failure.
    expect(scheduledPostDeleteMock).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("attempts to clean up engagement jobs for each engagement session", async () => {
    scheduledPostFindFirstMock.mockResolvedValueOnce({
      ...SCHEDULED_POST,
      engagementSessions: [{ id: "sess-1" }, { id: "sess-2" }],
    });
    const fakeJob = { remove: vi.fn().mockResolvedValue(undefined) };
    engagementQueueGetJobMock.mockResolvedValue(fakeJob as unknown as null);

    const res = await DELETE(makeDelete("post-1"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(200);

    // Pre + post jobs per session × 2 sessions = 4 calls.
    expect(engagementQueueGetJobMock).toHaveBeenCalledTimes(4);
  });
});

// ─── resolveRate — snapshot presence from RAW column nullness ───────────────
//
// Adversarial review finding 3 (PR #280): the base-pay snapshot column must
// be `?? null`-normalized like the CPM columns. A snapshot row shape whose
// select omits paymentPerVideoSnapshot reads it as undefined; the old
// `!== null` check registered that as "has a snapshot" and silently priced
// the post at $0 base instead of falling back to the campaign's current
// rate. Mirrors lib/__tests__/pay-aggregate.test.ts for resolveRowRate.

type RateArgs = Parameters<typeof resolveRate>;

const RATE_CAMPAIGN = {
  paymentPerVideo: new Prisma.Decimal(35),
  basePayMinViews: 1000,
  viewBonuses: [{ views: 100_000, bonus: 100 }],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
} as unknown as RateArgs[1];

describe("resolveRate — undefined snapshot columns are NOT a snapshot", () => {
  it("an UNDEFINED paymentPerVideoSnapshot column (narrow select) falls back to the campaign rate", async () => {
    const row = {
      // paymentPerVideoSnapshot deliberately MISSING (undefined).
      basePayMinViewsSnapshot: 0,
      viewBonusesSnapshot: null,
      viewBonusModeSnapshot: "REPLACE",
      cpmRateSnapshot: null,
      cpmViewUnitSnapshot: 1000,
      cpmCapViewsSnapshot: null,
      cpmTiersSnapshot: null,
      manualEarningsOverride: null,
    } as unknown as RateArgs[0][number];

    const rate = resolveRate([row], RATE_CAMPAIGN);

    expect(rate.paymentPerVideo).toBe(35); // campaign fallback — NOT a silent $0
    expect(rate.basePayMinViews).toBe(1000);
    expect(rate.viewBonuses).toEqual([{ views: 100_000, bonus: 100 }]);
  });

  it("a REAL base-pay snapshot still wins over the campaign rate", async () => {
    const row = {
      paymentPerVideoSnapshot: new Prisma.Decimal(40),
      basePayMinViewsSnapshot: 2000,
      viewBonusesSnapshot: null,
      viewBonusModeSnapshot: "REPLACE",
      cpmRateSnapshot: null,
      cpmViewUnitSnapshot: 1000,
      cpmCapViewsSnapshot: null,
      cpmTiersSnapshot: null,
      manualEarningsOverride: null,
    } as unknown as RateArgs[0][number];

    const rate = resolveRate([row], RATE_CAMPAIGN);

    expect(rate.paymentPerVideo).toBe(40);
    expect(rate.basePayMinViews).toBe(2000);
  });
});

// ─── alignRevenueWithAggregate — canonical campaign-level bonus attribution ──
//
// Bugbot (PR #280): the post detail applied view bonuses PER VIDEO on that
// post's best-platform views, while finances / pay cycles / brand breakdown
// pay ONE campaign-level bonus on SUMMED views (computeAggregatePay). The
// alignment attributes the campaign bonus proportionally by view share, so
// per-post displays sum EXACTLY to the canonical campaign total in every
// mode. Every expectation below is hand-computed against the canonical model.

type AlignArgs = Parameters<typeof alignRevenueWithAggregate>;
type AlignRow = AlignArgs[0][number];

function alignCampaign(
  over: Partial<Record<string, unknown>> = {},
): AlignArgs[2] {
  return {
    paymentPerVideo: new Prisma.Decimal(10),
    basePayMinViews: 0,
    viewBonuses: [{ views: 1000, bonus: 50 }],
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    ...over,
  } as AlignArgs[2];
}

function alignRow(
  id: string,
  views: number,
  over: Partial<AlignRow> = {},
): AlignRow {
  return {
    id,
    viewCount: views,
    postedAt: null,
    excludeFromEarnings: false,
    manualEarningsOverride: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    unifiedVideoLink: null,
    ...over,
  };
}

const PER_POST_INFLATED = {
  base: 10,
  bonus: 50,
  cpm: 0,
  total: 50,
  isManualOverride: false,
};

describe("alignRevenueWithAggregate — REPLACE deals", () => {
  it("two posts each matching the tier solo split the ONE campaign bonus by view share", () => {
    // Tier 500→$50; posts a=600, b=600. OLD math showed bonus $50 on EACH
    // post ($100 total vs canonical $50). Canonical: baseSum 20, bonus 50>20
    // (dominated) → pool 50; a's share 0.5 → total 25 = base 10 + bonus 15.
    const rows = [alignRow("a", 600), alignRow("b", 600)];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign({ viewBonuses: [{ views: 500, bonus: 50 }] }),
      PER_POST_INFLATED,
    );
    expect(out).toEqual({
      base: 10,
      bonus: 15,
      cpm: 0,
      total: 25,
      isManualOverride: false,
    });
  });

  it("a tier crossed only JOINTLY still attributes the bonus (old math showed $0 bonus)", () => {
    // Tier 1000→$50; a=600, b=600 (neither matches alone, 1200 does).
    // bonus 50 > baseSum 20 → a's total = 50×0.5 = 25.
    const rows = [alignRow("a", 600), alignRow("b", 600)];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign(),
      { base: 10, bonus: 0, cpm: 0, total: 10, isManualOverride: false },
    );
    expect(out).toEqual({
      base: 10,
      bonus: 15,
      cpm: 0,
      total: 25,
      isManualOverride: false,
    });
  });

  it("base-dominated REPLACE (no tier matched) pays exactly the per-video base", () => {
    // Tier 5000 unmatched at 1200 summed views → bonusPay 0 → base+cpm only.
    const rows = [alignRow("a", 600), alignRow("b", 600)];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign({ viewBonuses: [{ views: 5000, bonus: 15 }] }),
      { base: 10, bonus: 0, cpm: 0, total: 10, isManualOverride: false },
    );
    expect(out).toEqual({
      base: 10,
      bonus: 0,
      cpm: 0,
      total: 10,
      isManualOverride: false,
    });
  });

  it("a single-video campaign reduces exactly to the canonical single-video pay", () => {
    // Tier 500→$50, one post at 600: canonical max(10, 50) = 50; lines sum.
    const rows = [alignRow("a", 600)];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign({ viewBonuses: [{ views: 500, bonus: 50 }] }),
      PER_POST_INFLATED,
    );
    expect(out).toEqual({
      base: 10,
      bonus: 40,
      cpm: 0,
      total: 50,
      isManualOverride: false,
    });
  });
});

describe("alignRevenueWithAggregate — ADD mode, CPM, groups", () => {
  it("ADD mode: own base + view-share of the campaign bonus", () => {
    // Tier 1000→$30 ADD; a=800, b=400 → bonus share a = 800/1200 → $20.
    const rows = [
      alignRow("a", 800, { viewBonusModeSnapshot: "ADD" }),
      alignRow("b", 400, { viewBonusModeSnapshot: "ADD" }),
    ];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign({
        viewBonuses: [{ views: 1000, bonus: 30 }],
        viewBonusMode: "ADD",
      }),
      { base: 10, bonus: 0, cpm: 0, total: 10, isManualOverride: false },
    );
    expect(out).toEqual({
      base: 10,
      bonus: 20,
      cpm: 0,
      total: 30,
      isManualOverride: false,
    });
  });

  it("CPM stays per-video and rides on top of the shared bonus", () => {
    // $2/1000 CPM + tier 500→$50 REPLACE; a=600, b=600.
    // a: cpm 1.20, bonus share 25 → total 26.20 = base 10 + bonus 15 + cpm 1.20.
    const rows = [alignRow("a", 600), alignRow("b", 600)];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign({
        viewBonuses: [{ views: 500, bonus: 50 }],
        cpmRate: new Prisma.Decimal(2),
      }),
      { base: 10, bonus: 50, cpm: 1.2, total: 61.2, isManualOverride: false },
    );
    expect(out).toEqual({
      base: 10,
      bonus: 15,
      cpm: 1.2,
      total: 26.2,
      isManualOverride: false,
    });
  });

  it("a cross-platform UnifiedVideo group pays ONCE on its best platform", () => {
    // Group uv-1 {600, 300} + standalone b=900 → summed views 1500 (NOT 1800).
    // Tier 1000→$50 > baseSum 20 → uv-1 share = 600/1500 = 0.4 → total 20.
    const rows = [
      alignRow("a1", 600, { unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      alignRow("a2", 300, { unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      alignRow("b", 900),
    ];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a1", "a2"]),
      alignCampaign(),
      PER_POST_INFLATED,
    );
    expect(out).toEqual({
      base: 10,
      bonus: 10,
      cpm: 0,
      total: 20,
      isManualOverride: false,
    });
  });
});

describe("alignRevenueWithAggregate — pass-throughs and exclusions", () => {
  it("an excluded post pays $0 across every line", () => {
    const rows = [
      alignRow("a", 600, { excludeFromEarnings: true }),
      alignRow("b", 600),
    ];
    const out = alignRevenueWithAggregate(
      rows,
      new Set(["a"]),
      alignCampaign(),
      PER_POST_INFLATED,
    );
    expect(out).toEqual({
      base: 0,
      bonus: 0,
      cpm: 0,
      total: 0,
      isManualOverride: false,
    });
  });

  it("a manual override passes through untouched (the override IS the pay)", () => {
    const perPost = {
      base: 123,
      bonus: 0,
      cpm: 0,
      total: 123,
      isManualOverride: true,
    };
    const out = alignRevenueWithAggregate(
      [alignRow("a", 600), alignRow("b", 600)],
      new Set(["a"]),
      alignCampaign(),
      perPost,
    );
    expect(out).toBe(perPost);
  });

  it("a post missing from the campaign-wide set keeps its per-post numbers", () => {
    const perPost = {
      base: 10,
      bonus: 0,
      cpm: 0,
      total: 10,
      isManualOverride: false,
    };
    const out = alignRevenueWithAggregate(
      [alignRow("b", 600)],
      new Set(["not-present"]),
      alignCampaign(),
      perPost,
    );
    expect(out).toBe(perPost);
  });
});

// ─── Accepting the editor's cut re-holds a CAMPAIGN post for the org ────────
//
// The last gap in the editing loop. Accepting a delivery was a plain
// `PATCH { videoId: editedVideoId }` that repointed the column and changed
// nothing else: status stayed SCHEDULED and the cut published at its slot,
// while the only approval that had ever happened was at post CREATION, on the
// RAW clips. So the org approved an idea and a different file went out.
//
// Owner 2026-08-19: "when I say brand I mean whenever the creator sends it to a
// campaign brand sponsored or not" — so a COMMUNITY campaign holds too, which
// `postNeedsApproval` returns false for BY DESIGN. That is why these tests keep
// `postNeedsApprovalMock` returning false throughout: the hold must come from
// the adoption trigger itself, not from the campaign's approval policy.
describe("PATCH /api/posts/[id] — adopting the editor's cut re-holds for the org", () => {
  /** A SCHEDULED post carrying a delivered-but-not-yet-accepted cut. */
  function deliveredPost(over: Record<string, unknown> = {}) {
    return {
      ...SCHEDULED_POST,
      id: "post-cut",
      status: "SCHEDULED",
      videoId: "vid-raw",
      editedVideoId: "vid-cut",
      campaignId: "cmp-1",
      publishJobId: "post-cut-1690000000000",
      ...over,
    };
  }

  function armPost(post: Record<string, unknown>) {
    capturedPostRead = post;
    scheduledPostFindFirstMock.mockResolvedValue(post);
    scheduledPostUpdateMock.mockImplementation(({ where, data }: MockWriteArg) =>
      Promise.resolve({ ...post, ...data, id: where.id }),
    );
    // The campaign's own policy is OFF for every test in this block.
    postNeedsApprovalMock.mockReturnValue(false);
  }

  const statusWrites = () =>
    scheduledPostUpdateManyMock.mock.calls
      .map((c) => (c[0] as MockWriteArg).data?.status)
      .filter(Boolean);

  it("BRAND-org campaign: accepting the cut holds the post at PENDING_APPROVAL and cancels its publish job", async () => {
    armPost(deliveredPost());
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: false, // policy OFF — the hold must not depend on it
      approvalMode: "NONE",
      brand: { orgType: "BRAND" },
    });
    postTargetCountMock.mockResolvedValue(1);
    const removeMock = vi.fn().mockResolvedValue(undefined);
    postQueueGetJobMock.mockResolvedValue({ remove: removeMock });

    const res = await PATCH(makePatch("post-cut", { videoId: "vid-cut" }), {
      params: Promise.resolve({ id: "post-cut" }),
    });
    expect(res.status).toBe(200);

    expect(statusWrites()).toContain("PENDING_APPROVAL");
    expect(statusWrites()).not.toContain("SCHEDULED");
    // The accepted cut is still written — the hold does not swallow the swap.
    const videoWrites = scheduledPostUpdateManyMock.mock.calls.map(
      (c) => (c[0] as MockWriteArg).data?.videoId,
    );
    expect(videoWrites).toContain("vid-cut");
    // No new job, the live one cancelled, targets pinned.
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(removeMock).toHaveBeenCalled();
    expect(postTargetUpdateManyMock).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-cut" },
      data: { status: "PENDING_APPROVAL" },
    });
    // The org is TOLD. Nothing sweeps stale PENDING_APPROVAL rows and
    // /brand/approvals is in no sidebar, so this notification is the only
    // thing that carries a reviewer to the queue.
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "brand-1",
        linkUrl: "/brand/approvals",
      }),
    );
  });

  it("COMMUNITY-org campaign: also held (the case isBrandSponsoredCampaign would have missed)", async () => {
    armPost(deliveredPost({ id: "post-comm", publishJobId: null }));
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "org-community",
      requireApproval: false,
      approvalMode: "NONE",
      brand: { orgType: "COMMUNITY" },
    });

    const res = await PATCH(makePatch("post-comm", { videoId: "vid-cut" }), {
      params: Promise.resolve({ id: "post-comm" }),
    });
    expect(res.status).toBe(200);
    expect(statusWrites()).toContain("PENDING_APPROVAL");
    expect(postQueueAddMock).not.toHaveBeenCalled();
    // A community leader is BOUNCED out of /brand/* by the layout, so the link
    // must point at the community mirror or the queue is unreachable for them.
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "org-community",
        linkUrl: "/community/approvals",
      }),
    );
  });

  it("does NOT write creatorRequireApproval — the ORG's approve is the only exit, not a creator self-approve door", async () => {
    armPost(deliveredPost({ id: "post-door", publishJobId: null }));
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "org-community",
      requireApproval: false,
      approvalMode: "NONE",
      brand: { orgType: "COMMUNITY" },
    });

    await PATCH(makePatch("post-door", { videoId: "vid-cut" }), {
      params: Promise.resolve({ id: "post-door" }),
    });
    const flagWrites = scheduledPostUpdateManyMock.mock.calls.map(
      (c) => (c[0] as MockWriteArg).data?.creatorRequireApproval,
    );
    expect(flagWrites).not.toContain(true);
  });

  it("NO campaign: the solo creator's own post is NEVER held (the regression guard)", async () => {
    armPost(deliveredPost({ id: "post-solo", campaignId: null, publishJobId: null }));
    campaignFindUniqueMock.mockResolvedValue(null);

    const res = await PATCH(makePatch("post-solo", { videoId: "vid-cut" }), {
      params: Promise.resolve({ id: "post-solo" }),
    });
    expect(res.status).toBe(200);
    expect(statusWrites()).not.toContain("PENDING_APPROVAL");
    expect(postTargetUpdateManyMock).not.toHaveBeenCalledWith({
      where: { scheduledPostId: "post-solo" },
      data: { status: "PENDING_APPROVAL" },
    });
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it("campaign with NO org (brandId null): not held — there is no org to review it", async () => {
    armPost(deliveredPost({ id: "post-noorg", publishJobId: null }));
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: null,
      requireApproval: false,
      approvalMode: "NONE",
      brand: null,
    });

    const res = await PATCH(makePatch("post-noorg", { videoId: "vid-cut" }), {
      params: Promise.resolve({ id: "post-noorg" }),
    });
    expect(res.status).toBe(200);
    expect(statusWrites()).not.toContain("PENDING_APPROVAL");
  });

  it("a video that is NOT the delivered cut behaves exactly as before (no hold)", async () => {
    armPost(deliveredPost({ id: "post-other", publishJobId: null }));
    videoFindFirstMock.mockResolvedValue({ id: "vid-other", userId: "user-1" });
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: false,
      approvalMode: "NONE",
      brand: { orgType: "BRAND" },
    });

    const res = await PATCH(makePatch("post-other", { videoId: "vid-other" }), {
      params: Promise.resolve({ id: "post-other" }),
    });
    expect(res.status).toBe(200);
    expect(statusWrites()).not.toContain("PENDING_APPROVAL");
  });

  it("re-sending the cut the row ALREADY carries is a no-op, not a second hold", async () => {
    armPost(
      deliveredPost({ id: "post-noop", videoId: "vid-cut", publishJobId: null }),
    );
    campaignFindUniqueMock.mockResolvedValue({
      id: "cmp-1",
      brandId: "brand-1",
      requireApproval: false,
      approvalMode: "NONE",
      brand: { orgType: "BRAND" },
    });

    const res = await PATCH(makePatch("post-noop", { videoId: "vid-cut" }), {
      params: Promise.resolve({ id: "post-noop" }),
    });
    expect(res.status).toBe(200);
    expect(statusWrites()).not.toContain("PENDING_APPROVAL");
  });
});
