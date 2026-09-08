/**
 * PATCH /api/posts/[id] — the release-from-hold ROLLBACK must restore the
 * COMPLETE pre-release state, not a partial one.
 *
 * WHY THIS SUITE EXISTS. #1199 gave the creator-flag release path a rollback
 * for a failed publish enqueue. It restored `status` and `publishJobId` but not
 * `creatorRequireApproval`, which the handler's parent write had already
 * committed as `false` — that write is the falling edge that TRIGGERED the
 * release in the first place. The row therefore landed at
 * `(PENDING_APPROVAL, creatorRequireApproval = false)`, and that tuple is
 * unreachable by every in-app release path:
 *
 *   - `selfHeld` in components/posts/PlannerSlideout.tsx is
 *     `status === "PENDING_APPROVAL" && creatorRequireApproval === true`. It is
 *     false here, so neither the toggle nor the release control renders and
 *     `canEdit` is false.
 *   - POST /api/posts/[id]/self-approve 404s whenever
 *     `creatorRequireApproval !== true`.
 *   - Re-arming the toggle needs a `false → true` rising edge, which the
 *     creator cannot perform because the control is not rendered.
 *
 * The rollback's own comment claimed "a held post can still be re-released by
 * re-saving". It could not. Only the public review link (which gates purely on
 * `status === PENDING_APPROVAL`) could still free the row, and that link is
 * undiscoverable in-app and may be revoked or expired.
 *
 * The tests below therefore assert REACHABILITY, not column values: the real
 * `/self-approve` route handler is invoked against the rolled-back row and must
 * pass its own guards. Asserting `creatorRequireApproval === true` alone would
 * restate the fix instead of proving it buys anything.
 *
 * SIMULATION CAVEAT (and the trap this repo has been bitten by): Prisma is
 * mocked, so this proves the HANDLER's control flow, not Postgres locking. The
 * `scheduledPost.updateMany` mock below therefore EVALUATES the compare-and-set
 * `where` clause for real against the current row — a rollback that dropped or
 * widened its predicate fails here instead of passing vacuously.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  postQueueAddMock,
  postQueueGetJobMock,
  jobRemoveMock,
  enqueuePostReminderMock,
  publishPostEventMock,
  handleApprovalDecisionMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  jobRemoveMock: vi.fn(),
  enqueuePostReminderMock: vi.fn(),
  publishPostEventMock: vi.fn(),
  handleApprovalDecisionMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    postTarget: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    video: { findFirst: vi.fn() },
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
  enqueuePostReminder: enqueuePostReminderMock,
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: publishPostEventMock }));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: vi.fn(),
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
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
// `handleApprovalDecision` is the release engine /self-approve delegates to. It
// is mocked so this suite tests the ROUTE'S GUARDS (the reachability question),
// not messaging internals — reaching it at all is the assertion.
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
  handleApprovalDecision: handleApprovalDecisionMock,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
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
// `@/lib/approval/gate` is deliberately NOT mocked — the hold/release decision
// is the wiring under test.

import { PATCH } from "@/app/api/posts/[id]/route";
import { POST as SELF_APPROVE } from "@/app/api/posts/[id]/self-approve/route";

const USER_ID = "user-1";
const POST_ID = "post-1";

type Row = {
  publishTransport: null;
  id: string;
  userId: string;
  status: string;
  description: string;
  videoId: string | null;
  campaignId: string | null;
  scheduledAt: Date;
  publishJobId: string | null;
  creatorRequireApproval: boolean | null;
  creativePhase: string;
  sortOrder: number;
  footageApprovedAt: Date | null;
  warmupScheduled: boolean;
  manualPostUrls: unknown;
};

/**
 * A post the CREATOR held themselves: PENDING_APPROVAL, the flag set, a video,
 * one held target, and NO publish job. Unticking the toggle on this row is the
 * release whose enqueue is about to fail.
 */
function selfHeldRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "PENDING_APPROVAL",
    description: "Morning routine w/ the new serum",
    videoId: "vid-1",
    campaignId: "camp-own",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishTransport: null,
    publishJobId: null,
    creatorRequireApproval: true,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    warmupScheduled: false,
    manualPostUrls: null,
    ...over,
  };
}

