/**
 * ⛔ boosted-rail-10 / -11 / -15 — THE POST THE PARTNER ALREADY PUT OUT.
 *
 * `boostedChangeFrozenFrom` is a CLOCK. It answers "could a human plausibly be
 * mid-post right now?" from `scheduledAt` alone, and since boosted-rail-03 gave
 * it a floor (the owner's *"if the staff doesn't post, then unfreeze the thing"*)
 * it deliberately STOPS protecting a post whose slot is more than
 * `BOOSTED_FREEZE_GRACE_MS` old. That is the right answer for the post nobody
 * posted and the wrong one for the post somebody did.
 *
 * What the clock cannot see is the staff-owned `post_link` cell. Without it:
 *
 *   · **-10** the creator cancels (or deletes) a video that is LIVE on their own
 *     audience. `reconcilePremiumPostCharge` gives the 0.5xN credits back;
 *     `retractLiveRows` SKIPS the answered row on purpose and reports
 *     `ok: true, retracted: 0`; nothing tells anybody. One `writeback.mts` tick
 *     in the QA lane showed exactly that row: CANCELLED, staff-answered,
 *     silently skipped.
 *   · **-11** a retarget commits its `PostTarget` rows and its 0.5-credit-per-
 *     platform charge ~3,500 lines before the writer's own ALREADY_PUBLISHED
 *     guard is consulted, so the refusal arrives after the money moved.
 *   · **-15** and that refusal was worded for a reschedule, so a retarget was
 *     told *"The new time was saved"* about a field it never sent.
 *
 * The gate is `staffSheetAnswerForPost`, placed beside the freeze ~1,100 lines
 * above the first write, which is what makes -11 true rather than merely
 * intended. Unreadable sheet state refuses risky mutations until a fresh retry can
 * confirm the post is still unpublished; no credits or assets move on unknown.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  deleteStorageObjectMock,
  publishPostEventMock,
  revokeReviewLinksMock,
  reconcileMock,
  retractRowsMock,
  fetchRowsMock,
  tokenMock,
  configMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  deleteStorageObjectMock: vi.fn(),
  publishPostEventMock: vi.fn(),
  revokeReviewLinksMock: vi.fn(),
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
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: publishPostEventMock }));
vi.mock("@/lib/review-link/token", () => ({
  revokeReviewLinksForVideo: revokeReviewLinksMock,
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
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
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
  // The caption case below reaches the content sync for real (a 26h-old slot is
  // no longer frozen), so this must answer the writer's real result shape.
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

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const USER_ID = "user-1";
const POST_ID = "post-1";
const LIVE_LINK = "https://www.tiktok.com/@qa/video/7400000000000000031";

type Row = Record<string, unknown> & {
  id: string;
  status: string;
  publishJobId: string | null;
  publishTransport?: null;
};

let currentRow: Row;

/**
 * A boosted post the partner already has, whose slot is **26 hours past** — i.e.
 * OUTSIDE the change freeze now that `BOOSTED_FREEZE_GRACE_MS` gave it a floor.
 * Every case below turns on the staff answer, never on the clock.
 */
function staleBoostedRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    creativePhase: "READY",
    publishJobId: null,
    premiumRail: true,
    publishHandoff: "SHEET_WRITTEN",
    publishHandoffAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
    campaignId: "camp-1",
    scheduledAt: new Date(Date.now() - 26 * 60 * 60 * 1000),
    publishTransport: null,
    ...over,
  };
}

/** One sheet row for this post. `postLink: ""` means staff have said nothing. */
function sheetRow(postLink: string) {
  return {
    key: `${POST_ID}\u0000x`,
    postId: POST_ID,
    scheduledAt: new Date().toISOString(),
    handedOffAt: "2026-09-04T00:00:00.000Z",
    postLink,
    rippleStatus: "",
    rowNumber: 7,
  };
}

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
  currentRow = staleBoostedRow();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
    ...currentRow,
    video: { id: "vid-1", storagePath: "users/user-1/vid-1.mp4" },
    engagementSessions: [],
    _count: { targets: 3 },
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
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) || where.publishJobId === currentRow.publishJobId);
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
    id: "camp-1",
    userId: USER_ID,
    brandId: null,
    fulfilment: "BOOSTED",
  });
  prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "BOOSTED" });
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.postLog.create.mockResolvedValue({});
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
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
  revokeReviewLinksMock.mockResolvedValue(undefined);
  retractRowsMock.mockResolvedValue({ ok: true, retracted: 0 });
  reconcileMock.mockResolvedValue({ charged: 0, refunded: 1.5, netCredits: 0 });
  // The sheet is readable, and by default staff have NOT answered.
  configMock.mockReturnValue({
    configured: true,
    value: {
      clientId: "c",
      clientSecret: "s",
      refreshToken: "r",
      spreadsheetId: "sheet",
      tab: "Handoff",
    },
  });
  tokenMock.mockResolvedValue({ ok: true, value: "tok" });
  fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow("")] });
});

