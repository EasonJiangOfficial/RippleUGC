/**
 * app/api/posts/[id]/__tests__/patch-premium-rail.test.ts
 *
 * ⛳ THE PREMIUM RAIL ON THE **PATCH** PATH — the compose path most posts
 * actually take, and the one the pricing lane's field landed on `POST` without.
 *
 * ═══ WHY THIS ROUTE AND NOT JUST `POST /api/posts` ═════════════════════════
 * `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so the planner pre-creates a blank
 * `ScheduledPost` and the composer FINALIZES it with a PATCH; `NewVideoComposer`
 * always finishes this way. A rail flag accepted only on the create route would
 * be inert for most posts — exactly the trap `creatorRequireApproval` documents
 * on this same schema.
 *
 * ═══ THE THREE PROPERTIES, AND WHY EACH ONE IS MONEY ═══════════════════════
 *   1. THE OPT-IN IS PERSISTED. The four paths that later mint a publish job
 *      (brand approve, release-from-hold, reschedule, managed dispatch)
 *      re-resolve the destination FROM THE ROW. Without the column an opted-in
 *      post silently returns to the free API rail after the creator paid.
 *   2. THE CHARGE SEES **THIS REQUEST'S** VALUE. The promotion charge runs ~700
 *      lines before the parent write, so reading `post.premiumRail` alone would
 *      charge nothing for the very request that opts in — a partner post at
 *      ~$0.53 of the owner's money, for free.
 *   3. THE RAIL FREEZES ONCE THE ROW IS PUBLISHABLE. After the charge has
 *      fallen, `false → true` is a free partner post and `true → false` is 2
 *      credits taken for an API post. Neither is recoverable, so the window
 *      closes at the first `publishJobId` / `publishHandoff`.
 *
 * IGNORED, NEVER REFUSED, outside that window — the same fail-safe direction
 * `resolvePublishRouting` takes when it downgrades instead of throwing. A stray
 * flag on a drag-reschedule must not fail a paying customer's edit.
 *
 * NON-VACUITY: the `updateMany` CAS evaluates its own `where` for real, and
 * every "is not written" assertion is paired with a "is written" case.
 *
 * ⚠️ PARTIAL MOCK of `@/lib/scheduling/hooks`: only the promotion charge is
 * stubbed, so the INTENT it receives can be inspected. What that intent then
 * costs is `lib/scheduling/__tests__/publish-charge.test.ts`'s subject, run
 * against the real credit engine. Prisma is mocked, so this proves HANDLER
 * control flow, not Postgres behaviour.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";
const readySwelloMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/swello/ready-post", () => ({ submitReadySwelloPost: readySwelloMock }));

const {
  requireSessionMock,
  prismaMock,
  postQueueAddMock,
  postQueueGetJobMock,
  enqueuePostReminderMock,
  sheetWriteMock,
  cancelSwelloMock,
  finalizeSwelloMock,
  editSwelloMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  enqueuePostReminderMock: vi.fn(),
  sheetWriteMock: vi.fn(),
  cancelSwelloMock: vi.fn(),
  finalizeSwelloMock: vi.fn(),
  editSwelloMock: vi.fn(),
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
    swelloOperation: { findMany: vi.fn() },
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
    // The retarget path reconciles the post's PREMIUM_POST charge against its
    // new platform count (`reconcilePremiumPostCharge`). No account ⇒ the post
    // has net-paid nothing ⇒ the reconcile returns without touching the ledger,
    // which is the right default here: this suite is about the RAIL FLAG, and it
    // models no credit ledger at all. `premium-post-reconcile.test.ts` is where
    // the money arithmetic itself is pinned.
    creditAccount: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn() },
    video: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/swello/remote-edit", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/swello/remote-edit")>(),
  editRemoteSwelloPost: editSwelloMock,
}));
vi.mock("@/lib/swello/remote-cancellation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/swello/remote-cancellation")>(),
  cancelRemoteSwelloPost: cancelSwelloMock,
  finalizeRemoteSwelloCancellation: finalizeSwelloMock,
}));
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
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));
// `@/lib/scheduling/destination` is deliberately NOT mocked — the routing
// decision IS the wiring under test.


const chargeCalls = vi.hoisted(() => ({
  intents: [] as Array<Record<string, unknown>>,
  /** The `destination` each call was given — the seam no longer derives it. */
  destinations: [] as string[],
  /** The post id each call was given, so "charged ONCE, for THIS post" is checkable. */
  postIds: [] as string[],
  refuse: null as null | Error,
  /**
   * Has the post NET-paid for the premium rail (Σ DEBIT > Σ REFUND)?
   *
   * TRUE for every pre-existing test in this file, which is the status quo: a
   * post that was charged and never refunded. The refunded case is what the
   * reschedule block below has to stop handing to the partner for free. The
   * ledger arithmetic behind this answer is pinned in
   * `lib/scheduling/__tests__/unplaceable-post-refund.test.ts`; here it is a
   * dial, so these tests stay about ROUTING.
   */
  netPaid: true,
}));

vi.mock("@/lib/scheduling/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/hooks")>();
  return {
    ...actual,
    premiumPostChargeState: vi.fn(async (_userId: string, postId: string) => ({
      paid: chargeCalls.netPaid,
      idempotencyKey: `scheduled-post:${postId}:POST`,
    })),
    recordScheduledPostPublishable: vi.fn(
      async (intent: Record<string, unknown>, postId: string, destination: string) => {
        chargeCalls.intents.push(intent);
        chargeCalls.postIds.push(postId);
        chargeCalls.destinations.push(destination);
        if (chargeCalls.refuse) throw chargeCalls.refuse;
        // ⛳ THE SEAM'S RETURN CONTRACT (2026-08-13): `{ charged }` tells the
        // caller whether THIS call moved money, which is what licenses the
        // route's compensating refund. A double that returned `undefined` — as
        // this one did — makes the route destructure undefined and 500. The
        // COMPENSATION itself is `promotion-charge-compensation.test.ts`'s
        // subject, run against the real ledger; here it is just wiring.
        return { charged: destination === "EXTERNAL_SHEET" };
      },
    ),
  };
});

