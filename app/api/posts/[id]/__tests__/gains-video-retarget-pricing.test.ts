/**
 * ⛳ THE GAINS-VIDEO PROMOTION PRICES THE SET IT IS ABOUT TO DELIVER — NOT THE
 *    ONE IT IS ABOUT TO THROW AWAY. (recorded defect A, 2026-08-14)
 *
 * ═══ THE HARM, AND WHY NO RACE IS NEEDED TO SEE IT ═════════════════════════
 * `promotionTargetCount` had TWO sources: `ownedAccountsForRetarget.length` on
 * the `isDraftFinalize` branch, and `gainsVideoTargetCount` — a bare
 * `prisma.postTarget.count` taken ~1,000 lines before the write — on the
 * `gainsVideo` branch. That count is the row's OLD platform set.
 *
 * A single, ordinary composer PATCH carries BOTH a `videoId` (the shell gains
 * its video → `gainsVideo`) AND `postToAccountIds` (the creator picked their
 * platforms). `isDraftFinalize` cannot fire — it requires ZERO existing targets
 * — so the charge priced the one target the shell already had, and the retarget
 * block then replaced that target with four. One platform billed, four
 * delivered: 1.5 credits short, ~$0.60 of partner cost unbilled, on the normal
 * path with nothing concurrent happening.
 *
 * Passing that stale count as `intent.targetCount` ALSO defeated
 * `premiumPostUnitCount`'s fence on purpose: an explicit count short-circuits
 * the in-transaction read that exists precisely so the price and the delivery
 * cannot disagree (lib/scheduling/hooks.ts ~564).
 *
 * ═══ THE ASSERTION IS THE LEDGER, NOT A STATUS CODE ════════════════════════
 * `@/lib/scheduling/*`, `@/lib/credits/*` and `@/lib/plan/publish-routing` are
 * REAL here, over `createFakePrisma`'s append-only ledger. Every claim below is
 * `Σ DEBIT − Σ REFUND` for `(SCHEDULED_POST_REF_TYPE, postId)`, read the same
 * way `premiumPostChargeState` reads it — never "was a key claimed".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const { requireSessionMock, postQueueAddMock, postQueueGetJobMock, sheetWriteMock, inheritMock } =
  vi.hoisted(() => ({
    requireSessionMock: vi.fn(),
    postQueueAddMock: vi.fn(),
    postQueueGetJobMock: vi.fn(),
    sheetWriteMock: vi.fn(),
    inheritMock: vi.fn(async () => 1),
  }));
// Spied so a creation-time cross-post stamp is seen: only Swello authorization may call it.
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/connected-account/boosted-facebook-crosspost")>()),
  inheritBoostedFacebookCrosspostForNewTargets: inheritMock,
}));

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string],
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
// Only the daily-quota gate is stubbed — it reads tables this fake does not
// model and has nothing to do with pricing. `effectivePlan` stays REAL, because
// the rail decision and the charge both depend on it.
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  canCreatePost: vi.fn(async () => ({ allowed: true })),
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

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import { PATCH } from "@/app/api/posts/[id]/route";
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
const PER_PLATFORM = priceCredits("PREMIUM_POST", 1);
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
  swelloUseAccountDefaults?: boolean | null;
  igFacebookCrosspost?: boolean | null;
  id: string;
  status: string;
  connectedAccountId: string;
  connectedAccount: { id: string; platform: string; username: string };
}

let currentRow: Row;
let targets: TargetRow[];

/** A boosted campaign NOBODY gates — the charge therefore falls at PATCH time. */
const campaign = {
  id: "camp-boosted",
  brandId: null,
  brand: null,
  requireApproval: false,
  approvalMode: "NONE",
  fulfilment: "BOOSTED",
  name: "Boosted",
};

/**
 * The `gainsVideo` shape: a SCHEDULED shell with NO video, no publish job, an
 * opt-in already on the row, and — crucially — targets that ALREADY EXIST, which
 * is what makes `isDraftFinalize` (zero targets) impossible here.
 */
function shellRow(over: Partial<Row> = {}): Row {
  return {
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "Serum routine, take 3",
    videoId: null,
    campaignId: "camp-boosted",
    scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    publishJobId: null,
    creatorRequireApproval: false,
    creativePhase: "IDEA",
    sortOrder: 0,
    footageApprovedAt: null,
    manualPostUrls: null,
    publishHandoff: null,
    publishTransport: null,
    publishHandoffAt: null,
    premiumRail: true,
    reviewDecidedVideoId: null,
    ...over,
  };
}

function seedTargets(n: number, status = "SCHEDULED"): void {
  targets = Array.from({ length: n }, (_, i) => ({
    id: `pt-seed-${i}`,
    status,
    connectedAccountId: `acct-old-${i}`,
    connectedAccount: {
      id: `acct-old-${i}`,
      platform: "INSTAGRAM",
      username: "creator",
    },
  }));
}

