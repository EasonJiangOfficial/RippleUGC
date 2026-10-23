/**
 * PATCH /api/posts/[id] — the BLANK-DRAFT FINALIZE approval gate (R2).
 *
 * WHY THIS SUITE EXISTS. `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so the
 * planner's "+ Add" pre-creates a SCHEDULED, targetless row and the composer
 * finalizes it with a PATCH — NOT with `POST /api/posts`. That request matches
 * neither of the PATCH route's two pre-existing hold triggers (a FAILED
 * reschedule / an explicit → SCHEDULED requeue, and a campaign move), so before
 * this change the approval gate never ran on the Auto Poster's PRIMARY compose
 * path. Wiring only the create route would have shipped a toggle that does
 * nothing for most posts.
 *
 * The REAL `lib/approval/gate.ts` is used deliberately — mocking it would make
 * these tests assert that a mock was called, which is precisely the wiring
 * question at issue. Every case therefore exercises route → gate → status →
 * enqueue end to end.
 *
 * SIMULATION CAVEAT: Prisma is mocked, so this proves the HANDLER's control
 * flow (which trigger fires, what status is written, whether a publish job is
 * minted) — not Postgres' locking behaviour.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  postQueueAddMock,
  targetCreateManyMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  targetCreateManyMock: vi.fn(),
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
  postQueue: { add: postQueueAddMock, getJob: vi.fn(async () => null) },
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
// NOTE: `@/lib/approval/gate` is deliberately NOT mocked.

import { PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";
const ACCOUNT_ID = "acct-1";

type Row = {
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
  publishTransport?: null;
};

/** The BLANK DRAFT the planner's "+ Add" creates: SCHEDULED, no job, no targets. */
function draftRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "draft caption",
    videoId: "vid-1",
    campaignId: "camp-own",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    warmupScheduled: false,
    manualPostUrls: null,
    publishTransport: null,
    ...over,
  };
}

const OWN_CAMPAIGN = {
  id: "camp-own",
  brandId: null,
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
  userId: USER_ID,
  archivedAt: null,
};

const BRAND_CAMPAIGN_APPROVAL_OFF = {
  id: "camp-brand",
  brandId: "brand-1",
  requireApproval: false,
  approvalMode: "NONE",
  brand: { orgType: "BRAND" },
  userId: USER_ID,
  archivedAt: null,
};

let currentRow: Row;
/** How many PostTargets the row has BEFORE this PATCH. */
let existingTargetCount: number;

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });

/** The body the slideout sends when it finalizes a blank draft. */
function finalizeBody(over: Record<string, unknown> = {}) {
  return {
    videoId: "vid-1",
    description: "final caption",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    postToAccountIds: [ACCOUNT_ID],
    campaignId: "camp-own",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = draftRow();
  existingTargetCount = 0;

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
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { id: ACCOUNT_ID, platform: "INSTAGRAM", username: "creator" },
  ]);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.createMany.mockImplementation(async (a: unknown) => {
    targetCreateManyMock(a);
    existingTargetCount = 1;
    return { count: 1 };
  });
  // The gate's draft probe runs BEFORE targets are written; the enqueue guard's
  // count runs after. One stateful counter models both honestly.
  prismaMock.postTarget.count.mockImplementation(async () => existingTargetCount);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "FREE" });
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  postQueueAddMock.mockResolvedValue(undefined);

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

/** Statuses the created PostTarget rows were born with. */
function createdTargetStatuses(): string[] {
  return targetCreateManyMock.mock.calls.flatMap((c) =>
    ((c[0] as { data: Array<{ status?: string }> }).data ?? []).map(
      (t) => t.status ?? "(unset)",
    ),
  );
}

