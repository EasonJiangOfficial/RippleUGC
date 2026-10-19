/**
 * app/api/posts/__tests__/create-sheet-handoff-response.test.ts
 *
 * ⛳ D3 — `ExternalSheetHandoffError` had ZERO catchers anywhere in the repo.
 *
 * ═══ THE DEFECT ════════════════════════════════════════════════════════════
 * `POST /api/posts` wraps its enqueue in a `catch (queueErr)` whose entire body
 * is a console line explaining that "queue/warmup failures are non-fatal". That
 * is TRUE of a Redis blip — `recoverOverdueScheduledPosts` heals it once the
 * slot passes — and FALSE of a failed staff-Sheet handoff: the row is
 * `SHEET_PENDING`, which every recovery sweep excludes and the worker refuses,
 * and the Sheet does not contain it either. The creator got a clean 201 and a
 * post that was never going out.
 *
 * ═══ WHAT "HONEST" MEANS HERE, AND WHAT IT MUST NOT SAY ════════════════════
 * Spec Q10 traded customer-facing transparency ("the customer is never told a
 * human is involved") FOR internal alerting. So the response must warn the
 * creator that the SCHEDULE is unconfirmed, and must not mention staff, a
 * sheet, or a fulfilment queue — while the operator side gets the specific
 * failure kind and the post id.
 *
 * ⚠️ NO LIVE GOOGLE CALL — the Sheet writer module is mocked outright.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ seq: 0, posts: new Map<string, Record<string, unknown>>() }));

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => []),
  // These native fixtures have no persisted Swello account-default consent.
  postTarget: { findFirst: vi.fn(async () => null), findMany: vi.fn(async (_args: { where: { scheduledPostId: string } }): Promise<Array<{ id: string; connectedAccountId: string; connectedAccount: { swelloAccountMapping: { facebookLinked: boolean | null } | null } }>> => []) },
  user: { findUnique: vi.fn() },
  video: { findFirst: vi.fn() },
  // `count` backs the accounts-gate (lib/posts/require-linked-account-campaign.ts)
  // — this suite is about the Sheet-handoff RESPONSE, not that gate, so it
  // defaults to "satisfied" in beforeEach below.
  connectedAccount: { findMany: vi.fn(), count: vi.fn() },
  campaign: { findFirst: vi.fn() },
  scheduledPost: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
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
  /**
   * ⬅️ WAS `() => "LITE"` WHILE THE ROW BELOW SAID `MAX`, AND THAT FIXTURE WAS
   * THE BUG IT WAS STANDING ON.
   *
   * The old harness relied on the credit seam and the destination seam reading
   * the plan INDEPENDENTLY and DISAGREEING: `effectivePlan` said LITE so the
   * charge skipped, while `resolvePublishDestination` reloaded the real row,
   * saw MAX and handed the post to the paid staff Sheet. That is precisely the
   * "post rides the partner rail UNBILLED" failure — reproduced here as a
   * fixture, which is why nothing ever went red for it.
   *
   * The route now resolves the plan ONCE and threads it on the intent, so the
   * two seams cannot disagree, and this mock must agree with `PAID_MAX_ROW` or
   * the post no longer routes to the Sheet at all.
   *
   * ⚠️ IT WAS ALSO REDUNDANT AS A CREDIT GUARD: the credit seam is already
   * neutralised outright by the `@/lib/scheduling/hooks` mock below, which
   * stubs `recordScheduledPostPublishable` and `refundUnplaceableScheduledPost`
   * to no-ops. Spec Q8 is unaffected either way, and it is pinned properly in
   * lib/credits/__tests__/lite-not-metered.test.ts rather than as a side effect
   * of a mismatched fixture here.
   */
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

const recordAlertMock = vi.hoisted(() =>
  // Explicit parameter so the filed alert can be read back — an argument-less
  // mock signature makes `mock.calls[0][0]` a type error.
  vi.fn(async (_input: Record<string, unknown>) => {}),
);
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: recordAlertMock,
  resolveAlert: vi.fn(),
}));

const sheetWriteMock = vi.hoisted(() => vi.fn());
const swelloSubmitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/swello/ready-post", () => ({ submitReadySwelloPost: swelloSubmitMock }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));

/**
 * PARTIAL mock — only the two CREDIT hooks are stubbed. The user row below is a
 * real MAX subscriber (it has to be, or the destination resolver would not route
 * the post at all), and MAX is credit-metered, so the unmocked charge would try
 * to open a credit transaction against a Prisma mock that models no ledger.
 *
 * Stubbing them is not hiding anything: `refundUnplaceableScheduledPost` is the
 * subject of lib/scheduling/__tests__/unplaceable-post-refund.test.ts, which runs
 * it against the REAL credit engine. This file is about what the API BOUNDARY
 * does with the error afterwards.
 */
