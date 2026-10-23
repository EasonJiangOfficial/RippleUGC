/**
 * PATCH /api/posts/[id] — the release-from-hold rollback must never RE-HOLD a
 * post into a state nothing can release.
 *
 * WHY THIS SUITE EXISTS (the sibling strand #1200 left behind).
 * ────────────────────────────────────────────────────────────────────────────
 * #1200 made the enqueue-failure rollback restore `creatorRequireApproval`
 * alongside `status`, which fixed the CREATOR path into that block: the row
 * comes back as `(PENDING_APPROVAL, creatorRequireApproval = true)` and
 * /self-approve accepts it. But TWO predicates reach the same rollback, and the
 * other one has no flag to restore:
 *
 *   `isCampaignChangeOffHeld` needs only `PENDING_APPROVAL` + an actual campaign
 *   change. A post held by a BRAND carries `creatorRequireApproval` null/false,
 *   so the faithful restore reproduces `(PENDING_APPROVAL, null)` on the NEW
 *   campaign — and when that campaign has no brand, NOTHING can release it:
 *   /self-approve 404s on `creatorRequireApproval !== true`; the brand queue
 *   (app/api/brand/approval/route.ts) selects on `campaign: { brandId }` and
 *   /approve 404s unless `post.campaign.brandId` matches the session brand, and
 *   there is no brandId; re-arming the creator toggle needs
 *   `post.status === "SCHEDULED"`; and `canEdit` in PlannerSlideout.tsx is
 *   `SCHEDULED || selfHeld`, so the slide-out renders no editor to move the post
 *   anywhere else. The creator's only in-app move is CANCELLED — throw it away.
 *
 * THE FIX. Re-hold only when the restored row is genuinely EXITABLE — the
 * creator flag is `true`, or the final campaign has a `brandId` (both the brand
 * queue and /approve key on brandId alone, so a human can reach it). Otherwise
 * leave the row SCHEDULED with a null `publishJobId`, which the overdue
 * recovery sweep heals. That is also the honest state: `releaseFromHold`
 * requires `!reHoldForApproval`, so on this path the gate genuinely said "no
 * approval needed" and only the ENQUEUE failed.
 *
 * NON-VACUITY. Two habits, both borrowed from #1200's own suite:
 *   1. Reachability is proved by running a REAL release path against the REAL
 *      resulting row — the actual `recoverOverdueScheduledPosts` sweep for the
 *      self-healing branch, the actual `/approve` and `/self-approve` handlers
 *      for the re-held branches — never by re-stating a column.
 *   2. Every mocked Prisma predicate is EVALUATED, not ignored. `updateMany`
 *      applies the compare-and-set `where` for real, and `findMany` applies the
 *      sweep's `publishableWhere` for real, so a widened/narrowed predicate
 *      fails here instead of passing vacuously.
 *
 * SIMULATION CAVEAT: Prisma is mocked, so this proves HANDLER control flow and
 * predicate shape, not Postgres locking or real BullMQ delivery.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  requireBrandSessionMock,
  prismaMock,
  postQueueAddMock,
  postQueueGetJobMock,
  enqueuePostReminderMock,
  publishPostEventMock,
  handleApprovalDecisionMock,
  notifyApprovalRequestMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  requireBrandSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  enqueuePostReminderMock: vi.fn(),
  publishPostEventMock: vi.fn(),
  handleApprovalDecisionMock: vi.fn(),
  notifyApprovalRequestMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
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
    postLog: { create: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    video: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: requireBrandSessionMock,
}));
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
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: notifyApprovalRequestMock,
  handleApprovalDecision: handleApprovalDecisionMock,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
  // /approve notifies the creator AFTER the decision commits, and chains
  // `.catch()` onto the result — so this must resolve, not return undefined.
  createNotification: vi.fn(async () => undefined),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
    resolveAlert: vi.fn(),
  }),
);
vi.mock("@/lib/alerts/unchanged-set-suppression", () => ({
  shouldSuppressUnchangedSetAlert: vi.fn(async () => ({
    suppress: false,
    setFingerprint: "fp",
  })),
}));
// `@/lib/approval/gate` and `@/lib/posts/recover-scheduled` are deliberately NOT
// mocked — the hold/release decision and the recovery predicate ARE the wiring
// under test.

import { PATCH } from "@/app/api/posts/[id]/route";
import { POST as SELF_APPROVE } from "@/app/api/posts/[id]/self-approve/route";
import { POST as BRAND_APPROVE } from "@/app/api/posts/[id]/approve/route";
import { recoverOverdueScheduledPosts } from "@/lib/posts/recover-scheduled";

const USER_ID = "user-1";
const POST_ID = "post-1";
const BRAND_ID = "brand-1";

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
  /** Ripple V2 staff-Sheet handoff marker. NULL = ours to publish. */
  publishHandoff: "SHEET_PENDING" | "SHEET_WRITTEN" | null;
  publishTransport: string | null;
};

