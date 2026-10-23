/**
 * ═══ GET /api/admin — WHAT THE PANEL IS TOLD ABOUT TIERS AND TRIALS ═══════
 *
 * Three defects, all measurable in the response:
 *
 *  · There was NO LITE count anywhere in this handler, so Ripple V2's entry
 *    paid tier was invisible and the user cards stopped summing to Total by
 *    exactly the number of Lite subscribers.
 *  · The MRR query filtered `plan IN (PRO, MAX)`, so a paying LITE subscriber
 *    with a real `sub_` was worth exactly $0 on the revenue card.
 *  · A count exposed as `nonPayingMax` was QUERIED as `plan IN (PRO, MAX)`, so
 *    non-paying PRO rows were counted and then labelled MAX.
 *
 * Plus the two row fields the plan control and the trial pill need.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminAnyMock = vi.hoisted(() => vi.fn());
const callerAdminGrantsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: vi.fn(),
  requireAdminAny: (...a: unknown[]) => requireAdminAnyMock(...a),
  callerAdminGrants: (...a: unknown[]) => callerAdminGrantsMock(...a),
}));

/**
 * Every prisma read this handler makes, recorded. Defaults are the EMPTY
 * answer for each shape, so the response still assembles and each test only
 * has to say the one thing it cares about.
 */
const db = vi.hoisted(() => ({
  userCount: vi.fn(),
  userGroupBy: vi.fn(),
  userFindMany: vi.fn(),
  creditAccountFindMany: vi.fn(),
  scheduledPostCount: vi.fn(),
  engagementSessionCount: vi.fn(),
  paymentCount: vi.fn(),
  paymentAggregate: vi.fn(),
  postLogCount: vi.fn(),
  brandMembershipFindMany: vi.fn(),
  brandTeamMemberFindMany: vi.fn(),
  queryRaw: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      count: (...a: unknown[]) => db.userCount(...a),
      groupBy: (...a: unknown[]) => db.userGroupBy(...a),
      findMany: (...a: unknown[]) => db.userFindMany(...a),
    },
    creditAccount: { findMany: (...a: unknown[]) => db.creditAccountFindMany(...a) },
    scheduledPost: { count: (...a: unknown[]) => db.scheduledPostCount(...a) },
    engagementSession: { count: (...a: unknown[]) => db.engagementSessionCount(...a) },
    payment: {
      count: (...a: unknown[]) => db.paymentCount(...a),
      aggregate: (...a: unknown[]) => db.paymentAggregate(...a),
    },
    postLog: { count: (...a: unknown[]) => db.postLogCount(...a) },
    brandMembership: { findMany: (...a: unknown[]) => db.brandMembershipFindMany(...a) },
    brandTeamMember: { findMany: (...a: unknown[]) => db.brandTeamMemberFindMany(...a) },
    $queryRaw: (...a: unknown[]) => db.queryRaw(...a),
  },
}));

vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  DUAL_ACCOUNT_SUBSCRIPTION_ID: "dual-account-max",
  cancelStripeSubscription: vi.fn(),
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));
vi.mock("@/lib/credits", () => ({ grantTrialCredits: vi.fn() }));
const remainingTrialEditsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/trial-subsidy", () => ({
  remainingTrialEdits: (...a: unknown[]) => remainingTrialEditsMock(...a),
}));

import { GET } from "../route";
import { PLAN_TIERS } from "@/lib/plan-tiers";

/** A User row shaped exactly as the two findMany selects project it. */
function userRow(over: Record<string, unknown> = {}) {
  return {
    id: "u-1",
    email: "creator@example.com",
    name: "Creator One",
    plan: "MAX",
    adminRole: "USER",
    emailOnOpsAlerts: false,
    onboardingCompleted: true,
    trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    stripeSubscriptionId: null,
    creatorTrialGrantedAt: null,
    scheduledPosts: [],
    _count: { scheduledPosts: 4 },
    ...over,
  };
}

/**
 * `user.findMany` is called three times in the handler and ORDER MATTERS:
 * topUsers, allUsers, then the MRR/revenue query.
 */
