/**
 * app/api/posts/[id]/__tests__/promotion-trial-gate.test.ts
 *
 * ⛳ THE LAST TRIAL LEAK — the `promotesToPublishable` seam.
 *
 * ═══ THE HOLE THIS PINS SHUT ═══════════════════════════════════════════════
 * Every door a row can become publishable through asks the trial gate EXCEPT
 * one:
 *   · `POST /api/posts` → `canCreatePost`. ✅
 *   · `POST /api/posts/draft` mints a VIDEOLESS shell; attaching a video later
 *     is the `videoId && !post.videoId` branch of this same PATCH, which calls
 *     `canCreatePost`. ✅
 *   · `POST /api/posts/batch-plan` → gated 2026-08-31. ✅
 *   · a BATCH-PLANNED row arrives WITH its video, so that branch never fires.
 *     Writing its first targets takes the `promotesToPublishable` seam, which
 *     charges credits and enqueues the publish — and asked NOTHING. ❌
 *
 * So "plan the rows during the trial, publish them after it lapses" worked.
 *
 * ═══ THE FOUR PROPERTIES ═══════════════════════════════════════════════════
 *   1. A LAPSED trial is refused 403 `upgradeRequired`, and refused BEFORE the
 *      debit — no charge, no enqueue, no write.
 *   2. A LIVE trial promotes and publishes normally. That is the whole trial.
 *   3. A PAYING creator is unaffected.
 *   4. A creator merely at their DAY CAP still gets the DAY CAP's own answer.
 *      `needsTrialDecision` is used here rather than `canCreatePost`'s boolean
 *      precisely because that boolean folds the cap in, and a blanket refusal
 *      would tell a paying creator at today's quota to pick a plan.
 *
 * ⚠️ `@/lib/plan` is only PARTIALLY mocked — `canCreatePost` is a dial so the
 * day-cap case can be posed, while `trialEndedReason` stays REAL so property 1
 * asserts the copy the app actually returns rather than a string this file
 * invented. `@/lib/trial-gate` is not mocked at all: the rule under test is
 * `isTrialOver`, and re-stating it here would be a second copy of it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireSessionMock, prismaMock, postQueueAddMock, canCreatePostMock } =
  vi.hoisted(() => ({
    requireSessionMock: vi.fn(),
    postQueueAddMock: vi.fn(),
    canCreatePostMock: vi.fn(async () => ({ allowed: true }) as {
      allowed: boolean;
      reason?: string;
    }),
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
      connectedAccount: { findMany: vi.fn(), count: vi.fn() },
      postTarget: {
        findMany: vi.fn(),
        updateMany: vi.fn(),
        count: vi.fn(),
        deleteMany: vi.fn(),
        createMany: vi.fn(),
      },
      postLog: { create: vi.fn() },
      engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
      creditAccount: { findUnique: vi.fn(async () => null) },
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
  enqueuePostReminder: vi.fn(async () => undefined),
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
// PARTIAL — see the header. `canCreatePost` is a dial; everything else,
// `trialEndedReason` above all, is the real module.
vi.mock("@/lib/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan")>();
  return { ...actual, canCreatePost: canCreatePostMock };
});
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
  handleApprovalDecision: vi.fn(async () => ({ success: true })),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
  createNotification: vi.fn(async () => undefined),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: vi.fn(async () => ({ ok: true })),
}));

const chargeCalls = vi.hoisted(() => ({ intents: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/scheduling/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/hooks")>();
  return {
    ...actual,
    premiumPostChargeState: vi.fn(async (_userId: string, postId: string) => ({
      paid: true,
      idempotencyKey: `scheduled-post:${postId}:POST`,
    })),
    recordScheduledPostPublishable: vi.fn(async (intent: Record<string, unknown>) => {
      chargeCalls.intents.push(intent);
      return { charged: false };
    }),
  };
});

import { PATCH } from "@/app/api/posts/[id]/route";
import { trialEndedReason } from "@/lib/plan";

const USER_ID = "user-1";
const POST_ID = "post-1";
const DAY = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown> & {
  id: string;
  userId: string;
  status: string;
  videoId: string | null;
  publishJobId: string | null;
  premiumRail: boolean;
  publishTransport?: null;
};

/** The three account shapes, differing ONLY in what ends the trial. */
const PAID_MAX = {
  id: USER_ID,
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
  creatorTrialGrantedAt: null,
  scheduledPosts: [],
};
const LIVE_TRIAL = {
  id: USER_ID,
  plan: "MAX",
  trialEndsAt: new Date(Date.now() + 3 * DAY),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
  creatorTrialGrantedAt: new Date(Date.now() - 4 * DAY),
  scheduledPosts: [],
};
const LAPSED_TRIAL = {
  ...LIVE_TRIAL,
  trialEndsAt: new Date(Date.now() - 1 * DAY),
  creatorTrialGrantedAt: new Date(Date.now() - 8 * DAY),
};

let currentRow: Row;
let targetStatuses: string[];

/**
 * A batch-planned row: SCHEDULED, WITH its video already attached, no targets
 * and no publish job. Giving it its first targets is `isDraftFinalize` — the
 * promotion this seam performs, and the one door that never asked.
 */
function plannedRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    campaignId: null,
    scheduledAt: new Date(Date.now() + DAY),
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
    publishHandoff: null,
    publishHandoffAt: null,
    premiumRail: false,
    publishTransport: null,
    ...over,
  };
}

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });

/** Every write this request made to the row, merged in order. */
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

beforeEach(() => {
  vi.clearAllMocks();
  chargeCalls.intents = [];
  canCreatePostMock.mockResolvedValue({ allowed: true });
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = plannedRow();
  targetStatuses = [];

  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({ ...currentRow }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({
    ...currentRow,
    campaign: null,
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
        (!("publishJobId" in where) || where.publishJobId === currentRow.publishJobId);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...data } as Row;
      return { count: 1 };
    },
  );
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.postLog.create.mockResolvedValue({});
  prismaMock.campaign.findFirst.mockResolvedValue(null);
  prismaMock.campaign.findUnique.mockResolvedValue(null);
  prismaMock.connectedAccount.findMany.mockImplementation(
    async (a: { where?: { id?: { in?: string[] } } }) =>
      (a?.where?.id?.in ?? []).map((id) => ({
        id,
        userId: USER_ID,
        platform: "INSTAGRAM",
        username: "creator",
        tokenExpiresAt: null,
        provider: null,
      })),
  );
  // The accounts gate on the draft→real branch counts linked accounts.
  prismaMock.connectedAccount.count.mockResolvedValue(1);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.createMany.mockImplementation(
    async (a: { data: Array<{ status: string }> }) => {
      targetStatuses = a.data.map((t) => t.status);
      return { count: a.data.length };
    },
  );
  prismaMock.postTarget.count.mockImplementation(async () => targetStatuses.length);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.user.findUnique.mockResolvedValue(PAID_MAX);
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  postQueueAddMock.mockResolvedValue(undefined);

  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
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
      user: { findUnique: prismaMock.user.findUnique },
      creditAccount: { findUnique: prismaMock.creditAccount.findUnique },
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

/** The promotion: first targets onto a row that already carries its video. */
const PROMOTE = { postToAccountIds: ["acct-1"] };

describe("1 — a LAPSED trial may not promote a previously-planned row", () => {
  it("refuses 403 with upgradeRequired and the trial's own sentence", async () => {
    prismaMock.user.findUnique.mockResolvedValue(LAPSED_TRIAL);
    const res = await PATCH(makeReq(PROMOTE), { params });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: trialEndedReason(),
      upgradeRequired: true,
    });
  });

  it("⛔ REFUSES BEFORE THE DEBIT — nothing charged, nothing enqueued, nothing written", async () => {
    prismaMock.user.findUnique.mockResolvedValue(LAPSED_TRIAL);
    await PATCH(makeReq(PROMOTE), { params });
    expect(chargeCalls.intents).toHaveLength(0);
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
    expect(writtenData()).toEqual({});
    expect(currentRow.publishJobId).toBeNull();
  });

  it("does NOT refuse an ordinary edit — the gate is on the PROMOTION, not the row", async () => {
    // A caption autosave on the same lapsed account. `promotesToPublishable`
    // is false (no new targets, no video gained), so nothing is being made
    // publishable and there is nothing to refuse.
    prismaMock.user.findUnique.mockResolvedValue(LAPSED_TRIAL);
    const res = await PATCH(makeReq({ description: "new caption" }), { params });
    expect(res.status).toBe(200);
    expect(writtenData().description).toBe("new caption");
  });
});

describe("2 — a LIVE trial promotes and publishes freely", () => {
  it("200s, charges through the seam and writes the targets", async () => {
    prismaMock.user.findUnique.mockResolvedValue(LIVE_TRIAL);
    const res = await PATCH(makeReq(PROMOTE), { params });
    expect(res.status).toBe(200);
    expect(chargeCalls.intents).toHaveLength(1);
    expect(prismaMock.postTarget.createMany).toHaveBeenCalled();
  });
});

describe("3 — a PAYING creator is unaffected", () => {
  it("200s and reaches the promotion seam", async () => {
    prismaMock.user.findUnique.mockResolvedValue(PAID_MAX);
    const res = await PATCH(makeReq(PROMOTE), { params });
    expect(res.status).toBe(200);
    expect(chargeCalls.intents).toHaveLength(1);
  });
});

describe("4 — the DAY CAP keeps its own answer", () => {
  it("a creator at today's quota gets the cap's sentence, not the trial's", async () => {
    // The day cap is enforced where it always was: the `videoId && !post.videoId`
    // branch, i.e. a VIDEOLESS shell gaining a video. That is a different row
    // shape and a different rule, and the promotion gate must not swallow it.
    currentRow = plannedRow({ videoId: null });
    prismaMock.user.findUnique.mockResolvedValue(PAID_MAX);
    canCreatePostMock.mockResolvedValue({
      allowed: false,
      reason: "Daily post limit reached (3/3). Try again tomorrow.",
    });
    const res = await PATCH(makeReq({ videoId: "vid-1" }), { params });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/Daily post limit reached/);
    expect(body.error).not.toBe(trialEndedReason());
    expect(chargeCalls.intents).toHaveLength(0);
  });
});
