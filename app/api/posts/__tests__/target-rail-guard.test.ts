/**
 * app/api/posts/__tests__/target-rail-guard.test.ts
 *
 * ⛳ THE CREATE DOOR: TARGETS MUST MATCH THE RAIL THE POST IS STAMPED FOR.
 *
 * ═══ THE GAP ══════════════════════════════════════════════════════════════
 * `POST /api/posts` resolved `accountIds` by OWNERSHIP ONLY. Nothing compared
 * those accounts with the rail `stampPremiumRail` had just stamped, so a post
 * could be stamped for the partner (boosted) rail while carrying the creator's
 * own OAuth API accounts — or the reverse.
 *
 * ═══ WHY IT IS TESTED AND NOT SCREENSHOTTED ═══════════════════════════════
 * The defect is UNREACHABLE today: the premium rail is unavailable in every
 * environment, the charge keys off the resolved destination rather than the
 * `premiumRail` column, and the worker refuses any row carrying
 * `publishHandoff`. All three stop protecting anyone the day the handoff Sheet
 * env vars are set — at which point this route would charge 0.5 credits per
 * platform and write a Sheet row naming handles the partner cannot post to.
 * So the tests ARE the proof.
 *
 * ⚠️ THE MOST IMPORTANT CASE HERE IS THE BORING ONE: normal rail + API
 * accounts, which is every post in the product today, must be untouched.
 *
 * ⚠️ Prisma is mocked, so this proves HANDLER control flow. The rail predicate
 * itself (`sameRailWhere`) is pinned in lib/connected-account.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ seq: 0 }));

/**
 * The account fixtures, and the ONLY place the two rails are distinguished:
 * a partner handle is a row with an EMPTY `accessToken` (see
 * lib/connected-account/rails.ts). `db.connectedAccount.findMany` below honours
 * `where.accessToken` for real — a mock that ignored it would pass this suite
 * vacuously.
 */
const ACCOUNTS = vi.hoisted(() => [
  { id: "acct-api", platform: "INSTAGRAM", username: "creator_ig", accessToken: "cipher", provider: null },
  { id: "acct-api-2", platform: "INSTAGRAM", username: "creator_ig2", accessToken: "cipher", provider: null },
  { id: "acct-partner", platform: "INSTAGRAM", username: "partner_ig", accessToken: "", provider: "PARTNER" },
  // A tracking-only account a coach added by username (provider PUBLIC_HANDLE).
  { id: "acct-handle", platform: "INSTAGRAM", username: "maya.posts", accessToken: "", provider: "PUBLIC_HANDLE" },
]);

const createdPosts = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => []),
  // These native fixtures have no persisted Swello account-default consent.
  postTarget: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  user: { findUnique: vi.fn() },
  video: { findFirst: vi.fn() },
  connectedAccount: { findMany: vi.fn(), count: vi.fn() },
  campaign: { findFirst: vi.fn() },
  scheduledPost: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn(async ({ where }: { where: { id: string } }) => createdPosts.get(where.id) ?? null) },
  $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const sessionMock = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: sessionMock.requireSession }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: sessionMock.resolveActingUserId,
}));

const planMocks = vi.hoisted(() => ({
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "MAX"),
}));
vi.mock("@/lib/plan", () => planMocks);

vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn() }));

const queueMocks = vi.hoisted(() => ({
  postQueueAdd: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queueMocks.postQueueAdd },
  enqueuePostReminder: queueMocks.enqueuePostReminder,
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/storage", () => ({ getPublicUrl: vi.fn(() => "https://x/y") }));
vi.mock("@/lib/posts/warmup-gate", () => ({
  shouldScheduleWarmupAtCreation: vi.fn(() => false),
}));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/review-link/auto-mint", () => ({
  syncReviewLinkForPostSafe: vi.fn(async () => {}),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => {}),
  resolveAlert: vi.fn(),
}));

const sheetWriteMock = vi.hoisted(() => vi.fn());
const recordScheduledPostsCreatedMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));

