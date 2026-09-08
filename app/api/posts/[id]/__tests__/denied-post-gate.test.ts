/**
 * PATCH /api/posts/[id] — THE DENIED-POST GATE, end to end.
 *
 * Four owner-reported defects converge on this route (2026-07-31, verbatim:
 * "it updated but not instantly when the reviewer denied it, also if a reviewer
 * denied it, it shouldnt be allowed to be scheduled laso for resubmitting for
 * review it should make the user change the video and reuplaod a new one, right
 * now I just hit resubmit without doing anything and it worked").
 *
 *   D2  A denied post must not be schedulable. `USER_TRANSITIONS.REJECTED` is
 *       now `[]`, so a bare `{ status: "SCHEDULED" }` 409s. The old re-hold was
 *       EMERGENT — it depended on the client also sending
 *       `creatorRequireApproval: true` — and anything that omitted that flag
 *       put a denied video straight back on the schedule.
 *   D3  Resubmit requires a genuinely NEW video, compared against
 *       `reviewDecidedVideoId`. The route is the AUTHORITY; the disabled button
 *       is a courtesy.
 *   D4  The mirror image, and worse: after an APPROVAL, swapping the video left
 *       the post SCHEDULED under a stamp describing a video that was gone — so
 *       it rendered "Accepted" and PUBLISHED a cut no reviewer had seen.
 *
 * TWO NEGATIVE CASES CARRY THE MOST WEIGHT, because a guard that re-holds
 * everything sails through a positive-only suite: an unrelated edit on an
 * approved post must NOT re-hold, and a video swap on a post with NO recorded
 * decision must NOT re-hold or clear anything.
 *
 * SIMULATION CAVEAT (inherited from resubmit-clears-decision.test.ts): Prisma is
 * mocked, so this proves the HANDLER's control flow — which columns the update
 * carries, what status is written — not Postgres' behaviour. The `updateMany`
 * mock evaluates the CAS `where` for real, so a route that dropped its
 * compare-and-set cannot pass vacuously.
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
  creativePhase: string;
  sortOrder: number;
  footageApprovedAt: Date | null;
  warmupScheduled: boolean;
  manualPostUrls: unknown;
  // ─── The decision columns this suite is entirely about ────────────────────
  // On the Row type (not cast in per-fixture) so a typo in a column name is a
  // COMPILE error rather than a silently-ignored property that makes an
  // assertion vacuous.
  rejectionReason: string | null;
  reviewFeedback: string | null;
  reviewDecidedVia: string | null;
  reviewDecidedAt: Date | null;
  reviewDecidedVideoId: string | null;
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
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    warmupScheduled: false,
    manualPostUrls: null,
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    reviewDecidedVideoId: null,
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


/** A DENIED post whose decision is anchored to the video still attached. */
function deniedRow(over: Partial<Row> = {}): Row {
  return scheduledRow({
    status: "REJECTED",
    publishJobId: null,
    creatorRequireApproval: true,
    ...over,
  }) as Row & Record<string, unknown>;
}

/** The columns the parent write carried, merged across every update call. */
function writtenData(): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const call of prismaMock.scheduledPost.update.mock.calls) {
    Object.assign(merged, (call[0] as { data: Record<string, unknown> }).data);
  }
  for (const call of prismaMock.scheduledPost.updateMany.mock.calls) {
    Object.assign(merged, (call[0] as { data: Record<string, unknown> }).data);
  }
  return merged;
}

const DECIDED_STAMP = {
  reviewDecidedVia: "PUBLIC_LINK",
  reviewDecidedAt: new Date("2026-07-30T10:00:00.000Z"),
  reviewFeedback: "Cut the intro card",
  rejectionReason: "Cut the intro card",
};

// ─────────────────────────────────────────────────────────────────────────────
// D2 — a denied post is not schedulable
// ─────────────────────────────────────────────────────────────────────────────