// ⚠️ ALL THREE CREDIT SEAMS ARE NO-OPS HERE, and the third one is new.
//
// `recordScheduledPostsCreated` (the CREATION charge) used to be held off the
// credit engine only INDIRECTLY, by the `effectivePlan` mock returning LITE —
// which was the same mismatched fixture that made this suite depend on the
// charge and the destination disagreeing. With the fixture made consistent at
// MAX, the creation charge is genuinely metered and would reach for
// `prisma.creditAccount`, which this file's `db` double does not carry.
//
// Stubbing it is the honest fix: this suite is about the RESPONSE to a failed
// staff-Sheet handoff, not about billing. The charge's own behaviour is pinned
// in lib/scheduling/__tests__/credit-charge.test.ts and publish-charge.test.ts,
// and spec Q8's "no credit check for LITE" in
// lib/credits/__tests__/lite-not-metered.test.ts.
vi.mock("@/lib/scheduling/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduling/hooks")>()),
  recordScheduledPostsCreated: vi.fn(async () => {}),
  recordScheduledPostPublishable: vi.fn(async () => {}),
  refundUnplaceableScheduledPost: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/posts/route";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const USER_ID = "user-1";
const ACCOUNT_ID = "acct-ig-1";
// 4 hours out, not 2. These fixtures post on the BOOSTED rail, which since
// 2026-08-31 requires 3 hours of lead time (`lib/scheduling/lead-time.ts`) —
// the partner posts these by hand off the Sheet. At 2 hours every case here
// would 400 on the lead time and never reach the handoff behaviour under test.
// A HELD Boosted post needs 4 hours (ruling 2026-10-17), so 5 clears both.
const SCHEDULED_ISO = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
const ORIGINAL_ENV = { ...process.env };

/**
 * Unambiguously entitled MAX, and the `effectivePlan` mock above now AGREES
 * with it.
 *
 * ⚠️ THIS ROW NO LONGER DECIDES THE RAIL BY ITSELF. `resolvePublishDestination`
 * still reads these four columns when nobody hands it a plan, but `POST
 * /api/posts` now threads its ONE resolved decision on the intent — so the
 * routing input for this suite is the `effectivePlan` mock, and this row is
 * what that mock has to be consistent with. Changing only one of the two makes
 * the fixture describe a state the route can no longer produce.
 */
const PAID_MAX_ROW = {
  id: USER_ID,
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
  managedByVa: null,
};

function req(premiumRail = true): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hello",
      scheduledAt: SCHEDULED_ISO,
      accountIds: [ACCOUNT_ID],
      // ⬅️ 2026-08-08: the partner rail is a per-post OPT-IN, not a tier
      // property. Without this the post takes the free API rail and there is no
      // handoff for this suite to be about. (The tier still has to be eligible
      // — see PAID_MAX_ROW — so both halves are exercised.)
      premiumRail,
      // ⬅️ 2026-08-12: premium posting also requires a BOOSTED campaign —
      // `db.campaign.findFirst` below answers BOOSTED for this id. Without it
      // the route's own 400 refusal would fire before this suite's Sheet
      // handoff behaviour is ever reached.
      campaignId: "camp-1",
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED;
  store.seq = 0;
  store.posts.clear();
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
  db.connectedAccount.findMany.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  // Accounts gate: satisfied by default, same reasoning as the campaign gate
  // clear right below — this suite is about the Sheet-handoff response.
  db.connectedAccount.count.mockResolvedValue(1);
  // ⬅️ 2026-08-12: BOOSTED — see `req()`'s `campaignId`. This suite is about
  // the Sheet-handoff RESPONSE, not the campaign gate, so the fixture must
  // clear that gate to reach the behaviour under test.
  db.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    userId: USER_ID,
    brandId: null,
    name: "Campaign",
    requireApproval: false,
    approvalMode: "IN_APP",
    brand: null,
    fulfilment: "BOOSTED",
  });
  db.scheduledPost.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const row = { id: `post-${++store.seq}`, ...data, publishTransport: null, campaign: null, user: { name: "C", email: "c@example.com" }, targets: [] };
    store.posts.set(row.id, row);
    return row;
  });
  db.scheduledPost.findUnique.mockImplementation(async ({ where }) => store.posts.get(where.id) ?? null);
  db.scheduledPost.update.mockImplementation(async ({ where, data }) => {
    const row = store.posts.get(where.id);
    if (!row || row.publishTransport !== where.publishTransport) throw new Error("stale transport");
    return Object.assign(row, data);
  });
  db.postTarget.findMany.mockImplementation(async ({ where }) => store.posts.has(where.scheduledPostId)
    ? [{ id: "target-1", connectedAccountId: ACCOUNT_ID, connectedAccount: { swelloAccountMapping: null } }]
    : []);
  swelloSubmitMock.mockResolvedValue({ status: "DISABLED" });
  db.scheduledPost.updateMany.mockImplementation(async ({ where, data }) => {
    const row = store.posts.get(where.id);
    if (!row || row.publishTransport !== where.publishTransport) return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  });
  queueMocks.postQueueAdd.mockResolvedValue({});
  queueMocks.enqueuePostReminder.mockResolvedValue(undefined);
  sheetWriteMock.mockResolvedValue({ ok: true, updatedRange: "Scheduled!A7:J7" });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("POST /api/posts — Swello scheduling remains honest", () => {
  it.each(["DISABLED", "RECEIPT_PENDING"])("surfaces %s without sending through legacy rails", async (status) => {
    db.scheduledPost.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `post-${++store.seq}`, ...data, publishTransport: "SWELLO_PENDING", campaign: null, user: { name: "C", email: "c@example.com" }, targets: [] };
      store.posts.set(row.id, row);
      return row;
    });
    swelloSubmitMock.mockResolvedValue({ status });
    const response = await POST(req());
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body.scheduleWarning).toContain(status === "RECEIPT_PENDING" ? "awaiting publishing confirmation" : "not confirmed");
    expect(swelloSubmitMock).toHaveBeenCalledOnce();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();
  });
});

