/**
 * ⛔ DEFECT B — A POST ALREADY HANDED TO THE STAFF SHEET MUST NEVER ALSO GET A
 *    PUBLISH JOB. (recorded defect, 2026-08-14)
 *
 * ═══ THE HOLE ══════════════════════════════════════════════════════════════
 * The reschedule block's `jobCas` (route.ts ~3988) has TWO arms, chosen by
 * `rescheduleToSheet`:
 *   · true  → `SHEET_HANDOFF_CLAIM_DATA` — RE-hands the post off. Safe, and it
 *             is the fix bypass site 2 already landed.
 *   · false → `{ publishJobId: newJobId }` — the silent DOWNGRADE to the free
 *             API rail.
 *
 * The CAS predicate is `publishJobId: post.publishJobId`, and a handed-off row
 * carries `publishJobId = NULL`, so it MATCHES. Nothing in the downgrade arm
 * looks at `publishHandoff`. So a post sitting in the staff Sheet, in front of a
 * human, gets a queue job minted on it and the worker's `job.id ===
 * publishJobId` claim then succeeds: the human publishes it, and so do we.
 *
 * That is the double-post bypass this repo has closed twice. It is reachable
 * whenever `rescheduleToSheet` goes false on an already-handed-off row:
 *   · the campaign was un-boosted after the handoff (destination → PUBLISH_QUEUE);
 *   · the charge was refunded, so `rescheduleNetPaid` is false.
 *
 * ⚠️ Fix-wave unit U10 (lib/scheduling/hooks.ts) removed the TRIAL-USER route
 * into this branch — `premiumPostChargeState` now answers `paid: true` for an
 * unmetered account. It did NOT close the branch itself, and the two routes
 * above do not go through that predicate at all.
 *
 * THE RULE: the downgrade arm is for posts that never reached the partner. A
 * handed-off row is the Sheet's (and the recovery sweep's) business — leave it
 * alone rather than arming a second publisher.
 *
 * ⚠️ PARTIAL MOCK of `@/lib/scheduling/hooks`, exactly as
 * `patch-premium-rail.test.ts` does it: `netPaid` is a dial so these tests stay
 * about ROUTING. The ledger arithmetic behind that answer is pinned by
 * `lib/scheduling/__tests__/unplaceable-post-refund.test.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  postQueueAddMock,
  postQueueGetJobMock,
  enqueuePostReminderMock,
  sheetWriteMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  enqueuePostReminderMock: vi.fn(),
  sheetWriteMock: vi.fn(),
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
// These cases reach later Sheet writes after a confirmed-unanswered read.
vi.mock("@/lib/sheets/client", () => ({ getHandoffAccessToken: async () => ({ ok: true, value: "test-token" }) }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  fetchHandoffSheetRows: async () => ({ ok: true, value: [] }),
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));

const chargeCalls = vi.hoisted(() => ({ netPaid: true }));
const swelloSubmit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/swello/ready-post", () => ({ submitReadySwelloPost: swelloSubmit }));
const swelloCancel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/swello/cancel-pending", () => ({ cancelPendingSwelloPost: swelloCancel }));

vi.mock("@/lib/scheduling/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/hooks")>();
  return {
    ...actual,
    premiumPostChargeState: vi.fn(async (_userId: string, postId: string) => ({
      paid: chargeCalls.netPaid,
      idempotencyKey: `scheduled-post:${postId}:POST`,
    })),
    recordScheduledPostPublishable: vi.fn(async () => ({ charged: false })),
  };
});

import { PATCH, DELETE } from "@/app/api/posts/[id]/route";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const USER_ID = "user-1";
const POST_ID = "post-1";

type Row = Record<string, unknown> & {
  id: string;
  userId: string;
  status: string;
  videoId: string | null;
  publishJobId: string | null;
  publishHandoff: "SHEET_PENDING" | "SHEET_WRITTEN" | null;
  premiumRail: boolean;
  publishTransport?: string | null;
};

const PAID_MAX = {
  id: USER_ID,
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
  name: "Creator",
};

let currentRow: Row;
let targetStatuses: string[];
/**
 * The row's `scheduledAt` AS IT STOOD at each `writeScheduledPostToHandoffSheet`
 * call. The real writer reads the row to build the Sheet line, so this is what
 * the staff member would actually see — and "the Sheet still carries the OLD
 * go-live time" is not observable from a call count alone.
 */
