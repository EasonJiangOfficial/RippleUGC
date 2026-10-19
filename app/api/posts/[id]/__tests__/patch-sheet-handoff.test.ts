/**
 * app/api/posts/[id]/__tests__/patch-sheet-handoff.test.ts
 *
 * ⛳ D2, BYPASS SITES 1 and 2 of 4 — the two places PATCH /api/posts/[id] mints
 * a `publish-post` job, against the V2 destination seam (spec Q4).
 *
 * ═══ SITE 1: RELEASE FROM HOLD ═════════════════════════════════════════════
 * A held post released back to SCHEDULED minted a publish job unconditionally.
 * It is the sneakiest of the four bypasses: a held row carries
 * `publishHandoff = NULL` (nothing on the hold path ever routes), so the
 * worker's handoff lock had nothing to fire on and the sweep exclusion had
 * nothing to exclude. The marker has to be written HERE or it is never written.
 *
 * ═══ SITE 2: RESCHEDULE — WORSE THAN A BYPASS ══════════════════════════════
 * Its CAS claims on `publishJobId: post.publishJobId`. A post ALREADY handed to
 * the Sheet has that column NULL, so the predicate MATCHED, minted a job id, and
 * queued a publish — defeating BOTH halves of the double-post guard at once. A
 * creator dragging a handed-off post to a new time was enough to make Ripple
 * publish a video a human was also about to publish.
 *
 * NON-VACUITY: every mocked Prisma predicate is EVALUATED, not ignored — the
 * `updateMany` CAS applies its own `where` for real, so a widened or narrowed
 * predicate fails here instead of passing.
 *
 * ⚠️ NO LIVE GOOGLE CALL — the Sheet writer module is mocked outright.
 * SIMULATION CAVEAT: Prisma is mocked, so this proves HANDLER control flow and
 * predicate shape, not Postgres locking or real BullMQ delivery.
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
// `@/lib/scheduling/destination` is deliberately NOT mocked — the routing
// decision IS the wiring under test.
//
// ⛳ THE CHARGE SEAM IS (2026-08-12), and only it. Releasing a held PREMIUM post
// now takes the per-platform debit inside the same locked transaction that
// writes the handoff marker, so an unmocked seam would drag the whole credit
// engine — accounts, ledger, advisory locks, kill switch — into a file whose
// subject is the MARKER. What the seam does with an intent is proved against
// the real engine in `lib/scheduling/__tests__/publish-charge.test.ts`; that it
// is CALLED here, with the destination this release resolved, is proved in
// `./patch-premium-rail.test.ts`.
vi.mock("@/lib/scheduling/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduling/hooks")>()),
  recordScheduledPostPublishable: vi.fn(async () => {}),
  /**
   * These posts have PAID for the partner rail — the premise of every test in
   * this file, which is about ROUTING and the CAS, not about money (the charge
   * seam is stubbed directly above for the same reason).
   *
   * Stubbed because the reschedule seam now asks this before re-handing a post
   * to the Sheet: a post whose PREMIUM_POST charge was REFUNDED has net-paid
   * nothing, and handing it over here would deliver a premium post for free —
   * nothing on this path bills it. That NEGATIVE case is pinned in
   * `patch-premium-rail.test.ts`, next to the rest of the rail's money rules.
   */
  premiumPostChargeState: vi.fn(async (_userId: string, postId: string) => ({
    paid: true,
    idempotencyKey: `scheduled-post:${postId}:POST`,
  })),
}));

import { PATCH } from "@/app/api/posts/[id]/route";
import { SHEET_HANDOFF_CLAIM_DATA } from "@/lib/scheduling/destination";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const USER_ID = "user-1";
const POST_ID = "post-1";
const BRAND_ID = "brand-1";

type Row = Record<string, unknown> & {
  id: string;
  userId: string;
  status: string;
  videoId: string | null;
  campaignId: string | null;
  scheduledAt: Date;
  publishJobId: string | null;
  publishHandoff: "SHEET_PENDING" | "SHEET_WRITTEN" | null;
  publishTransport?: null;
};

const CAMP_OWN = {
  id: "camp-own",
  userId: USER_ID,
  brandId: null,
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
  archivedAt: null,
  name: "My own campaign",
  // ⬅️ 2026-08-12: premium posting requires a BOOSTED campaign — this file's
  // fixtures all opt in (`baseRow`'s `premiumRail: true`), so the campaign
  // they resolve to must be boosted or the handoff behaviour under test is
  // never reached.
  fulfilment: "BOOSTED",
};
const CAMP_BRAND_GATED = {
  id: "camp-brand-gated",
  userId: USER_ID,
  brandId: BRAND_ID,
  requireApproval: true,
  approvalMode: "ON_SITE",
  brand: { orgType: "BRAND" },
  archivedAt: null,
  name: "Gated brand campaign",
  fulfilment: "BOOSTED",
};
const CAMPAIGNS: Record<string, unknown> = {
  [CAMP_OWN.id]: CAMP_OWN,
  [CAMP_BRAND_GATED.id]: CAMP_BRAND_GATED,
};