/** An OWN campaign: no brand, so no brand gate can refuse the release. */
const OWN_CAMPAIGN = {
  id: "camp-own",
  brandId: null,
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
  userId: USER_ID,
  archivedAt: null,
};

let currentRow: Row;
let targetStatuses: string[];

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function selfApproveReq(): NextRequest {
  return new NextRequest(
    `http://localhost/api/posts/${POST_ID}/self-approve`,
    { method: "POST" },
  );
}
const params = Promise.resolve({ id: POST_ID });

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = selfHeldRow();
  targetStatuses = ["PENDING_APPROVAL"];

  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
    ...currentRow,
  }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({
    ...currentRow,
  }));
  prismaMock.scheduledPost.update.mockImplementation(
    async (a: { data: Record<string, unknown> }) => {
      currentRow = { ...currentRow, ...a.data } as Row;
      return { ...currentRow };
    },
  );
  // Evaluates the CAS `where` for REAL. This is the whole reason the
  // concurrent-writer test below is not vacuous: a rollback that dropped
  // `status`/`publishJobId` from its predicate would clobber the row here and
  // fail the test, exactly as it would in Postgres.
  prismaMock.scheduledPost.updateMany.mockImplementation(
    async (a: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const { where, data } = a;
      const match =
        where.id === currentRow.id &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) ||
          where.publishJobId === currentRow.publishJobId);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...data } as Row;
      return { count: 1 };
    },
  );

  prismaMock.campaign.findFirst.mockResolvedValue(OWN_CAMPAIGN);
  prismaMock.campaign.findUnique.mockResolvedValue(OWN_CAMPAIGN);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  // Only the LIVE/in-flight probe uses findMany (PUBLISHING/PUBLISHED). Nothing
  // is live in these fixtures.
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockImplementation(
    async (a: { where: Record<string, unknown>; data: { status: string } }) => {
      const filter = a.where.status as string | undefined;
      let n = 0;
      targetStatuses = targetStatuses.map((s) => {
        if (filter !== undefined && s !== filter) return s;
        n += 1;
        return a.data.status;
      });
      return { count: n };
    },
  );
  prismaMock.postTarget.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.createMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.count.mockImplementation(async () => targetStatuses.length);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.user.findUnique.mockResolvedValue({
    id: USER_ID,
    plan: "FREE",
    name: "Creator",
  });
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockResolvedValue(null);
  jobRemoveMock.mockResolvedValue(undefined);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  handleApprovalDecisionMock.mockResolvedValue({ success: true });

  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: vi.fn(async () => []),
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
          deleteMany: prismaMock.postTarget.deleteMany,
          createMany: prismaMock.postTarget.createMany,
        },
      }),
  );
});

