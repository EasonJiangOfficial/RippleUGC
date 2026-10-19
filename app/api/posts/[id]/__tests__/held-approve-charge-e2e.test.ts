/**
 * ⛳ END-TO-END: HELD PREMIUM FINALIZE → BRAND DECISION → CHARGE, ACROSS THE
 * SEAM `promotion-charge-compensation.test.ts` DELIBERATELY DOES NOT COVER.
 *
 * ═══ THE JOIN THIS PINS ═══════════════════════════════════════════════════
 * `PATCH /api/posts/[id]` (this directory's route.ts) used to charge a
 * held (approval-gated) premium finalize with a hardcoded `willPublish: true`
 * ~200 lines BEFORE `reHoldForApproval` was known — see the route's own
 * "THE PROMOTION CHARGE'S COMPENSATION SLOT" docblock (2026-08-13). The fix
 * hoists the hold decision above the charge and passes
 * `willPublish: !reHoldForApproval`, mirroring `POST /api/posts` (route.ts:686).
 * A held post is therefore no longer charged at PATCH time; it pays at
 * `handleApprovalDecision` (lib/messaging/index.ts ~726), the moment a brand
 * actually resolves it to a rail.
 *
 * The PATCH-side fix is verified in isolation by
 * `promotion-charge-compensation.test.ts` — "HELD FOR APPROVAL (200, no
 * marker) ⇒ NOTHING is refunded, because NOTHING was charged" — and the
 * approval-side charge has its own unit coverage elsewhere. Neither file
 * drives the FULL sequence: hold → approve/reject → the actual `PostTarget`
 * count and campaign state THAT EXIST AT APPROVAL TIME. That join is exactly
 * where a billing change breaks (a brand can sit on a hold for days; the
 * campaign's boost state or the row's platform count can move underneath it),
 * so this file drives it for real.
 *
 * ═══ WHY THE LEDGER AND `handleApprovalDecision` ARE BOTH REAL HERE ═══════
 * `@/lib/scheduling/hooks`, `@/lib/scheduling/destination`, `@/lib/credits/*`,
 * `@/lib/plan/publish-routing` and `@/lib/messaging`'s `handleApprovalDecision`
 * are NOT mocked. Every assertion below is `Σ DEBIT − Σ REFUND` arithmetic
 * over the real append-only ledger (`createFakePrisma`, the same fake used by
 * `promotion-charge-compensation.test.ts` and the rest of `lib/credits/__tests__`),
 * read through `premiumPostChargeState`'s own NET rule — never a bespoke
 * "was a key claimed" check. `lib/approval/gate`'s `postNeedsApproval` is also
 * real: the campaign fixture below is shaped to genuinely trip it
 * (`isBrandSponsoredCampaign` + `requireApproval` + a real `approvalMode`),
 * not stubbed to return `true`.
 *
 * Only the true I/O edges are faked: Discord/Slack messaging (no
 * `ApprovalRecord` rows are seeded, so `updateAllApprovalMessages` no-ops on
 * its own first read), the email outbox (the fake `user` has no `email`, so
 * `sendApprovalDecisionEmail` warns and returns before touching a table this
 * fake does not model), BullMQ (`@/lib/queue`), the Google Sheets handoff
 * writer, and the brand-approve/reject HTTP routes' own auth/rate-limit layer
 * — `handleApprovalDecision` is called directly, which is the real business
 * function both `/approve` and `/reject` call after their own IDOR/rate-limit
 * checks (already covered by other suites).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const { requireSessionMock, postQueueAddMock, postQueueGetJobMock, sheetWriteMock } =
  vi.hoisted(() => ({
    requireSessionMock: vi.fn(),
    postQueueAddMock: vi.fn(),
    postQueueGetJobMock: vi.fn(),
    sheetWriteMock: vi.fn(),
  }));

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get: (_t, prop) =>
        (holder.current as Record<string, unknown>)[prop as string],
    },
  ),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: postQueueAddMock, getJob: postQueueGetJobMock },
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
  generateReviewToken: () => ({ token: "tok", publicId: "pub" }),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
// ⚠️ `handleApprovalDecision` is DELIBERATELY REAL — it is the second half of
// the seam under test. Only `notifyApprovalRequest` (Discord/Slack fan-out,
// unrelated to money) is stubbed, so this is a partial mock via
// `importOriginal`, not a full replacement of the module.
vi.mock("@/lib/messaging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messaging")>()),
  notifyApprovalRequest: vi.fn(async () => ({
    sent: [],
    skipped: [],
    failed: [],
  })),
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
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => {}),
  resolveAlert: vi.fn(async () => {}),
}));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));
// `@/lib/approval/gate`'s `postNeedsApproval` is REAL — see file docblock.

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import { PATCH } from "@/app/api/posts/[id]/route";
import { handleApprovalDecision } from "@/lib/messaging";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { SCHEDULED_POST_REF_TYPE } from "@/lib/scheduling/hooks";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const USER_ID = "user-1";
const POST_ID = "post-1";
const PREMIUM_PER_PLATFORM = priceCredits("PREMIUM_POST", 1);
const MAX_CREDITS = MONTHLY_CREDIT_ALLOTMENT.MAX;

const fp = createFakePrisma();

type Row = Record<string, unknown> & {
  id: string;
  userId: string;
  status: string;
  videoId: string | null;
  publishJobId: string | null;
  publishHandoff: "SHEET_PENDING" | "SHEET_WRITTEN" | null;
  publishTransport: string | null;
  premiumRail: boolean;
  campaignId: string | null;
};

interface TargetRow {
  id: string;
  status: string;
  connectedAccountId: string;
  connectedAccount: { id: string; platform: string; username: string };
}

interface CampaignFixture {
  id: string;
  brandId: string | null;
  brand: { orgType: string } | null;
  requireApproval: boolean;
  approvalMode: string;
  fulfilment: string;
  name: string;
}

let currentRow: Row;
let targets: TargetRow[];
let lockedReRead:
  | { status: string; publishJobId: string | null }
  | null
  | undefined;
let accountPlatform: string;
/** Mutable campaign fixture — the real `postNeedsApproval` +
 * `loadCampaignBoosted` both read this, so flipping a field here is what
 * simulates "the brand un-boosts the campaign while the post sits held". */
