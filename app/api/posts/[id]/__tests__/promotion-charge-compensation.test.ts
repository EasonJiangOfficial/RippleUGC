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
 * asserts the other half — a post that DID reach the Sheet, and a post
 * deliberately HELD for approval, must keep their charge. A fix that refunds
 * whenever the marker is absent satisfies the first half and re-opens the
 * free-premium-post hole that `refundUnplaceableScheduledPost`'s
 * `publishHandoff` gate was added to close: a held post is placed later by
 * `handleApprovalDecision`, which does not re-charge a post that already paid.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
vi.mock("@/lib/sheets/handoff-writer", () => ({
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
import { SCHEDULED_POST_REF_TYPE } from "@/lib/scheduling/hooks";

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
  premiumRail: boolean;
};

interface TargetRow {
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
  | { status: string; publishJobId: string | null }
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
  },
  postLog: { create: vi.fn(async () => ({})) },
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
it("ANCHOR: the promotion charge really does commit on this path", async () => {
  const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
    params,
  });
  expect(res.status).toBe(200);
  expect(entriesFor("DEBIT")).toHaveLength(1);
  expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
});

describe("charged, then the handler leaves by an early return — the post is on NO rail", () => {
  /** Every case asserts the same three facts, so a partial fix cannot pass. */
  async function expectCompensated(
    res: Response,
    opts: { expectJob?: string | null } = {},
  ) {
    expect(res.status).toBeGreaterThanOrEqual(400);
    // The charge DID commit — otherwise there is nothing to compensate and the
    // assertion below would be vacuous.
    expect(entriesFor("DEBIT")).toHaveLength(1);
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

  it("retarget 404 (route.ts:~3256) — the row was deleted under the lock", async () => {
    lockedReRead = null;
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    await expectCompensated(res);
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
  it("the handoff marker landed ⇒ NOTHING is refunded", async () => {
    // The straight-through finalize. `SHEET_HANDOFF_CLAIM_DATA` is on the row and
    // the partner will deliver it, so a refund here is a free premium post —
    // exactly the hole `refundUnplaceableScheduledPost`'s row gate closed.
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.publishHandoff).toBe("SHEET_PENDING");
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
  });

  it("a 4xx AFTER the marker landed still refunds NOTHING", async () => {
    // A refund keyed on "the request failed" alone would fire here. The row is on
    // the Sheet rail; the discriminator has to be the ROW, not the status code.
    currentRow = draftRow({ publishHandoff: "SHEET_PENDING" });
    accountPlatform = "TIKTOK";
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(entriesFor("REFUND")).toHaveLength(0);
  });

  it("HELD FOR APPROVAL (200, no marker) ⇒ NOTHING is refunded", async () => {
    // ⛔ THE SHARPEST GUARD. A draft finalize the approval gate holds is charged
    // here ON PURPOSE and deliberately reaches no rail: `canEnqueue` is gated on
    // `!reHoldForApproval`, and `handleApprovalDecision` mints the handoff later
    // WITHOUT re-charging a post that already paid. "No marker ⇒ refund" refunds
    // this post and hands the creator a premium delivery for nothing.
    postNeedsApprovalMock.mockReturnValue(true);
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishHandoff).toBeNull();
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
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

  it("charges the promotion AND places the post on a rail in the same request", async () => {
    seedGainsVideoRow();
    const res = await PATCH(makeReq({ videoId: "vid-1" }), { params });

    expect(res.status).toBe(200);
    // The charge committed and stays net-paid — this was never an overcharge.
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
    // ⛳ THE ASSERTION THAT WAS RED PRE-FIX: a 200 with the charge committed
    // must mean the row reached SOME rail (a queued job or a Sheet handoff)
    // — never neither. Pre-fix this was `publishJobId: null, publishHandoff:
    // null` — a paid post on no rail.
    expect(
      currentRow.publishJobId !== null || currentRow.publishHandoff !== null,
    ).toBe(true);
  });

  it("does not charge twice — a second PATCH with no new video is a no-op on the ledger", async () => {
    seedGainsVideoRow();
    await PATCH(makeReq({ videoId: "vid-1" }), { params });
    expect(entriesFor("DEBIT")).toHaveLength(1);

    // The row already has its video (`gainsVideo` requires `post.videoId ==
    // null`), so a second, unrelated edit must not re-fire the promotion
    // charge — `publishJobId` is now non-null too, which alone would already
    // block `promotesToPublishable`'s `post.publishJobId == null` gate.
    const res2 = await PATCH(makeReq({ description: "tweaked caption" }), {
      params,
    });
    expect(res2.status).toBe(200);
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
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
  it("gainsVideo on a REJECTED (non-SCHEDULED, non-FAILED) row: charged, 200, no rail — refunded", async () => {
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
    // The charge committed...
    expect(entriesFor("DEBIT")).toHaveLength(1);
    // ...the row reached NEITHER rail (condition 5 of `canEnqueue` failed:
    // "REJECTED" is neither SCHEDULED nor a reschedule)...
    expect(currentRow.publishJobId).toBeNull();
    expect(currentRow.publishHandoff).toBeNull();
    // ...and this is not a tutorial post, not held for approval, and not a
    // release — none of the three named deferrals apply, so the boundary
    // invariant must give the credits back rather than leave a paid,
    // railless post for the overdue sweep alone to find.
    expect(entriesFor("REFUND")).toHaveLength(1);
    expect(netCharged()).toBe(0);
    const acct = await fp.client.creditAccount.findUnique({
      where: { userId: USER_ID },
    });
    expect(acct!.balanceCredits.toNumber()).toBe(MAX_CREDITS);
  });

  it("does not double-charge on a retry after the refund", async () => {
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
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(entriesFor("REFUND")).toHaveLength(1);
    expect(netCharged()).toBe(0);

    // The row is still REJECTED with a video now, so `gainsVideo` is false on
    // a retry (`post.videoId` is no longer null) — an unrelated edit must not
    // re-fire the promotion charge on a post that already net-refunded.
    const res2 = await PATCH(makeReq({ description: "tweaked caption" }), {
      params,
    });
    expect(res2.status).toBe(200);
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(entriesFor("REFUND")).toHaveLength(1);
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

  it("reHoldForApproval: the held draft-finalize charge is kept — handleApprovalDecision places it later", async () => {
    // Same shape as the pre-existing "guard's guard" HELD test above, run
    // again here to pin it against THIS change specifically: unconditional
    // settlement must still skip a charge `receipt.legitimatelyDeferred`
    // marks as held.
    postNeedsApprovalMock.mockReturnValue(true);
    const res = await PATCH(makeReq({ ...FINALIZE, premiumRail: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(currentRow.status).toBe("PENDING_APPROVAL");
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishJobId).toBeNull();
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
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
    expect(currentRow.publishHandoff).toBe("SHEET_PENDING");
    expect(entriesFor("DEBIT")).toHaveLength(1);
    expect(entriesFor("REFUND")).toHaveLength(0);
    expect(netCharged()).toBe(PREMIUM_PER_PLATFORM);
  });
});
