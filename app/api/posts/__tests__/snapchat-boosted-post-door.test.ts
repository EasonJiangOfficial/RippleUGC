/**
 * POST /api/posts and Boosted Snapchat (D1): Snapchat costs 0.5 like every
 * platform (owner 2026-10-19) and is Boosted-only. Runs the real charge
 * engine, so the price is a ledger fact.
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
const SNAP_ID = "acct-sc-1";
const ALL_ACCOUNTS = [
  { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user", disconnectedAt: null },
  { id: SNAP_ID, userId: USER_ID, platform: "SNAPCHAT", username: "kenthustles", disconnectedAt: null },
];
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
  findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => ALL_ACCOUNTS.filter(a => where.id.in.includes(a.id))),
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

const lockInstagram = vi.hoisted(() => vi.fn(async (_tx: unknown, _input: unknown) => undefined));
vi.mock("@/lib/swello/instagram-settings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/swello/instagram-settings")>()),
  lockSwelloInstagramInTx: lockInstagram,
}));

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

function req(accountIds: string[], premiumRail = true, extra: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "kent clip",
      scheduledAt: SCHEDULED_ISO,
      accountIds,
      campaignId: CAMPAIGN_ID,
      premiumRail,
      ...extra,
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

describe("Boosted Snapchat at the POST door", () => {
  it("charges every platform of a mixed post, Snapchat included", async () => {
    const res = await POST(req([ACCOUNT_ID, SNAP_ID]));
    expect(res.status).toBe(201);
    expect(netCharged()).toBe(2 * PREMIUM);
    const data = scheduledPost.create.mock.calls[0][0].data as { targets: { create: Record<string, unknown>[] } };
    expect(data.targets.create.find(t => t.connectedAccountId === SNAP_ID)).toEqual({ connectedAccountId: SNAP_ID, status: "SCHEDULED" });
  });
  it("creates a Snapchat-only post and charges one unit", async () => {
    const res = await POST(req([SNAP_ID]));
    expect(res.status).toBe(201);
    expect(netCharged()).toBe(PREMIUM);
  });
  it("refuses Snapchat on the normal rail before any write", async () => {
    const res = await POST(req([ACCOUNT_ID, SNAP_ID], false));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "SNAPCHAT_BOOSTED_ONLY" });
    expect(scheduledPost.create).not.toHaveBeenCalled();
  });
});

describe("Boosted Instagram trial reel at the POST door", () => {
  it("writes swelloTrialReel and asks the lock to check trial-reel eligibility", async () => {
    const res = await POST(req([ACCOUNT_ID], true, { instagramSettings: { [ACCOUNT_ID]: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } } }));
    expect(res.status).toBe(201);
    const data = scheduledPost.create.mock.calls[0][0].data as { targets: { create: Record<string, unknown>[] } };
    expect(data.targets.create[0]).toMatchObject({ connectedAccountId: ACCOUNT_ID, igFacebookCrosspost: false, swelloTrialReel: true });
    expect(lockInstagram).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountIds: [ACCOUNT_ID], settings: { [ACCOUNT_ID]: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } } }));
  });
  it("refuses (409) when the lock says the account is not eligible, before any charge", async () => {
    const { SwelloTikTokSettingsRefusal } = await import("@/lib/swello/tiktok-settings");
    lockInstagram.mockRejectedValueOnce(new SwelloTikTokSettingsRefusal());
    const res = await POST(req([ACCOUNT_ID], true, { instagramSettings: { [ACCOUNT_ID]: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } } }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(netCharged()).toBe(0);
  });
});