const scheduledPost = {
  findFirst: vi.fn(async () => ({ ...currentRow })),
  findUnique: vi.fn(async (a: { select?: Record<string, unknown> }) => {
    if (a?.select && Object.keys(a.select).length === 1 && a.select.publishHandoff) {
      return { publishHandoff: currentRow.publishHandoff };
    }
    return { ...currentRow, campaign: null, user: { reviewLinksDisabled: false } };
  }),
  update: vi.fn(async (a: { data: Record<string, unknown> }) => {
    currentRow = { ...currentRow, ...a.data } as Row;
    return { ...currentRow };
  }),
  updateMany: vi.fn(
    async (a: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const { where, data } = a;
      const match =
        where.id === currentRow.id &&
        (!("publishTransport" in where) || where.publishTransport === currentRow.publishTransport) &&
        (!("status" in where) || where.status === currentRow.status) &&
        (!("publishJobId" in where) || where.publishJobId === currentRow.publishJobId) &&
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
    async (a: { data: Array<{ status: string; connectedAccountId: string }> }) => {
      targets = a.data.map((t, i) => ({
        id: `pt-${i}`,
        status: t.status,
        connectedAccountId: t.connectedAccountId,
        connectedAccount: {
          id: t.connectedAccountId,
          platform: "INSTAGRAM",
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
        platform: "INSTAGRAM",
        username: "creator",
        tokenExpiresAt: null,
        provider: null,
      })),
    ),
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts), hit at the draft→real
    // transition this suite's `videoId` PATCH triggers. This suite is about
    // retarget pricing, so the gate is satisfied by default.
    count: vi.fn(async () => 1),
  },
  approvalRecord: {
    findMany: vi.fn(async () => []),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  postLog: { create: vi.fn(async () => ({})) },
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
    (e) => e.type === type && e.refType === SCHEDULED_POST_REF_TYPE && e.refId === POST_ID,
  );

/** Σ DEBIT − Σ REFUND for this post, positive = credits the creator is out. */
function netCharged(): number {
  const sum = (t: string) => entriesFor(t).reduce((n, e) => n + Number(e.amountCredits), 0);
  const net = -(sum("DEBIT") + sum("REFUND"));
  return net === 0 ? 0 : net;
}

async function creditBalance(): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
  return acct!.balanceCredits.toNumber();
}

beforeEach(async () => {
  fp.reset();
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  scheduledPost.findFirst.mockImplementation(async () => ({ ...currentRow }));
  postQueueAddMock.mockResolvedValue(undefined);
  postQueueGetJobMock.mockResolvedValue(null);
  sheetWriteMock.mockResolvedValue({ ok: true, updatedRange: "Scheduled!A7:J7" });
  currentRow = shellRow();
  seedTargets(1);
  fp.seedUser({ id: USER_ID, plan: "MAX" });
  await grantCycleCredits({ userId: USER_ID, plan: "MAX", cycleKey: "2026-08-01" });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("⛔ DEFECT A — a gains-video PATCH that also retargets bills the OLD platform set", () => {
  it("retains all FOUR requested targets for Swello authorization, not the one replaced", async () => {
    // The shell already had ONE target; the composer attaches the video and
    // picks FOUR accounts in the same request.
    expect(targets).toHaveLength(1);

    const res = await PATCH(
      makeReq({
        videoId: "vid-1",
        postToAccountIds: ["acct-1", "acct-2", "acct-3", "acct-4"],
      }),
      { params },
    );

    expect(res.status).toBe(200);
    // The actual new target set is retained for Swello authorization, which owns pricing.
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(currentRow.publishHandoff).toBeNull();
    expect(targets).toHaveLength(4);
    expect(sheetWriteMock).not.toHaveBeenCalled();

    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
    expect(await creditBalance()).toBe(MAX_CREDITS);
  });

  it.each([undefined, null, false])("consent %s still selects Swello and retains all targets without a preauthorization debit", async (consent) => {
    // The `targetCount`-less branch: no request set to price from, so the count
    // must come from the row, read inside the charge's own transaction.
    seedTargets(3);
    for (const target of targets) target.swelloUseAccountDefaults = consent;

    const res = await PATCH(makeReq({ videoId: "vid-1" }), { params });

    expect(res.status).toBe(200);
    expect(currentRow.publishHandoff).toBeNull();
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(targets).toHaveLength(3);
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("the persisted-consent lookup includes only true, never null or false native targets", async () => {
    seedTargets(3);
    targets[0].swelloUseAccountDefaults = null;
    targets[1].swelloUseAccountDefaults = false;
    targets[2].swelloUseAccountDefaults = true;
    expect(await postTarget.findMany({ where: { swelloUseAccountDefaults: true } }))
      .toEqual([targets[2]]);
  });

  it("the expanded lookup includes either explicit Instagram choice while excluding native NULL", async () => {
    seedTargets(4);
    targets[0].igFacebookCrosspost = null;
    targets[1].igFacebookCrosspost = false;
    targets[2].igFacebookCrosspost = true;
    targets[3].swelloUseAccountDefaults = true;
    expect(await postTarget.findMany({ where: { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } }))
      .toEqual([targets[1], targets[2], targets[3]]);
  });

  it("draft-finalize retains the request's owned set for Swello authorization, without charging early", async () => {
    // The branch that was already correct. Without this, "price from the owned
    // accounts" could be implemented in a way that only the gains-video case
    // exercises.
    seedTargets(0);

    const res = await PATCH(
      makeReq({ videoId: "vid-1", postToAccountIds: ["acct-1", "acct-2"] }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(targets.map(target => target.connectedAccountId)).toEqual(["acct-1", "acct-2"]);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
    expect(entriesFor("DEBIT")).toHaveLength(0);
    expect(netCharged()).toBe(0);
  });

  it("a blank draft's first boosted Instagram targets stay NULL: they follow the UGC deal until Swello authorization", async () => {
    seedTargets(0);
    const res = await PATCH(
      makeReq({ videoId: "vid-1", postToAccountIds: ["acct-1", "acct-2"] }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(inheritMock).not.toHaveBeenCalled();
    const rows = postTarget.createMany.mock.calls[0][0].data as Array<Record<string, unknown>>;
    expect(rows.map(row => row.igFacebookCrosspost ?? null)).toEqual([null, null]);
    expect(currentRow.publishTransport).toBe("SWELLO_PENDING");
  });
});

/**
 * ⛔ boosted-rail-15 — A RETARGET REFUSED BY THE SHEET WAS TOLD ABOUT A TIME.
 *
 * The C2 re-arm (route.ts ~3985) sets `effectiveScheduledAt` from the ROW when a
 * PATCH changes the target set, so a retarget lands in the SAME re-handoff arm a
 * reschedule does — with the post's time untouched. Both of that arm's refusals
 * were written for the reschedule only, so on the QA lane a retarget under a
 * drifted `post_link -> posted_link` header answered:
 *
 *   502 {"error":"The new time was saved but our publishing partner could not be
 *        told about it yet…","reason":"handoff-write-failed"}
 *
 * No time was sent and no time changed. The refusal must describe what the
 * creator actually did (METHOD §4), so the noun now comes from the request body.
 */
describe("boosted-rail-15 — the re-handoff refusal names the field the request carried", () => {
  it("a RETARGET refused by a Sheet failure talks about accounts, never about a time", async () => {
    currentRow = shellRow({ videoId: "vid-1", publishHandoff: "SHEET_WRITTEN" });
    seedTargets(1);
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "SCHEMA_MISMATCH",
      error: 'column K reads "posted_link", expected "post_link"',
    });

    const res = await PATCH(
      makeReq({ postToAccountIds: ["acct-1", "acct-2"] }),
      { params },
    );
    const body = (await res.json()) as { error?: string; reason?: string };

    expect(res.status).toBe(502);
    expect(body.reason).toBe("handoff-write-failed");
    expect(body.error).toContain("The new accounts were saved");
    expect(
      body.error,
      "the creator sent no time and no time changed; saying one was saved is the defect",
    ).not.toContain("new time");
  });

  it("a RETARGET refused because staff already published talks about accounts too", async () => {
    currentRow = shellRow({ videoId: "vid-1", publishHandoff: "SHEET_WRITTEN" });
    seedTargets(1);
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "ALREADY_PUBLISHED",
      error: 'row 7 carries "post_link"',
    });

    const res = await PATCH(makeReq({ postToAccountIds: ["acct-1"] }), { params });
    const body = (await res.json()) as { error?: string; reason?: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe("already-published");
    expect(body.error).toContain("the accounts it goes to cannot be changed");
    expect(body.error).not.toContain("its time cannot be changed");
  });

  it("CONTROL — a real reschedule still says 'The new time was saved'", async () => {
    currentRow = shellRow({ videoId: "vid-1", publishHandoff: "SHEET_WRITTEN" });
    seedTargets(1);
    sheetWriteMock.mockResolvedValue({
      ok: false,
      kind: "TRANSIENT",
      error: "Google 503",
    });

    const res = await PATCH(
      makeReq({
        scheduledAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      }),
      { params },
    );
    const body = (await res.json()) as { error?: string };

    expect(res.status).toBe(502);
    expect(body.error).toContain("The new time was saved");
  });
});
