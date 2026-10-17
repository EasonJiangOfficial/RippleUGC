/**
 * PATCH /api/posts/[id] — the CREATOR-FLAG hold/release trigger on an ALREADY
 * EXISTING post.
 *
 * WHY THIS SUITE EXISTS (owner bug, 2026-07-30). #1198 shipped the creator
 * "Require approval before publishing" toggle, but it only ever ran on the
 * COMPOSE path. The re-hold gate in this route had exactly three triggers —
 * a FAILED reschedule / explicit → SCHEDULED requeue, a campaign move on a
 * holdable post, and the blank-draft finalize. "The creator's approval flag
 * changed" was not one of them, so flipping the toggle on a post that already
 * existed persisted the column and changed NOTHING: the row stayed SCHEDULED,
 * its publish job stayed live, and the post's public review page kept saying
 * "No approval needed".
 *
 * The four behaviours that make the toggle real, and the two that keep it from
 * becoming a way past a BRAND's gate:
 *
 *   1. null/false → true on a SCHEDULED post HOLDS it at PENDING_APPROVAL and
 *      CLEARS the live publish job. A row that reads "Pending approval" while
 *      a publish job is still queued would publish anyway — that is the whole
 *      hazard this trigger exists to close, so the job assertions are the
 *      point of the suite, not a detail.
 *   2. true → false on a SELF-held post RELEASES it back to SCHEDULED and
 *      re-enqueues, through the SAME locked release path a campaign-move-off-
 *      approval already used.
 *   3. A post a BRAND currently gates is REFUSED (403) and stays held. Same
 *      raw-column predicate `/self-approve` refuses on, so hold-condition ≡
 *      release-condition and no post can get stuck.
 *   4. A PUBLISHED post cannot be re-held at all (the editable-statuses guard).
 *
 * The REAL `lib/approval/gate.ts` is used deliberately — mocking it would make
 * these tests assert that a mock was called, which is exactly the wiring
 * question at issue.
 *
 * SIMULATION CAVEAT: Prisma is mocked, so this proves the HANDLER's control
 * flow (which trigger fires, what status is written, whether a publish job is
 * minted or removed) — not Postgres' locking behaviour. The `updateMany` mock
 * below therefore evaluates the CAS `where` clause for real rather than
 * blindly returning `{ count: 1 }`, so a route that dropped its compare-and-set
 * predicate would fail here instead of passing vacuously.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  postQueueAddMock,
  postQueueGetJobMock,
  jobRemoveMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  jobRemoveMock: vi.fn(),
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
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: vi.fn(),
  // The approval toggle now owns the public link's lifecycle, so the route
  // reaches this too. Named explicitly because an ESM named import missing from
  // a mocked module fails the whole file at load.
  revokeReviewLink: vi.fn(async () => ({ revoked: false })),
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
const LIVE_JOB_ID = "post-post-1-1700000000000";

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
  /** The video a recorded review decision was about. NULL = nobody decided. */
  reviewDecidedVideoId: string | null;
  creativePhase: string;
  sortOrder: number;
  footageApprovedAt: Date | null;
  warmupScheduled: boolean;
  manualPostUrls: unknown;
  publishTransport?: null;
};

/**
 * An EXISTING, fully-composed post: SCHEDULED, a video, real targets, and a
 * LIVE publish job. This is the shape the owner's bug report is about — not a
 * blank draft (which the third trigger already covered).
 */
function scheduledRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Morning routine w/ the new serum",
    videoId: "vid-1",
    campaignId: "camp-own",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: LIVE_JOB_ID,
    creatorRequireApproval: null,
    reviewDecidedVideoId: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    warmupScheduled: false,
    manualPostUrls: null,
    publishTransport: null,
    ...over,
  };
}

/** The same post AFTER a hold: PENDING_APPROVAL, flag true, no publish job. */
function heldRow(over: Partial<Row> = {}): Row {
  return scheduledRow({
    status: "PENDING_APPROVAL",
    creatorRequireApproval: true,
    publishJobId: null,
    ...over,
  });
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

/** A brand campaign with a LIVE approval gate — the release must refuse here. */
const BRAND_CAMPAIGN_APPROVAL_ON = {
  id: "camp-brand",
  brandId: "brand-1",
  requireApproval: true,
  approvalMode: "ON_SITE",
  brand: { orgType: "BRAND" },
  userId: USER_ID,
  archivedAt: null,
};

let currentRow: Row;
/** Statuses of the post's existing PostTarget rows, mutated by updateMany. */
let targetStatuses: string[];

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = scheduledRow();
  targetStatuses = ["SCHEDULED"];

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
  // Evaluates the CAS `where` for real — a route that dropped its
  // compare-and-set predicate must not pass this suite by accident.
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
  // Only the LIVE/in-flight probe uses findMany here (the re-hold and release
  // transactions both ask for PUBLISHING/PUBLISHED rows). Nothing is live.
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
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "FREE" });
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockImplementation(async (jobId: string) =>
    jobId === LIVE_JOB_ID ? { id: jobId, remove: jobRemoveMock } : null,
  );
  jobRemoveMock.mockResolvedValue(undefined);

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