function seedUsers(rows: ReturnType<typeof userRow>[], revenueRows: unknown[] = []) {
  db.userFindMany
    .mockResolvedValueOnce(rows) // topUsers
    .mockResolvedValueOnce(rows) // allUsers
    .mockResolvedValueOnce(revenueRows); // MRR
}

async function getJson() {
  const res = await GET(new NextRequest("http://localhost/api/admin"));
  expect(res.status).toBe(200);
  return res.json();
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminAnyMock.mockResolvedValue({ userId: "u-admin", error: null });
  // null = FULL admin: sees the rows AND the money.
  callerAdminGrantsMock.mockResolvedValue(null);
  db.userCount.mockResolvedValue(0);
  db.userGroupBy.mockResolvedValue([]);
  db.userFindMany.mockResolvedValue([]);
  db.creditAccountFindMany.mockResolvedValue([]);
  remainingTrialEditsMock.mockResolvedValue(null);
  db.scheduledPostCount.mockResolvedValue(0);
  db.engagementSessionCount.mockResolvedValue(0);
  db.paymentCount.mockResolvedValue(0);
  db.paymentAggregate.mockResolvedValue({ _sum: { amount: 0 } });
  db.postLogCount.mockResolvedValue(0);
  db.brandMembershipFindMany.mockResolvedValue([]);
  db.brandTeamMemberFindMany.mockResolvedValue([]);
  db.queryRaw.mockResolvedValue([]);
});

describe("users.byPlan — every tier counted, and the cards sum to Total", () => {
  it("reports a head count for EVERY tier, LITE included", async () => {
    db.userCount.mockResolvedValue(0);
    db.userGroupBy.mockResolvedValue([
      { plan: "FREE", _count: { _all: 23 } },
      { plan: "LITE", _count: { _all: 4 } },
      { plan: "PRO", _count: { _all: 3 } },
      { plan: "MAX", _count: { _all: 170 } },
      { plan: "ADMIN", _count: { _all: 3 } },
    ]);
    const body = await getJson();
    expect(body.users.byPlan).toEqual({
      FREE: 23,
      LITE: 4,
      PRO: 3,
      MAX: 170,
      ADMIN: 3,
    });
  });

  it("renders an EMPTY tier as 0, never as a missing key", async () => {
    // "LITE is missing" and "LITE is empty" are different facts. Production's
    // distribution had LITE 0, i.e. the tier this change is about is exactly
    // the one a bare groupBy would have omitted.
    db.userGroupBy.mockResolvedValue([{ plan: "MAX", _count: { _all: 5 } }]);
    const body = await getJson();
    for (const tier of PLAN_TIERS) {
      expect(body.users.byPlan[tier], tier).toBeTypeOf("number");
    }
    expect(body.users.byPlan.LITE).toBe(0);
  });

  it("the per-tier counts sum to users.total", async () => {
    db.userCount.mockResolvedValue(30);
    db.userGroupBy.mockResolvedValue([
      { plan: "FREE", _count: { _all: 10 } },
      { plan: "LITE", _count: { _all: 5 } },
      { plan: "MAX", _count: { _all: 15 } },
    ]);
    const body = await getJson();
    const sum = PLAN_TIERS.reduce(
      (n, t) => n + (body.users.byPlan[t] ?? 0),
      0,
    );
    expect(sum).toBe(body.users.total);
  });
});

describe("the tier literals became SELLABLE_PLANS at the query", () => {
  it("counts a paying LITE subscriber as paying", async () => {
    await getJson();
    const payingWhere = db.userCount.mock.calls
      .map((c) => (c[0] as { where?: Record<string, unknown> })?.where)
      .find(
        (w) =>
          w &&
          typeof w.plan === "object" &&
          (w.stripeSubscriptionId as Record<string, unknown>)?.not === null,
      );
    expect((payingWhere!.plan as { in: string[] }).in).toContain("LITE");
  });

  it("⛔ INCLUDES LITE IN THE MRR QUERY — a Lite subscriber was worth $0", async () => {
    await getJson();
    // The third findMany is the revenue query (topUsers, allUsers, MRR).
    const mrrWhere = db.userFindMany.mock.calls[2]?.[0]?.where;
    expect(mrrWhere.plan.in).toContain("LITE");
    expect(mrrWhere.plan.in).toContain("PRO");
    expect(mrrWhere.plan.in).toContain("MAX");
    expect(mrrWhere.stripeSubscriptionId).toEqual({ startsWith: "sub_" });
  });

  it("the mislabelled `nonPayingMax` key is gone; the name matches the query", async () => {
    const body = await getJson();
    // It queried PRO *and* MAX while calling itself MAX.
    expect(body.users.nonPayingMax).toBeUndefined();
    expect(body.users.nonPayingPaidTier).toBeTypeOf("number");
  });
});