type CampaignRow = {
  id: string;
  userId: string;
  brandId: string | null;
  requireApproval: boolean;
  approvalMode: string;
  brand: { orgType: string } | null;
  archivedAt: Date | null;
  name: string;
};

/** The creator's OWN campaign: no brand ⇒ no brand queue, no /approve door. */
const CAMP_OWN: CampaignRow = {
  id: "camp-own",
  userId: USER_ID,
  brandId: null,
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
  archivedAt: null,
  name: "My own campaign",
};
/** A BRAND campaign with a LIVE approval gate — the post's origin. */
const CAMP_BRAND_GATED: CampaignRow = {
  id: "camp-brand-gated",
  userId: USER_ID,
  brandId: BRAND_ID,
  requireApproval: true,
  approvalMode: "ON_SITE",
  brand: { orgType: "BRAND" },
  archivedAt: null,
  name: "Gated brand campaign",
};
/** A SECOND brand campaign, also gated — the gate-escape probe's destination. */
const CAMP_BRAND_GATED_2: CampaignRow = {
  ...CAMP_BRAND_GATED,
  id: "camp-brand-gated-2",
  name: "Other gated brand campaign",
};
/** A brand campaign with approval switched OFF: no gate, but still a brand. */
const CAMP_BRAND_UNGATED: CampaignRow = {
  ...CAMP_BRAND_GATED,
  id: "camp-brand-ungated",
  requireApproval: false,
  approvalMode: "NONE",
  name: "Ungated brand campaign",
};

const CAMPAIGNS: Record<string, CampaignRow> = {
  [CAMP_OWN.id]: CAMP_OWN,
  [CAMP_BRAND_GATED.id]: CAMP_BRAND_GATED,
  [CAMP_BRAND_GATED_2.id]: CAMP_BRAND_GATED_2,
  [CAMP_BRAND_UNGATED.id]: CAMP_BRAND_UNGATED,
};

/**
 * A post held by a BRAND: PENDING_APPROVAL on a gated brand campaign, with NO
 * creator flag (the column a brand hold never sets). This is the row the
 * campaign-move release acts on, and the one the old rollback stranded.
 */
function brandHeldRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "PENDING_APPROVAL",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    campaignId: CAMP_BRAND_GATED.id,
    // Comfortably in the future so the release does NOT rewrite scheduledAt;
    // individual tests move it into the sweep's overdue window explicitly.
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    warmupScheduled: false,
    manualPostUrls: null,
    // NULL, exactly as the column defaults in Postgres: this row belongs to
    // Ripple's own publish pipeline, not to the Ripple V2 staff-Sheet handoff.
    // Present because the recovery sweep's `publishableWhere` now filters on it
    // (`NOT_HANDED_OFF_WHERE`, lib/scheduling/destination.ts), and this file's
    // `matchesScheduledPostWhere` evaluates that predicate FOR REAL against
    // this fixture — an absent property would read as `undefined`, fail the
    // `=== null` test, and make the sweep silently match nothing.
    publishHandoff: null,
    publishTransport: null,
    ...over,
  };
}