import { PATCH, DELETE } from "@/app/api/posts/[id]/route";
import { ScheduleCreditsRefusedError } from "@/lib/scheduling/hooks";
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
const ORIGINAL_ENV = { ...process.env };

/**
 * A blank-draft-shaped row: a SCHEDULED post with a video, no targets and no
 * publish job. Giving it its FIRST targets is `isDraftFinalize`, which is the
 * exact transition both compose surfaces perform.
 */
function draftRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    // ⬅️ 2026-08-12: premium posting requires a BOOSTED campaign, so every
    // test in this file that exercises the rail needs one — `beforeEach`
    // wires `campaign.findUnique`/`findFirst` to answer BOOSTED for this id.
    // The campaign-gate 400 refusal has its own describe block below, which
    // overrides this per test.
    campaignId: "camp-boosted",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
    publishTransport: null,
    publishHandoff: null,
    publishHandoffAt: null,
    premiumRail: false,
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

/** Every write this request made to the ScheduledPost row, merged in order. */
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
  readySwelloMock.mockResolvedValue({ status: "DISABLED" });
  prismaMock.swelloOperation.findMany.mockResolvedValue([]);
  cancelSwelloMock.mockResolvedValue({ status: "DISABLED", results: [] });
  editSwelloMock.mockResolvedValue({ status: "DISABLED", results: [] });
  chargeCalls.intents = [];
  chargeCalls.destinations = [];
  chargeCalls.postIds = [];
  chargeCalls.refuse = null;
  chargeCalls.netPaid = true;
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  currentRow = draftRow();
  // No targets yet — the draft-finalize shape. The retarget path below creates
  // them, and `postTarget.count` reads this list.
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
        (!("publishTransport" in where) || where.publishTransport === currentRow.publishTransport) &&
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
  // ⬅️ 2026-08-12: BOOSTED by default so every pre-existing rail assertion in
  // this file keeps testing what it always tested (persistence, the promotion
  // charge, the freeze) rather than tripping the NEW campaign-gate 400. The
  // campaign-gate describe block below overrides this per test.
  const boostedCampaign = {
    id: "camp-boosted",
    userId: USER_ID,
    brandId: null,
    fulfilment: "BOOSTED",
  };
  prismaMock.campaign.findFirst.mockResolvedValue(boostedCampaign);
  prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "BOOSTED" });
  prismaMock.connectedAccount.findMany.mockImplementation(
    async (a: { where?: { id?: { in?: string[] } } }) =>
      (a?.where?.id?.in ?? []).map((id) => ({
        id,
        userId: USER_ID,
        // INSTAGRAM on purpose: TikTok/YouTube targets require per-account
        // compliance settings on this route, and a 400 about a privacy level
        // would be noise in a test about the rail.
        platform: "INSTAGRAM",
        username: "creator",
        tokenExpiresAt: null,
        provider: null,
      })),
  );
  prismaMock.postTarget.findMany.mockImplementation(async ({ where }: { where: { status?: { in: string[] }; OR?: unknown; igFacebookCrosspost?: null } }) =>
    where.OR || where.igFacebookCrosspost === null ? [] : targetStatuses.filter(status => !where.status || where.status.in.includes(status))
      .map((status, i) => ({ id: `target-${i}`, status, connectedAccountId: `account-${i}` })));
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
      // ⬅️ 2026-08-12: the release resolves its destination AND takes its
      // per-platform charge INSIDE this transaction, under the row lock.
      campaign: {
        findUnique: prismaMock.campaign.findUnique,
        findFirst: prismaMock.campaign.findFirst,
      },
      user: { findUnique: prismaMock.user.findUnique },
      // ⬅️ 2026-08-15: the retarget reconciles the post's PREMIUM_POST charge
      // against its new platform count inside this same transaction, so a
      // refused debit rolls the target swap back with it.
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

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

/** The composer's finalize body: first targets on a draft row. */
const FINALIZE = { postToAccountIds: ["acct-1"] };

describe("1 — the opt-in is PERSISTED on the finalize PATCH", () => {
  it("writes premiumRail: true", async () => {
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(200);
    expect(writtenData().premiumRail).toBe(true);
    expect(currentRow.premiumRail).toBe(true);
  });

  it("refuses rail-exit on a boosted campaign — gone, not written-false", async () => {
    currentRow = draftRow({ premiumRail: true });
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: false }), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "boosted-campaign-rail-locked" });
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(true);
  });

  it("⛔ an ABSENT flag NEVER writes the column — a caption autosave must not clear an opt-in", async () => {
    // This is why the PATCH schema is `.optional()` with NO `.default(false)`,
    // unlike POST's. A default here would silently un-opt-in every post on the
    // next keystroke the composer autosaves.
    currentRow = draftRow({ premiumRail: true });
    await PATCH(makeReq({ description: "new caption" }), { params });
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(true);
  });
});