describe("D2 — a plain PATCH can no longer move REJECTED to SCHEDULED", () => {
  beforeEach(() => {
    currentRow = deniedRow({ reviewDecidedVideoId: "vid-1" });
    targetStatuses = ["REJECTED"];
  });

  it("409s the bare status move that used to launder a denied post", async () => {
    const res = await PATCH(makeReq({ status: "SCHEDULED" }), { params });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.phase).toBe("status-transition");
    expect(body.from).toBe("REJECTED");
    expect(body.to).toBe("SCHEDULED");
    // And nothing moved.
    expect(currentRow.status).toBe("REJECTED");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("409s even WITH the re-hold flag the old client relied on", async () => {
    // The old resubmit payload verbatim. It must no longer be a way through:
    // the re-hold has to be the route's decision, not a field a caller may omit.
    const res = await PATCH(
      makeReq({ status: "SCHEDULED", creatorRequireApproval: true }),
      { params },
    );

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("REJECTED");
  });

  it("still lets the creator EDIT a denied post (replace the video)", async () => {
    // The gate is on the status move, not on editing. A creator who cannot
    // attach a new video can never satisfy the resubmit rule.
    const res = await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.videoId).toBe("vid-2");
    expect(currentRow.status).toBe("REJECTED");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D3 — resubmit demands a genuinely new video
// ─────────────────────────────────────────────────────────────────────────────

describe("D3 — resubmit requires a NEW video", () => {
  beforeEach(() => {
    targetStatuses = ["REJECTED"];
  });

  it("409s when the attached video is the one that was decided on", async () => {
    currentRow = deniedRow({ reviewDecidedVideoId: "vid-1" });

    const res = await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/replace the video/i);
    // Refused BEFORE any write — the row is untouched.
    expect(currentRow.status).toBe("REJECTED");
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("allows it once the video genuinely differs", async () => {
    currentRow = deniedRow({ reviewDecidedVideoId: "vid-old" });

    const res = await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
  });

  it("409s when the post has NO video attached", async () => {
    currentRow = deniedRow({
      videoId: null,
      reviewDecidedVideoId: "vid-old",
    });

    const res = await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/attach a video/i);
  });

  it("judges a replace-and-resubmit in ONE request on the NEW video", async () => {
    currentRow = deniedRow({ reviewDecidedVideoId: "vid-1" });

    // Same request that would be refused without the videoId — the guard reads
    // the video the post will HAVE, not the one it had.
    const res = await PATCH(
      makeReq({ videoId: "vid-2", resubmitForReview: true }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
  });

  it("refuses to resubmit a post that is not denied at all", async () => {
    currentRow = scheduledRow({ reviewDecidedVideoId: "vid-old" });
    targetStatuses = ["SCHEDULED"];

    const res = await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(res.status).toBe(409);
    expect(currentRow.status).toBe("SCHEDULED");
  });
});

describe("D3 — resubmit always lands at PENDING_APPROVAL, with an exit", () => {
  beforeEach(() => {
    targetStatuses = ["REJECTED"];
    currentRow = deniedRow({
      ...DECIDED_STAMP,
      reviewDecidedVideoId: "vid-old",
      creatorRequireApproval: null,
    });
  });

  it("holds a NON-gated own campaign, and persists the exit column itself", async () => {
    // `postNeedsApproval` would return FALSE here (own campaign, creator flag
    // null) — the hold is asserted by the route, not derived from policy. And
    // `creatorRequireApproval: true` is written by the ROUTE, not by the
    // client: a row parked at PENDING_APPROVAL with that column null is the
    // STRANDED shape, because /self-approve 404s on it.
    const res = await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("holds a BRAND-gated campaign and leaves the brand's approve path the exit", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    prismaMock.campaign.findUnique.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    currentRow = deniedRow({
      campaignId: "camp-brand",
      reviewDecidedVideoId: "vid-old",
      creatorRequireApproval: null,
    });

    await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    // Writing the creator column here would be a SECOND door onto the brand's
    // queue — /self-approve keys on exactly this value.
    expect(writtenData().creatorRequireApproval).toBeUndefined();
    expect(currentRow.creatorRequireApproval).toBeNull();
  });

  it("a client cannot strand the post by sending creatorRequireApproval: false", async () => {
    await PATCH(
      makeReq({ resubmitForReview: true, creatorRequireApproval: false }),
      { params },
    );

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    // The forced exit must WIN over the client's field, or this request
    // produces the stranded row on purpose.
    expect(currentRow.creatorRequireApproval).toBe(true);
  });

  it("clears the WHOLE prior decision, anchor included", async () => {
    await PATCH(makeReq({ resubmitForReview: true }), { params });

    const data = writtenData();
    expect(data.rejectionReason).toBeNull();
    expect(data.reviewFeedback).toBeNull();
    expect(data.reviewDecidedVia).toBeNull();
    expect(data.reviewDecidedAt).toBeNull();
    // Leaving the anchor would make the NEXT resubmit compare against a verdict
    // that has already been wiped.
    expect(data.reviewDecidedVideoId).toBeNull();
  });

  it("demotes the denied targets along with the parent", async () => {
    await PATCH(makeReq({ resubmitForReview: true }), { params });

    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
  });

  it("does not touch the review token — rotation is reviewLinkVideoId's job", async () => {
    await PATCH(makeReq({ resubmitForReview: true }), { params });

    const data = writtenData();
    expect("reviewPublicId" in data).toBe(false);
    expect("reviewLinkExpiresAt" in data).toBe(false);
    expect("reviewLinkVideoId" in data).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D4 — swapping the video after an approval must not publish an unreviewed cut
// ─────────────────────────────────────────────────────────────────────────────

describe("D4 — a video swap supersedes the approval it was not about", () => {
  beforeEach(() => {
    targetStatuses = ["SCHEDULED"];
    currentRow = scheduledRow({
      ...DECIDED_STAMP,
      rejectionReason: null, // an APPROVAL nulls this
      reviewDecidedVideoId: "vid-1",
      creatorRequireApproval: null,
    });
  });

  it("re-holds the approved post instead of publishing the new cut", async () => {
    const res = await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(res.status).toBe(200);
    // Before: stayed SCHEDULED, kept its publish job, and the worker shipped a
    // video no reviewer had ever seen.
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishJobId).toBeNull();
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(targetStatuses).toEqual(["PENDING_APPROVAL"]);
  });

  it("retires the stamp that named the old video", async () => {
    await PATCH(makeReq({ videoId: "vid-2" }), { params });

    const data = writtenData();
    // `recordedReviewDecision` reads this pair; left behind it renders the
    // green "Accepted" tag for a cut nobody reviewed (the #1173 class of lie).
    expect(data.reviewDecidedVia).toBeNull();
    expect(data.reviewDecidedAt).toBeNull();
    expect(data.reviewDecidedVideoId).toBeNull();
    // An APPROVAL's note describes the cut that is gone, so it goes too.
    expect(data.reviewFeedback).toBeNull();
  });

  it("persists the exit column on the non-gated path", async () => {
    await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
  });

  it("re-holds on a BRAND-gated campaign, brand approve stays the exit", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    prismaMock.campaign.findUnique.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    currentRow = scheduledRow({
      ...DECIDED_STAMP,
      rejectionReason: null,
      campaignId: "camp-brand",
      reviewDecidedVideoId: "vid-1",
      creatorRequireApproval: null,
    });

    await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(writtenData().creatorRequireApproval).toBeUndefined();
  });

  it("DETACHING the video supersedes the decision but does NOT re-hold", async () => {
    const res = await PATCH(makeReq({ videoId: null }), { params });

    expect(res.status).toBe(200);
    const data = writtenData();
    expect(data.reviewDecidedVia).toBeNull();
    expect(data.reviewDecidedVideoId).toBeNull();
    // There is nothing to publish and nothing to review — parking it at
    // PENDING_APPROVAL would only strand it.
    expect(currentRow.status).not.toBe("PENDING_APPROVAL");
  });

  it("a denied post keeps the reviewer's words when its video is replaced", async () => {
    // The creator is READING that feedback while they fix the video. Clearing
    // it here would blank the panel mid-fix and make it print "No feedback was
    // left with this decision." on a denial that plainly carried one — and it
    // would delete `rejectionReason` out from under the campaign feedback feed.
    // The resubmit clears them, at the honest moment.
    currentRow = deniedRow({
      ...DECIDED_STAMP,
      reviewDecidedVideoId: "vid-1",
    });
    targetStatuses = ["REJECTED"];

    await PATCH(makeReq({ videoId: "vid-2" }), { params });

    const data = writtenData();
    // The stamp still goes — it names a video that is gone.
    expect(data.reviewDecidedVia).toBeNull();
    expect(data.reviewDecidedVideoId).toBeNull();
    // The words stay.
    expect("reviewFeedback" in data).toBe(false);
    expect("rejectionReason" in data).toBe(false);
    // Already denied — there is nothing to re-hold.
    expect(currentRow.status).toBe("REJECTED");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D4 — THE NEGATIVE CASES. A guard that fires too widely is the worse bug.
// ─────────────────────────────────────────────────────────────────────────────

describe("D4 negatives — what must NOT trigger a re-hold", () => {
  it("an unrelated edit on an APPROVED post leaves the decision intact", async () => {
    currentRow = scheduledRow({
      ...DECIDED_STAMP,
      rejectionReason: null,
      reviewDecidedVideoId: "vid-1",
    });
    targetStatuses = ["SCHEDULED"];

    await PATCH(
      makeReq({ description: "punchier caption", hashtags: "#serum" }),
      { params },
    );

    const data = writtenData();
    expect("reviewDecidedVia" in data).toBe(false);
    expect("reviewDecidedAt" in data).toBe(false);
    expect("reviewDecidedVideoId" in data).toBe(false);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.reviewDecidedVia).toBe("PUBLIC_LINK");
  });

  it("re-sending the SAME videoId is not a swap", async () => {
    currentRow = scheduledRow({
      ...DECIDED_STAMP,
      rejectionReason: null,
      reviewDecidedVideoId: "vid-1",
    });
    targetStatuses = ["SCHEDULED"];

    await PATCH(makeReq({ videoId: "vid-1" }), { params });

    const data = writtenData();
    expect("reviewDecidedVia" in data).toBe(false);
    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("a post with NO recorded decision is NOT re-held when its video changes", async () => {
    // THE REGRESSION GUARD. `reviewDecidedVideoId` null is the overwhelming
    // majority of rows; a guard keyed on "the video changed" alone would park
    // every ordinary video swap at PENDING_APPROVAL.
    currentRow = scheduledRow({ reviewDecidedVideoId: null });
    targetStatuses = ["SCHEDULED"];

    const res = await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.videoId).toBe("vid-2");
    const data = writtenData();
    expect("reviewDecidedVia" in data).toBe(false);
    expect("reviewDecidedVideoId" in data).toBe(false);
    expect(targetStatuses).toEqual(["SCHEDULED"]);
  });

  it("a scheduled-time edit on an approved post does not disturb it", async () => {
    currentRow = scheduledRow({
      ...DECIDED_STAMP,
      rejectionReason: null,
      reviewDecidedVideoId: "vid-1",
    });
    targetStatuses = ["SCHEDULED"];

    await PATCH(
      makeReq({
        scheduledAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      }),
      { params },
    );

    expect(currentRow.status).toBe("SCHEDULED");
    expect("reviewDecidedVia" in writtenData()).toBe(false);
  });
});
