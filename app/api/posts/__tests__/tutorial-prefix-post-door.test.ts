/**
 * `POST /api/posts` — THE SECOND DOOR (2026-08-14 — MONEY).
 *
 * ═══ THE FINDING ════════════════════════════════════════════════════════════
 * `[Tutorial] ` is a system-owned description prefix: `PATCH /api/posts/[id]`
 * 400s any request that introduces it (route.ts ~1461), because the prefix is
 * what `isExistingTutorialPost` reads to freeze a demo row (no real publish, no
 * charge) and what `app/api/tutorial/cleanup/route.ts` reads to find and purge
 * legacy demo data.
 *
 * `createSchema.description` here was still a bare `z.string().max(2200)` —
 * ZERO tutorial awareness. A creator could POST a brand-new, fully real,
 * premium-rail, boosted-campaign post captioned `"[Tutorial] my walkthrough"`:
 * it is created and CHARGED normally (nothing in the creation charge seam
 * — `recordScheduledPostsCreated`, lib/scheduling/hooks.ts — reads the
 * description at all), and the row now carries the prefix that
 * `PATCH`'s tutorial guard freezes (no reschedule, no retarget, no way back
 * onto a real rail) and that `POST /api/tutorial/cleanup` deletes outright.
 * Charged, frozen, then deleted with no refund — same defect as the PATCH one,
 * opened from the other door.
 *
 * ═══ THE FIX ════════════════════════════════════════════════════════════════
 * `createSchema.description` now refuses the prefix with the SAME 400 message
 * PATCH uses, closing the door before any DB write or charge is attempted.
 *
 * ═══ WHY THIS HARNESS RUNS THE REAL CHARGE ENGINE ══════════════════════════
 * The claim is a MONEY claim, not a status-code claim: pre-fix, a premium
 * tutorial-captioned post is genuinely DEBITED. `@/lib/scheduling/create` and
 * `@/lib/scheduling/hooks` run FOR REAL against the in-memory credit ledger
 * (`createFakePrisma`, the same fake `lib/scheduling/__tests__/
 * unplaceable-post-refund.test.ts` uses) — only the Next-coupled tail
 * (`enqueueScheduledPublish`, the Sheet write) and the DB models outside the
 * credit engine (video/account/campaign/post) are stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const sessionMock = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: sessionMock.requireSession }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

const planMocks = vi.hoisted(() => ({
  canCreatePost: vi.fn(),
  effectivePlan: vi.fn(() => "PRO"),
  EFFECTIVE_PLAN_SELECT: {},
}));
vi.mock("@/lib/plan", () => planMocks);

const snapMocks = vi.hoisted(() => ({
  isVaGridManaged: vi.fn(() => false),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);

const approvalMock = vi.hoisted(() => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/approval/gate", () => approvalMock);

vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/review-link/auto-mint", () => ({
  syncReviewLinkForPostSafe: vi.fn(async () => {}),
}));

// The Next-coupled publish tail is irrelevant to the CREATION charge this
// file pins (recordScheduledPostsCreated commits inside the SAME transaction
// as the insert, before this is ever called) — stubbed out so the test does
// not also have to model the Sheets writer.
const enqueueMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/scheduling/enqueue", () => ({
  enqueueScheduledPublish: enqueueMock,
  ExternalSheetHandoffError: class ExternalSheetHandoffError extends Error {},
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { priceCredits } from "@/lib/credits/rates";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";

const fp = createFakePrisma();

const USER_ID = "creator-1";
const ACCOUNT_ID = "acct-ig-1";
const CAMPAIGN_ID = "camp-boosted-1";
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const PREMIUM = priceCredits("PREMIUM_POST", 1);

const createdIds: string[] = [];
const createdPosts = new Map<string, Record<string, unknown>>();

const scheduledPost = {
  findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
    createdPosts.get(where.id) ?? null,
  ),
  create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const id = `post-${createdIds.length + 1}`;
    createdIds.push(id);
    const post = {
      publishTransport: null,
      id,
      ...data,
      targets: [],
      campaign: { id: CAMPAIGN_ID, paymentPerVideo: null },
      user: { name: "Creator", email: "c@example.com" },
    };
    createdPosts.set(id, post);
    return post;
  }),
  update: vi.fn(async () => ({})),
};

const video = { findFirst: vi.fn(async () => ({ id: "vid-1", userId: USER_ID })) };
const connectedAccount = {
  findMany: vi.fn(async () => [
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user", disconnectedAt: null },
  ]),
  // `count` backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
  count: vi.fn(async () => 1),
};
const campaign = {
  findFirst: vi.fn(async () => ({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
    name: "Boosted campaign",
    requireApproval: false,
    approvalMode: "NONE",
    brand: null,
    fulfilment: CAMPAIGN_FULFILMENT.BOOSTED,
  })),
};
const user = { findUnique: vi.fn(async () => ({
  id: USER_ID, managedByVa: null, plan: "PRO",
  trialEndsAt: null, stripeSubscriptionId: "sub-test-pro", trialDecisionMade: true,
})) };

// `any`: this merges a hand-rolled model surface (scheduledPost/video/
// connectedAccount/campaign/user) with the credit engine's fake delegates,
// and `$transaction`'s callback needs to receive the SAME merged object —
// a self-referencing shape TS cannot infer without an explicit (accepted)
// escape hatch. Every real assertion below reads through `fp.client`, which
// stays fully typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let merged: any;
merged = {
  $queryRaw: vi.fn(async () => []),
  scheduledPost,
  video,
  connectedAccount,
  campaign,
  user,
  get creditAccount() {
    return fp.client.creditAccount;
  },
  get creditLedgerEntry() {
    return fp.client.creditLedgerEntry;
  },
  get creditCycleEvent() {
    return fp.client.creditCycleEvent;
  },
  get creditKillSwitch() {
    return fp.client.creditKillSwitch;
  },
  get postTarget() {
    // Keep the credit fake's pricing delegate; native IG has no consent row.
    return { ...fp.client.postTarget, findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  },
  get $executeRaw() {
    return fp.client.$executeRaw;
  },
  async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    return fp.client.$transaction(() => fn(merged));
  },
};
holder.current = merged;

import { POST } from "@/app/api/posts/route";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


const NOW = new Date("2026-08-14T12:00:00.000Z").getTime();
// NOW + 4 hours. This request is on the BOOSTED rail, which needs 3 hours of
// lead time since 2026-08-31 (`lib/scheduling/lead-time.ts`); the old +2h
// fixture now 400s on the lead time before the tutorial-prefix guard is ever
// consulted, which would make every assertion here vacuous.
const SCHEDULED_ISO = "2026-08-14T16:00:00.000Z";

function req(description: string): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description,
      scheduledAt: SCHEDULED_ISO,
      accountIds: [ACCOUNT_ID],
      campaignId: CAMPAIGN_ID,
      premiumRail: true,
    }),
    headers: { "content-type": "application/json" },
  });
}

const netCharged = () => {
  const entries = [...fp.ledgerEntries.values()].filter(
    (e) => e.refType === "SCHEDULED_POST" && (e.type === "DEBIT" || e.type === "REFUND"),
  );
  const debit = -entries.filter((e) => e.type === "DEBIT").reduce((n, e) => n + e.amountCredits, 0);
  const refund = entries.filter((e) => e.type === "REFUND").reduce((n, e) => n + e.amountCredits, 0);
  // `+ 0` normalises a stray `-0` (an empty entries list reduces to `-0`,
  // and `Object.is(-0, 0)` — what `toBe` uses — is false) to `+0`.
  return debit - refund + 0;
};

beforeEach(async () => {
  vi.clearAllMocks();
  fp.reset();
  createdIds.length = 0;
  createdPosts.clear();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);

  sessionMock.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  rateLimitMock.mockResolvedValue({ allowed: true });
  planMocks.canCreatePost.mockResolvedValue({ allowed: true });
  planMocks.effectivePlan.mockReturnValue("PRO");
  enqueueMock.mockResolvedValue(undefined);
  scheduledPost.create.mockClear();

  await grantCycleCredits({ userId: USER_ID, plan: "PRO", cycleKey: "2026-08-01" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the PATCH-only guard left this door open", () => {
  // ⛳ RED PROOF (captured pre-fix, not committed as a permanently-failing
  // test): before `createSchema.description` gained the refine below, this
  // exact request returned 201, `scheduledPost.create` was called once, and
  // `netCharged()` was `PREMIUM` (1 credit debited, 0 refunded) — a
  // "[Tutorial] " row created and charged like any other premium post. The
  // assertion now pinned below is the fixed behaviour; the pre-fix run is
  // reported in the task summary, not re-asserted here (a test that is true
  // of the OLD code is not a test this suite should carry forward).
  it("GREEN (post-fix): the same caption is refused before any write or charge", async () => {
    const res = await POST(req("[Tutorial] my editing walkthrough"));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.objectContaining({
        description: expect.arrayContaining([expect.stringContaining("[Tutorial] ")]),
      }),
    });

    // Nothing was created, nothing was charged — the NET ledger position is
    // exactly what it was before the request: zero.
    expect(scheduledPost.create).not.toHaveBeenCalled();
    expect(netCharged()).toBe(0);
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
    expect(acct!.balanceCredits.toNumber()).toBe(PRO_CREDITS);
  });

  // SPEC CHANGE (owner 2026-10-21: "for posting boosted posting no longer
  // exists"): the identical request still creates, and now charges nothing.
  it("NON-VACUITY: an ordinary caption on the identical request still creates (and is free)", async () => {
    const res = await POST(req("my editing walkthrough"));
    expect(res.status).toBe(201);
    expect(netCharged()).toBe(0);
  });

  it("a caption that merely CONTAINS the word, not the prefix, is still allowed", async () => {
    const res = await POST(req("a [Tutorial] on serums"));
    expect(res.status).toBe(201);
  });
});