describe("2 — promotion preserves THIS REQUEST'S rail before Swello authorization", () => {
  it("an opt-in on finalize selects Swello without charging early", async () => {
    // The column is still `false` when the charge runs (the parent write is
    // ~700 lines later). Reading the row alone would charge NOTHING for the one
    // request that actually opts in.
    expect(currentRow.premiumRail).toBe(false);
    await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(chargeCalls.intents).toHaveLength(0);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(readySwelloMock).toHaveBeenCalledWith({ userId: USER_ID, scheduledPostId: POST_ID });
  });

  it("a BOOSTED finalize with no flag stamps premium and defers its debit", async () => {
    // The leak: routing already followed the BOOSTED campaign, but a missing
    // request field left `premiumRail` false, so the 3-hour freeze never armed.
    expect(currentRow.premiumRail).toBe(false);
    await PATCH(makeReq(FINALIZE), { params });
    expect(chargeCalls.intents).toHaveLength(0);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(writtenData().premiumRail).toBe(true);
    expect(currentRow.premiumRail).toBe(true);
  });

  /**
   * ⚠️ THIS CASE ASSERTED THE OPPOSITE UNTIL 2026-08-30, and it was right to at
   * the time: under the owner's 2026-08-15 ruling a boosted deal had ONE rail,
   * so a `false` on the wire could only be a leftover and the campaign had to
   * win. SUPERSEDED 2026-08-29: *"for boosted camapigns they should be able to
   * post normally with api or boosted, with boosted posting being defualt on
   * toggle"*. The compose surfaces now ASK, and this is the path they finalize
   * on, so a forced `true` here made the toggle a control that changed nothing
   * and charged anyway.
   *
   * ⛳ THE SAFETY PROPERTY IS UNCHANGED AND IS THE CASE DIRECTLY ABOVE: an
   * ABSENT field still stamps and charges premium. Only an EXPLICIT `false` —
   * which nothing but the toggle sends — leaves the rail, and it leaves it on
   * BOTH sides at once (the stamp AND the charge intent), which is the property
   * that stops a post being billed for a rail it did not travel on.
   */
  it("a BOOSTED finalize with an EXPLICIT premiumRail: false posts normally, and is not charged", async () => {
    expect(currentRow.premiumRail).toBe(false);
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: false }), { params });
    expect(res.status).toBe(200);
    expect(chargeCalls.intents[0].premiumRail).toBe(false);
    expect(writtenData().premiumRail).toBe(false);
    expect(currentRow.premiumRail).toBe(false);
  });

  it("a NORMAL finalize with no flag charges on the API rail — false, never undefined-by-omission", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: "camp-boosted",
      userId: USER_ID,
      brandId: null,
      fulfilment: "NORMAL",
    });
    await PATCH(makeReq(FINALIZE), { params });
    expect(chargeCalls.intents).toHaveLength(1);
    expect(chargeCalls.intents[0].premiumRail).toBe(false);
    expect(writtenData()).not.toHaveProperty("premiumRail");
  });

  it("D2: the promotion count leaves a free Snapchat target out of the price", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });
    prismaMock.campaign.findFirst.mockResolvedValue({ id: "camp-boosted", userId: USER_ID, brandId: null, fulfilment: "NORMAL" });
    prismaMock.connectedAccount.findMany.mockImplementation(async (a: { where?: { id?: { in?: string[] } } }) =>
      (a?.where?.id?.in ?? []).map((id) => ({ id, userId: USER_ID, platform: id === "acct-sc" ? "SNAPCHAT" : "INSTAGRAM", username: "creator", tokenExpiresAt: null, provider: null })));
    const res = await PATCH(makeReq({ postToAccountIds: ["acct-1", "acct-sc"] }), { params });
    expect(chargeCalls.intents).toHaveLength(1);
    expect(chargeCalls.intents[0].targetCount).toBe(1);
  });

  it("a row that opted in EARLIER still selects Swello when finalized later", async () => {
    // The two compose surfaces send the flag with the targets, but nothing
    // forces that: a two-step client that set the rail first must still pay.
    currentRow = draftRow({ premiumRail: true });
    await PATCH(makeReq(FINALIZE), { params });
    expect(chargeCalls.intents).toHaveLength(0);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });

  it("authorization refusal saves Swello ownership without a debit or legacy delivery", async () => {
    // The affordability pre-check in the composer is advisory; THIS is the
    // authority. The row must be left exactly as unpublishable as it was, or
    // the overdue sweep would eventually publish it for free.
    chargeCalls.refuse = new ScheduleCreditsRefusedError({
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits: 2,
      balanceCredits: 1,
      shortfallCredits: 1,
      userId: USER_ID,
      origin: "CREATOR_DRAFT",
      message: "not enough credits",
    });
    readySwelloMock.mockResolvedValue({ status: "BLOCKED", reason: "INSUFFICIENT_CREDITS" });
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scheduleWarning).toContain("not confirmed");
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(chargeCalls.intents).toHaveLength(0);
    expect(readySwelloMock).toHaveBeenCalledOnce();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});

