/**
 * boosted-rail-10 / -11 / -15 — ONE ROOT, ONE HARNESS, so one file.
 *
 * -10 (BLOCKER) A boosted post staff ALREADY posted (`post_link` filled) can be
 *      cancelled or deleted: `reconcilePremiumPostCharge` gives the 0.5xN
 *      credits back, `retractLiveRows` deliberately SKIPS an answered row and
 *      reports `ok:true, retracted:0`, and nobody is told. The video is live on
 *      the creator's real audience while Ripple believes it never went out. Seen
 *      on the lane as a CANCELLED row that staff had answered, silently skipped
 *      by one `writeback.mts` tick (ledger boosted-rail, section D).
 *      ⚠️ boosted-rail-03's fix WIDENS this: with the freeze given a floor, the
 *      clock stops covering the case at `scheduledAt + 24h`, so the answer has
 *      to come from the sheet.
 * -11  A retarget after staff answered commits its PostTargets and its
 *      0.5-credit-per-platform charge ~3,500 lines before the writer's own
 *      ALREADY_PUBLISHED guard is consulted, so the refusal arrives after the
 *      money moved.
 * -15  ...and that refusal is worded for a reschedule, so a retarget is told
 *      "The new time was saved" about a field it never sent (lane: drifted
 *      header `post_link -> posted_link`, 502 handoff-write-failed).
 *
 * Fixed by `staffSheetAnswerForPost` in app/api/posts/[id]/route.ts, placed
 * beside the freeze and ~1,100 lines above the first write, plus per-field
 * refusal copy in the re-handoff arm.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  deleteStorageObjectMock,
  reconcileMock,
  retractRowsMock,
  fetchRowsMock,
  tokenMock,
  configMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  deleteStorageObjectMock: vi.fn(),
  reconcileMock: vi.fn(),
  retractRowsMock: vi.fn(),
  fetchRowsMock: vi.fn(),
  tokenMock: vi.fn(),
  configMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    postTarget: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    postLog: { create: vi.fn() },
    engagementSession: { findMany: vi.fn(), updateMany: vi.fn() },
    video: { findFirst: vi.fn(), delete: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), getJob: vi.fn(async () => null) },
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
  deleteStorageObject: deleteStorageObjectMock,
  deleteVideoObject: deleteStorageObjectMock,
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  EFFECTIVE_PLAN_SELECT: { plan: true },
  effectivePlan: () => "MAX",
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(),
  handleApprovalDecision: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: vi.fn(),
  notifyEditorsVideoHandedOff: vi.fn(),
  notifyVaVideoScheduled: vi.fn(),
  createNotification: vi.fn(),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: vi.fn(),
  retractHandoffSheetRowsForPost: retractRowsMock,
  syncHandoffSheetRowContent: vi.fn(async () => ({ ok: true, updated: 1 })),
  fetchHandoffSheetRows: fetchRowsMock,
  utcToEtCells: () => ({ postDate: "2026-08-20", postTimeEt: "10:00" }),
}));
vi.mock("@/lib/sheets/handoff-config", () => ({ getHandoffSheetConfig: configMock }));
vi.mock("@/lib/sheets/client", () => ({ getHandoffAccessToken: tokenMock }));
vi.mock("@/lib/ultra/pool", () => ({ voidPoolTaskForCancelledPost: vi.fn(async () => {}) }));
vi.mock("@/lib/scheduling/hooks", () => ({
  isScheduleCreditsRefusedError: () => false,
  premiumPostChargeState: vi.fn(async () => ({ paid: true, idempotencyKey: "k" })),
  reconcilePremiumPostCharge: reconcileMock,
  recordScheduledPostPublishable: vi.fn(),
  refundUnplaceableScheduledPost: vi.fn(),
}));

import { DELETE, PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "qa-user-creator-boosted-rail";
const POST_ID = "qa-br-a7-post";
const LIVE_LINK = "https://www.tiktok.com/@qa_tiktok/video/7400000000000000031";

type Row = Record<string, unknown> & { id: string; status: string };
let currentRow: Row;

/** The lane's row: SHEET_WRITTEN, premium, slot 30 days past (the -03 repro). */
function staleRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "a7 post",
    videoId: "qa-br-video",
    creativePhase: "READY",
    publishJobId: null,
    // A Sheet-era row: never Swello-owned, so its stored transport is NULL
    // (the column is nullable and every pre-Swello row reads null).
    publishTransport: null,
    premiumRail: true,
    publishHandoff: "SHEET_WRITTEN",
    publishHandoffAt: new Date(Date.now() - 31 * 24 * 3600e3),
    campaignId: "qa-br-max-c2",
    scheduledAt: new Date(Date.now() - 30 * 24 * 3600e3),
    ...over,
  };
}

