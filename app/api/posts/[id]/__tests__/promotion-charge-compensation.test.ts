/**
 * ⛳ CHARGED ON THE PROMOTION PATH, THEN THROWN OUT OF THE HANDLER — the
 * overcharge mirror of `lib/scheduling/__tests__/unplaceable-post-refund.test.ts`.
 *
 * ═══ THE DEFECT THIS PINS ══════════════════════════════════════════════════
 * `PATCH /api/posts/[id]` takes the PREMIUM_POST charge at the promotion seam
 * (`recordScheduledPostPublishable`, ~route.ts:2221). No `tx` is threaded there,
 * so `debitCredits` opens and COMMITS its own transaction — the credit is spent
 * from that instant.
 *
 * The handoff marker (`SHEET_HANDOFF_CLAIM_DATA`, the `jobCas` at ~route.ts:4149)
 * is written ~1,930 lines later, and between the two the handler can leave by
 * SEVENTEEN handler-level error returns — the brand-release 403, three
 * managed-snap conflicts, the parent CAS 409 and its 404, three TikTok
 * compliance 400s, the retarget transaction's 409 and 404, the settings-only
 * 400, the re-hold 409 and 404, and the release-from-hold 402/404/409 — plus
 * anything that throws. Every one of them answered an error to a creator whose
 * credits had already moved, on a post that reached NEITHER rail, with no
 * compensation anywhere on the path: `refundUnplaceableScheduledPost` fires at
 * the ENQUEUE seam, which none of these returns reach.
 *
 * The five below are a REPRESENTATIVE sample, one per distinct mechanism (a
 * validation loop, a locked-transaction CAS, a row that vanished, the parent
 * CAS, the settings-only path). They are not the guarantee — the receipt seam
 * at the export is, which is why it is armed once rather than at each `return`.
 *
 * ═══ WHY THE LEDGER IS REAL HERE AND MOCKED IN `patch-premium-rail.test.ts` ══
 * That file stubs the charge seam to inspect the INTENT it receives. This one
 * asks a money question — "is the creator net-charged for a post on no rail" —
 * and a stubbed charge cannot answer it. So `@/lib/scheduling/hooks` is NOT
 * mocked: the real charge, the real NET `premiumPostChargeState`, the real
 * `refundUnplaceableScheduledPost` and the real append-only ledger
 * (`createFakePrisma`) all run, and every assertion below is
 * `Σ DEBIT − Σ REFUND` arithmetic over that ledger.
 *
 * ═══ BOTH DIRECTIONS ARE PINNED, DELIBERATELY ══════════════════════════════
 * "reached no rail ⇒ compensate" is only half. `describe("the guard's guard")`
 * asserts the other half — a post that DID reach the Sheet must KEEP its
 * charge. A fix that refunds whenever the marker is absent satisfies the first
 * half and re-opens the free-premium-post hole that
 * `refundUnplaceableScheduledPost`'s `publishHandoff` gate was added to close.
 *
 * ⚠️ THE HELD POST IS NO LONGER AN INSTANCE OF THAT (2026-08-13). It used to be
 * listed here as "charged on purpose, keeps its charge" — which was the money
 * defect `describe("defect 2 …")` at the foot of this file records. A held post
 * is now never charged by this handler at all (`willPublish: !reHoldForApproval`),
 * so there is nothing for settlement to protect: it pays at
 * `handleApprovalDecision`, against the rail that is real by then.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  postQueueAddMock,
  postQueueGetJobMock,
  enqueuePostReminderMock,
  sheetWriteMock,
  postNeedsApprovalMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  postQueueAddMock: vi.fn(),
  postQueueGetJobMock: vi.fn(),
  enqueuePostReminderMock: vi.fn(),
  sheetWriteMock: vi.fn(),
  postNeedsApprovalMock: vi.fn(),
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
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({
    sent: [],
    skipped: [],
    failed: [],
  })),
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
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => {}),
  resolveAlert: vi.fn(async () => {}),
}));
// These cases reach later Sheet writes after a confirmed-unanswered read.
vi.mock("@/lib/sheets/client", () => ({ getHandoffAccessToken: async () => ({ ok: true, value: "test-token" }) }));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  fetchHandoffSheetRows: async () => ({ ok: true, value: [] }),
  writeScheduledPostToHandoffSheet: (id: string) => sheetWriteMock(id),
}));
vi.mock("@/lib/approval/gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/approval/gate")>()),
  postNeedsApproval: (...a: unknown[]) => postNeedsApprovalMock(...a),
}));
// ⚠️ `@/lib/scheduling/hooks`, `@/lib/scheduling/destination`, `@/lib/credits/*`
// and `@/lib/plan` are all DELIBERATELY REAL — they are the money path under
// test. Mocking any of them would make every assertion below vacuous.

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import { PATCH } from "@/app/api/posts/[id]/route";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { SCHEDULED_POST_REF_TYPE, recordScheduledPostPublishable } from "@/lib/scheduling/hooks";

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
};

interface TargetRow {
  swelloUseAccountDefaults?: boolean | null;
  igFacebookCrosspost?: boolean | null;
  id: string;
  status: string;
  connectedAccountId: string;
  connectedAccount: { id: string; platform: string; username: string };
}

let currentRow: Row;
/** The post's `PostTarget` rows — STATEFUL, because the retarget CAS and the
 *  settings-only path both turn on their statuses. */
