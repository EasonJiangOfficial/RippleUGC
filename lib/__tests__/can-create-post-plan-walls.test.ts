/**
 * ONE PREDICATE SET DECIDES ENTITLEMENT — the wall and the gate must agree.
 *
 * `getPlanStatus` ORs three predicates into the `needsDecision` the client reads
 * and routes to /pricing/decide on: `needsTrialDecision`,
 * `needsFreePlanUpgrade` and `needsExpiredPlanDecision`. `canCreatePost` —
 * the ONLY plan gate `app/api/posts/route.ts` calls, and therefore the thing
 * that actually decides whether a video goes out — carried only the first.
 *
 * MEASURED on a cancelled subscriber (`deactivatePro` writes `plan: "FREE"`):
 *   getPlanStatus  → {"plan":"FREE","needsDecision":true,"limits":{"postsPerDay":3}}
 *   canCreatePost  → {"allowed":true}
 * i.e. the UI said locked out and the API handed them three posts a day.
 * `needsFreePlanUpgrade`'s own docblock (lib/trial-gate.ts) already named this
 * hole — "FREE, 3 posts/day, forever" — for the two cohorts that NULL
 * `trialEndsAt` and so short-circuit `needsTrialDecision`: a cancelled
 * ex-customer and a caught trial-recycler.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
    // ⬅️ ADDED 2026-09-06. `canCreatePost` now asks the Creator Catalyst
    // wind-down gate whether this row is a wound-down member, and a row with a
    // FUTURE `planExpiresAt` (the case below) reaches that indexed existence
    // check. Defaulted to 0 in `beforeEach` — NOT a member — so every case in
    // this file keeps asserting exactly what it asserted before; the
    // wound-down cohort has its own suite in
    // `lib/__tests__/community-wind-down-override.test.ts`.
    brandMembership: { count: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: { subscriptions: { list: vi.fn() } },
}));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: vi.fn(),
  healMisarchivedJoinedCampaigns: vi.fn(),
}));

import { canCreatePost } from "@/lib/plan";

const DAY = 24 * 60 * 60 * 1000;
const YESTERDAY = new Date(Date.now() - DAY);
const IN_SIX_DAYS = new Date(Date.now() + 6 * DAY);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.brandMembership.count.mockResolvedValue(0);
});

/** The row shape `canCreatePost` selects, with every wall input defaulted off. */
function userRow(over: Record<string, unknown>) {
  return {
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    scheduledPosts: [],
    isCoachingAccount: false,
    planExpiresAt: null,
    ...over,
  };
}

describe("canCreatePost — the retired FREE plan is a wall on the API rail too", () => {
  it("refuses a cancelled ex-customer instead of handing them 3 posts a day", async () => {
    // deactivatePro's exact write: FREE, no sub, trialEndsAt NULLed.
    prismaMock.user.findUnique.mockResolvedValue(userRow({ plan: "FREE" }));

    const res = await canCreatePost("u1");

    expect(res.allowed).toBe(false);
    expect(res.allowed === false && res.reason).toMatch(/Choose a plan/i);
    // NOT the daily-quota refusal — that one would come back tomorrow.
    expect(res.allowed === false && res.reason).not.toMatch(/Daily post limit/i);
    // NOT the trial sentence — this cohort may never have had a trial.
    expect(res.allowed === false && res.reason).not.toMatch(/free trial/i);
  });

  it("does not send a real ADMIN role on FREE to the decide wall", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "FREE", adminRole: "ADMIN" }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("refuses a caught trial-recycler (the fingerprint guard's exact write)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "FREE", trialDecisionMade: true, creatorTrialGrantedAt: YESTERDAY }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(false);
  });

  it("⛳ never walls a creator mid-trial — they STORE FREE and resolve to MAX", async () => {
    // The carve-out `getPlanStatus` applies (`!isTrialing && …`). Walling here
    // would take away the videos the trial exists to give.
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "FREE", trialEndsAt: IN_SIX_DAYS }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("still exempts a coaching seat — an org-side role, never a subscription", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "FREE", isCoachingAccount: true }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });
});

describe("canCreatePost — recorded paid access that has run out is a wall", () => {
  it("refuses a subscriber whose planExpiresAt has passed", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "PRO", stripeSubscriptionId: "sub_live", planExpiresAt: YESTERDAY }),
    );

    const res = await canCreatePost("u1");

    expect(res.allowed).toBe(false);
    expect(res.allowed === false && res.reason).toMatch(/Choose a plan/i);
  });

  it("⛳ does NOT wall an account whose expiry is still in the future", async () => {
    // `hasPendingPlanExpiry` is a NOTICE, never a wall — locking a cohort out
    // early is the one outcome the owner ruled against.
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "PRO", stripeSubscriptionId: "sub_live", planExpiresAt: IN_SIX_DAYS }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("never walls an ADMIN row, expired or not", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "ADMIN", planExpiresAt: YESTERDAY }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("never walls a live paying subscriber", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userRow({ plan: "MAX", stripeSubscriptionId: "sub_live", trialDecisionMade: true }),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });
});