describe("a failed release enqueue rolls the post back to a RELEASABLE state", () => {
  it("restores creatorRequireApproval with the status, and /self-approve still works on the row", async () => {
    postQueueAddMock.mockRejectedValue(new Error("redis unavailable"));

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(200);

    // The row is held again and carries no phantom job.
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishJobId).toBeNull();
    // REACHABILITY FIRST — this is the assertion that actually matters, and it
    // is deliberately ordered ahead of the column check so a regression reports
    // "the row can no longer be released" rather than "a boolean differs".
    // Proved by running the REAL release route against the REAL rolled-back
    // row: /self-approve 404s on `creatorRequireApproval !== true` and 409s on
    // a non-PENDING_APPROVAL status, so a 200 means BOTH halves of the
    // pre-release state came back.
    const approve = await SELF_APPROVE(selfApproveReq(), { params });
    expect(approve.status).toBe(200);
    // The column the old rollback left behind, asserted only as corroboration.
    expect(currentRow.creatorRequireApproval).toBe(true);
    expect(handleApprovalDecisionMock).toHaveBeenCalledWith(
      POST_ID,
      null,
      "APPROVED",
      USER_ID,
      "Creator",
    );

    // And the same rising/falling-edge machinery in PlannerSlideout can see it:
    // `selfHeld` (PlannerSlideout.tsx:2156) is exactly this conjunction, and it
    // is what gates BOTH the release control and `canEdit`.
    expect(
      currentRow.status === "PENDING_APPROVAL" &&
        currentRow.creatorRequireApproval === true,
    ).toBe(true);
  });

  it("demotes the promoted targets back to PENDING_APPROVAL", async () => {
    // The release promoted PENDING_APPROVAL → SCHEDULED inside its transaction,
    // BEFORE the enqueue. The path this block mirrors
    // (handleApprovalDecision, lib/messaging/index.ts) promotes only AFTER the
    // enqueue succeeds and so never diverges; here the rollback has to do it.
    postQueueAddMock.mockRejectedValue(new Error("redis unavailable"));

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
  });

  it("never demotes a live target — only the SCHEDULED ones it promoted", async () => {
    // A PUBLISHED target with a providerPostId reset to PENDING_APPROVAL is the
    // double-post shape (#1199's F5-A). The rollback's demote is the exact
    // inverse of the promote, so it must carry a `status: "SCHEDULED"` filter.
    postQueueAddMock.mockRejectedValue(new Error("redis unavailable"));
    targetStatuses = ["PENDING_APPROVAL", "PUBLISHED"];
    // The live probe inside the release tx must still see nothing live, or the
    // release 409s before it ever reaches the enqueue.
    prismaMock.postTarget.findMany.mockResolvedValue([]);

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(targetStatuses).toEqual(["PENDING_APPROVAL", "PUBLISHED"]);
  });

  it("does not announce a release it just undid (response + SSE say held)", async () => {
    postQueueAddMock.mockRejectedValue(new Error("redis unavailable"));

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    const body = await res.json();

    expect(body.status).toBe("PENDING_APPROVAL");
    expect(publishPostEventMock).toHaveBeenCalledWith(POST_ID, {
      status: "PENDING_APPROVAL",
    });
  });

  it("rolls back when the reminder enqueue fails too, not just the publish add", async () => {
    // Every await inside the try is covered by the same catch. A reminder
    // failure leaves the same half-released row, so it needs the same undo.
    enqueuePostReminderMock.mockRejectedValue(new Error("reminder queue down"));

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
  });
});

describe("the rollback is scoped — a concurrent writer is never clobbered", () => {
  it("does not fire when another writer changed status/publishJobId first", async () => {
    // A worker claims the freshly-released post (SCHEDULED → PUBLISHING under
    // its own job) in the window between the release commit and the enqueue
    // rejection. The rollback's CAS must miss, leaving the winner's row intact.
    postQueueAddMock.mockImplementation(async () => {
      currentRow = {
        ...currentRow,
        status: "PUBLISHING",
        publishJobId: "worker-job-99",
      };
      throw new Error("redis unavailable");
    });

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    // Untouched: the concurrent writer owns this row now.
    expect(currentRow.status).toBe("PUBLISHING");
    expect(currentRow.publishJobId).toBe("worker-job-99");
    // Critically, the flag must NOT be forced back to `true` either — that
    // would re-hold a post another writer is actively publishing.
    expect(currentRow.creatorRequireApproval).toBe(false);
  });

  it("leaves the concurrent writer's targets alone when the CAS loses", async () => {
    // The winner here is a concurrent /approve that released the post under its
    // OWN job: parent SCHEDULED, targets SCHEDULED. Both are deliberately in
    // states our demote filter WOULD match, so this test fails if the demote is
    // not gated on the parent CAS having won. Demoting them would leave the
    // winner's row SCHEDULED with held targets — a post that publishes nothing.
    postQueueAddMock.mockImplementation(async () => {
      currentRow = { ...currentRow, publishJobId: "approve-job-99" };
      targetStatuses = ["SCHEDULED"];
      throw new Error("redis unavailable");
    });

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishJobId).toBe("approve-job-99");
    expect(targetStatuses).toEqual(["SCHEDULED"]);
  });

  it("still reports the release when the CAS loses (the row really is SCHEDULED-or-later)", async () => {
    postQueueAddMock.mockImplementation(async () => {
      currentRow = {
        ...currentRow,
        status: "PUBLISHING",
        publishJobId: "worker-job-99",
      };
      throw new Error("redis unavailable");
    });

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    // No rollback happened, so the "held again" event would be a lie.
    expect(publishPostEventMock).toHaveBeenCalledWith(POST_ID, {
      status: "SCHEDULED",
    });
  });
});