/** Unambiguously entitled MAX — a live Stripe subscription, so no clock games. */
const PAID_MAX = {
  id: USER_ID,
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
  name: "Creator",
};
const LITE_USER = { ...PAID_MAX, plan: "LITE", stripeSubscriptionId: "sub_live_lite" };

let currentRow: Row;
let targetStatuses: string[];
const ORIGINAL_ENV = { ...process.env };

function baseRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    // ⬅️ 2026-08-12: a BOOSTED campaign by default (was `null`) — premium
    // posting requires one, and `premiumRail: true` below is this file's
    // default. `SITE 2` reschedule tests never touch `campaignId`, so
    // without this the campaign gate would downgrade every one of them to
    // the free API rail before the reschedule behaviour under test runs.
    campaignId: CAMP_OWN.id,
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: "post-post-1-1000",
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    warmupScheduled: false,
    manualPostUrls: null,
    publishHandoff: null,
    publishHandoffAt: null,
    // ⬅️ 2026-08-08: the rail is a per-post CHOICE persisted on the ROW, and
    // BOTH paths under test here (release-from-hold and reschedule) re-resolve
    // the destination FROM the row — they mint a job for a post that already
    // exists and hold no `ScheduleIntent`. A row that never opted in takes the
    // free API rail, which is the whole point of the default; these fixtures opt
    // in so the handoff behaviour they pin is reachable at all.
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

function configureSheet(): void {
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "csec";
  process.env.HANDOFF_SHEET_REFRESH_TOKEN = "rt";
  process.env.HANDOFF_SHEET_ID = "sid";
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = baseRow();
  targetStatuses = ["SCHEDULED"];

  prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({ ...currentRow }));
  prismaMock.scheduledPost.findUnique.mockImplementation(async () => ({
    ...currentRow,
    campaign: currentRow.campaignId ? CAMPAIGNS[currentRow.campaignId] : null,
  }));
  prismaMock.scheduledPost.update.mockImplementation(
    async (a: { data: Record<string, unknown> }) => {
      currentRow = { ...currentRow, ...a.data } as Row;
      return { ...currentRow };
    },
  );
  // Evaluates the compare-and-set `where` FOR REAL.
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
  prismaMock.campaign.findFirst.mockImplementation(
    async (a: { where: { id?: string } }) => (a.where.id && CAMPAIGNS[a.where.id]) || null,
  );
  prismaMock.campaign.findUnique.mockImplementation(
    async (a: { where: { id?: string } }) => (a.where.id && CAMPAIGNS[a.where.id]) || null,
  );
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.postTarget.findMany.mockImplementation(async ({ where }: { where: { status?: { in: string[] }; OR?: unknown } }) =>
    where.OR ? [] : targetStatuses.filter(status => !where.status || where.status.in.includes(status))
      .map((status, i) => ({ id: `target-${i}`, status, connectedAccountId: `account-${i}` })));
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
  prismaMock.user.findUnique.mockResolvedValue(PAID_MAX);
  prismaMock.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockResolvedValue(null);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  sheetWriteMock.mockResolvedValue({ ok: true, updatedRange: "Scheduled!A7:J7" });

  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRaw: vi.fn(async () => []),
      scheduledPost: {
        findUnique: prismaMock.scheduledPost.findUnique,
        update: prismaMock.scheduledPost.update,
        updateMany: prismaMock.scheduledPost.updateMany,
      },
      postTarget: {
        findMany: prismaMock.postTarget.findMany,
        updateMany: prismaMock.postTarget.updateMany,
        count: prismaMock.postTarget.count,
        deleteMany: prismaMock.postTarget.deleteMany,
        createMany: prismaMock.postTarget.createMany,
      },
      // ⬅️ 2026-08-12: the release now resolves its destination AND takes its
      // per-platform charge INSIDE this transaction, under the row lock, so the
      // rail, the platform count and the debit all come from one snapshot. The
      // double therefore has to model what a real `tx` client offers those
      // reads — `campaign` for the boost gate, `user` for the plan fallback,
      // and the credit ledger the charge is keyed against.
      campaign: {
        findUnique: prismaMock.campaign.findUnique,
        findFirst: prismaMock.campaign.findFirst,
      },
      user: { findUnique: prismaMock.user.findUnique },
      creditLedgerEntry: { findUnique: vi.fn(async () => null) },
    }),
  );
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

/** A brand-held post; moving it off the gated campaign is the release trigger. */
function heldRow(): Row {
  return baseRow({
    status: "PENDING_APPROVAL",
    campaignId: CAMP_BRAND_GATED.id,
    publishJobId: null,
  });
}