let sheetWrittenAt: Array<Date | null>;
const ORIGINAL_ENV = { ...process.env };

/**
 * The shape at issue: a premium post ALREADY handed to the staff Sheet.
 * `publishJobId` is NULL (the handoff nulls it) and `publishHandoff` is the only
 * column that says a human owns this post.
 */
function handedOffRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    campaignId: "camp-boosted",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
    publishHandoff: "SHEET_WRITTEN",
    publishHandoffAt: new Date(),
    premiumRail: true,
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

/** The corrected go-live time the creator drags the post to. */
const NEW_TIME = new Date(Date.now() + 48 * 60 * 60 * 1000);

const reschedule = () =>
  PATCH(makeReq({ scheduledAt: NEW_TIME.toISOString() }), { params });

/**
 * Every claim the coordinator's regression report turns on, in one place:
 * the post is still the Sheet's, the queue never got a job, and the Sheet has
 * been given a FRESH row carrying the corrected time.
 */
async function expectReHandedOff(res: Response): Promise<void> {
  expect(res.status).toBe(200);

  // (1) The row: back to SHEET_PENDING for the recovery sweep, still jobless.
  expect(currentRow.publishHandoff).toBe("SHEET_PENDING");
  expect(
    currentRow.publishJobId,
    "a post already in the staff Sheet was given a queue job too — the worker " +
      "and a human can now both publish it",
  ).toBeNull();
  expect(postQueueAddMock).not.toHaveBeenCalled();

  // (2) The Sheet: a fresh row, at the NEW time. A reschedule that leaves the
  // partner holding the ORIGINAL time is the silent lie — staff publish at the
  // old instant and nothing surfaces until the post has already gone out wrong.
  expect(
    sheetWrittenAt,
    "the reschedule returned success without re-appending to the Sheet — staff " +
      "still hold the ORIGINAL go-live time",
  ).toHaveLength(1);
  expect(sheetWrittenAt[0]?.toISOString()).toBe(NEW_TIME.toISOString());

  // (3) The RESPONSE BODY, not just the status. "returns 200" was the defect.
  const body = await res.json();
  expect(body.scheduledAt).toBeTruthy();
  expect(new Date(body.scheduledAt).toISOString()).toBe(NEW_TIME.toISOString());
  expect(body.publishHandoff).toBe("SHEET_PENDING");
  expect(body.publishJobId).toBeNull();
}