describe("POST /api/posts — unavailable Swello never falls back to the staff Sheet", () => {
  it("still returns 201 with the created post — never a 500, never a 402", async () => {
    // The post EXISTS and the credit was already refunded by the scheduling
    // layer. A 500 tells the creator to re-create a post that is already there,
    // which is how you get duplicates.
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "TRANSIENT",
      error: "Sheets append request failed: TypeError: fetch failed",
    });

    const res = await POST(req());
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(201);
    expect(body.id).toBe("post-1");
    expect(body.error).toBeUndefined();
  });

  it("warns the creator that the SCHEDULE is unconfirmed — and never mentions a human", async () => {
    // Q10 is explicit: the customer is never told a human is involved. The
    // warning must therefore be about confirmation, not about fulfilment.
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "AUTH",
      error: "Google token refresh failed: invalid_grant",
    });

    const res = await POST(req());
    const body = (await res.json()) as { scheduleWarning?: string };

    expect(body.scheduleWarning).toBeTruthy();
    expect(body.scheduleWarning).toMatch(/not confirmed/i);
    expect(body.scheduleWarning).not.toMatch(/sheet|staff|human|team member|spreadsheet/i);
  });

  it("does not attempt the configured Sheet or emit a fictitious Sheet failure alert", async () => {
    // The internal half of the Q10 trade. The kind is what tells an operator
    // whether to fix credentials (AUTH/NOT_CONFIGURED) or wait (TRANSIENT).
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "NOT_CONFIGURED",
      error: "GOOGLE_CLIENT_ID is missing or blank",
      missing: ["GOOGLE_CLIENT_ID"],
    });

    await POST(req());

    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(sheetWriteMock).not.toHaveBeenCalled();
    expect(swelloSubmitMock).toHaveBeenCalledOnce();
    expect(store.posts.get("post-1")?.publishTransport).toBe("SWELLO_PENDING");
  });

  it("never mints a publish job to 'rescue' the post", async () => {
    // The one reaction that would be actively harmful: it hands a PRO/MAX post
    // back to the autoposter while its row may already be in front of staff.
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "TRANSIENT",
      error: "Sheets append request failed",
    });

    await POST(req());

    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();
    expect(queueMocks.enqueuePostReminder).not.toHaveBeenCalled();
  });
});