describe("blank-draft finalize — creatorRequireApproval:true HOLDS the post", () => {
  it("own campaign ⇒ parent PENDING_APPROVAL, targets PENDING_APPROVAL, NO publish job", async () => {
    const res = await PATCH(
      makeReq(finalizeBody({ creatorRequireApproval: true })),
      { params },
    );

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(createdTargetStatuses()).toEqual(["PENDING_APPROVAL"]);
    // The whole point of a hold: nothing is queued, so the worker cannot
    // publish before anyone decided.
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(currentRow.publishJobId).toBeNull();
  });

  it("persists the flag on the row so a later re-queue re-derives the same hold", async () => {
    await PATCH(makeReq(finalizeBody({ creatorRequireApproval: true })), {
      params,
    });
    expect(currentRow.creatorRequireApproval).toBe(true);
  });

  it("holds even with NO campaign at all (campaignId detached)", async () => {
    currentRow = draftRow({ campaignId: null });
    prismaMock.campaign.findUnique.mockResolvedValue(null);
    const res = await PATCH(
      makeReq(
        finalizeBody({ creatorRequireApproval: true, campaignId: null }),
      ),
      { params },
    );
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});

describe("blank-draft finalize — the flag is what decides, nothing else", () => {
  it("field OMITTED ⇒ SCHEDULED and enqueued (proves the API does NOT default it true)", async () => {
    const res = await PATCH(makeReq(finalizeBody()), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(createdTargetStatuses()).toEqual(["SCHEDULED"]);
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
  });

  it("creatorRequireApproval:false ⇒ SCHEDULED and enqueued", async () => {
    await PATCH(makeReq(finalizeBody({ creatorRequireApproval: false })), {
      params,
    });
    expect(currentRow.status).toBe("SCHEDULED");
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
  });

  it("a BRAND campaign with approval OFF ignores the creator flag ⇒ SCHEDULED", async () => {
    // The brand owns approval on its own campaign. A creator must not be able
    // to introduce a hold the brand never configured (and cannot see or clear).
    currentRow = draftRow({ campaignId: "camp-brand" });
    prismaMock.campaign.findFirst.mockResolvedValue(
      BRAND_CAMPAIGN_APPROVAL_OFF,
    );
    prismaMock.campaign.findUnique.mockResolvedValue(
      BRAND_CAMPAIGN_APPROVAL_OFF,
    );

    await PATCH(
      makeReq(
        finalizeBody({
          creatorRequireApproval: true,
          campaignId: "camp-brand",
        }),
      ),
      { params },
    );

    expect(currentRow.status).toBe("SCHEDULED");
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
  });
});

describe("blank-draft finalize — the trigger is PRECISE (no existing row is retro-armed)", () => {
  it("a post that ALREADY has targets is NOT a draft finalize ⇒ stays SCHEDULED", async () => {
    // A plain retarget edit of a live scheduled post. Even with the flag set on
    // the row, the gate must not fire here — the hold decision is made at
    // finalize/requeue time, never re-derived on an ordinary edit. This is the
    // guard that keeps "no backfill" true in practice as well as in the
    // migration.
    currentRow = draftRow({ creatorRequireApproval: true });
    existingTargetCount = 1;

    await PATCH(makeReq(finalizeBody()), { params });

    expect(currentRow.status).toBe("SCHEDULED");
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
  });

  it("a post that already carries a publishJobId is NOT a draft finalize", async () => {
    currentRow = draftRow({
      creatorRequireApproval: true,
      publishJobId: "post-post-1-1000",
    });

    await PATCH(makeReq(finalizeBody()), { params });

    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("a caption-only autosave (no postToAccountIds) never touches status", async () => {
    currentRow = draftRow({ creatorRequireApproval: true });
    await PATCH(makeReq({ description: "typing..." }), { params });
    expect(currentRow.status).toBe("SCHEDULED");
    expect(targetCreateManyMock).not.toHaveBeenCalled();
  });
});

describe("a DENIED post is never released by a status PATCH (owner, 2026-07-31)", () => {
  it("refuses the bare status move even on a row the creator had held", async () => {
    // This used to rely on the hold being re-derived from the ROW. It worked,
    // but only because the row happened to carry the flag — see the next test
    // for what happened when it did not.
    currentRow = draftRow({
      status: "REJECTED",
      creatorRequireApproval: true,
    });
    existingTargetCount = 1;

    const res = await PATCH(makeReq({ status: "SCHEDULED" }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("REJECTED");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("refuses it on a row with NO flag — THIS is the hole that shipped", async () => {
    // Before 2026-07-31 this case asserted `SCHEDULED` and called it "unchanged
    // behaviour": a post a reviewer had DENIED went straight back onto the
    // publish schedule because the row carried no creator-hold flag and the
    // client sent none. That is the owner's "if a reviewer denied it, it
    // shouldnt be allowed to be scheduled", encoded as an expectation.
    currentRow = draftRow({ status: "REJECTED", creatorRequireApproval: null });
    existingTargetCount = 1;

    const res = await PATCH(makeReq({ status: "SCHEDULED" }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("REJECTED");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("the explicit resubmit holds it, and holds it with an exit", async () => {
    // The replacement route out of REJECTED. No flag on the row, none in the
    // body — the ROUTE asserts both the hold and the exit column.
    currentRow = draftRow({ status: "REJECTED", creatorRequireApproval: null });
    existingTargetCount = 1;

    const res = await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});