// PARTIAL mock — only the credit seams. The fixture is a real MAX subscriber
// (it has to be, or the boosted cases would not route to the partner rail at
// all), and MAX is credit-metered, so the unmocked charge would reach for a
// ledger this Prisma double does not model. The charges themselves are pinned
// in lib/scheduling/__tests__.
vi.mock("@/lib/scheduling/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduling/hooks")>()),
  recordScheduledPostsCreated: recordScheduledPostsCreatedMock,
  recordScheduledPostPublishable: vi.fn(async () => {}),
  refundUnplaceableScheduledPost: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/posts/route";
import { RAIL_MISMATCH_CODE } from "@/lib/connected-account/rail-mismatch";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
// Every Swello entry point the old boosted POST could reach. None may be called.
const swello = vi.hoisted(() => ({ select: vi.fn(async () => true), slot: vi.fn() }));
// lib/swello/ready-post is unreachable from live code (__tests__/boosted-retired-guard.test.ts), so it needs no mock.
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: swello.select, SWELLO_PENDING_TRANSPORT: "SWELLO_PENDING" }));
vi.mock("@/lib/swello/boosted-slot-guard", async (orig) => ({ ...(await orig<typeof import("@/lib/swello/boosted-slot-guard")>()), assertBoostedSlotInTx: swello.slot }));
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const USER_ID = "user-1";
// 4 hours out: the boosted rail needs 3 hours of lead time
// (lib/scheduling/lead-time.ts), and a lead-time 400 would mask the rail 400.
const SCHEDULED_ISO = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
const ORIGINAL_ENV = { ...process.env };

const PAID_MAX_ROW = {
  id: USER_ID,
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
  managedByVa: null,
};