describe("toggling the creator flag ON holds an existing SCHEDULED post", () => {
  it("SCHEDULED → PENDING_APPROVAL, targets demoted, live publish job CLEARED", async () => {
    const res = await PATCH(
      makeReq({ creatorRequireApproval: true }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
    // The dangerous case: a row that READS "pending approval" while its publish
    // job is still queued publishes anyway. Both halves must be true.
    expect(currentRow.publishJobId).toBeNull();
    expect(jobRemoveMock).toHaveBeenCalledTimes(1);
    expect(postQueueGetJobMock).toHaveBeenCalledWith(LIVE_JOB_ID);
    // Targets pinned so the worker cannot claim them either.
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
    // And nothing new was queued to replace the job we just removed.
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("re-sending true on an ALREADY held post is a no-op (no second demote)", async () => {
    currentRow = heldRow();
    targetStatuses = ["PENDING_APPROVAL"];

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(postQueueAddMock).not.toHaveBeenCalled();
    // "No-op" means the re-hold block never ran at all — not merely that it
    // happened to be idempotent on this fixture. The demote pass is unfiltered
    // (`where: { scheduledPostId }`, no status filter), so re-running it on a
    // row a concurrent /approve had just promoted would stomp live targets.
    expect(prismaMock.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("a post ALREADY self-approved (SCHEDULED, flag still true) is NOT re-held", async () => {
    // `handleApprovalDecision` releases PENDING_APPROVAL → SCHEDULED and mints a
    // publish job WITHOUT clearing `creatorRequireApproval` (deliberately — a
    // re-queue must re-derive the same hold). So this exact tuple is a normal
    // production row, and it is the ONLY row the rising-edge guard protects: a
    // later save that re-sends the unchanged `true` must not silently re-hold a
    // post the creator already approved and drop its live publish job.
    currentRow = scheduledRow({ creatorRequireApproval: true });

    const res = await PATCH(
      makeReq({ creatorRequireApproval: true, description: "tweaked caption" }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishJobId).toBe(LIVE_JOB_ID);
    expect(jobRemoveMock).not.toHaveBeenCalled();
    expect(targetStatuses).toEqual(["SCHEDULED"]);
  });

  it("does NOT hold when the flag is unchanged (a caption-only edit)", async () => {
    const res = await PATCH(makeReq({ description: "new caption" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishJobId).toBe(LIVE_JOB_ID);
    expect(jobRemoveMock).not.toHaveBeenCalled();
  });

  it("a BRAND campaign with approval OFF ignores the creator flag ⇒ stays SCHEDULED", async () => {
    currentRow = scheduledRow({ campaignId: "camp-brand" });
    prismaMock.campaign.findUnique.mockResolvedValue({
      ...BRAND_CAMPAIGN_APPROVAL_ON,
      requireApproval: false,
      approvalMode: "NONE",
    });

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });

    expect(res.status).toBe(200);
    // The brand owns approval on its own campaign; a creator flag must not
    // second-guess it in EITHER direction (lib/approval/gate.ts).
    expect(currentRow.status).toBe("SCHEDULED");
    expect(jobRemoveMock).not.toHaveBeenCalled();
  });
});

describe("toggling the creator flag OFF releases a SELF-held post", () => {
  it("PENDING_APPROVAL → SCHEDULED, targets promoted, publish job re-enqueued", async () => {
    currentRow = heldRow();
    targetStatuses = ["PENDING_APPROVAL"];

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.creatorRequireApproval).toBe(false);
    expect(targetStatuses).toEqual(["SCHEDULED"]);
    // Released means it will actually publish — a fresh job, and the row
    // carries that job's id.
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    expect(postQueueAddMock.mock.calls[0][0]).toBe("publish-post");
    expect(currentRow.publishJobId).toBe(
      postQueueAddMock.mock.calls[0][2].jobId,
    );
  });

  it("re-sending false on an already-SCHEDULED post does not double-enqueue", async () => {
    currentRow = scheduledRow({ creatorRequireApproval: false });

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});

describe("the release can NEVER clear a BRAND's hold", () => {
  it("a brand-gated held post is REFUSED with 403 and stays PENDING_APPROVAL", async () => {
    currentRow = heldRow({ campaignId: "camp-brand" });
    targetStatuses = ["PENDING_APPROVAL"];
    prismaMock.campaign.findUnique.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    prismaMock.campaign.findFirst.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(403);
    // Refused BEFORE any write — the hold, the targets, and the flag all stand.
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("a post held by a brand (creator flag never set) cannot be released either", async () => {
    currentRow = heldRow({
      campaignId: "camp-brand",
      creatorRequireApproval: null,
    });
    targetStatuses = ["PENDING_APPROVAL"];
    prismaMock.campaign.findUnique.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    prismaMock.campaign.findFirst.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);

    await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("a NON-creator-held post is not released even when no brand gate is live", async () => {
    // The stale-config row: held at some point, sitting on a brand campaign
    // whose `requireApproval` has since been turned off, and carrying NO
    // creator flag. The 403 above cannot fire (no live brand gate), so the ONLY
    // thing standing between this row and a release is the falling-EDGE guard
    // requiring `post.creatorRequireApproval === true`.
    //
    // Refusing is the deliberate choice: `/self-approve` 404s this exact row
    // for the same reason (it is not a post the creator held), and this route
    // must not become a second, laxer door onto someone else's hold. The row is
    // not stranded — moving it to another campaign still releases it via
    // `isCampaignChangeOffHeld`.
    currentRow = heldRow({
      campaignId: "camp-brand",
      creatorRequireApproval: null,
    });
    targetStatuses = ["PENDING_APPROVAL"];
    const staleBrandCampaign = {
      ...BRAND_CAMPAIGN_APPROVAL_ON,
      requireApproval: false,
      approvalMode: "NONE",
    };
    prismaMock.campaign.findUnique.mockResolvedValue(staleBrandCampaign);
    prismaMock.campaign.findFirst.mockResolvedValue(staleBrandCampaign);

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});

describe("a PUBLISHED post cannot be re-held", () => {
  it("409s on the editable-statuses guard and never touches the row", async () => {
    currentRow = scheduledRow({ status: "PUBLISHED", publishJobId: null });

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("PUBLISHED");
    expect(currentRow.creatorRequireApproval).toBeNull();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("a PUBLISHING post is refused too", async () => {
    currentRow = scheduledRow({ status: "PUBLISHING" });

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("PUBLISHING");
  });

  it("a CANCELLED post is refused too", async () => {
    currentRow = scheduledRow({ status: "CANCELLED", publishJobId: null });

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("CANCELLED");
  });
});


/**
 * ─── THE TOGGLE LOCKS ONCE A REVIEWER HAS DECIDED ────────────────────────────
 *
 * Owner 2026-08-20: "I already scheduled the post and someone already approved
 * the video so I shouldnt be able to turn this off after the fact, I should
 * only be able to turn this off if someone hasnt reviewed the video yet".
 *
 * These call the route DIRECTLY, which is the point: the disabled toggle is a
 * courtesy and this is the guarantee. This repo has shipped an
 * enabled-then-error mismatch three separate times.
 */
describe("a decided post cannot switch approval OFF", () => {
  it("refuses the API write outright, bypassing the UI entirely", async () => {
    // The owner's exact row: SCHEDULED, approved through the review link, the
    // stamp anchored to the video that is still attached.
    currentRow = scheduledRow({
      creatorRequireApproval: true,
      reviewDecidedVideoId: "vid-1",
    });

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/reviewer already decided/i);
    // Nothing moved: the flag, the status, and the publish job are all intact.
    expect(currentRow.creatorRequireApproval).toBe(true);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishJobId).toBe(LIVE_JOB_ID);
  });

  it("still allows switching approval ON — that can only ADD a hold", async () => {
    currentRow = scheduledRow({
      creatorRequireApproval: false,
      reviewDecidedVideoId: "vid-1",
    });

    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.creatorRequireApproval).toBe(true);
  });

  it("a post nobody has reviewed toggles OFF freely", async () => {
    currentRow = heldRow({ reviewDecidedVideoId: null });

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.creatorRequireApproval).toBe(false);
  });

  it("a SUPERSEDED decision unlocks the toggle again", async () => {
    // `supersedesPriorDecision` nulls the anchor on a video swap, precisely
    // because the approval no longer describes what is attached. Nobody has
    // reviewed the new cut, so the owner's rule does not apply to it.
    currentRow = scheduledRow({
      creatorRequireApproval: true,
      reviewDecidedVideoId: null,
      videoId: "vid-2",
    });

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.creatorRequireApproval).toBe(false);
  });
});

describe("a past-due BOOSTED release from hold is refused before any write (incident 2026-10-04 follow-up)", () => {
  it("dropping the hold on a held boosted post whose slot passed answers 400 and changes nothing", async () => {
    currentRow = heldRow({ scheduledAt: new Date(Date.now() - 60 * 60 * 1000), ...({ premiumRail: true } as Partial<Row>) });
    const before = structuredClone(currentRow);
    const targetsBefore = [...targetStatuses];
    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expect(body.error).toMatch(/^This boosted post's time has passed, so releasing it would send it now\./);
    expect(typeof body.nextAllowedAt).toBe("string");
    expect(currentRow).toEqual(before);
    expect(targetStatuses).toEqual(targetsBefore);
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.updateMany).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  // B1 (owner, 2026-10-16: "I already approved it but it went back into this
  // state"): a slot still in the future but under 3 hours away kept its time,
  // Swello refused it, and the sweep FAILED the post.
  it("dropping the hold on a held boosted post due in under 3 hours answers 400 and changes nothing", async () => {
    currentRow = heldRow({ scheduledAt: new Date(Date.now() + 60 * 60 * 1000), ...({ premiumRail: true } as Partial<Row>) });
    const before = structuredClone(currentRow);
    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expect(body.error).toMatch(/^This boosted post is due in under 3 hours/);
    expect(typeof body.earliestAt).toBe("string");
    expect(currentRow).toEqual(before);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("control: the same release on a NORMAL-rail post still goes through", async () => {
    currentRow = heldRow({ scheduledAt: new Date(Date.now() - 60 * 60 * 1000) });
    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
  });
});

// Ruling 2026-10-17: approval closes 3h before a Boosted post goes out, so a
// post can be HELD on the Boosted rail only while it is at least 4 hours away
// (lib/scheduling/lead-time.ts heldBoostedLeadRefusal). Refused before any write.
describe("a held Boosted post needs 4 hours on PATCH (ruling 2026-10-17)", () => {
  const boosted = { premiumRail: true } as Partial<Row>;
  const at = (ms: number) => new Date(Date.now() + ms);
  const H = 3_600_000;

  it("toggle ON at now+3h30 on a Boosted post answers 400 with the rule and writes nothing", async () => {
    currentRow = scheduledRow({ scheduledAt: at(3.5 * H), ...boosted });
    const before = structuredClone(currentRow);
    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(body.error).toMatch(/at least 4 hours away/);
    expect(body.error).not.toMatch(/swello/i);
    expect(currentRow).toEqual(before);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("toggle ON at now+4h10 on a Boosted post holds it", async () => {
    // Exactly the floor, so the route must read the same clock as the row: a
    // real clock moves on between the two, and under load the row is then a
    // few ms under 4h10 and refused (the full-suite flake, 2026-10-17).
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      currentRow = scheduledRow({ scheduledAt: at(4 * H + 10 * 60_000), ...boosted });
      const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });
      expect(res.status).toBe(200);
      expect(currentRow.status).toBe("PENDING_APPROVAL");
    } finally {
      vi.useRealTimers();
    }
  });

  it("control: toggle ON at now+3h30 on a NORMAL-rail post still holds it", async () => {
    currentRow = scheduledRow({ scheduledAt: at(3.5 * H) });
    const res = await PATCH(makeReq({ creatorRequireApproval: true }), { params });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
  });

  it("a new time of now+3h30 on a held Boosted post answers 400 and keeps the old time", async () => {
    currentRow = heldRow({ scheduledAt: at(26 * H), ...boosted });
    const before = structuredClone(currentRow);
    const res = await PATCH(makeReq({ scheduledAt: at(3.5 * H).toISOString() }), { params });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(currentRow).toEqual(before);
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("a caption edit on a held Boosted post near its time is not judged", async () => {
    currentRow = heldRow({ scheduledAt: at(3.5 * H), ...boosted });
    const res = await PATCH(makeReq({ description: "new caption" }), { params });
    expect(res.status).not.toBe(400);
  });
});