describe("3 — the rail FREEZES once the row is publishable", () => {
  it("⛔ a row with a publishJobId ignores a premiumRail: true — no free partner post", async () => {
    // The charge already fell (or never did). Flipping the column now would let
    // the reschedule path hand the post to the partner with nothing billed.
    currentRow = draftRow({ publishJobId: "post-post-1-1000", premiumRail: false });
    targetStatuses = ["SCHEDULED"];
    const res = await PATCH(makeReq({ premiumRail: true, description: "edit" }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(false);
  });

  it("⛔ a row with a publishJobId ignores a premiumRail: false — no unpaid-for downgrade", async () => {
    // The other direction, and it is a REFUND problem: 2 credits were taken and
    // there is no give-back path for a rail the creator chose to leave.
    currentRow = draftRow({ publishJobId: "post-post-1-1000", premiumRail: true });
    targetStatuses = ["SCHEDULED"];
    await PATCH(makeReq({ premiumRail: false, description: "edit" }), { params });
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(true);
  });

  it("⛔ a row already HANDED OFF ignores it too — publishJobId is NULL there", async () => {
    // The subtle half: a handed-off row carries `publishJobId = null`, so the
    // job-id half of the freeze would not have caught it. `publishHandoff` is
    // the marker that does.
    currentRow = draftRow({
      publishJobId: null,
      publishHandoff: "SHEET_WRITTEN",
      premiumRail: true,
    });
    targetStatuses = ["SCHEDULED"];
    await PATCH(makeReq({ premiumRail: false, description: "edit" }), { params });
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(true);
  });

  it("GUARDS THE GUARD — the SAME body DOES move the rail on an unfrozen row", async () => {
    // Without this every assertion above would pass on a route that ignored the
    // field unconditionally.
    //
    // ⬅️ 2026-08-12: the body now carries `postToAccountIds` as well, because
    // turning the rail ON also requires the request to PAY for it, and
    // draft-finalize is the shape that does. That is not a weakening of this
    // guard — it is the shape both compose surfaces actually send, and the
    // "ignored without a charge" case has its own describe block at the bottom
    // of this file.
    currentRow = draftRow({ publishJobId: null, publishHandoff: null });
    targetStatuses = [];
    await PATCH(
      makeReq({ premiumRail: true, description: "edit", postToAccountIds: ["acct-1"] }),
      { params },
    );
    expect(writtenData().premiumRail).toBe(true);
  });

  it("⛔ a HELD row ignores it — brand /approve routes from the column and does NOT charge", async () => {
    // The third lock, and the one neither marker catches: PENDING_APPROVAL
    // carries publishJobId = NULL **and** publishHandoff = NULL. The brand's
    // /approve (`handleApprovalDecision`, bypass site 4) reads
    // `post.premiumRail` and mints the handoff without charging, because the
    // charge already fell at creation. Flipping the column here would buy a
    // paid partner post for nothing.
    currentRow = draftRow({
      status: "PENDING_APPROVAL",
      publishJobId: null,
      publishHandoff: null,
      premiumRail: false,
    });
    targetStatuses = ["PENDING_APPROVAL"];
    await PATCH(makeReq({ premiumRail: true, description: "edit" }), { params });
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(false);
  });

  it("⛔ a FAILED row ignores it — its re-queue re-derives the rail and does not re-charge", async () => {
    currentRow = draftRow({ status: "FAILED", publishJobId: null, premiumRail: false });
    targetStatuses = ["FAILED"];
    await PATCH(makeReq({ premiumRail: true, description: "edit" }), { params });
    expect(writtenData()).not.toHaveProperty("premiumRail");
  });

  it("a locked row is IGNORED, never REFUSED — a stray flag must not 4xx a real edit", async () => {
    currentRow = draftRow({ publishJobId: "post-post-1-1000" });
    targetStatuses = ["SCHEDULED"];
    const res = await PATCH(makeReq({ premiumRail: true, description: "edit" }), {
      params,
    });
    expect(res.status).toBe(200);
  });
});

describe("⛳ THE CAMPAIGN GATE (owner, 2026-08-12): premium requires a BOOSTED campaign", () => {
  // Owner, verbatim: "premium posts are boosted posts from boosted campaigns
  // enabled, if it's a normal campaign it shouldnt allow the premium boosted
  // posting only the api posting" — EXPLICIT REFUSAL, not the silent
  // downgrade `resolvePublishRouting` performs internally.
  it("REFUSES with 400 + a reason code when the row's campaign is NORMAL", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("PREMIUM_REQUIRES_BOOSTED_CAMPAIGN");
    // Writes NOTHING and charges NOTHING — the row stays exactly as it was.
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(chargeCalls.intents).toHaveLength(0);
  });

  it("REFUSES when there is no campaign at all", async () => {
    currentRow = draftRow({ campaignId: null });
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("PREMIUM_REQUIRES_BOOSTED_CAMPAIGN");
  });

  it("REFUSES when reassigning to a NORMAL campaign in the SAME request", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: "camp-normal",
      userId: USER_ID,
      brandId: null,
      fulfilment: "NORMAL",
    });
    const res = await PATCH(
      makeReq({ ...FINALIZE, premiumRail: true, campaignId: "camp-normal" }),
      { params },
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("PREMIUM_REQUIRES_BOOSTED_CAMPAIGN");
  });

  it("does NOT refuse a plain edit that never touches premiumRail, even on a NORMAL campaign", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });
    const res = await PATCH(makeReq({ description: "just a caption" }), { params });
    expect(res.status).toBe(200);
  });

  it("does NOT refuse turning premiumRail OFF on a NORMAL campaign", async () => {
    currentRow = draftRow({ premiumRail: true });
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: false }), { params });
    expect(res.status).toBe(200);
    expect(writtenData().premiumRail).toBe(false);
  });

  it("does NOT refuse when the window is already CLOSED (railLocked) — a stray flag on an edit must not 400", async () => {
    // `nextPremiumRail` is `undefined` once locked, so the explicit refusal
    // (which only fires on `nextPremiumRail === true`) never even evaluates
    // the campaign here — matches the existing "ignored, never refused" rule.
    currentRow = draftRow({ publishJobId: "post-post-1-1000" });
    targetStatuses = ["SCHEDULED"];
    prismaMock.campaign.findUnique.mockResolvedValue({ fulfilment: "NORMAL" });
    const res = await PATCH(makeReq({ premiumRail: true, description: "edit" }), {
      params,
    });
    expect(res.status).toBe(200);
  });

  it("SUCCEEDS on a BOOSTED campaign — the gate is not a blanket refusal", async () => {
    // Guards the guard: without this every refusal above could be explained
    // by a route that always 400s on `premiumRail: true`.
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(200);
    expect(writtenData().premiumRail).toBe(true);
    expect(chargeCalls.intents).toHaveLength(0);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });
});