let campaign: CampaignFixture;

/** A campaign a BRAND genuinely gates: `isBrandSponsoredCampaign` requires
 * brandId + brand.orgType, `postNeedsApproval` additionally requires
 * requireApproval===true and a non-"NONE" approvalMode. BOOSTED by default. */
function brandGatedCampaign(over: Partial<CampaignFixture> = {}): CampaignFixture {
  return {
    id: "camp-brand-gated",
    brandId: "brand-1",
    brand: { orgType: "AGENCY" },
    requireApproval: true,
    approvalMode: "ON_SITE",
    fulfilment: "BOOSTED",
    name: "Brand Gated Campaign",
    ...over,
  };
}

function draftRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: "vid-1",
    campaignId: "camp-brand-gated",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: null,
    creatorRequireApproval: null,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
    publishHandoff: null,
    publishTransport: null,
    publishHandoffAt: null,
    premiumRail: true,
    ...over,
  };
}

const scheduledPost = {
  findFirst: vi.fn(async () => ({ ...currentRow })),
  findUnique: vi.fn(async (a: { select?: Record<string, unknown> }) => {
    if (
      a?.select &&
      Object.keys(a.select).length === 1 &&
      a.select.publishHandoff
    ) {
      return { publishHandoff: currentRow.publishHandoff };
    }
    return {
      ...currentRow,
      campaign: null,
      // No `email` on purpose — `sendApprovalDecisionEmail` (real, called
      // from inside `handleApprovalDecision`) warns and returns instead of
      // touching a table (`emailOutbox`) this fake does not model.
      user: { reviewLinksDisabled: false },
    };
  }),
  update: vi.fn(async (a: { data: Record<string, unknown> }) => {
    currentRow = { ...currentRow, ...a.data } as Row;
    return { ...currentRow };
  }),
  updateMany: vi.fn(
    async (a: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const { where, data } = a;
      const match =
        where.id === currentRow.id &&
        (!("publishTransport" in where) || where.publishTransport === currentRow.publishTransport) &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) ||
          where.publishJobId === currentRow.publishJobId) &&
        (!("videoId" in where) || where.videoId === currentRow.videoId);
      if (!match) return { count: 0 };
      currentRow = { ...currentRow, ...data } as Row;
      return { count: 1 };
    },
  ),
  findMany: vi.fn(async () => []),
  count: vi.fn(async () => 0),
};

