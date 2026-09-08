/**
 * PATCH /api/posts/[id] — RESUBMIT: a denied post goes back for review, and the
 * SUPERSEDED DECISION GOES WITH IT.
 *
 * Owner 2026-07-30: a creator fixes a denied video and "resubmit[s] the video
 * ... and send[s] it again for review". The transition itself (REJECTED →
 * SCHEDULED, re-held by `postNeedsApproval`) already existed. What did not is
 * that the re-queue LEFT THE LAST VERDICT ON THE ROW — four columns that each
 * go on making a claim about a post nobody has re-judged:
 *
 *   rejectionReason  the creator UI and the campaign feedback feed read a
 *                    non-null value as "rejected, and here is why";
 *   reviewFeedback   echoed to the ANONYMOUS review page as
 *                    `submittedFeedback`, so the NEXT reviewer would open the
 *                    link and be shown the PREVIOUS reviewer's notes;
 *   reviewDecidedVia the provenance the whole #1173 honesty story rests on —
 *   reviewDecidedAt  left stamped, the row reads "Accepted" the moment it
 *                    reaches SCHEDULED again, on the strength of a decision
 *                    about a superseded cut.
 *
 * SIMULATION CAVEAT: Prisma is mocked, so this proves the HANDLER's control
 * flow — which columns the update carries and what status is written — not
 * Postgres' behaviour. The `updateMany` mock evaluates the CAS `where` for
 * real, so a route that dropped its compare-and-set cannot pass vacuously.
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


/** A DENIED post carrying a full prior decision — the resubmit's input. */
function deniedRow(over: Record<string, unknown> = {}) {
  return scheduledRow({
    status: "REJECTED",
    publishJobId: null,
    creatorRequireApproval: true,
    ...over,
  } as Partial<Row>) as Row & Record<string, unknown>;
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

describe("resubmitting a denied post clears the superseded decision", () => {
  beforeEach(() => {
    currentRow = deniedRow();
    targetStatuses = ["REJECTED"];
  });

  it("nulls all four decision columns on the REJECTED → SCHEDULED re-queue", async () => {
    const res = await PATCH(
      makeReq({ resubmitForReview: true }),
      { params },
    );
    expect(res.status).toBe(200);

    const data = writtenData();
    expect(data.rejectionReason).toBeNull();
    expect(data.reviewFeedback).toBeNull();
    expect(data.reviewDecidedVia).toBeNull();
    expect(data.reviewDecidedAt).toBeNull();
    // The video ANCHOR joined them 2026-07-31 — left behind, it would make the
    // NEXT resubmit compare against a verdict that has already been wiped.
    expect(data.reviewDecidedVideoId).toBeNull();
  });

  it("returns the post to PENDING_APPROVAL, not straight to SCHEDULED", async () => {
    await PATCH(
      makeReq({ resubmitForReview: true }),
      { params },
    );

    // The GATE decides this, via the creator branch — the client asked for
    // SCHEDULED and must not get it while a hold applies.
    expect(currentRow.status).toBe("PENDING_APPROVAL");
  });

  it("leaves the resubmitted post RELEASABLE — never the stranded shape", async () => {
    await PATCH(
      makeReq({ resubmitForReview: true }),
      { params },
    );

    // A row parked at PENDING_APPROVAL with a null flag cannot be freed by
    // anyone: /self-approve 404s on it and the PATCH release path keys on the
    // same column. Persisting `true` IS the exit.
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.creatorRequireApproval).toBe(true);
  });

  it("mints NO publish job while the post is held", async () => {
    await PATCH(
      makeReq({ resubmitForReview: true }),
      { params },
    );

    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("does not touch the review token — rotation is reviewLinkVideoId's job alone", async () => {
    await PATCH(
      makeReq({ resubmitForReview: true }),
      { params },
    );

    const data = writtenData();
    // Resubmitting the SAME cut must not break a URL the reviewer already
    // holds. A different video rotates it, via syncReviewLinkForPost.
    expect("reviewPublicId" in data).toBe(false);
    expect("reviewLinkExpiresAt" in data).toBe(false);
    expect("reviewLinkVideoId" in data).toBe(false);
  });

  it("a creator CANNOT clear a brand's gate by resubmitting", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    prismaMock.campaign.findUnique.mockResolvedValue(BRAND_CAMPAIGN_APPROVAL_ON);
    currentRow = deniedRow({ campaignId: "camp-brand" });

    // Even with the creator flag forced false in the same request, the BRAND
    // branch of postNeedsApproval wins and the post stays held.
    await PATCH(
      makeReq({ resubmitForReview: true, creatorRequireApproval: false }),
      { params },
    );

    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});

describe("an ordinary edit does NOT clear a decision", () => {
  it("a caption-only PATCH on a denied post leaves the verdict intact", async () => {
    currentRow = deniedRow();
    targetStatuses = ["REJECTED"];

    await PATCH(makeReq({ description: "new caption" }), { params });

    const data = writtenData();
    // Nothing about the decision is in this write — the creator edited text,
    // they did not re-submit for review.
    expect("rejectionReason" in data).toBe(false);
    expect("reviewDecidedVia" in data).toBe(false);
    expect("reviewFeedback" in data).toBe(false);
  });
});