describe("boosted-rail-10 — a post the partner already posted cannot be cancelled or deleted, and is never refunded", () => {
  it("PATCH cancel on an answered row is 409, refunds nothing, and leaves the post SCHEDULED", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });

    const res = await patch({ status: "CANCELLED" });
    const body = (await res.json()) as { error?: string; reason?: string; postLink?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    // The copy is the finding: it must say the post went out, name where, and
    // say the money stays spent. "goes live at <a past time>" was the old lie.
    expect(body.error).toContain("already posted this for you");
    expect(body.error).toContain("stay spent");
    expect(body.postLink).toBe(LIVE_LINK);
    // ⛔ THE MONEY. This is the whole finding: the old path refunded.
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(currentRow.status).toBe("SCHEDULED");
    // And the retraction was never even attempted — nothing to withdraw.
    expect(retractRowsMock).not.toHaveBeenCalled();
  });

  it("DELETE on an answered row is 409 before the cancel stamp, the refund, and storage", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });

    const res = await del();
    const body = (await res.json()) as { reason?: string; error?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    expect(body.error).toContain("deleted");
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("an ANY-slot answer counts: a rescheduled post whose OLD row was answered is still refused", async () => {
    // `handoffSheetRowKey` is (postId, scheduled-for), so a moved post owns rows
    // at more than one key. Keying the lookup on the CURRENT slot would miss the
    // one staff actually answered — which is the row that went out.
    fetchRowsMock.mockResolvedValue({
      ok: true,
      value: [
        { ...sheetRow(LIVE_LINK), key: `${POST_ID}\u0000old` },
        { ...sheetRow(""), key: `${POST_ID}\u0000new` },
      ],
    });

    const res = await del();

    expect(res.status).toBe(409);
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it("GUARDS THE GUARD — with the row unanswered the stale post cancels and refunds as normal", async () => {
    const res = await patch({ status: "CANCELLED" });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("CANCELLED");
    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock.mock.calls[0][0]).toMatchObject({
      postId: POST_ID,
      targetCount: 0,
      onPremiumRail: false,
    });
  });

  it("GUARDS THE GUARD — an ordinary post with no handoff pays no Google round-trip at all", async () => {
    currentRow = staleBoostedRow({ premiumRail: false, publishHandoff: null });

    const res = await patch({ status: "CANCELLED" });

    expect(res.status).toBe(200);
    expect(configMock).not.toHaveBeenCalled();
    expect(fetchRowsMock).not.toHaveBeenCalled();
  });

  it.each(["missing-config", "token-failure", "row-failure", "thrown-error"])("unknown %s refuses PATCH and DELETE before any mutation", async (failure) => {
    if (failure === "missing-config") configMock.mockReturnValue({ configured: false });
    if (failure === "token-failure") tokenMock.mockResolvedValue({ ok: false, kind: "AUTH" });
    if (failure === "row-failure") fetchRowsMock.mockResolvedValue({ ok: false, kind: "HTTP" });
    if (failure === "thrown-error") fetchRowsMock.mockRejectedValue(new Error("temporary outage"));
    for (const mutate of [() => patch({ status: "CANCELLED" }), () => patch({ scheduledAt: "2026-10-01T12:00:00Z" }), () => patch({ postToAccountIds: ["acct-1"] }), del]) {
      const response = await mutate();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ reason: "boosted-publish-state-unknown" });
    }
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(retractRowsMock).not.toHaveBeenCalled();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(currentRow.status).toBe("SCHEDULED");
  });

  it("a retry after an unknown read can cancel once the sheet is confirmed unanswered", async () => {
    fetchRowsMock.mockResolvedValueOnce({ ok: false, kind: "HTTP" });
    expect((await patch({ status: "CANCELLED" })).status).toBe(503);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect((await patch({ status: "CANCELLED" })).status).toBe(200);
    expect(reconcileMock).toHaveBeenCalledTimes(1);
  });

});