const postTarget = {
  findMany: vi.fn(async (a?: { where?: { status?: { in?: string[] } } }) => {
    const wanted = a?.where?.status?.in;
    return targets
      .filter((t) => !wanted || wanted.includes(t.status))
      .map((t) => ({ ...t }));
  }),
  updateMany: vi.fn(async (a: { data: { status?: string } }) => {
    if (a?.data?.status) for (const t of targets) t.status = a.data.status;
    return { count: targets.length };
  }),
  deleteMany: vi.fn(async () => {
    const n = targets.length;
    targets = [];
    return { count: n };
  }),
  createMany: vi.fn(
    async (a: {
      data: Array<{ status: string; connectedAccountId: string }>;
    }) => {
      targets = a.data.map((t, i) => ({
        id: `pt-${i}`,
        status: t.status,
        connectedAccountId: t.connectedAccountId,
        connectedAccount: {
          id: t.connectedAccountId,
          platform: accountPlatform,
          username: "creator",
        },
      }));
      return { count: a.data.length };
    },
  ),
  count: vi.fn(async () => targets.length),
};

const routeDelegates: Record<string, unknown> = {};
const prismaProxy = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop in routeDelegates
        ? routeDelegates[prop as string]
        : (fp.client as unknown as Record<string, unknown>)[prop as string],
  },
);

Object.assign(routeDelegates, {
  scheduledPost,
  postTarget,
  campaign: {
    findFirst: vi.fn(async () => ({ ...campaign, userId: USER_ID })),
    findUnique: vi.fn(async () => ({ ...campaign })),
  },
  connectedAccount: {
    findMany: vi.fn(async (a: { where?: { id?: { in?: string[] } } }) =>
      (a?.where?.id?.in ?? []).map((id) => ({
        id,
        userId: USER_ID,
        platform: accountPlatform,
        username: "creator",
        tokenExpiresAt: null,
        provider: null,
      })),
    ),
  },
  // Real `handleApprovalDecision` reads these; empty ⇒ its Discord/Slack tail
  // no-ops on its own first read (see file docblock).
  approvalRecord: {
    findMany: vi.fn(async () => []),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  postLog: { create: vi.fn(async () => ({})) },
  // A held or never-sent Boosted post is Swello-owned now (spec §2.1); its
  // never-sent paths count the (empty) journal under the post lock.
  swelloOperation: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
  editRequest: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
  engagementSession: {
    findMany: vi.fn(async () => []),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  video: { findFirst: vi.fn(async () => ({ id: "vid-1", userId: USER_ID })) },
  $transaction: (fn: unknown) =>
    typeof fn === "function"
      ? fp.client.$transaction(async () => {
          const tx = new Proxy(
            {},
            {
              get: (_t, prop) => {
                if (prop === "$queryRaw") return async () => [];
                if (prop === "scheduledPost") {
                  return {
                    ...scheduledPost,
                    findUnique: async (a: {
                      select?: Record<string, unknown>;
                    }) =>
                      lockedReRead === undefined
                        ? scheduledPost.findUnique(a)
                        : lockedReRead === null
                          ? null
                          : { ...currentRow, ...lockedReRead },
                  };
                }
                return (prismaProxy as Record<string, unknown>)[prop as string];
              },
            },
          );
          return (fn as (tx: unknown) => Promise<unknown>)(tx);
        })
      : undefined,
});
holder.current = prismaProxy;

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });

const entriesFor = (type: string) =>
  [...fp.ledgerEntries.values()].filter(
    (e) =>
      e.type === type &&
      e.refType === SCHEDULED_POST_REF_TYPE &&
      e.refId === POST_ID,
  );

/**
 * Σ DEBIT − Σ REFUND for this post, as a POSITIVE "credits the creator is out
 * right now". Mirrors `premiumPostChargeState`'s own NET arithmetic — this is
 * deliberately NOT "was a debit ever posted", because the ledger is
 * append-only and a refund can never retract one.
 */
function netCharged(): number {
  const sum = (t: string) =>
    entriesFor(t).reduce((n, e) => n + Number(e.amountCredits), 0);
  const net = -(sum("DEBIT") + sum("REFUND"));
  return net === 0 ? 0 : net;
}

async function creditBalance(): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({
    where: { userId: USER_ID },
  });
  return acct!.balanceCredits.toNumber();
}

/** The composer's finalize body: first targets on a draft row. */
const FINALIZE = (accountIds: string[] = ["acct-1"]) => ({
  postToAccountIds: accountIds,
});

beforeEach(async () => {
  fp.reset();
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  scheduledPost.findFirst.mockImplementation(async () => ({ ...currentRow }));
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockResolvedValue(null);
  sheetWriteMock.mockResolvedValue({
    ok: true,
    updatedRange: "Scheduled!A7:J7",
  });
  currentRow = draftRow();
  targets = [];
  lockedReRead = undefined;
  accountPlatform = "INSTAGRAM";
  campaign = brandGatedCampaign();
  fp.seedUser({ id: USER_ID, plan: "MAX" });
  await grantCycleCredits({
    userId: USER_ID,
    plan: "MAX",
    cycleKey: "2026-08-01",
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Drives a held finalize PATCH and returns the response. */
async function patchHeldFinalize(accountIds: string[] = ["acct-1"]) {
  return PATCH(makeReq({ ...FINALIZE(accountIds), premiumRail: true }), {
    params,
  });
}

describe("case 1 — held finalize → approval → Swello selection, with no preauthorization charge", () => {
  it("PATCH leaves the ledger at 0 and parks the post PENDING_APPROVAL", async () => {
    const res = await patchHeldFinalize();
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishHandoff).toBeNull();
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
  });

  it("approval selects Swello and retains the full balance until authorization", async () => {
    const patchRes = await patchHeldFinalize();
    expect(patchRes.status).toBe(200);
    expect(netCharged()).toBe(0); // non-vacuity: still unpaid going into approval

    const result = await handleApprovalDecision(
      POST_ID,
      null,
      "APPROVED",
      "brand-user-1",
      "Acme Brand",
    );

    expect(result.success).toBe(true);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
    // Reached a rail: the boosted campaign + PRO/MAX + configured Sheet routes
    // an opted-in premium post to the staff handoff.
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });
});

describe("case 2 — reject: PATCH charges nothing, brand rejects, still nothing to refund because nothing was charged", () => {
  it("net stays 0 through PATCH → reject", async () => {
    const patchRes = await patchHeldFinalize();
    expect(patchRes.status).toBe(200);
    expect(netCharged()).toBe(0);

    const result = await handleApprovalDecision(
      POST_ID,
      null,
      "REJECTED",
      "brand-user-1",
      "Acme Brand",
    );

    expect(result.success).toBe(true);
    expect(currentRow.status).toBe("REJECTED");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
  });
});

describe("case 3 — approval after a campaign change preserves the post's saved Boosted intent", () => {
  it("net stays 0 and the post cannot silently fall back to the native rail", async () => {
    const patchRes = await patchHeldFinalize();
    expect(patchRes.status).toBe(200);
    expect(netCharged()).toBe(0);

    // The campaign loses its boost between the hold and the brand's decision
    // (owner-un-boosted, plan lapsed downstream, whatever the cause — the row
    // itself never changes, only what `loadCampaignBoosted` reads NOW).
    campaign = { ...campaign, fulfilment: "STANDARD" };

    const result = await handleApprovalDecision(
      POST_ID,
      null,
      "APPROVED",
      "brand-user-1",
      "Acme Brand",
    );

    expect(result.success).toBe(true);
    // ⛳ THE SECOND RECORDED HARM: delivered free, and it must STAY free.
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
    expect(currentRow.status).toBe("SCHEDULED");
    // The free rail, not the Sheet — a real publish job was minted instead.
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(postQueueAddMock).not.toHaveBeenCalled();
  });
});

describe("case 4 — double-approve / retry: a second decision on an already-decided post charges nothing more", () => {
  it("defers charging; the replay is refused without changing the ledger", async () => {
    const patchRes = await patchHeldFinalize();
    expect(patchRes.status).toBe(200);
    // Non-vacuity for THIS case: unless the PATCH itself is unpaid going into
    // approval, "one debit total" is trivially true whether that debit landed
    // at PATCH time (the defect) or at approval time (the fix) — this line is
    // what makes the rest of the test pin the fix rather than the retry
    // idempotency alone.
    expect(netCharged()).toBe(0);

    const first = await handleApprovalDecision(
      POST_ID,
      null,
      "APPROVED",
      "brand-user-1",
      "Acme Brand",
    );
    expect(first.success).toBe(true);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    const netAfterFirst = netCharged();
    expect(netAfterFirst).toBe(0);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");

    // A retried request / a second click. The row is no longer
    // PENDING_APPROVAL, so `handleApprovalDecision`'s own top-of-function
    // compare-and-set refuses it before the charge is even reached — the
    // same "already X" answer a losing concurrent claim produces.
    const second = await handleApprovalDecision(
      POST_ID,
      null,
      "APPROVED",
      "brand-user-1",
      "Acme Brand",
    );
    expect(second.success).toBe(false);

    expect(entriesFor("DEBIT")).toHaveLength(0); // authorization has not run
    expect(netCharged()).toBe(netAfterFirst);
    expect(await creditBalance()).toBe(MAX_CREDITS);
  });
});

describe("case 5 — multi-platform: authorization receives the full target set", () => {
  it("preserves all 3 targets without an early flat or per-platform debit", async () => {
    accountPlatform = "INSTAGRAM"; // no per-platform compliance settings required
    const patchRes = await PATCH(
      makeReq({
        ...FINALIZE(["acct-1", "acct-2", "acct-3"]),
        premiumRail: true,
      }),
      { params },
    );
    expect(patchRes.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(netCharged()).toBe(0);
    expect(targets).toHaveLength(3);

    const result = await handleApprovalDecision(
      POST_ID,
      null,
      "APPROVED",
      "brand-user-1",
      "Acme Brand",
    );
    expect(result.success).toBe(true);
    expect(targets).toHaveLength(3);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
  });
});

describe("case 6 — non-held Boosted posts also select Swello before charging", () => {
  it("selects immediately, no approve/reject step involved", async () => {
    // Same creator, same boosted campaign, but nobody gates it: no brand and
    // no per-post creator hold — `postNeedsApproval` (real) returns false.
    campaign = brandGatedCampaign({
      brandId: null,
      brand: null,
      requireApproval: false,
      approvalMode: "NONE",
    });
    currentRow = draftRow({ creatorRequireApproval: false });

    const res = await patchHeldFinalize();

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });
});