let currentRow: Row;
let targetStatuses: string[];

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function bareReq(path: string): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}/${path}`, {
    method: "POST",
  });
}
const params = Promise.resolve({ id: POST_ID });

/**
 * Evaluates a Prisma `where` against `currentRow` FOR REAL, for exactly the
 * operators `recoverOverdueScheduledPosts`'s `publishableWhere` uses. This is
 * what keeps the recovery test honest: the production code supplies the
 * predicate, the test only interprets it, so narrowing the sweep (e.g. adding
 * `publishJobId: null`, or dropping `status: "SCHEDULED"`) changes the result
 * here exactly as it would in Postgres.
 */
function matchesScheduledPostWhere(where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "targets") {
      const t = cond as Record<string, unknown>;
      if ("some" in t && targetStatuses.length === 0) return false;
      if ("none" in t && targetStatuses.length > 0) return false;
      continue;
    }
    const actual = (currentRow as unknown as Record<string, unknown>)[key];
    if (cond !== null && typeof cond === "object") {
      const c = cond as Record<string, unknown>;
      if ("not" in c) {
        if (c.not === null ? actual === null : actual === c.not) return false;
      }
      if ("lte" in c && !(Number(actual) <= Number(c.lte))) return false;
      if ("gte" in c && !(Number(actual) >= Number(c.gte))) return false;
      if ("lt" in c && !(Number(actual) < Number(c.lt))) return false;
      continue;
    }
    if (actual !== cond) return false;
  }
  return true;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  requireBrandSessionMock.mockResolvedValue({
    userId: "brand-user-1",
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  currentRow = brandHeldRow();
  targetStatuses = ["PENDING_APPROVAL"];

  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
    ...currentRow,
  }));
  // Both the PATCH route and /approve + /self-approve read the row through
  // findUnique; the approval routes additionally need the nested campaign, so
  // resolve it from the row's CURRENT campaignId (which the PATCH has already
  // moved). That is what makes the "can a brand still reach it?" probe real.
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({
    ...currentRow,
    campaign: currentRow.campaignId
      ? CAMPAIGNS[currentRow.campaignId]
      : null,
  }));
  prismaMock.scheduledPost.update.mockImplementation(
    async (a: { data: Record<string, unknown> }) => {
      currentRow = { ...currentRow, ...a.data } as Row;
      return { ...currentRow };
    },
  );
  // Evaluates the compare-and-set `where` FOR REAL — a rollback that dropped or
  // widened its predicate clobbers the row here and fails the test.
  prismaMock.scheduledPost.updateMany.mockImplementation(
    async (a: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const { where, data } = a;
      const match =
        where.id === currentRow.id &&
        (!("publishTransport" in where) || where.publishTransport === currentRow.publishTransport) &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) ||
          where.publishJobId === currentRow.publishJobId);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...data } as Row;
      return { count: 1 };
    },
  );
  // The recovery sweep's row scan — predicate evaluated, not assumed.
  prismaMock.scheduledPost.findMany.mockImplementation(
    async (a: { where: Record<string, unknown> }) =>
      matchesScheduledPostWhere(a.where)
        ? [
            {
              id: currentRow.id,
              publishJobId: currentRow.publishJobId,
              scheduledAt: currentRow.scheduledAt,
            },
          ]
        : [],
  );
  // The sweep's alert buckets are not under test; zero keeps them silent (and
  // never calls sampleBothEnds).
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.postLog.create.mockResolvedValue({});

  prismaMock.campaign.findFirst.mockImplementation(
    async (a: { where: { id?: string } }) =>
      (a.where.id && CAMPAIGNS[a.where.id]) || null,
  );
  prismaMock.campaign.findUnique.mockImplementation(
    async (a: { where: { id?: string } }) =>
      (a.where.id && CAMPAIGNS[a.where.id]) || null,
  );
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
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
  prismaMock.postTarget.count.mockImplementation(
    async () => targetStatuses.length,
  );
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
  enqueuePostReminderMock.mockResolvedValue(undefined);
  handleApprovalDecisionMock.mockResolvedValue({ success: true });
  notifyApprovalRequestMock.mockResolvedValue({
    sent: [],
    skipped: [],
    failed: [],
  });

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

describe("a BRAND-held post moved to a brandless campaign is never re-held into a dead end", () => {
  it("is left SCHEDULED with no phantom job, and the REAL recovery sweep re-enqueues it", async () => {
    postQueueAddMock.mockRejectedValueOnce(new Error("redis unavailable"));

    const res = await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });
    expect(res.status).toBe(200);

    // Not re-held: the gate said this post needs no approval, only the enqueue
    // failed. And no phantom job id is left pointing at a job that never got
    // created (worker/index.ts refuses a null-job row outright, so this is the
    // safe resting shape).
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishJobId).toBeNull();
    // The flag is still NOT fabricated — #1200's other invariant. We decline to
    // re-hold precisely BECAUSE we refuse to invent a self-hold here.
    expect(currentRow.creatorRequireApproval).toBeNull();

    // REACHABILITY, by the real thing: run the actual overdue-recovery sweep
    // against the actual resulting row. Its `publishableWhere` (SCHEDULED +
    // videoId + >=1 target, inside the overdue window) is evaluated for real by
    // the findMany mock, and `reEnqueueScheduledPublish` compare-and-swaps a
    // fresh job id. A row re-held at PENDING_APPROVAL is invisible to it.
    currentRow.scheduledAt = new Date(Date.now() - 10 * 60 * 1000);
    postQueueAddMock.mockResolvedValue(undefined);
    const swept = await recoverOverdueScheduledPosts();

    expect(swept.reEnqueued).toBe(1);
    expect(swept.recoveredIds).toEqual([POST_ID]);
    expect(currentRow.publishJobId).toMatch(/^post-post-1-recover-\d+$/);
    expect(postQueueAddMock).toHaveBeenLastCalledWith(
      "publish-post",
      { scheduledPostId: POST_ID },
      expect.objectContaining({ jobId: currentRow.publishJobId }),
    );
  });

  it("keeps the targets consistent with the SCHEDULED parent it left behind", async () => {
    // The release promoted PENDING_APPROVAL → SCHEDULED before the enqueue.
    // Since the release STANDS on this branch, the promote must stand too —
    // demoting them would leave a SCHEDULED parent with held targets, which is
    // the mirror image of the divergence #1200's rollback removed.
    postQueueAddMock.mockRejectedValueOnce(new Error("redis unavailable"));

    await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });

    expect(currentRow.status).toBe("SCHEDULED");
    expect(targetStatuses).toEqual(["SCHEDULED"]);
  });

  it("reports the release it actually left standing (response + SSE say SCHEDULED)", async () => {
    postQueueAddMock.mockRejectedValueOnce(new Error("redis unavailable"));

    const res = await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });
    const body = await res.json();

    expect(body.status).toBe("SCHEDULED");
    expect(body.publishJobId).toBeNull();
    expect(publishPostEventMock).toHaveBeenCalledWith(POST_ID, {
      status: "SCHEDULED",
    });
  });

  it("never clobbers a concurrent writer — the null-job write is CAS-scoped too", async () => {
    // A worker claims the freshly-released post between the release commit and
    // the enqueue rejection. The self-healing branch uses the SAME
    // `{ status: SCHEDULED, publishJobId: releaseJobId }` predicate as the
    // re-hold branch, so its CAS must miss and change nothing.
    postQueueAddMock.mockImplementationOnce(async () => {
      currentRow = {
        ...currentRow,
        status: "PUBLISHING",
        publishJobId: "worker-job-99",
      };
      throw new Error("redis unavailable");
    });

    await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });

    expect(currentRow.status).toBe("PUBLISHING");
    expect(currentRow.publishJobId).toBe("worker-job-99");
  });
});

describe("a re-held row is only ever left in a state someone can actually exit", () => {
  it("re-holds a move onto a BRAND campaign — proved by the real /approve route", async () => {
    // Destination has a brandId but approval switched OFF, so the gate releases
    // (no re-hold at decision time) — yet if the enqueue fails, re-holding is
    // SAFE here: app/api/brand/approval/route.ts lists on `campaign: { brandId }`
    // and /approve authorises on `post.campaign.brandId === session brandId`,
    // neither of which consults `requireApproval`. So a human can still reach it.
    postQueueAddMock.mockRejectedValueOnce(new Error("redis unavailable"));

    const res = await PATCH(makeReq({ campaignId: CAMP_BRAND_UNGATED.id }), {
      params,
    });
    expect(res.status).toBe(200);

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.creatorRequireApproval).toBeNull();
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);

    // REACHABILITY, by the real route: /approve 404s unless the post's campaign
    // brandId matches the caller's brand and 409s on a non-PENDING_APPROVAL
    // status, so a 200 proves the brand really can release this exact row.
    const approve = await BRAND_APPROVE(bareReq("approve"), { params });
    expect(approve.status).toBe(200);
    expect(handleApprovalDecisionMock).toHaveBeenCalled();
  });

  it("the brandless dead end really is a dead end — /self-approve rejects it", async () => {
    // The counterfactual that makes the fix worth having: had we re-held, THIS
    // is the row it would have produced, and the creator's only door refuses it.
    // Asserted against the REAL /self-approve handler, not a column read.
    currentRow = brandHeldRow({
      status: "PENDING_APPROVAL",
      campaignId: CAMP_OWN.id,
      creatorRequireApproval: null,
    });

    const approve = await SELF_APPROVE(bareReq("self-approve"), { params });
    expect(approve.status).toBe(404);

    // And the brand's door is shut too: no brandId on the campaign.
    const brandApprove = await BRAND_APPROVE(bareReq("approve"), { params });
    expect(brandApprove.status).toBe(404);
    expect(handleApprovalDecisionMock).not.toHaveBeenCalled();
  });
});

describe("a creator cannot clear a BRAND's hold by moving the post", () => {
  it("keeps a held post held when moved between two brand-approval campaigns", async () => {
    // The claim the route comment makes ("a held post moved onto another
    // approval campaign is caught by reHoldForApproval above and stays held"),
    // asserted rather than trusted. `isCampaignMoveWhileHoldable` includes
    // PENDING_APPROVAL, so the gate DOES run and returns true for the gated
    // destination — `releaseFromHold` is therefore false.
    const res = await PATCH(makeReq({ campaignId: CAMP_BRAND_GATED_2.id }), {
      params,
    });
    expect(res.status).toBe(200);

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.campaignId).toBe(CAMP_BRAND_GATED_2.id);
    expect(currentRow.publishJobId).toBeNull();
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
    // Nothing was queued — the post cannot publish past the new brand's gate.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("still releases a brand-held post that is DETACHED from every campaign", async () => {
    // The documented intent of `isCampaignChangeOffHeld`: a detach drops the
    // post out of every campaign, so no brand gate remains. Unchanged by the
    // detach-gap fix, which only adds the CREATOR flag to that decision.
    await PATCH(makeReq({ campaignId: null }), { params });

    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.campaignId).toBeNull();
    expect(targetStatuses).toEqual(["SCHEDULED"]);
    expect(postQueueAddMock).toHaveBeenCalled();
  });
});

describe("detaching a campaign does not silently defeat the creator's own toggle", () => {
  it("keeps a CREATOR-self-held post held when its campaign is detached", async () => {
    // `isCampaignMoveWhileHoldable` requires a non-null destination, so a bare
    // detach used to match NO re-hold trigger: `reHoldForApproval` kept its
    // `false` default — never computed — and `releaseFromHold` read that as
    // "release". The row landed at `(SCHEDULED, creatorRequireApproval = true)`:
    // a hold the creator never lifted, cleared by an edit that never mentioned
    // it. `isCampaignDetachOffHeld` makes the gate RUN, and
    // `postNeedsApproval(null, { creatorRequireApproval: true })` holds.
    currentRow = brandHeldRow({
      campaignId: CAMP_OWN.id,
      creatorRequireApproval: true,
    });

    const res = await PATCH(makeReq({ campaignId: null }), { params });
    expect(res.status).toBe(200);

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.campaignId).toBeNull();
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
    expect(postQueueAddMock).not.toHaveBeenCalled();

    // And it is still the creator's to release — the hold was never taken from
    // them, it was just no longer being silently dropped.
    const approve = await SELF_APPROVE(bareReq("self-approve"), { params });
    expect(approve.status).toBe(200);
  });

  it("still releases when the creator detaches AND unticks the toggle together", async () => {
    // The falling edge is explicit here, so the gate's creator branch is off and
    // the release is what the creator actually asked for.
    currentRow = brandHeldRow({
      campaignId: CAMP_OWN.id,
      creatorRequireApproval: true,
    });

    await PATCH(makeReq({ campaignId: null, creatorRequireApproval: false }), {
      params,
    });

    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.creatorRequireApproval).toBe(false);
    expect(targetStatuses).toEqual(["SCHEDULED"]);
  });
});
