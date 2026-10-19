/**
 * app/api/posts/[id]/__tests__/target-rail-guard.test.ts
 *
 * ⛳ THE FINALIZE DOOR: TARGETS MUST MATCH THE RAIL THE POST IS STAMPED FOR.
 *
 * The twin of app/api/posts/__tests__/target-rail-guard.test.ts, and the door
 * that matters MORE: `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so both compose
 * surfaces finalize a pre-created draft with this PATCH. A guard wired into
 * only `POST /api/posts` would be inert for most posts — the exact trap this
 * route's own `premiumRail` docblock warns about.
 *
 * `postToAccountIds` was resolved by OWNERSHIP ONLY, so a boosted-stamped post
 * could be finalized onto the creator's own OAuth API accounts — charged 0.5
 * credits per platform and handed to a partner who cannot post to them.
 *
 * ⚠️ THE GUARD SITS BEFORE THE PROMOTION CHARGE. Every refusal here is also an
 * assertion that `recordScheduledPostPublishable` was never reached, which is
 * the same ordering the ownership check itself was hoisted 750 lines for.
 *
 * ⚠️ Prisma is mocked: this proves HANDLER control flow. The rail predicate is
 * pinned in lib/connected-account.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

/**
 * The account fixtures, and the ONLY place the two rails are distinguished: a
 * partner handle is a row with an EMPTY `accessToken` (lib/connected-account/
 * rails.ts). The `connectedAccount.findMany` double honours `where.accessToken`
 * for real — a mock that ignored it would pass this suite vacuously.
 */
const ACCOUNTS = vi.hoisted(() => [
  { id: "acct-api", platform: "INSTAGRAM", username: "creator_ig", accessToken: "cipher", provider: null },
  { id: "acct-api-2", platform: "INSTAGRAM", username: "creator_ig2", accessToken: "cipher", provider: null },
  { id: "acct-partner", platform: "INSTAGRAM", username: "partner_ig", accessToken: "", provider: "PARTNER" },
]);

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

import { PATCH } from "@/app/api/posts/[id]/route";
import { RAIL_MISMATCH_CODE } from "@/lib/connected-account/rail-mismatch";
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
    publishTransport: null,
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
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
function finalize(accountIds: string[], premiumRail: boolean) {
  return { postToAccountIds: accountIds, premiumRail };
}

/** Rail-aware account reads — replaces the harness default. */
beforeEach(() => {
  prismaMock.connectedAccount.findMany.mockImplementation(
    async (a: {
      where?: { id?: { in?: string[] }; accessToken?: "" | { not: "" } };
    }) => {
      const ids = a?.where?.id?.in;
      const rail = a?.where?.accessToken;
      let rows = ACCOUNTS.filter((r) => !ids || ids.includes(r.id));
      if (rail === "") rows = rows.filter((r) => r.accessToken === "");
      else if (rail && typeof rail === "object")
        rows = rows.filter((r) => r.accessToken !== "");
      return rows.map((r) => ({ ...r, userId: USER_ID, tokenExpiresAt: null }));
    },
  );
});

describe("PATCH /api/posts/[id] — the target rail guard", () => {
  it("REFUSES a boosted-stamped finalize onto the creator's own API accounts", async () => {
    const res = await PATCH(makeReq(finalize(["acct-api"], true)), { params });
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(400);
    expect(body.code).toBe(RAIL_MISMATCH_CODE);
    expect(String(body.error)).toContain("@creator_ig");
    // ⛳ BEFORE THE MONEY. No charge, and no targets written.
    expect(chargeCalls.intents).toHaveLength(0);
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
  });

  it("ALLOWS a boosted-stamped finalize onto the partner handles", async () => {
    prismaMock.postTarget.findMany.mockImplementation(async ({ where }: { where: { status?: unknown; OR?: unknown; igFacebookCrosspost?: null } }) =>
      where.status || where.OR || where.igFacebookCrosspost === null ? [] : targetStatuses.map((status, i) => ({ id: `target-${i}`, status, connectedAccountId: "acct-partner" })));
    const res = await PATCH(makeReq(finalize(["acct-partner"], true)), { params });
    expect(res.status).toBe(200);
    expect(currentRow.premiumRail).toBe(true);
    expect(prismaMock.postTarget.createMany).toHaveBeenCalled();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(chargeCalls.intents).toHaveLength(0);
  });

  it("ALLOWS the normal rail with API accounts — every post in the product today", async () => {
    const res = await PATCH(
      makeReq(finalize(["acct-api", "acct-api-2"], false)),
      { params },
    );
    expect(res.status).toBe(200);
    expect(currentRow.premiumRail).toBe(false);
    expect(prismaMock.postTarget.createMany).toHaveBeenCalled();
  });

  it("REFUSES a normal-stamped finalize onto a partner handle", async () => {
    const res = await PATCH(makeReq(finalize(["acct-partner"], false)), { params });
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(400);
    expect(body.code).toBe(RAIL_MISMATCH_CODE);
    expect(String(body.error)).toContain("@partner_ig");
    expect(chargeCalls.intents).toHaveLength(0);
  });

  it("REFUSES A MIXED SELECTION WHOLE, and names only the off-rail half", async () => {
    // ⛔ THE DECISION: refuse, never silently narrow to the on-rail accounts.
    // A silent drop publishes to fewer places than the creator chose.
    const res = await PATCH(
      makeReq(finalize(["acct-partner", "acct-api"], true)),
      { params },
    );
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(400);
    expect(body.code).toBe(RAIL_MISMATCH_CODE);
    expect(String(body.error)).toContain("@creator_ig");
    expect(String(body.error)).not.toContain("@partner_ig");
    expect(chargeCalls.intents).toHaveLength(0);
    expect(prismaMock.postTarget.createMany).not.toHaveBeenCalled();
  });
});