describe("POST /api/posts — the ordinary responses are untouched", () => {
  it("a native queue schedule returns a clean 201 with NO warning and NO alert", async () => {
    const res = await POST(req(false));
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(201);
    expect("scheduleWarning" in body).toBe(false);
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).toHaveBeenCalledOnce();
  });

  it("an ORDINARY queue failure keeps the old silent-but-non-fatal behaviour", async () => {
    // Deliberately UNCHANGED. A Redis blip on the publish rail IS healed by
    // `recoverOverdueScheduledPosts` once the slot passes, so it warrants no
    // creator-facing warning — and widening the new branch to cover it would
    // make the warning meaningless.
    //
    // ⬅️ The downgrade that puts this post on the PUBLISH rail is now applied
    // to the plan the route RESOLVES, not to the row the destination used to
    // reload. Overriding the row alone no longer changes the rail — that is the
    // point of threading one decision — so it would have left this case
    // silently testing the Sheet path instead of the queue path.
    planMocks.effectivePlan.mockReturnValue("LITE");
    queueMocks.postQueueAdd.mockRejectedValue(new Error("redis unavailable"));

    const res = await POST(req(false));
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(201);
    expect("scheduleWarning" in body).toBe(false);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});

// Spec §2.1 (owner, 2026-10-16): "Even without approval, it should still
// schedule it with Swello, and then, obviously, if it's not approved, don't
// post it." A held Boosted save used to wait for approval to send anything.
describe("POST /api/posts — a HELD Boosted post is scheduled with Swello at save (B8 outcome)", () => {
  const heldReq = (scheduledAt = SCHEDULED_ISO, creatorRequireApproval = true) => new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({ videoId: "vid-1", description: "hello", scheduledAt, accountIds: [ACCOUNT_ID], premiumRail: true, campaignId: "camp-1", creatorRequireApproval }),
    headers: { "content-type": "application/json" },
  });
  beforeEach(async () => {
    const gate = await import("@/lib/approval/gate");
    vi.mocked(gate.postNeedsApproval).mockReturnValue(true);
    db.postTarget.findMany.mockImplementation(async ({ where }) => store.posts.has(where.scheduledPostId)
      ? [{ id: "target-1", connectedAccountId: ACCOUNT_ID, connectedAccount: { swelloAccountMapping: null } }]
      : []);
  });
  afterEach(async () => {
    const gate = await import("@/lib/approval/gate");
    vi.mocked(gate.postNeedsApproval).mockReturnValue(false);
  });
  it("selects Swello, submits at once, and answers held:true with the Swello status", async () => {
    swelloSubmitMock.mockResolvedValue({ status: "RECEIPT_PENDING", groupId: "g", operations: [] });
    const res = await POST(heldReq());
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ status: "PENDING_APPROVAL", held: true, swello: "RECEIPT_PENDING" });
    expect("scheduleWarning" in body).toBe(false);
    expect(store.posts.get(body.id)!.publishTransport).toBe("SWELLO_PENDING");
    expect(swelloSubmitMock).toHaveBeenCalledWith({ userId: USER_ID, scheduledPostId: body.id });
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();
    expect(sheetWriteMock).not.toHaveBeenCalled();
  });
  // Ruling 2026-10-17: approval closes 3h before a Boosted post goes out, so a
  // held save under 4 hours is refused before anything is written, sent or charged.
  it("a held save at now+3h05 is refused: 400 with the rule, no row, nothing sent", async () => {
    const res = await POST(heldReq(new Date(Date.now() + 3 * 3_600_000 + 5 * 60_000).toISOString()));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(body.error).toMatch(/^Approval closes 3 hours before a Boosted post goes out, so a post that needs approval must be at least 4 hours away\. Pick .+ or later\.$/);
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
    expect(swelloSubmitMock).not.toHaveBeenCalled();
    expect(planMocks.incrementPostUsage).not.toHaveBeenCalled();
  });
  it("a held save at now+4h10 is accepted", async () => {
    swelloSubmitMock.mockResolvedValue({ status: "RECEIPT_PENDING", groupId: "g", operations: [] });
    // +30 s: the route reads its own clock after this one, so exactly 4h10
    // from HERE is already a few ms under the floor THERE (it was red alone).
    const res = await POST(heldReq(new Date(Date.now() + 4 * 3_600_000 + 10 * 60_000 + 30_000).toISOString()));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ held: true, status: "PENDING_APPROVAL" });
  });
  it("an unheld save at now+3h05 keeps the 3-hour minimum and is accepted", async () => {
    const gate = await import("@/lib/approval/gate");
    vi.mocked(gate.postNeedsApproval).mockReturnValue(false);
    swelloSubmitMock.mockResolvedValue({ status: "RECEIPT_PENDING", groupId: "g", operations: [] });
    const res = await POST(heldReq(new Date(Date.now() + 3 * 3_600_000 + 5 * 60_000).toISOString(), false));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ held: false, status: "SCHEDULED" });
  });
  it("a BLOCKED submit is never a silent success: the warning names the reason", async () => {
    swelloSubmitMock.mockResolvedValue({ status: "BLOCKED", reason: "CREDIT_REFUSED" });
    const body = await (await POST(heldReq())).json();
    expect(body).toMatchObject({ held: true, swello: "BLOCKED" });
    expect(body.scheduleWarning).toMatch(/credits/);
    expect(body.scheduleWarning).not.toMatch(/CREDIT_REFUSED/);
  });
});