describe("boosted-rail-11 — a retarget after staff answered is refused BEFORE it is applied and charged", () => {
  it("409s without creating a PostTarget and without touching the ledger", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });

    const res = await patch({ postToAccountIds: ["acct-1", "acct-2"] });
    const body = (await res.json()) as { reason?: string; error?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    expect(body.error).toContain("sent to a different set of accounts");
    // The finding, in two assertions: the writer's own ALREADY_PUBLISHED guard
    // fires ~3,500 lines later, AFTER both of these have committed.
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.deleteMany).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it("a reschedule after staff answered is refused the same way, and nothing is written", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });
    const wasScheduledAt = currentRow.scheduledAt;

    const res = await patch({
      scheduledAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
    });
    const body = (await res.json()) as { reason?: string; error?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    expect(body.error).toContain("moved to a different time");
    expect(currentRow.scheduledAt).toBe(wasScheduledAt);
  });

  it("an un-boost after staff answered is refused too — the rail is not the way out either", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });

    const res = await patch({ premiumRail: false });
    const body = (await res.json()) as { reason?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("boosted-already-posted");
    expect(currentRow.premiumRail).toBe(true);
  });

  /**
   * ⛳ RACE 1 — TWO AT ONCE. A double-click, or two tabs, fires two cancels at a
   * post staff already answered. Both read the same answered row and both must
   * refuse: the refusal is a pure function of the read, so there is no
   * interleaving in which one of them refunds.
   */
  it("TWO AT ONCE — concurrent cancels both 409 and the ledger is never touched", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });

    const [a, b] = await Promise.all([
      patch({ status: "CANCELLED" }),
      patch({ status: "CANCELLED" }),
    ]);

    expect([a.status, b.status]).toEqual([409, 409]);
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(currentRow.status).toBe("SCHEDULED");
  });

  /**
   * ⛳ THE SIBLING MARKER. `SHEET_PENDING` is written BEFORE the append, so a row
   * may never have existed. The lookup then finds nothing, `known: true`, and the
   * exit proceeds — a post that reached no rail must stay cancellable.
   */
  it("SHEET_PENDING with no row in the sheet still cancels and refunds", async () => {
    currentRow = staleBoostedRow({ publishHandoff: "SHEET_PENDING" });
    fetchRowsMock.mockResolvedValue({ ok: true, value: [] });

    const res = await patch({ status: "CANCELLED" });

    expect(res.status).toBe(200);
    expect(reconcileMock).toHaveBeenCalledTimes(1);
  });

  it("GUARDS THE GUARD — a caption edit is NOT one of the four, and is never refused", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });

    const res = await patch({ description: "new caption" });

    // `syncHandoffSheetRowContent` already leaves an answered row alone by
    // itself, so a caption edit must not pay this round-trip or this refusal.
    expect(res.status).toBe(200);
    expect(fetchRowsMock).not.toHaveBeenCalled();
  });
});

describe.each([7, 23])("manual reschedule %i hours after a missed slot", hours => {
  beforeEach(() => { currentRow.scheduledAt = new Date(Date.now() - hours * 3_600_000); });
  it.each(["missing-config", "token-failure", "row-failure", "thrown-error"])("keeps unknown %s blocked before money or post changes", async failure => {
    if (failure === "missing-config") configMock.mockReturnValue({ configured: false });
    if (failure === "token-failure") tokenMock.mockResolvedValue({ ok: false, kind: "AUTH" });
    if (failure === "row-failure") fetchRowsMock.mockResolvedValue({ ok: false, kind: "HTTP" });
    if (failure === "thrown-error") fetchRowsMock.mockRejectedValue(new Error("temporary outage"));
    const original = currentRow.scheduledAt;
    const response = await patch({ scheduledAt: new Date(Date.now() + 6 * 3_600_000).toISOString() });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ reason: "boosted-publish-state-unknown" });
    expect(currentRow.scheduledAt).toBe(original);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(retractRowsMock).not.toHaveBeenCalled();
  });
  it("refuses an answered row instead of refunding or rescheduling it", async () => {
    fetchRowsMock.mockResolvedValue({ ok: true, value: [sheetRow(LIVE_LINK)] });
    const response = await patch({ scheduledAt: new Date(Date.now() + 6 * 3_600_000).toISOString() });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "boosted-already-posted" });
    expect(reconcileMock).not.toHaveBeenCalled();
    expect(retractRowsMock).not.toHaveBeenCalled();
  });
  it("still refuses a replacement slot less than three hours away", async () => {
    const original = currentRow.scheduledAt;
    const response = await patch({ scheduledAt: new Date(Date.now() + 2 * 3_600_000).toISOString() });
    expect(response.status).toBe(400);
    expect(currentRow.scheduledAt).toBe(original);
    expect(reconcileMock).not.toHaveBeenCalled();
  });
  it("allows the creator to reschedule a confirmed unanswered row with fresh lead time", async () => {
    const next = new Date(Date.now() + 6 * 3_600_000);
    const response = await patch({ scheduledAt: next.toISOString() });
    expect(response.status).toBe(200);
    expect(new Date(currentRow.scheduledAt as Date).getTime()).toBe(next.getTime());
    expect(fetchRowsMock).toHaveBeenCalled();
  });
});