let targets: TargetRow[];
/**
 * What the retarget / re-hold transactions see when they re-read the parent
 * UNDER the `SELECT … FOR UPDATE` lock. `null` models the row being deleted;
 * anything else models a concurrent writer having moved it.
 */
let lockedReRead:
  | { status: string; publishJobId: string | null;
}
  | null
  | undefined;
/** The platform every requested `connectedAccount` resolves to. */
let accountPlatform: string;

function draftRow(over: Partial<Row> = {}): Row {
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
    // The refund's rail gate selects ONLY `publishHandoff`, and it must read the
    // COMMITTED row — the same row every other read here sees.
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
  // Honours `where.status.in` — the retarget/re-hold transactions refuse on a
  // LIVE target, so a findMany that ignored the filter would 409 every test.
  findMany: vi.fn(async (a?: { where?: { status?: { in?: string[] }; swelloUseAccountDefaults?: boolean; OR?: Array<{ swelloUseAccountDefaults?: boolean; igFacebookCrosspost?: { not: null } }> } }) => {
    const wanted = a?.where?.status?.in;
    return targets
      .filter((t) => !wanted || wanted.includes(t.status))
      .filter((t) => a?.where?.swelloUseAccountDefaults === undefined || t.swelloUseAccountDefaults === a.where.swelloUseAccountDefaults)
      // Prisma's OR now includes explicit Instagram false AND true; missing
      // fixture columns model database NULL, never an explicit choice.
      .filter((t) => !a?.where?.OR || a.where.OR.some(clause =>
        (clause.swelloUseAccountDefaults === undefined || t.swelloUseAccountDefaults === clause.swelloUseAccountDefaults) &&
        (clause.igFacebookCrosspost === undefined || (t.igFacebookCrosspost ?? null) !== clause.igFacebookCrosspost.not),
      ))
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

/**
 * The route surface, laid over the fake credit client. Anything the route asks
 * for that is NOT modelled here (creditAccount, creditLedgerEntry, the kill
 * switch, `$executeRaw`) falls through to the REAL in-memory ledger.
 */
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
    findFirst: vi.fn(async () => ({
      id: "camp-boosted",
      userId: USER_ID,
      brandId: null,
      fulfilment: "BOOSTED",
    })),
    findUnique: vi.fn(async () => ({
      id: "camp-boosted",
      brandId: null,
      requireApproval: false,
      approvalMode: "NONE",
      fulfilment: "BOOSTED",
      name: "Boosted",
    })),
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
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts), hit at the draft→real
    // transition several cases here trigger via `videoId`. This suite is
    // about charge/compensation, so the gate is satisfied by default.
    count: vi.fn(async () => 1),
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
  // The route's interactive transactions get the SAME merged surface, wrapped in
  // the fake ledger's own `$transaction` so advisory-lock scoping stays real.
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
                    // The locked re-read is the CAS these transactions turn on.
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
 * Σ DEBIT − Σ REFUND for this post, as a POSITIVE "credits the creator is out".
 * `amountCredits` is signed on the ledger (a DEBIT is negative, a REFUND
 * positive), so the net movement is negated rather than subtracted — which is
 * also why a refund can only ever bring this to 0, never below: the ledger is
 * append-only and `refundCredits` is bounded by Σ DEBIT for the reference.
 */
function netCharged(): number {
  const sum = (t: string) =>
    entriesFor(t).reduce((n, e) => n + Number(e.amountCredits), 0);
  const net = -(sum("DEBIT") + sum("REFUND"));
  // A fully-compensated post nets `-0` here, and `Object.is(-0, 0)` is false —
  // normalise so `toBe(0)` means "settled" rather than failing on a sign bit.
  return net === 0 ? 0 : net;
}

/** The composer's finalize body: first targets on a draft row. */
const FINALIZE = { postToAccountIds: ["acct-1"] };

beforeEach(async () => {
  fp.reset();
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  // ⚠️ `postNeedsApproval` is SYNCHRONOUS. `mockResolvedValue` would return a
  // PROMISE, which is truthy, and every test here would silently run the
  // HELD path — the marker would never land and the hold guard below would
  // pass vacuously.
  postNeedsApprovalMock.mockReturnValue(false);
  // `vi.clearAllMocks()` clears CALLS, not implementations, so the per-test
  // `mockImplementation` overrides below must be re-seeded here or they leak
  // into every later test in the file.
  scheduledPost.findFirst.mockImplementation(async () => ({ ...currentRow }));
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockResolvedValue(null);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  sheetWriteMock.mockResolvedValue({
    ok: true,
    updatedRange: "Scheduled!A7:J7",
  });
  currentRow = draftRow();
  targets = [];
  lockedReRead = undefined;
  accountPlatform = "INSTAGRAM";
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

/**
 * NON-VACUITY ANCHOR. Every test below claims "the charge committed, THEN the
 * handler left". If the charge never committed — a mis-seeded plan, an
 * unconfigured Sheet, a non-boosted campaign — all of them would pass while
 * asserting nothing. This is the case that would go red first.
 */
it("ANCHOR: new Boosted promotion selects Swello and defers its debit to authorization", async () => {
  const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
    params,
  });
  expect(res.status).toBe(200);
  expect(entriesFor("DEBIT")).toHaveLength(0);
  expect(netCharged()).toBe(0);
  expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
});

describe("validation and CAS failures before Swello authorization never debit", () => {
  /** Every case asserts the same three facts, so a partial fix cannot pass. */
  async function expectCompensated(
    res: Response,
    opts: { expectJob?: string | null } = {},
  ) {
    expect(res.status).toBeGreaterThanOrEqual(400);
    // New Boosted requests cannot debit before all validation and authorization.
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    // Neither rail was reached BY THIS REQUEST. (`expectJob` names a job a
    // CONCURRENT writer owns — this handler still minted nothing.)
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBe(opts.expectJob ?? null);
    // ⛳ THE DEFECT: net-charged for a post nothing will deliver.
    expect(netCharged()).toBe(0);
    const acct = await fp.client.creditAccount.findUnique({
      where: { userId: USER_ID },
    });
    expect(acct!.balanceCredits.toNumber()).toBe(MAX_CREDITS);
  }

  it("TikTok compliance 400 (route.ts:~3024) — settings missing for a TIKTOK target", async () => {
    accountPlatform = "TIKTOK";
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    await expectCompensated(res);
  });

  it("retarget CAS 409 (route.ts:~3291) — a newer publish job owns the row", async () => {
    lockedReRead = { status: "SCHEDULED", publishJobId: "post-1-newer" };
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    await expectCompensated(res);
  });

  it("a transport conflict before authorization leaves no debit or refund receipt", async () => {
    const { PostTransportOwnedError } = await import("@/lib/swello/post-mutation-policy");
    scheduledPost.update.mockImplementationOnce(async () => { throw new PostTransportOwnedError(); });
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(res.status).toBe(409);
    await expectCompensated(res);
  });

  it("a row deleted before promotion is refused before any charge", async () => {
    lockedReRead = null;
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(409);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("parent CAS 409 (route.ts:~2941) — the gains-video promotion, no retarget", async () => {
    // The OTHER promotion shape: a targeted row with no video receiving one.
    // `postToAccountIds` is absent, so this takes the plain parent-write branch.
    currentRow = draftRow({ videoId: null });
    targets = [
      {
        id: "pt-1",
        status: "SCHEDULED",
        connectedAccountId: "acct-1",
        connectedAccount: {
          id: "acct-1",
          platform: "INSTAGRAM",
          username: "creator",
        },
      },
    ];
    // A concurrent publish claimed the row between the top-of-handler read and
    // the compare-and-set, so `updateMany` matches 0 rows. The handler's `post`
    // is the STALE snapshot; the store has moved on.
    const stale = { ...currentRow };
    scheduledPost.findFirst.mockImplementation(async () => stale);
    currentRow = { ...currentRow, publishJobId: "post-1-concurrent" } as Row;
    const res = await PATCH(makeReq({ videoId: "vid-1" }), { params });
    await expectCompensated(res, { expectJob: "post-1-concurrent" });
  });

  it("settings-only TikTok 400 (route.ts:~3348) — the gains-video promotion", async () => {
    currentRow = draftRow({ videoId: null });
    accountPlatform = "TIKTOK";
    targets = [
      {
        id: "pt-1",
        status: "SCHEDULED",
        connectedAccountId: "acct-1",
        connectedAccount: {
          id: "acct-1",
          platform: "TIKTOK",
          username: "creator",
        },
      },
    ];
    const res = await PATCH(
      makeReq({
        videoId: "vid-1",
        tiktokSettings: {
          "acct-1": {
            privacyLevel: "SELF_ONLY",
            allowComment: true,
            allowDuet: true,
            allowStitch: true,
            isBrandOrganic: false,
            isBrandedContent: true,
            disclosureEnabled: true,
          },
        },
      }),
      { params },
    );
    await expectCompensated(res);
  });
});

describe("the guard's guard — a post that DID reach a rail keeps its charge", () => {
  it("Swello selection without authorization neither debits nor refunds", async () => {
    // The straight-through finalize. `SHEET_HANDOFF_CLAIM_DATA` is on the row and
    // the partner will deliver it, so a refund here is a free premium post —
    // exactly the hole `refundUnplaceableScheduledPost`'s row gate closed.
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("a 4xx AFTER the marker landed still refunds NOTHING", async () => {
    // A refund keyed on "the request failed" alone would fire here. The row is on
    // the Sheet rail; the discriminator has to be the ROW, not the status code.
    currentRow = draftRow({ publishHandoff: "SHEET_PENDING" });
    // A real historical debit makes the no-refund guard non-vacuous.
    await recordScheduledPostPublishable({ origin: "CREATOR_DRAFT", userId: USER_ID,
      campaignId: "camp-boosted", campaignBoosted: true, premiumRail: true, plan: "MAX",
      hasVideo: true, hasTargets: true, willPublish: true, targetCount: 1 }, POST_ID, "EXTERNAL_SHEET");
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
    accountPlatform = "TIKTOK";
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
  });

  it("HELD FOR APPROVAL (200, no marker) ⇒ NOTHING is refunded, because NOTHING was charged", async () => {
    // ⛔ THE SHARPEST GUARD, AND ITS PREMISE WAS THE BUG (2026-08-13).
    //
    // This case used to assert that a held draft-finalize is charged HERE and
    // keeps its charge. That is what `willPublish: true` made happen, and it is
    // the money defect `describe("approval-gated premium…")` below records: the
    // hold was not even RESOLVED until ~200 lines after the charge, so the
    // charge could not have known. `willPublish: !reHoldForApproval` now says
    // what the create route has always said — a held post has no destination
    // yet, so there is no rail to bill for.
    //
    // The guard the case exists for is UNCHANGED and, if anything, stronger: a
    // held post must still come out of this handler with the creator NOT down
    // any credits. It gets there by never charging rather than by charging and
    // then declining to refund, which means an approval that never arrives (a
    // rejection) can no longer strand a debit with no refund path.
    postNeedsApprovalMock.mockReturnValue(true);
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishHandoff).toBeNull();
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });
});

/**
 * ⛳ THE RECORDED DEFECT: a `gainsVideo` PATCH — a targeted, SCHEDULED row
 * receiving its first video, WITHOUT `postToAccountIds` — charges the
 * promotion (same seam as every case above) and returns 200 (nothing failed,
 * nothing is held for approval), so `settlePromotionCharge` never runs
 * (`!res.ok` is false) and the "guard's guard" correctly leaves the charge in
 * place. But `effectiveScheduledAt` is populated by a fallback
 * (`route.ts` ~2993, "if (updated.status === SCHEDULED && ... === undefined)")
 * that sits INSIDE `if (postToAccountIds) { ... }` — and this shape never
 * sends `postToAccountIds` (its targets already exist). So `canEnqueue`
 * (`Boolean(effectiveScheduledAt)`) is false, NEITHER rail below it runs (no
 * `postQueue.add`, no Sheet handoff), and the row sits SCHEDULED with a video,
 * targets, and a real `scheduledAt` — paid for, and going nowhere. This is
 * not an overcharge (the ledger is net-correct) — it's a paid post parked
 * with no rail until `recoverOverdueScheduledPosts` eventually rescues it.
 *
 * This is the SAME shape as "parent CAS 409 (route.ts:~2941)" above, minus
 * the concurrent-writer stale read — the parent CAS succeeds normally here.
 */
describe("the recorded defect — a gains-video promotion succeeds (200) but reaches no rail", () => {
  function seedGainsVideoRow() {
    currentRow = draftRow({ videoId: null });
    targets = [
      {
        id: "pt-1",
        status: "SCHEDULED",
        connectedAccountId: "acct-1",
        connectedAccount: {
          id: "acct-1",
          platform: "INSTAGRAM",
          username: "creator",
        },
      },
    ];
  }

  it("selects Swello for the promotion without a preauthorization debit", async () => {
    seedGainsVideoRow();
    const res = await PATCH(makeReq({ videoId: "vid-1" }), { params });

    expect(res.status).toBe(200);
    // The charge committed and stays net-paid — this was never an overcharge.
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    // ⛳ THE ASSERTION THAT WAS RED PRE-FIX: a 200 with the charge committed
    // must mean the row reached SOME rail (a queued job or a Sheet handoff)
    // — never neither. Pre-fix this was `publishJobId: null, publishHandoff:
    // null` — a paid post on no rail.
    expect(
      currentRow.publishTransport === "SWELLO_PENDING",
    ).toBe(true);
  });

  it("does not charge twice — a second PATCH with no new video is a no-op on the ledger", async () => {
    seedGainsVideoRow();
    await PATCH(makeReq({ videoId: "vid-1" }), { params });
    expect(entriesFor("DEBIT")).toHaveLength(0);

    // The row already has its video (`gainsVideo` requires `post.videoId ==
    // null`), so a second, unrelated edit must not re-fire the promotion
    // charge — `publishJobId` is now non-null too, which alone would already
    // block `promotesToPublishable`'s `post.publishJobId == null` gate.
    const res2 = await PATCH(makeReq({ description: "tweaked caption" }), {
      params,
    });
    // ⬅️ 2026-10-16 (B5): 200, not 409. The row is Swello-selected but never
    // sent (no operation), so its caption is still Ripple's to change; the
    // next submit sends the new caption. Still no second charge.
    expect(res2.status).toBe(200);
    expect(currentRow.description).toBe("tweaked caption");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });
});

/**
 * ⛳ THE BOUNDARY INVARIANT (2026-08-13) — Codex correctly flagged that the
 * `gainsVideo` fix above patches exactly ONE of `canEnqueue`'s SEVEN
 * conditions (`Boolean(effectiveScheduledAt)`), and only for the shape that
 * was reported. `canEnqueue` (route.ts ~3782) is:
 *
 *   !isTutorialPost && !reHoldForApproval && !releaseFromHold &&
 *   Boolean(effectiveScheduledAt) &&
 *   (updated.status === "SCHEDULED" || isReschedule) &&
 *   Boolean(updated.videoId) &&
 *   (targetCount > 0)
 *
 * Every one of the other six is an untouched route to "charged, 200, no
 * rail" for a request shape nobody has hit yet. Rather than patch condition
 * 5, then 6, then 7 (the pattern that produced the `gainsVideo` bug in the
 * first place), settlement now runs on EVERY exit — see
 * `PromotionChargeReceipt` at the top of route.ts — and is a verified no-op
 * whenever the row actually reached a rail OR one of the three NAMED
 * mechanisms (`isTutorialPost`, `reHoldForApproval`, `releaseFromHold`) will
 * place it later.
 *
 * The test below is a DIFFERENT instance of the SAME class the `gainsVideo`
 * fix does not cover: condition 5 (`updated.status === "SCHEDULED" ||
 * isReschedule`). `gainsVideo` has no `post.status` precondition of its own
 * (only `post.videoId == null`), so a REJECTED row — never FAILED, so
 * `isReschedule` is false too — that gains its first video keeps
 * `updated.status === "REJECTED"` (nothing moves it), fails condition 5, and
 * — pre-boundary-fix — was charged, 200'd, and stranded exactly like the
 * recorded defect, except the a7a6e90a `gainsVideo` fallback (which is
 * itself gated on `updated.status === "SCHEDULED"`) does not reach it.
 */
describe("the boundary invariant — settlement runs on every exit, not just !res.ok (2026-08-13)", () => {
  it("gainsVideo on a REJECTED row: 200, no rail, no debit or refund", async () => {
    currentRow = draftRow({ status: "REJECTED", videoId: null });
    targets = [
      {
        id: "pt-1",
        status: "REJECTED",
        connectedAccountId: "acct-1",
        connectedAccount: {
          id: "acct-1",
          platform: "INSTAGRAM",
          username: "creator",
        },
      },
    ];
    const res = await PATCH(makeReq({ videoId: "vid-1" }), { params });

    expect(res.status).toBe(200);
    // An unready Boosted row is never authorized or charged.
    expect(entriesFor("DEBIT")).toHaveLength(0);
    // ...the row reached NEITHER rail (condition 5 of `canEnqueue` failed:
    // "REJECTED" is neither SCHEDULED nor a reschedule)...
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishHandoff).toBeNull();
    // ...and this is not a tutorial post, not held for approval, and not a
    // release — none of the three named deferrals apply, so the boundary
    // invariant must give the credits back rather than leave a paid,
    // railless post for the overdue sweep alone to find.
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    const acct = await fp.client.creditAccount.findUnique({
      where: { userId: USER_ID },
    });
    expect(acct!.balanceCredits.toNumber()).toBe(MAX_CREDITS);
  });

  it("an unready row's retry also leaves the ledger unchanged", async () => {
    currentRow = draftRow({ status: "REJECTED", videoId: null });
    targets = [
      {
        id: "pt-1",
        status: "REJECTED",
        connectedAccountId: "acct-1",
        connectedAccount: {
          id: "acct-1",
          platform: "INSTAGRAM",
          username: "creator",
        },
      },
    ];
    const res1 = await PATCH(makeReq({ videoId: "vid-1" }), { params });
    expect(res1.status).toBe(200);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);

    // The row is still REJECTED with a video now, so `gainsVideo` is false on
    // a retry (`post.videoId` is no longer null) — an unrelated edit must not
    // re-fire the promotion charge on a post that already net-refunded.
    const res2 = await PATCH(makeReq({ description: "tweaked caption" }), {
      params,
    });
    expect(res2.status).toBe(200);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });
});

/**
 * ⛳ THE THREE NAMED EXCEPTIONS — proof that the unconditional settlement
 * above does NOT reach into the legitimate deferrals `PromotionChargeReceipt`
 * carves out. Each names the mechanism that owns placement instead.
 */
describe("the three legitimate deferrals stay untouched under unconditional settlement (2026-08-13)", () => {
  it("isTutorialPost: never even reaches the charge — zero ledger entries, no rail", async () => {
    // `isExistingTutorialPost` (route.ts ~1239) 403s a tutorial post BEFORE the
    // promotion charge for any edit that could make it real (videoId,
    // postToAccountIds, scheduledAt, status). The receipt is never armed —
    // `canEnqueue`'s own `!isTutorialPost` gate is defence-in-depth for a
    // charge that structurally cannot happen through this seam.
    currentRow = draftRow({
      description: "[Tutorial] Demo",
      videoId: null,
      status: "SCHEDULED",
    });
    targets = [];
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(403);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
  });

  it("reHoldForApproval: nothing is charged AND nothing is refunded — the ledger is untouched", async () => {
    // Same shape as the "guard's guard" HELD case above, run again here to pin
    // it against THIS change specifically: unconditional settlement must not
    // manufacture a REFUND for a post that never had a DEBIT. Both counts are
    // asserted because a fix that refunded here would leave the ledger net-0
    // too — and net-0 by DEBIT+REFUND is a different, worse thing than net-0 by
    // never touching the credit tables (it claims an idempotency key the later
    // `handleApprovalDecision` charge would then have to work around).
    postNeedsApprovalMock.mockReturnValue(true);
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("releaseFromHold: its OWN charge + placement (route.ts ~3444) survive settlement — no refund", async () => {
    // A PENDING_APPROVAL row, already carrying its video and targets (NOT
    // gaining anything — `promotesToPublishable` is false here, so the ONLY
    // charge in this request is the release block's own), moved off its
    // approval-gating campaign onto a non-approval one.
    currentRow = draftRow({
      status: "PENDING_APPROVAL",
      campaignId: "camp-held",
      videoId: "vid-1",
    });
    targets = [
      {
        id: "pt-1",
        status: "PENDING_APPROVAL",
        connectedAccountId: "acct-1",
        connectedAccount: {
          id: "acct-1",
          platform: "INSTAGRAM",
          username: "creator",
        },
      },
    ];
    const res = await PATCH(makeReq({ campaignId: "camp-boosted" }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    // Placed on the Sheet rail BY THE RELEASE BLOCK ITSELF, inside the same
    // locked transaction as its charge — see the docblock at route.ts
    // ~3295-3369.
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });
});

/**
 * ⛳ DEFECT 1 (2026-08-13 — MONEY): THE `[Tutorial] ` CAPTION ESCAPE HATCH.
 *
 * The handler asks "is this a tutorial post?" TWICE, of TWO DIFFERENT SOURCES:
 *
 *   route.ts ~1239  isExistingTutorialPost = post.description   … (PRE-write)
 *   route.ts ~3188  isTutorialPost         = updated.description … (POST-write)
 *
 * The first gates the CHARGE (`promotesToPublishable`). The second gated
 * ENQUEUE — and, until this fix, the SETTLEMENT RECEIPT. `patchSchema`'s
 * `description` is a bare `z.string().max(2200)` with no prefix validation, so
 * ONE request could make the two disagree:
 *
 *   PATCH { videoId, postToAccountIds: [a, b], premiumRail: true,
 *           description: "[Tutorial] my clip" }
 *
 * on a SCHEDULED, targetless, videoless draft under a boosted campaign.
 *   · `isExistingTutorialPost` reads the OLD caption → false → the tutorial 403
 *     never fires and `promotesToPublishable` holds → DEBITED, receipt armed;
 *   · the new caption is persisted;
 *   · `isTutorialPost` reads the NEW caption → true → `legitimatelyDeferred`,
 *     and `canEnqueue` is false, so the row reaches NO rail;
 *   · 200. `if (!res.ok || !receipt.legitimatelyDeferred)` is false on BOTH
 *     arms, so `settlePromotionCharge` never runs.
 *
 * Credits taken, no rail, no refund — and `recoverOverdueScheduledPosts` has no
 * tutorial exclusion, so the row is eventually republished on the FREE rail.
 * The true harm is not a stranded post: it is PAID PREMIUM, GOT FREE.
 *
 * Fixed on both halves. The BOUNDARY half (asserted below) refuses to let a
 * creator write a prefix the system owns, so the two sources can no longer
 * diverge at all. The RECEIPT half (route.ts ~3198) derives the exception from
 * `isExistingTutorialPost` — the same value the charge gate used — so the
 * invariant survives even if the boundary guard is ever relaxed.
 */
describe("defect 1 — a PATCH cannot mint a '[Tutorial] ' row it did not start as", () => {
  /** The attack, verbatim: promote a draft AND rename it in one request. */
  const ATTACK = {
    videoId: "vid-1",
    postToAccountIds: ["acct-1", "acct-2"],
    premiumRail: true,
    description: "[Tutorial] my clip",
  };

  function seedTargetlessVideolessDraft() {
    currentRow = draftRow({
      videoId: null,
      description: "Serum routine, take 3",
      status: "SCHEDULED",
    });
    targets = [];
  }

  it("the ledger never moves — no debit, no refund, no rail", async () => {
    seedTargetlessVideolessDraft();
    const res = await PATCH(makeReq(ATTACK), { params });

    // ⛳ THE MONEY CLAIM FIRST, because it is the claim. PRE-FIX this was
    // `DEBIT × 1`, `REFUND × 0`, `netCharged === 2 × PREMIUM_PER_PLATFORM` —
    // two platforms' worth of credits gone, on a 200, for a post on no rail.
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    const acct = await fp.client.creditAccount.findUnique({
      where: { userId: USER_ID },
    });
    expect(acct!.balanceCredits.toNumber()).toBe(MAX_CREDITS);

    // Neither rail — pre-fix this held too, which is what made it a LOSS
    // rather than an overcharge that some later placement would justify.
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishHandoff).toBeNull();

    // ⛳ RED PRE-FIX: this was a 200.
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringContaining("[Tutorial] "),
    });
    // Nothing was written either — the refusal lands before the parent write.
    expect(currentRow.videoId).toBeNull();
    expect(currentRow.description).toBe("Serum routine, take 3");
  });

  it("a retry of the same attack is still free — no charge accumulates", async () => {
    seedTargetlessVideolessDraft();
    await PATCH(makeReq(ATTACK), { params });
    const res2 = await PATCH(makeReq(ATTACK), { params });
    expect(res2.status).toBe(400);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("the identical request with an ordinary caption selects Swello without charging early", async () => {
    // Without this, the case above would pass on a handler that 400s
    // everything. It also pins that the guard is about the PREFIX and nothing
    // else — same body, same promotion, one word different.
    seedTargetlessVideolessDraft();
    const res = await PATCH(
      makeReq({ ...ATTACK, description: "my clip" }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(targets).toHaveLength(2);
    expect(
      currentRow.publishTransport === "SWELLO_PENDING",
    ).toBe(true);
  });

  it("a caption that merely CONTAINS the word is not the prefix, and is allowed", async () => {
    seedTargetlessVideolessDraft();
    const res = await PATCH(
      makeReq({ description: "a [Tutorial] on serums" }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(currentRow.description).toBe("a [Tutorial] on serums");
  });

  it("a GENUINE tutorial row keeping its own prefix still takes the 403, not the 400", async () => {
    // The pre-existing guard owns this case and its message is what the UI
    // shows. The new 400 must not shadow it.
    currentRow = draftRow({ description: "[Tutorial] Demo", videoId: null });
    targets = [];
    const res = await PATCH(
      makeReq({ ...FINALIZE, description: "[Tutorial] Demo edited" }),
      { params },
    );
    expect(res.status).toBe(403);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
  });
});

/**
 * ⛳ DEFECT 2 (2026-08-13 — MONEY): AN APPROVAL-GATED PREMIUM FINALIZE WAS
 * CHARGED BEFORE ANYONE ASKED WHETHER IT WAS BEING HELD.
 *
 * The promotion intent hardcoded `willPublish: true` and charged at route.ts
 * ~1877, while `reHoldForApproval` was not resolved until ~2094 — about 200
 * lines LATER. So a premium draft-finalize onto an approval-gated campaign was
 * DEBITED, landed PENDING_APPROVAL with no rail, and had its settlement
 * suppressed by `legitimatelyDeferred`. Then, either way the hold resolved:
 *
 *   · the brand REJECTS → the reject branch writes only `{ status: "REJECTED" }`.
 *     No refund path exists for a scheduled post outside
 *     `refundUnplaceableScheduledPost`, which this handler no longer owns by
 *     then. The creator paid for a post that goes nowhere, ever.
 *   · the brand APPROVES after the campaign is un-boosted or the plan lapses →
 *     the destination resolves `PUBLISH_QUEUE`, and
 *     `recordScheduledPostPublishable` returns at its FIRST line — without
 *     charging AND without refunding. Paid premium, delivered free.
 *
 * `POST /api/posts` never had this bug: it passes `willPublish: !needsApproval`
 * (app/api/posts/route.ts:686). The identical business event — a premium post
 * created straight into an approval-gated campaign — was FREE there and BILLED
 * here, and `isChargeableScheduleIntent`'s docblock (lib/scheduling/hooks.ts
 * ~318) names these two harms as the entire reason `willPublish` exists.
 *
 * The fix hoists the hold gate above the charge and passes
 * `willPublish: !reHoldForApproval` to BOTH the destination and the intent, so
 * the held post pays at `handleApprovalDecision` — which resolves the rail from
 * what is true THEN and charges NET under `FOR UPDATE`.
 */
describe("defect 2 — an approval-gated premium finalize is not billed before the hold is known", () => {
  it("held: 200, PENDING_APPROVAL, no rail — and the creator's balance is untouched", async () => {
    postNeedsApprovalMock.mockReturnValue(true);
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });

    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishHandoff).toBeNull();
    // ⬅️ 2026-10-16 (spec §2.1): held, AND selected for Swello at save, so it
    // is scheduled there now; approval only flips the row later. Swello
    // authorization (not this PATCH) owns the debit.
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(await res.clone().json()).toMatchObject({ held: true });
    // ⛳ RED PRE-FIX: one DEBIT, zero REFUND, netCharged === PREMIUM_PER_PLATFORM
    // — money taken for a rail that had not been chosen and might never be.
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    const acct = await fp.client.creditAccount.findUnique({
      where: { userId: USER_ID },
    });
    expect(acct!.balanceCredits.toNumber()).toBe(MAX_CREDITS);
  });

  it("the hold gate is RESOLVED before the charge, not merely after it", async () => {
    // The ordering IS the fix, so it is asserted directly rather than inferred
    // from the balance: `postNeedsApproval` must have been consulted by the
    // time the ledger could have moved. A future edit that re-lowers the gate
    // below the charge fails here even if it happens to leave the net at 0.
    postNeedsApprovalMock.mockReturnValue(true);
    await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    expect(postNeedsApprovalMock).toHaveBeenCalled();
    expect(entriesFor("DEBIT")).toHaveLength(0);
  });

  it("multi-platform: a held 2-target finalize is not billed 2 credits either", async () => {
    // The charge is per platform, so an ordering bug costs a multiple of the
    // unit price. Pinning the plural case stops a fix that only zeroes the
    // single-target path.
    postNeedsApprovalMock.mockReturnValue(true);
    const res = await PATCH(
      makeReq({ postToAccountIds: ["acct-1", "acct-2"], premiumRail: true }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("does not double-charge, and does not accumulate, across a retried finalize", async () => {
    postNeedsApprovalMock.mockReturnValue(true);
    await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), { params });
    const res2 = await PATCH(makeReq({ description: "tweaked caption" }), {
      params,
    });
    expect(res2.status).toBe(200);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("the SAME finalize with no hold selects Swello and defers its debit", async () => {
    // `postNeedsApproval` returns false (the beforeEach default). If the fix
    // had zeroed the promotion charge outright rather than deferring it, this
    // is the case that goes red.
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("SCHEDULED");
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });
});
