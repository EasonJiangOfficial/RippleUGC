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
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));
// `@/lib/scheduling/destination` is deliberately NOT mocked — the routing
// decision IS the wiring under test.


const chargeCalls = vi.hoisted(() => ({
  intents: [] as Array<Record<string, unknown>>,
  refuse: null as null | Error,
}));

vi.mock("@/lib/scheduling/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/hooks")>();
  return {
    ...actual,
    recordScheduledPostPublishable: vi.fn(async (intent: Record<string, unknown>) => {
      chargeCalls.intents.push(intent);
      if (chargeCalls.refuse) throw chargeCalls.refuse;
    }),
  };
});

import { PATCH } from "@/app/api/posts/[id]/route";
import { ScheduleCreditsRefusedError } from "@/lib/scheduling/hooks";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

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
  chargeCalls.refuse = null;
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

  it("writes premiumRail: false when the creator explicitly turns it off", async () => {
    currentRow = draftRow({ premiumRail: true });
    await PATCH(makeReq({ ...FINALIZE, premiumRail: false }), { params });
    expect(writtenData().premiumRail).toBe(false);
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

describe("2 — the promotion charge sees THIS REQUEST'S rail, not the stale column", () => {
  it("an opt-in on the finalize request reaches the charge intent as true", async () => {
    // The column is still `false` when the charge runs (the parent write is
    // ~700 lines later). Reading the row alone would charge NOTHING for the one
    // request that actually opts in.
    expect(currentRow.premiumRail).toBe(false);
    await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(chargeCalls.intents).toHaveLength(1);
    expect(chargeCalls.intents[0].premiumRail).toBe(true);
  });

  it("a finalize with no flag charges on the API rail — false, never undefined-by-omission", async () => {
    await PATCH(makeReq(FINALIZE), { params });
    expect(chargeCalls.intents).toHaveLength(1);
    expect(chargeCalls.intents[0].premiumRail).toBe(false);
  });

  it("a row that opted in EARLIER still charges premium when finalized later", async () => {
    // The two compose surfaces send the flag with the targets, but nothing
    // forces that: a two-step client that set the rail first must still pay.
    currentRow = draftRow({ premiumRail: true });
    await PATCH(makeReq(FINALIZE), { params });
    expect(chargeCalls.intents[0].premiumRail).toBe(true);
  });

  it("a refusal answers 402 with the upsell numbers and writes NOTHING", async () => {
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
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body).toMatchObject({
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits: 2,
      balanceCredits: 1,
      shortfallCredits: 1,
    });
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
    expect(currentRow.premiumRail).toBe(false);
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
    currentRow = draftRow({ publishJobId: null, publishHandoff: null });
    await PATCH(makeReq({ premiumRail: true, description: "edit" }), { params });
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
    expect(chargeCalls.intents[0].premiumRail).toBe(true);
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