describe("SITE 1 — new Boosted release selects Swello, not the staff Sheet", () => {
  beforeEach(() => {
    configureSheet();
    currentRow = heldRow();
    targetStatuses = ["PENDING_APPROVAL"];
  });

  it("releases to SCHEDULED, mints NO job, and marks the row in the SAME locked write", async () => {
    const res = await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });
    expect(res.status).toBe(200);

    expect(currentRow.status).toBe("SCHEDULED");
    // THE decisive assertion.
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(currentRow.publishHandoffAt).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(sheetWriteMock).not.toHaveBeenCalled();

    // The marker rode INSIDE the release transaction's single update, alongside
    // the status flip — the row is never observable as (SCHEDULED, no rail),
    // which is exactly the shape the overdue sweep re-enqueues.
    const lockedWrite = prismaMock.scheduledPost.update.mock.calls
      .map((c: any[]) => c[0])
      .find((a: any) => a.data?.status === "SCHEDULED");
    expect(lockedWrite.data).toMatchObject({ status: "SCHEDULED" });
    expect(prismaMock.scheduledPost.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: POST_ID, publishTransport: null }, data: { publishTransport: "SWELLO_PENDING" },
    }));
  });

  it("does NOT enqueue the warm-up REMINDER — it precedes a queued job that does not exist", async () => {
    await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });
    expect(enqueuePostReminderMock).not.toHaveBeenCalled();
  });

  it("an unavailable Sheet is never attempted and cannot re-hold or redirect the Swello post", async () => {
    // ⛔ The opposite of the queue arm's rollback. Re-holding would let the next
    // release append a SECOND Sheet row (a failed append is not proof nothing
    // was appended) and a human would post the video twice. The row stays
    // SHEET_PENDING for `recoverPendingSheetHandoffs`.
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "TRANSIENT",
      error: "Sheets append request failed",
    });

    const res = await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(currentRow.publishJobId).toBeNull();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("a LITE plan cannot silently route an already Boosted-stamped release to native", async () => {
    prismaMock.user.findUnique.mockResolvedValue(LITE_USER);

    const res = await PATCH(makeReq({ campaignId: CAMP_OWN.id }), { params });

    expect(res.status).toBe(200);
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });
});

describe("SITE 2 — reschedule never drags a handed-off post back onto the queue", () => {
  beforeEach(configureSheet);

  it("THE REGRESSION: rescheduling an ALREADY handed-off post mints no job", async () => {
    // Before the fix the CAS matched on `publishJobId: null` — the exact state a
    // handed-off row is in — minted a job id, and queued a publish for a post
    // staff were about to publish by hand.
    currentRow = baseRow({ publishHandoff: "SHEET_WRITTEN", publishJobId: null });
    const newTime = new Date(Date.now() + 48 * 60 * 60 * 1000);

    const res = await PATCH(makeReq({ scheduledAt: newTime.toISOString() }), { params });

    expect(res.status).toBe(200);
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(currentRow.publishJobId).toBeNull();
    // Re-marked PENDING so staff are shown the CORRECTED go-live time; the
    // recovery sweep's identity key is (post id, scheduled-for), so the new row
    // is distinguishable from the stale one.
    expect(currentRow.publishHandoff).toBe("SHEET_PENDING");
    expect(currentRow.publishHandoffAt).toBeNull();
    expect(sheetWriteMock).toHaveBeenCalledWith(POST_ID);
  });

  it("routes a NOT-yet-handed-off PRO/MAX post on its first reschedule too", async () => {
    const newTime = new Date(Date.now() + 48 * 60 * 60 * 1000);

    await PATCH(makeReq({ scheduledAt: newTime.toISOString() }), { params });

    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(currentRow.publishHandoff).toBe("SHEET_PENDING");
    expect(currentRow.publishJobId).toBeNull();
    expect(enqueuePostReminderMock).not.toHaveBeenCalled();
  });

  it("keeps the CAS predicate — a concurrent publish still wins the row", async () => {
    // The Sheet arm must use the IDENTICAL `where` as the queue arm: only the
    // `data` differs. A row whose publishJobId moved under us belongs to another
    // writer, and we must not mark it (nor queue it).
    currentRow = baseRow({ publishJobId: "post-post-1-1000" });
    prismaMock.scheduledPost.findFirst.mockImplementation(async () => ({
      ...currentRow,
      publishJobId: "STALE-READ",
    }));
    const newTime = new Date(Date.now() + 48 * 60 * 60 * 1000);

    await PATCH(makeReq({ scheduledAt: newTime.toISOString() }), { params });

    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBe("post-post-1-1000");
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("LITE reschedules onto the queue exactly as before", async () => {
    prismaMock.user.findUnique.mockResolvedValue(LITE_USER);
    const newTime = new Date(Date.now() + 48 * 60 * 60 * 1000);

    await PATCH(makeReq({ scheduledAt: newTime.toISOString() }), { params });

    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toMatch(/^post-post-1-\d+$/);
    expect(enqueuePostReminderMock).toHaveBeenCalledTimes(1);
  });

  it("an unconfigured Sheet never sends a new Boosted reschedule to the native queue", async () => {
    currentRow = baseRow({ publishJobId: null });
    for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
    const newTime = new Date(Date.now() + 48 * 60 * 60 * 1000);

    const res = await PATCH(makeReq({ scheduledAt: newTime.toISOString() }), { params });

    expect(res.status).toBe(200);
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });
});