beforeEach(() => {
  vi.clearAllMocks();
  swelloSubmit.mockResolvedValue({ status: "PENDING_CONFIRMATION" });
  swelloCancel.mockResolvedValue({ status: "CANCELLED", duplicate: false, refundedCredits: 0 });
  chargeCalls.netPaid = true;
  for (const name of HANDOFF_SHEET_ENV_VARS) process.env[name] = `test-${name}`;
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = handedOffRow();
  targetStatuses = ["SCHEDULED", "SCHEDULED", "SCHEDULED"];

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
      // ⚠️ EVALUATES `publishHandoff` FOR REAL. The fix is a CAS TERM, so a fake
      // that silently ignores unknown `where` keys would report the defect fixed
      // no matter what the route does — the whole test would be vacuous.
      const match =
        where.id === currentRow.id &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) || where.publishJobId === currentRow.publishJobId) &&
        (!("publishHandoff" in where) ||
          where.publishHandoff === currentRow.publishHandoff);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...data } as Row;
      return { count: 1 };
    },
  );
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.postLog.create.mockResolvedValue({});
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: "camp-boosted",
    userId: USER_ID,
    brandId: null,
    fulfilment: "BOOSTED",
  });
  prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "BOOSTED" });
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.postTarget.findMany.mockResolvedValue([]);
  prismaMock.postTarget.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.createMany.mockResolvedValue({ count: 0 });
  prismaMock.postTarget.count.mockImplementation(async () => targetStatuses.length);
  prismaMock.engagementSession.findMany.mockResolvedValue([]);
  prismaMock.engagementSession.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.user.findUnique.mockResolvedValue(PAID_MAX);
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockResolvedValue(null);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  sheetWrittenAt = [];
  sheetWriteMock.mockImplementation(async () => {
    // The real writer builds the Sheet line FROM THE ROW, so capture the row's
    // time at the moment of the append.
    sheetWrittenAt.push((currentRow.scheduledAt as Date | null) ?? null);
    return { ok: true, updatedRange: "Scheduled!A7:J7" };
  });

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
      swelloAccountMapping: { findFirst: vi.fn(async () => ({ id: "verified-mapping" })) },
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

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("Swello selection at PATCH placement seams", () => {
  beforeEach(() => {
    process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED = "true";
    currentRow = handedOffRow({ publishHandoff: null, publishHandoffAt: null });
    prismaMock.postTarget.findMany.mockImplementation(async (args: { where?: { status?: unknown } }) => args.where?.status ? [] : [{ connectedAccountId: "mapped-account" }]);
  });
  it("reschedules an unplaced mapped row to Swello without legacy dispatch", async () => {
    const res = await reschedule();
    expect(res.status).toBe(200);
    expect(swelloSubmit).toHaveBeenCalledWith({ userId: USER_ID, scheduledPostId: POST_ID });
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(postQueueAddMock).not.toHaveBeenCalled(); expect(sheetWriteMock).not.toHaveBeenCalled();
    expect((await res.json()).scheduleWarning).toContain("not confirmed");
  });
  it("atomically releases then selects a mapped held post before legacy placement", async () => {
    currentRow.status = "PENDING_APPROVAL"; currentRow.creatorRequireApproval = true;
    swelloSubmit.mockImplementation(async () => {
      expect(currentRow.status).toBe("SCHEDULED");
      expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
      expect(currentRow.publishJobId).toBeNull(); expect(currentRow.publishHandoff).toBeNull();
      return { status: "PENDING_CONFIRMATION" };
    });
    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(200); expect(swelloSubmit).toHaveBeenCalledTimes(1);
    expect(postQueueAddMock).not.toHaveBeenCalled(); expect(sheetWriteMock).not.toHaveBeenCalled();
  });
  it("never falls back when Swello authorization persistence throws", async () => {
    swelloSubmit.mockRejectedValue(new Error("uncertain"));
    const res = await reschedule();
    expect(res.status).toBe(200); expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(postQueueAddMock).not.toHaveBeenCalled(); expect(sheetWriteMock).not.toHaveBeenCalled();
    expect((await res.json()).scheduleWarning).toContain("not confirmed");
  });
  it("preserves a committed Sheet handoff despite mapped targets", async () => {
    currentRow = handedOffRow();
    await expectReHandedOff(await reschedule()); expect(swelloSubmit).not.toHaveBeenCalled();
  });
  it.each(["PATCH", "DELETE"])("%s can cancel an unattempted pending post without legacy cleanup", async method => {
    currentRow.publishTransport = "SWELLO_PENDING";
    const res = method === "PATCH" ? await PATCH(makeReq({ status: "CANCELLED" }), { params }) : await DELETE(makeReq({}), { params });
    expect(res.status).toBe(200);
    expect(swelloCancel).toHaveBeenCalledWith({ userId: USER_ID, scheduledPostId: POST_ID });
    expect(postQueueAddMock).not.toHaveBeenCalled(); expect(sheetWriteMock).not.toHaveBeenCalled();
  });
  it("does not drop other requested edits when cancelling a pending post", async () => {
    currentRow.publishTransport = "SWELLO_PENDING";
    expect((await PATCH(makeReq({ status: "CANCELLED", description: "change" }), { params })).status).toBe(409);
    expect(swelloCancel).not.toHaveBeenCalled();
  });
  it("never cancels an attempted pending post or falls through to deletion", async () => {
    currentRow.publishTransport = "SWELLO_PENDING";
    swelloCancel.mockResolvedValue({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
    expect((await DELETE(makeReq({}), { params })).status).toBe(409);
    expect(postQueueGetJobMock).not.toHaveBeenCalled(); expect(sheetWriteMock).not.toHaveBeenCalled();
  });
});

describe("⛳ a HANDED-OFF post is RE-HANDED OFF, never downgraded and never silently skipped", () => {
  it("REFUNDED / never-charged: re-appends to the Sheet at the corrected time", async () => {
    // `rescheduleNetPaid` is false, so `rescheduleToSheet` used to be false and
    // the DOWNGRADE arm ran — on a row a human is already holding.
    //
    // ⚠️ THE PAID-NESS GATE CANNOT EVEN SEE THIS STATE ARRIVE HONESTLY.
    // `refundUnplaceableScheduledPost` refunds ONLY when `publishHandoff` is
    // NULL (lib/scheduling/hooks.ts, "the ONE compensating case is a post that
    // reached NO rail"), and it is the only refund site for
    // `SCHEDULED_POST_REF_TYPE`. So the scenario that gate exists for — charged,
    // refunded, still opted in — is unreachable on a handed-off row.
    chargeCalls.netPaid = false;

    await expectReHandedOff(await reschedule());
  });

  it("UN-BOOSTED campaign: same rule, the other route in", async () => {
    // `rescheduleWantsSheet` is false because `resolvePublishDestination`
    // re-derives the rail from mutable state and the campaign lost its boost.
    // But the post is not being PLACED — it is already with the partner.
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });

    await expectReHandedOff(await reschedule());
  });

  it("SHEET_PENDING is covered too — the marker lands before the append", async () => {
    currentRow = handedOffRow({ publishHandoff: "SHEET_PENDING" });
    chargeCalls.netPaid = false;

    await expectReHandedOff(await reschedule());
  });

  it("⛔ NEVER a success response with nothing done — no job AND no Sheet append", async () => {
    // The regression this file's first version shipped: the CAS matched 0 rows,
    // both arms were skipped, and the handler answered 200 anyway. The creator
    // saw "rescheduled"; the Sheet kept the old time; staff published at the
    // original instant. This asserts the two silent outcomes cannot co-occur,
    // independently of WHICH arm ran — so it still holds if the routing changes
    // again.
    chargeCalls.netPaid = false;
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });

    const res = await reschedule();

    const didSomething =
      sheetWriteMock.mock.calls.length > 0 || postQueueAddMock.mock.calls.length > 0;
    expect(
      didSomething,
      `the reschedule answered ${res.status} having neither queued the post nor ` +
        `re-appended it to the Sheet — the new time exists only in our database`,
    ).toBe(true);
  });

  it("a NEVER-handed-off Boosted post selects Swello without a Sheet or native fallback", async () => {
    // Without this, "no job on a downgrade" would pass on a route that stopped
    // enqueueing entirely. This is `patch-premium-rail.test.ts`'s refunded-post
    // case: same downgrade, but `publishHandoff` is NULL, so it is the correct
    // and only place for the post to go.
    currentRow = handedOffRow({ publishHandoff: null, publishHandoffAt: null });
    chargeCalls.netPaid = false;
    prismaMock.postTarget.findMany.mockImplementation(async ({ where }: { where: { status?: unknown; OR?: unknown } }) =>
      where.status || where.OR ? [] : targetStatuses.map((status, i) => ({ id: `target-${i}`, status, connectedAccountId: `account-${i}` })));

    const res = await reschedule();
    expect(res.status).toBe(200);

    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(swelloSubmit).toHaveBeenCalledOnce();
  });

  it("GUARDS THE GUARD — a paid, still-premium handed-off post is RE-handed off, not left stale", async () => {
    // The `rescheduleToSheet === true` arm is unchanged: a fresh Sheet row
    // carrying the corrected go-live time.
    const res = await reschedule();
    expect(res.status).toBe(200);

    expect(currentRow.publishHandoff).toBe("SHEET_PENDING");
    expect(currentRow.publishJobId).toBeNull();
    expect(sheetWriteMock).toHaveBeenCalledTimes(1);
  });
});