function req(accountIds: string[], premiumRail: boolean): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hello",
      scheduledAt: SCHEDULED_ISO,
      accountIds,
      premiumRail,
      // BOOSTED in every case — a boosted deal carries BOTH rails since
      // 2026-08-29, so the campaign is what makes `premiumRail: false` mean
      // "normal rail on a boosted deal" rather than tripping the campaign gate.
      campaignId: "camp-boosted",
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.seq = 0;
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "csec";
  process.env.HANDOFF_SHEET_REFRESH_TOKEN = "rt";
  process.env.HANDOFF_SHEET_ID = "sid";

  sessionMock.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  planMocks.canCreatePost.mockResolvedValue({ allowed: true });
  planMocks.incrementPostUsage.mockResolvedValue(undefined);
  db.user.findUnique.mockResolvedValue(PAID_MAX_ROW);
  db.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  db.connectedAccount.count.mockResolvedValue(1);
  // ⛳ THE RAIL FILTER IS HONOURED. `sameRailWhere` renders either
  // `{ accessToken: "" }` (partner) or `{ accessToken: { not: "" } }` (API);
  // both shapes are applied here so the guard's query is not a no-op.
  db.connectedAccount.findMany.mockImplementation(
    async (a: {
      where?: { id?: { in?: string[] }; accessToken?: "" | { not: "" } };
      select?: Record<string, boolean>;
    }) => {
      const ids = a?.where?.id?.in;
      const rail = a?.where?.accessToken;
      let rows = ACCOUNTS.filter((r) => !ids || ids.includes(r.id));
      if (rail === "") rows = rows.filter((r) => r.accessToken === "");
      else if (rail && typeof rail === "object")
        rows = rows.filter((r) => r.accessToken !== "");
      return rows.map((r) => ({ ...r, userId: USER_ID }));
    },
  );
  db.campaign.findFirst.mockResolvedValue({
    id: "camp-boosted",
    userId: USER_ID,
    brandId: null,
    name: "Campaign",
    requireApproval: false,
    approvalMode: "IN_APP",
    brand: null,
    fulfilment: "BOOSTED",
  });
  db.scheduledPost.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        publishTransport: null,
        id: `post-${++store.seq}`,
        ...data,
        campaign: null,
        user: { name: "C", email: "c@example.com" },
        targets: [],
      };
      createdPosts.set(row.id, row);
      return row;
    },
  );
  db.scheduledPost.update.mockResolvedValue({});
  queueMocks.postQueueAdd.mockResolvedValue({});
  queueMocks.enqueuePostReminder.mockResolvedValue(undefined);
  sheetWriteMock.mockResolvedValue({ ok: true, updatedRange: "Scheduled!A7:J7" });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("POST /api/posts — the target rail guard", () => {
  // SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
  // the board for everyone". A request that asks for the boosted rail on a
  // boosted deal is posted on the NORMAL rail: the creator's own API accounts
  // are accepted, and the partner handles (the boosted rail's accounts) are
  // refused. These replace the two boosted-stamped cases.
  it("posts a premiumRail:true request on a boosted deal to the creator's own API accounts, stamped normal", async () => {
    const res = await POST(req(["acct-api"], true));
    expect(res.status).toBe(201);
    expect(db.scheduledPost.create).toHaveBeenCalled();
    expect(db.scheduledPost.create.mock.calls[0][0].data).toMatchObject({ premiumRail: false });
    expect(db.scheduledPost.create.mock.calls[0][0].data).not.toHaveProperty("publishTransport");
    expect(sheetWriteMock).not.toHaveBeenCalled();
    for (const fn of Object.values(swello)) expect(fn).not.toHaveBeenCalled();
  });

  it("REFUSES a premiumRail:true request that targets the partner handles", async () => {
    const res = await POST(req(["acct-partner"], true));
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(400);
    expect(body.code).toBe(RAIL_MISMATCH_CODE);
    expect(String(body.error)).toContain("@partner_ig");
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("uses MAX's charged creator rail for a real ADMIN role even on LITE", async () => {
    db.user.findUnique.mockResolvedValueOnce({
      ...PAID_MAX_ROW,
      plan: "LITE",
      adminRole: "ADMIN",
      stripeSubscriptionId: null,
    });

    // SPEC CHANGE (owner 2026-10-21): boosted posting ended, so the plan
    // resolution is pinned on an ordinary API-rail post (partner handles are
    // refused on the normal rail now).
    const res = await POST(req(["acct-api"], false));

    expect(res.status).toBe(201);
    expect(recordScheduledPostsCreatedMock).toHaveBeenCalledWith(
      expect.objectContaining({ plan: "MAX" }),
      expect.any(Array),
    );
  });

  it("does not send a real ADMIN role to Decide because of stale trial fields", async () => {
    db.user.findUnique.mockResolvedValueOnce({
      ...PAID_MAX_ROW,
      plan: "LITE",
      adminRole: "ADMIN",
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });

    // SPEC CHANGE (owner 2026-10-21): boosted posting ended, so the plan
    // resolution is pinned on an ordinary API-rail post (partner handles are
    // refused on the normal rail now).
    const res = await POST(req(["acct-api"], false));

    expect(res.status).toBe(201);
    expect(recordScheduledPostsCreatedMock).toHaveBeenCalledWith(
      expect.objectContaining({ plan: "MAX" }),
      expect.any(Array),
    );
  });

  it("ALLOWS the normal rail with API accounts — every post in the product today", async () => {
    const res = await POST(req(["acct-api", "acct-api-2"], false));
    expect(res.status).toBe(201);
    expect(db.scheduledPost.create).toHaveBeenCalled();
  });

  it("REFUSES a normal-stamped post that targets a partner handle", async () => {
    const res = await POST(req(["acct-partner"], false));
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(400);
    expect(body.code).toBe(RAIL_MISMATCH_CODE);
    expect(String(body.error)).toContain("@partner_ig");
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("REFUSES A MIXED SELECTION WHOLE, and names only the off-rail half", async () => {
    // ⛔ THE DECISION (and it is the whole reason this case is pinned): the
    // request is refused, NOT silently narrowed to the on-rail accounts. A
    // silent drop publishes to fewer places than the creator chose — its own
    // bug, and a quieter one.
    // SPEC CHANGE (owner 2026-10-21): the rail is always the normal one, so
    // the off-rail half is now the partner handle.
    const res = await POST(req(["acct-partner", "acct-api"], true));
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(400);
    expect(body.code).toBe(RAIL_MISMATCH_CODE);
    expect(String(body.error)).toContain("@partner_ig");
    expect(String(body.error)).not.toContain("@creator_ig");
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("REFUSES a tracking-only target with the log-in sentence, not the partner copy", async () => {
    const res = await POST(req(["acct-api", "acct-handle"], false));
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(400);
    expect(body).toEqual({
      code: "TRACKING_ONLY_ACCOUNT",
      error:
        "@maya.posts is tracking only. Log in to this account on the Accounts page to post from Ripple.",
    });
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
  });
});