describe("the SYMMETRIC re-hold path has no equivalent partial rollback", () => {
  it("a re-hold that aborts still leaves a row the creator can release", async () => {
    // The audit companion to the tests above: does the HOLD direction strand a
    // row the same way the RELEASE direction did?
    //
    // It does not, and the reason is structural rather than lucky. The re-hold
    // writes `status → PENDING_APPROVAL` and `creatorRequireApproval → true` in
    // the SAME parent write, so the two columns that together define
    // "self-held" can never come apart. Its locked transaction only DEMOTES
    // targets and CLEARS a stale job; it enqueues nothing, so it has no
    // post-commit external step that can fail and force an undo. When the
    // transaction aborts (here: a target is already PUBLISHING) the route 409s
    // with the parent write already committed — and that committed row is
    // exactly `(PENDING_APPROVAL, creatorRequireApproval = true)`, the shape
    // both `selfHeld` and /self-approve recognise.
    //
    // The release path was unsound precisely because it SPLIT those two
    // columns: the flag went to `false` in the parent write and the status came
    // back alone in the rollback.
    currentRow = selfHeldRow({
      status: "SCHEDULED",
      creatorRequireApproval: null,
      publishJobId: "post-post-1-1700000000000",
    });
    targetStatuses = ["SCHEDULED"];
    // A live target makes the locked re-hold refuse (it must never demote a
    // PUBLISHING target — the #1199 F5-A double-post).
    prismaMock.postTarget.findMany.mockResolvedValue([{ status: "PUBLISHING" }]);

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });
    expect(res.status).toBe(409);

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);

    // Reachable, by the same real-route probe used for the release rollback.
    const approve = await SELF_APPROVE(selfApproveReq(), { params });
    expect(approve.status).toBe(200);
  });
});

describe("a campaign-move release never fabricates a hold — or re-holds into a dead end", () => {
  it("does not fabricate a creator hold on a post that never carried one", async () => {
    // `isCampaignChangeOffHeld` releases a post held for a reason OTHER than the
    // creator flag (moved off an approval campaign). Its `creatorRequireApproval`
    // is null, and the parent write never touched it. A rollback hardcoding
    // `true` would invent a self-hold the creator never set — and would then
    // hand them a /self-approve door onto someone else's hold.
    //
    // THE SIBLING STRAND (the follow-up to #1200): declining to fabricate the
    // flag is necessary but not sufficient. `OWN_CAMPAIGN` here has no brandId,
    // so re-holding would produce `(PENDING_APPROVAL, null)` on a campaign with
    // no brand queue and no /approve — the same unreachable class this suite was
    // written to eliminate, reached by the OTHER predicate. The rollback
    // therefore re-holds only when the restored row is exitable (creator flag
    // true, or a campaign with a brandId) and otherwise leaves the row SCHEDULED
    // with a null job for the overdue-recovery sweep. The release DECISION was
    // correct on this path — `releaseFromHold` requires `!reHoldForApproval` —
    // and only the enqueue failed, so leaving it released escapes no gate.
    //
    // The full proof (real recovery sweep, real /approve, real /self-approve
    // against the resulting rows) lives in release-rollback-strand.test.ts; the
    // assertions here pin the shape this file's fixtures produce.
    currentRow = selfHeldRow({
      creatorRequireApproval: null,
      campaignId: "camp-old",
    });
    postQueueAddMock.mockRejectedValue(new Error("redis unavailable"));

    await PATCH(makeReq({ campaignId: "camp-own" }), { params });

    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.creatorRequireApproval).toBeNull();
    expect(targetStatuses).toEqual(["SCHEDULED"]);
  });
});
