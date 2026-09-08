/**
 * PATCH /api/posts/[id] — THE ACCOUNTS GATE'S BOUNDARY: draft→real IS new
 * work; resubmit-after-denial and a video retarget on an EXISTING post are
 * NOT.
 *
 * ═══ THE QUESTION (Codex review, 2026-08-14) ═══════════════════════════════
 * "Is attaching a video to a row that already exists 'creating new work', or
 * 'completing existing work'? Argue it, do not assume." And: "retry after a
 * failed publish, the denial-and-resubmit loop... must still be retryable,
 * republishable, and completable afterwards, even if every account has
 * since been disconnected."
 *
 * The gate at route.ts (`if (videoId && !post.videoId)`) only fires when the
 * row's CURRENT videoId is null — i.e. the draft→real transition, the exact
 * moment a video-less, target-less shell (the 1,334-row production bug's
 * own shape) stops being one. Every other videoId-bearing PATCH — a
 * resubmit-after-denial, a video swap/retarget on an already-real post —
 * never reaches it, because `post.videoId` is already set. This suite
 * proves that boundary with `connectedAccount.count` pinned to ZERO
 * throughout: if the gate mis-fired on any "completing existing work" case,
 * these would 403 instead of 200.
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
    connectedAccount: { findMany: vi.fn(), count: vi.fn() },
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
  cancelVaWarmupReminderJobs: vi.fn(),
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
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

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
  rejectionReason: string | null;
  reviewFeedback: string | null;
  reviewDecidedVia: string | null;
  reviewDecidedAt: Date | null;
  reviewDecidedVideoId: string | null;
  publishTransport?: null;
};

function baseRow(over: Partial<Row> = {}): Row {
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
const params = Promise.resolve({ id: POST_ID });

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = baseRow();
  targetStatuses = ["SCHEDULED"];

  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({ ...currentRow }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({ ...currentRow }));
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
        (!("publishJobId" in where) || where.publishJobId === currentRow.publishJobId);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...data } as Row;
      return { count: 1 };
    },
  );

  prismaMock.campaign.findFirst.mockResolvedValue(OWN_CAMPAIGN);
  prismaMock.campaign.findUnique.mockResolvedValue(OWN_CAMPAIGN);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  // ⛳ ZERO LINKED-ACCOUNT CAMPAIGNS, PINNED FOR THE WHOLE SUITE. If the
  // gate reached ANY case below that is "completing existing work", it
  // would 403 instead of the asserted 200 — that is the whole test.
  prismaMock.connectedAccount.count.mockResolvedValue(0);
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
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-2", userId: USER_ID });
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

describe("completing EXISTING work is never blocked by the accounts gate, even at zero accounts", () => {
  it("resubmit-after-denial (with a genuinely new video) succeeds", async () => {
    currentRow = baseRow({
      status: "REJECTED",
      publishJobId: null,
      creatorRequireApproval: true,
      reviewDecidedVideoId: "vid-1",
    });
    targetStatuses = ["REJECTED"];

    const res = await PATCH(
      makeReq({ videoId: "vid-2", resubmitForReview: true }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.videoId).toBe("vid-2");
  });

  it("a video RETARGET on an already-real, already-scheduled post succeeds", async () => {
    currentRow = baseRow({ videoId: "vid-1", reviewDecidedVideoId: null });
    targetStatuses = ["SCHEDULED"];

    const res = await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.videoId).toBe("vid-2");
  });

  it("an unrelated edit (caption only) on an existing post succeeds", async () => {
    currentRow = baseRow();

    const res = await PATCH(makeReq({ description: "new caption" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.description).toBe("new caption");
  });
});

describe("the draft→real transition IS new work — refused at zero accounts", () => {
  it("attaching a video to a video-LESS shell (the draft→real transition) is refused", async () => {
    currentRow = baseRow({
      videoId: null,
      publishJobId: null,
      status: "SCHEDULED", publishTransport: null,
    });
    targetStatuses = [];

    const res = await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/campaign with a connected account/i);
    expect(body.nextHref).toBe("/campaigns");
    // Nothing was written.
    expect(currentRow.videoId).toBeNull();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("the SAME draft→real transition succeeds once a campaign has a linked account", async () => {
    prismaMock.connectedAccount.count.mockResolvedValue(1);
    currentRow = baseRow({
      videoId: null,
      publishJobId: null,
      status: "SCHEDULED", publishTransport: null,
    });
    targetStatuses = [];

    const res = await PATCH(makeReq({ videoId: "vid-2" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.videoId).toBe("vid-2");
  });
});