const sheetRow = (postLink: string) => ({
  key: `${POST_ID} k`,
  postId: POST_ID,
  scheduledAt: new Date().toISOString(),
  handedOffAt: "2026-08-06T04:33:00.000Z",
  postLink,
  rippleStatus: "",
  rowNumber: 7,
});

const params = Promise.resolve({ id: POST_ID });
const patch = (body: unknown) =>
  PATCH(
    new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params },
  );
const del = () =>
  DELETE(new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" }), {
    params,
  });

beforeEach(() => {
  vi.clearAllMocks();
  currentRow = staleRow();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
    ...currentRow,
    video: { id: "qa-br-video", storagePath: `users/${USER_ID}/v.mp4` },
    engagementSessions: [],
    _count: { targets: 1 },
  }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({ ...currentRow }));
  prismaMock.scheduledPost.update.mockImplementation(
    async (a: { data: Record<string, unknown> }) => {
      currentRow = { ...currentRow, ...a.data } as Row;
      return { ...currentRow };
    },
  );
  prismaMock.scheduledPost.updateMany.mockImplementation(
    async (a: { where?: Record<string, unknown>; data: Record<string, unknown> }) => {
      const where = a.where ?? {};
      const match =
        (!("id" in where) || where.id === currentRow.id) &&
        (!("status" in where) || where.status === currentRow.status);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...a.data } as Row;
      return { count: 1 };
    },
  );
  prismaMock.scheduledPost.delete.mockResolvedValue({});
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.count.mockResolvedValue(0);
  prismaMock.postTarget.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.createMany.mockResolvedValue({ count: 0 });
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: "qa-br-max-c2",
    userId: USER_ID,
    brandId: null,
    fulfilment: "BOOSTED",
  });
  prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "BOOSTED" });
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.postLog.create.mockResolvedValue({});
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.video.findFirst.mockResolvedValue({ id: "qa-br-video", userId: USER_ID });
  prismaMock.video.delete.mockResolvedValue({});
  prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "MAX" });
  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRaw: vi.fn(async () => []),
      scheduledPost: {
        findUnique: prismaMock.scheduledPost.findUnique,
        update: prismaMock.scheduledPost.update,
        updateMany: prismaMock.scheduledPost.updateMany,
      },
      postTarget: { findMany: prismaMock.postTarget.findMany },
    }),
  );
  deleteStorageObjectMock.mockResolvedValue(undefined);
  retractRowsMock.mockResolvedValue({ ok: true, retracted: 0 });
  reconcileMock.mockResolvedValue({ charged: 0, refunded: 0.5, netCredits: 0 });
  configMock.mockReturnValue({
    configured: true,
    value: {
      clientId: "c",
      clientSecret: "s",
      refreshToken: "r",
      spreadsheetId: "qa-sheet",
      tab: "Untitled",
    },
  });
  tokenMock.mockResolvedValue({ ok: true, value: "tok" });
  // Staff HAVE answered. This is the whole fixture.
  fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });
});

describe("boosted-rail-10: a post the partner already posted is never cancelled, deleted or refunded", () => {
  it("PATCH cancel answers 409 already-posted and moves no money", async () => {
    const res = await patch({ status: "CANCELLED" });
    const body = (await res.json()) as { reason?: string; error?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    expect(body.error).toContain("already posted this for you");
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("DELETE answers 409 and destroys nothing", async () => {
    const res = await del();

    expect(res.status).toBe(409);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
  });

  it("and the SAME stale post with the row UNANSWERED cancels and refunds — that is -03", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow("")] });

    const res = await patch({ status: "CANCELLED" });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("CANCELLED");
    expect(reconcileMock).toHaveBeenCalledTimes(1);
  });
});

describe("boosted-rail-11: the retarget is refused before it is applied and charged", () => {
  it("no PostTarget is written and no ledger call is made", async () => {
    const res = await patch({ postToAccountIds: ["acct-1", "acct-2"] });
    const body = (await res.json()) as { reason?: string; error?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.deleteMany).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
  });
});

describe("boosted-rail-15: a refused retarget is never told a time was saved", () => {
  it("the refusal names the accounts, not a time nobody sent", async () => {
    const res = await patch({ postToAccountIds: ["acct-1"] });
    const body = (await res.json()) as { error?: string };

    expect(body.error).toContain("sent to a different set of accounts");
    expect(body.error).not.toContain("The new time was saved");
    expect(body.error).not.toContain("goes live at");
  });
});