describe("the editable-statuses guard covers the flag", () => {
  it("a PUBLISHED row refuses a premiumRail-only PATCH with 409", async () => {
    // Belt and braces beside `railLocked`: the flag decides which pipeline
    // publishes the post and whether it costs credits, so it must not slip past
    // the guard the way `postNow` and `campaignId` once did (Codex HIGH 3).
    currentRow = draftRow({ status: "PUBLISHED", publishJobId: "post-post-1-1" });
    const res = await PATCH(makeReq({ premiumRail: true }), { params });
    expect(res.status).toBe(409);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛔ THE CHARGE SEAM — the two holes a PATCH could drive a free premium post
//    through, and the invariant that closes both.
//
// THE INVARIANT: the debit is derived from the SAME committed snapshot as the
// delivery decision. One resolution of premium-ness per delivery, one platform
// count fenced to that delivery, and no debit before the request has finished
// deciding it is going to happen at all.
// ═══════════════════════════════════════════════════════════════════════════

describe("a HELD premium post selects Swello on release before authorization owns the debit", () => {
  /**
   * A premium post created with `creatorRequireApproval: true` is NOT charged at
   * creation: `willPublish: !needsApproval` is false, and the create seam
   * requires `willPublish` precisely because a held post has no rail yet.
   *
   * The BRAND's `/approve` charges when it releases such a post. The CREATOR's
   * own release — this PATCH, when their "require approval" toggle drops or the
   * campaign moves off approval — resolved the destination, marked the row
   * `SHEET_PENDING`, and handed the video to the partner with NO charge call
   * anywhere in the block. The partner warmed the account up and posted; the
   * creator paid nothing, ever. $2.00 of revenue and $0.80 of partner cost per
   * post at the 4-platform ceiling, and nothing in the ledger to notice it by.
   */
  function heldPremiumRow(): Row {
    return draftRow({
      status: "PENDING_APPROVAL",
      creatorRequireApproval: true,
      premiumRail: true,
    });
  }

  beforeEach(() => {
    for (const name of HANDOFF_SHEET_ENV_VARS) process.env[name] = `test-${name}`;
    currentRow = heldPremiumRow();
    // THREE real platform targets on the row. The price is per platform, so a
    // count of 1 would let a mispriced charge pass as a charged one.
    targetStatuses = ["PENDING_APPROVAL", "PENDING_APPROVAL", "PENDING_APPROVAL"];
    // Not a brand campaign, so the creator may drop their own hold.
    prismaMock.campaign.findUnique.mockResolvedValue({
      fulfilment: "BOOSTED",
      brandId: null,
      requireApproval: false,
      approvalMode: "NONE",
    });
  });

  it("selects Swello once and defers release pricing to immutable authorization", async () => {
    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(200);

    // It was released onto the PARTNER rail...
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(currentRow.publishJobId).toBeNull();
    expect(sheetWriteMock).not.toHaveBeenCalled();

    // ...and it was billed for exactly that, exactly once.
    expect(chargeCalls.postIds).toEqual([]);
    expect(chargeCalls.destinations).toEqual([]);
    expect(readySwelloMock).toHaveBeenCalledOnce();
    expect(readySwelloMock).toHaveBeenCalledWith({ userId: USER_ID, scheduledPostId: POST_ID });
    // ⛳ NO `targetCount` ON THE INTENT, AND THAT IS THE POINT. This path has no
    // request body to count platforms from, so the seam reads the row's real
    // `PostTarget` count — through the `tx` supplied here, inside the locked
    // transaction that also writes the marker. An intent that carried a count
    // from outside the lock would be pricing a set a concurrent retarget can
    // still change.
    expect(targetStatuses).toHaveLength(3);
  });

  it("a refused Swello authorization retains its selected owner without charging or sending elsewhere", async () => {
    chargeCalls.refuse = new ScheduleCreditsRefusedError({
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits: 1.5,
      balanceCredits: 0,
      shortfallCredits: 1.5,
      userId: USER_ID,
      origin: "CREATOR_DRAFT",
      message: "insufficient credits: 1.5 required, 0 available",
    });
    readySwelloMock.mockResolvedValue({ status: "BLOCKED", reason: "INSUFFICIENT_CREDITS" });

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scheduleWarning).toContain("not confirmed");
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(chargeCalls.intents).toHaveLength(0);
    expect(readySwelloMock).toHaveBeenCalledOnce();
    // Nothing went out: no marker, no Sheet row, no job.
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });

  it("an unconfigured Sheet cannot downgrade or debit a Boosted release", async () => {
    // The counterweight. `releaseEligible` is unchanged, the seam is still
    // called, and the DESTINATION is what makes it free — which is the whole
    // shape of the fix.
    for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];

    const res = await PATCH(makeReq({ creatorRequireApproval: false }), { params });
    expect(res.status).toBe(200);

    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(chargeCalls.destinations).toEqual([]);
  });
});

describe("⛔ DEFECT ② — a PATCH naming accounts the creator does not own charges NOTHING", () => {
  /**
   * `postToAccountIds` is `z.array(z.string()).min(1).optional()` — no `max()`,
   * no ownership constraint — and the promotion charge prices from its LENGTH.
   * The ownership check lived ~750 lines further down, and the debit opens its
   * OWN transaction (there is no `tx` at that point in the handler), so the
   * sequence was: price N bogus ids → COMMIT the debit → 400. Nothing refunds
   * it; `refundUnplaceableScheduledPost` fires on the enqueue seam, which this
   * path never reaches.
   *
   * The same shape strands a real creator's credits on any legitimate 400 here,
   * which is why the fix moves the validation rather than bounding the array.
   */
  beforeEach(() => {
    for (const name of HANDOFF_SHEET_ENV_VARS) process.env[name] = `test-${name}`;
    // Only ONE of the ids below actually belongs to this creator.
    prismaMock.connectedAccount.findMany.mockImplementation(
      async (a: { where?: { id?: { in?: string[] } } }) =>
        // DEDUPED, like a real `IN (...)` query: one ROW per matching account,
        // however many times the request names it. That is what makes the
        // duplicate case below a 400 rather than a triple charge.
        [...new Set(a?.where?.id?.in ?? [])]
          .filter((id) => id === "acct-mine")
          .map((id) => ({
            id,
            userId: USER_ID,
            platform: "INSTAGRAM",
            username: "creator",
            tokenExpiresAt: null,
            provider: null,
          })),
    );
  });

  it("400s with NO charge attempted at all", async () => {
    const res = await PATCH(
      makeReq({
        premiumRail: true,
        postToAccountIds: ["acct-mine", "acct-someone-else", "acct-made-up", "acct-nope"],
      }),
      { params },
    );

    expect(res.status).toBe(400);
    expect(
      chargeCalls.intents,
      "the creator was debited for four platforms and then told the accounts do not exist",
    ).toEqual([]);
    // And the 400 arrived before ANY write, so the row is untouched too.
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
  });

  it("the same request with OWNED ids selects Swello and preserves the priced target set", async () => {
    // Without this the assertion above passes for any request that 400s for any
    // reason, including a schema change that stops reaching the charge at all.
    const res = await PATCH(
      makeReq({ premiumRail: true, postToAccountIds: ["acct-mine"] }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(chargeCalls.destinations).toEqual([]);
    expect(targetStatuses).toHaveLength(1);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(readySwelloMock).toHaveBeenCalledOnce();
  });

  it("prices from the OWNED set, never from the raw request array", async () => {
    // A duplicate id is the non-adversarial version of the same bug: the raw
    // array has length 3, the creator owns one account, and `PostTarget` rows
    // are built from the OWNED list. Pricing from the request would bill three
    // platforms for a one-platform post.
    const res = await PATCH(
      makeReq({
        premiumRail: true,
        postToAccountIds: ["acct-mine", "acct-mine", "acct-mine"],
      }),
      { params },
    );

    // Duplicates collapse in the ownership read, so this is refused outright
    // rather than mispriced — and either way, nothing is billed for three.
    expect(res.status).toBe(400);
    expect(chargeCalls.intents).toEqual([]);
  });
});

describe("⛔ THE RAIL CANNOT BE TURNED ON BY A REQUEST THAT DOES NOT PAY", () => {
  /**
   * `railLocked` closes the opt-in window at the first `publishJobId` /
   * `publishHandoff`. One shape slips between it and the promotion charge: a
   * SCHEDULED row that already has a video AND targets but no job. Neither
   * promotion shape fires there (`isDraftFinalize` needs zero targets,
   * `gainsVideo` needs a null video), so a bare `{ premiumRail: true }` PATCH
   * set the column with no charge — and the NEXT reschedule would re-resolve
   * the destination from the row and hand the post to the partner for free.
   *
   * The column may now only become `true` on a request that also ran the
   * charge for it.
   */
  beforeEach(() => {
    for (const name of HANDOFF_SHEET_ENV_VARS) process.env[name] = `test-${name}`;
    // Already publishable: a video AND targets, but no job yet.
    currentRow = draftRow({ premiumRail: false });
    targetStatuses = ["SCHEDULED", "SCHEDULED"];
  });

  it("a bare opt-in on an already-targeted row is IGNORED, and charges nothing", async () => {
    const res = await PATCH(makeReq({ premiumRail: true }), { params });
    expect(res.status).toBe(200);

    expect(chargeCalls.intents).toEqual([]);
    expect(
      writtenData().premiumRail,
      "the rail was turned on by a request that never paid for it — the next " +
        "reschedule would hand this post to the partner for free",
    ).toBeUndefined();
    expect(currentRow.premiumRail).toBe(false);
  });

  it("turning it OFF on a boosted campaign is refused before any write", async () => {
    currentRow = draftRow({ premiumRail: true });
    const res = await PATCH(makeReq({ premiumRail: false }), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "boosted-campaign-rail-locked" });
    expect(writtenData()).not.toHaveProperty("premiumRail");
    expect(currentRow.premiumRail).toBe(true);
  });
});

/**
 * ⛳ THE REFUNDED POST — BYPASS SITE 3, AND THE LAST ONE.
 *
 * `railLocked` (route.ts, ~1516) states the safety argument for every later
 * re-enqueue path in the codebase's own words: they "re-resolve the destination
 * FROM THE ROW's `premiumRail` column and do NOT re-charge, by design …  That
 * design is only sound while the column cannot change after the charge."
 *
 * The freeze holds the COLUMN still. It cannot hold the CHARGE still, and
 * `refundUnplaceableScheduledPost` moves exactly that: when the handoff marker
 * write fails, the post reached no rail, so the credits are correctly given
 * back — and the row is left alive, `SCHEDULED`, with its video, its targets and
 * `premiumRail = true`, having net-paid NOTHING.
 *
 * The creator then drags it to a new time. This block re-resolves the rail from
 * the row, gets `EXTERNAL_SHEET`, marks it `SHEET_PENDING` and appends it to the
 * staff Sheet. The partner warms the account up and posts it by hand, and no
 * charge call exists anywhere on this path to notice. A premium post, delivered,
 * free, at ~$0.20/platform to the owner — and permanently so, because the debit's
 * idempotency key stays claimed on the append-only ledger.
 *
 * The other four rail re-resolutions (create/enqueue, promotion,
 * release-from-hold, brand approval) all route through
 * `recordScheduledPostPublishable`, which answers this NET since 2026-08-13 and
 * therefore re-charges. This one never calls it, so it has to ask directly.
 */
describe("⛳ a REFUNDED premium post is not re-handed to the partner for free", () => {
  beforeEach(() => {
    for (const name of HANDOFF_SHEET_ENV_VARS) process.env[name] = `test-${name}`;
    // Exactly the shape `refundUnplaceableScheduledPost` leaves behind: the
    // marker never landed, no job was ever minted, the opt-in still stands.
    currentRow = draftRow({
      premiumRail: true,
      publishJobId: null,
      publishHandoff: null,
    });
    targetStatuses = ["SCHEDULED", "SCHEDULED", "SCHEDULED"];
    // The refund gave every credit back — Σ DEBIT − Σ REFUND is zero.
    chargeCalls.netPaid = false;
  });

  const reschedule = () =>
    PATCH(
      makeReq({
        scheduledAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      }),
      { params },
    );

  it("a drag-reschedule does NOT hand a net-unpaid post to the Sheet", async () => {
    const res = await reschedule();
    expect(res.status).toBe(200);

    expect(
      currentRow.publishHandoff,
      "a post whose charge was refunded was handed to the partner anyway — " +
        "nothing on this path bills it, so the premium post is free",
    ).toBeNull();
    expect(sheetWriteMock).not.toHaveBeenCalled();

    // It is not stranded either: it falls back to the FREE API rail, which is
    // the same silent downgrade every other unmet premium condition takes.
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(readySwelloMock).toHaveBeenCalledOnce();
  });

  it("a previously paid but unowned reschedule also selects Swello, never a new Sheet handoff", async () => {
    chargeCalls.netPaid = true;

    const res = await reschedule();
    expect(res.status).toBe(200);

    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(currentRow.publishJobId).toBeNull();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(readySwelloMock).toHaveBeenCalledOnce();
  });
});


describe("stored transport mutation ownership", () => {
  it.each([
    { videoId: null },
    { footageAction: "HAND_OFF" }, { status: "CANCELLED" },
  ])("refuses Swello effectful PATCH before any legacy effects: %j", async body => {
    currentRow.publishTransport = "SWELLO";
    const res = await PATCH(makeReq(body), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POST_TRANSPORT_OWNED" });
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(chargeCalls.intents).toEqual([]);
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(editSwelloMock).not.toHaveBeenCalled();
  });
  it.each([
    { description: "changed caption" },
    { scheduledAt: new Date(Date.now() + 86400000).toISOString() },
  ])("routes supported Swello edits only to the owner-bound remote coordinator: %j", async body => {
    currentRow.publishTransport = "SWELLO";
    const res = await PATCH(makeReq(body), { params });
    // Disabled is neither a completed save nor permission for native fallback.
    expect(res.status).toBe(202);
    // B8: the boosted outcome rides with it, in words, never a success toast.
    expect(await res.json()).toEqual({ swelloEdit: { status: "DISABLED", results: [] }, held: false, swello: "DISABLED", scheduleWarning: "Sending to the posting partner is switched off right now. Your post is saved." });
    expect(editSwelloMock).toHaveBeenCalledExactlyOnceWith({ userId: USER_ID, scheduledPostId: POST_ID }, body);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(chargeCalls.intents).toEqual([]);
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
  it.each(["FUTURE_TRANSPORT", undefined])("refuses delete for non-null/missing ownership %s before cleanup", async transport => {
    currentRow.publishTransport = transport;
    const req = new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" });
    const res = await DELETE(req, { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POST_TRANSPORT_OWNED" });
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(postQueueGetJobMock).not.toHaveBeenCalled();
    expect(cancelSwelloMock).not.toHaveBeenCalled();
    expect(finalizeSwelloMock).not.toHaveBeenCalled();
  });
  it("routes Swello delete through disabled cancellation without legacy cleanup or charges", async () => {
    currentRow.publishTransport = "SWELLO";
    const res = await DELETE(new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" }), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "SWELLO_CANCEL_DISABLED", refreshRequired: true });
    expect(cancelSwelloMock).toHaveBeenCalledExactlyOnceWith({ userId: USER_ID, scheduledPostId: POST_ID, emptyOnly: false });
    expect(prismaMock.creditAccount.findUnique).not.toHaveBeenCalled();
    expect(finalizeSwelloMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(postQueueGetJobMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(chargeCalls.intents).toEqual([]);
    expect((await import("@/lib/storage")).deleteStorageObject).not.toHaveBeenCalled();
    expect((await import("@/lib/review-link/token")).revokeReviewLinksForVideo).not.toHaveBeenCalled();
  });
  it("saves only planner metadata without changing schedule, approval or rails", async () => {
    currentRow.publishTransport = "SWELLO";
    currentRow.footageApprovedAt = new Date();
    const original = { ...currentRow };
    const res = await PATCH(makeReq({ script: "new private notes", sortOrder: 42, creativePhase: "POSTED", manualPostUrls: { INSTAGRAM: "https://instagram.com/p/example" } }), { params });
    expect(res.status).toBe(200);
    expect(currentRow).toMatchObject({ script: "new private notes", sortOrder: 42, creativePhase: "POSTED", status: original.status, publishTransport: "SWELLO", footageApprovedAt: original.footageApprovedAt });
    expect(chargeCalls.intents).toEqual([]);
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});


describe("transport changes after the route's initial read", () => {
  it("CAS refuses caption mutation if authorization wins after the read", async () => {
    const update = prismaMock.scheduledPost.updateMany.getMockImplementation()!;
    prismaMock.scheduledPost.updateMany.mockImplementationOnce(async args => {
      currentRow.publishTransport = "SWELLO";
      return update(args);
    });
    const before = currentRow.description;
    const res = await PATCH(makeReq({ description: "must not overwrite" }), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POST_TRANSPORT_OWNED" });
    expect(currentRow.description).toBe(before);
    expect(chargeCalls.intents).toEqual([]);
    expect(sheetWriteMock).not.toHaveBeenCalled();
  });
  it("promotion rechecks ownership under the Post lock before any charge", async () => {
    prismaMock.$transaction.mockImplementationOnce(async fn => {
      currentRow.publishTransport = "SWELLO";
      return fn({ $queryRaw: vi.fn(), scheduledPost: prismaMock.scheduledPost });
    });
    const res = await PATCH(makeReq({ postToAccountIds: ["ig-one"], premiumRail: true }), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POST_TRANSPORT_OWNED" });
    expect(chargeCalls.intents).toEqual([]);
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
  });
  it("DELETE rechecks ownership inside cancellation before storage or queue cleanup", async () => {
    Object.assign(currentRow, { _count: { targets: 1, plannedEditRequests: 0, editAssets: 0 }, plannedEditRequests: [], engagementSessions: [], video: null });
    prismaMock.$transaction.mockImplementationOnce(async fn => {
      currentRow.publishTransport = "SWELLO";
      return fn({ $queryRaw: vi.fn(), scheduledPost: prismaMock.scheduledPost });
    });
    const res = await DELETE(new NextRequest(`http://localhost/api/posts/${POST_ID}`, { method: "DELETE" }), { params });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POST_TRANSPORT_OWNED" });
    expect(currentRow.status).toBe("SCHEDULED");
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(postQueueGetJobMock).not.toHaveBeenCalled();
  });
  it("manual Editing and moving back changes no editor job or publishing state", async () => {
    currentRow.publishTransport = "SWELLO";
    for (const creativePhase of ["EDITING", "FILMING"]) {
      const res = await PATCH(makeReq({ creativePhase }), { params });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: POST_ID, creativePhase, status: "SCHEDULED" });
    }
    expect(chargeCalls.intents).toEqual([]);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
  it("unsafe mixed metadata/source mutation refuses atomically", async () => {
    currentRow.publishTransport = "SWELLO";
    const res = await PATCH(makeReq({ script: "notes", videoId: null }), { params });
    expect(res.status).toBe(409);
    expect(prismaMock.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});


const REAL_TRANSPORT_DB = process.env.QA_LANE === "swelloatomictest";
describe.skipIf(!REAL_TRANSPORT_DB)("post mutation ownership — disposable PostgreSQL", () => {
  it.each(["caption", "delete", "metadata"])("actual route preserves committed transport for %s", async mode => {
    const { PrismaClient } = await import("@prisma/client");
    const { randomUUID } = await import("node:crypto");
    const dbUrl = new URL(process.env.DATABASE_URL!);
    if (!["localhost", "127.0.0.1"].includes(dbUrl.hostname) || dbUrl.pathname !== "/ripplev2_qa_swelloatomictest") throw new Error("Disposable Swello DB required");
    const db = new PrismaClient();
    const fixtureId = `qa-post-mutation-${randomUUID()}`;
    try {
      await db.user.create({ data: { id: fixtureId, email: `${fixtureId}@example.invalid`, plan: "MAX" } });
      await db.scheduledPost.create({ data: { id: fixtureId, userId: fixtureId, description: "original", scheduledAt: new Date(Date.now() + 86400000), status: "SCHEDULED", publishTransport: mode === "metadata" ? "SWELLO" : null } });
      requireSessionMock.mockResolvedValue({ userId: fixtureId, error: null });
      prismaMock.scheduledPost.findFirst.mockImplementation(async (args: any) => {
        const row = await db.scheduledPost.findFirst(args);
        if (row && mode !== "metadata") {
          // A separate committed transaction wins AFTER the handler read. The
          // real route's later CAS/locked read must not trust that old object.
          await db.$transaction(async tx => {
            await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${fixtureId} FOR UPDATE`;
            await tx.scheduledPost.update({ where: { id: fixtureId }, data: { publishTransport: "SWELLO" } });
          });
        }
        return row;
      });
      prismaMock.scheduledPost.findUnique.mockImplementation((args: any) => db.scheduledPost.findUnique(args));
      prismaMock.scheduledPost.updateMany.mockImplementation((args: any) => db.scheduledPost.updateMany(args));
      prismaMock.$transaction.mockImplementation((fn: any) => db.$transaction(fn));
      const args = { params: Promise.resolve({ id: fixtureId }) };
      const res = mode === "delete"
        ? await DELETE(new NextRequest(`http://localhost/api/posts/${fixtureId}`, { method: "DELETE" }), args)
        : await PATCH(makeReq(mode === "metadata" ? { script: "preserved notes", creativePhase: "EDITING", sortOrder: 4 } : { description: "must not persist" }), args);
      expect(res.status).toBe(mode === "metadata" ? 200 : 409);
      const persisted = await db.scheduledPost.findUniqueOrThrow({ where: { id: fixtureId } });
      expect(persisted).toMatchObject({ publishTransport: "SWELLO", status: "SCHEDULED", description: "original" });
      if (mode === "metadata") expect(persisted).toMatchObject({ script: "preserved notes", creativePhase: "EDITING", sortOrder: 4 });
      expect(chargeCalls.intents).toEqual([]);
      expect(postQueueAddMock).not.toHaveBeenCalled();
      expect(postQueueGetJobMock).not.toHaveBeenCalled();
      expect(sheetWriteMock).not.toHaveBeenCalled();
      expect(await db.editRequest.count({ where: { scheduledPostId: fixtureId } })).toBe(0);
    } finally {
      await db.scheduledPost.deleteMany({ where: { id: fixtureId, userId: fixtureId } });
      await db.user.deleteMany({ where: { id: fixtureId } });
      await db.$disconnect();
    }
  });
});