describe("the row fields the plan control and the trial pill read", () => {
  it("exposes hasRealSubscription as a BOOLEAN, never the Stripe id", async () => {
    seedUsers([userRow({ stripeSubscriptionId: "sub_secret123" })]);
    const body = await getJson();
    const row = body.posts.allUsers[0];
    expect(row.hasRealSubscription).toBe(true);
    // A Stripe subscription id has no business being scattered through an
    // admin payload that already carries every user's email.
    expect(JSON.stringify(body)).not.toContain("sub_secret123");
  });

  it("reports hasRealSubscription false for the admin-override SENTINEL", async () => {
    // The sentinel is exactly the value that must stay clobberable.
    seedUsers([userRow({ stripeSubscriptionId: "admin-override" })]);
    const body = await getJson();
    expect(body.posts.allUsers[0].hasRealSubscription).toBe(false);
  });

  // SPEC CHANGED 2026-10-23 (owner: "Don't offer any credits."): the row
  // carried `trialCreditsRemaining` (a credit balance). It now carries
  // `trialEditsRemaining` from `remainingTrialEdits` (pinned interface 4).
  it("⛳ carries trialEditsRemaining, and no trialCreditsRemaining or trialPostsLeft", async () => {
    seedUsers([userRow()]);
    remainingTrialEditsMock.mockResolvedValue(3);
    const body = await getJson();
    const row = body.posts.allUsers[0];
    expect(row.trialUser).toBe(true);
    expect(row.trialEditsRemaining).toBe(3);
    expect(row.trialEndsAt).toBeTypeOf("string");
    expect(row).not.toHaveProperty("trialCreditsRemaining");
    expect(row).not.toHaveProperty("trialPostsLeft");
    expect(db.creditAccountFindMany).not.toHaveBeenCalled();
  });

  it("reads remaining edits once per TRIAL row, never for a non-trial row", async () => {
    seedUsers([userRow({ id: "u-1" }), userRow({ id: "u-2", trialEndsAt: null })]);
    await getJson();
    expect(remainingTrialEditsMock).toHaveBeenCalledTimes(1);
    expect(remainingTrialEditsMock.mock.calls[0]?.[0]).toBe("u-1");
  });

  it("leaves trialEditsRemaining null for a row with no live trial", async () => {
    seedUsers([userRow({ trialEndsAt: null })]);
    remainingTrialEditsMock.mockResolvedValue(5);
    const body = await getJson();
    expect(body.posts.allUsers[0].trialUser).toBe(false);
    expect(body.posts.allUsers[0].trialEditsRemaining).toBeNull();
    expect(remainingTrialEditsMock).not.toHaveBeenCalled();
  });

  it("renders null, not a failed page, when the edit count cannot be read", async () => {
    seedUsers([userRow()]);
    remainingTrialEditsMock.mockRejectedValue(new Error("db hiccup"));
    const body = await getJson();
    expect(body.posts.allUsers[0].trialEditsRemaining).toBeNull();
  });

  it("never reads balances for an admin who may not see the rows", async () => {
    // Same gate as `allUsers`: a `page:stats`-only admin gets neither the rows
    // nor anything derived from them.
    callerAdminGrantsMock.mockResolvedValue(["page:stats"]);
    seedUsers([userRow()]);
    const body = await getJson();
    expect(body.posts.allUsers).toEqual([]);
    expect(db.creditAccountFindMany).not.toHaveBeenCalled();
    expect(remainingTrialEditsMock).not.toHaveBeenCalled();
  });
});
