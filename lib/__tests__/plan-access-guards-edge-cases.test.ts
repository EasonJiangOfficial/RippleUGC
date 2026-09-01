/**
 * Edge-case coverage for the plan ACCESS GUARDS in lib/plan.ts:
 *
 *   - requireProUser / requireMaxUser: FREE blocked (403), missing user (404),
 *     upstream session error passthrough, ADMIN allowed, active-trial allowed,
 *     paid-PRO blocked from Max-only.
 *   - cancelStripeSubscription: real sub_ id → subscriptions.cancel; non-real
 *     id (incl. admin-override) + customerId → list+cancel-all fallback; no
 *     subscription + no customer → no-op; missing user → no-op; Stripe error is
 *     swallowed (best-effort, never throws into the delete path).
 *   - redirectIfNotPro / redirectIfNotMax: unauth → /login, missing user →
 *     /login, insufficient plan → /settings, sufficient plan → no redirect.
 *
 * All DB / Stripe / session boundaries are mocked — no live DB, no Stripe.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// ── prisma ───────────────────────────────────────────────────────────────────
const mockUserFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
  },
}));

// ── stripe ───────────────────────────────────────────────────────────────────
const mockSubCancel = vi.fn();
const mockSubList = vi.fn();
const mockSubUpdate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: {
    subscriptions: {
      cancel: (...a: unknown[]) => mockSubCancel(...a),
      list: (...a: unknown[]) => mockSubList(...a),
      update: (...a: unknown[]) => mockSubUpdate(...a),
    },
  },
}));

// ── session (used by requireProUser/requireMaxUser via requireSession) ────────
const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── next-auth + auth options (used by the redirect* helpers) ──────────────────
const mockGetServerSession = vi.fn();
vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => mockGetServerSession(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));

// ── next/navigation redirect (dynamically imported inside lib/plan.ts) ────────
// Next's redirect() throws a control-flow signal; emulate that so we can assert
// the target without the helper continuing past the call.
const mockRedirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

import { NextResponse } from "next/server";
import {
  cancelStripeSubscription,
  redirectIfNotMax,
  redirectIfNotPro,
  requireMaxUser,
  requireProUser,
  requireSoftwareFeatureUser,
} from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ── requireSoftwareFeatureUser ───────────────────────────────────────────────
//
// The guard added on 2026-08-15 for the SOFTWARE feature set — the inspiration
// library + scraper, the research agent, AI Video Feedback, Drive batch import,
// Discord/Slack auto-feedback. Owner: *"give LITE everything except boosted."*
//
// It differs from `requireProUser` on exactly one cohort — a paying LITE
// subscriber — and that single difference is what these cases pin from both
// sides. Everything else (session passthrough, missing row, FREE, ADMIN,
// trial-funded) must behave IDENTICALLY, because both guards are
// `requirePlanAccess` with a different tier set and the shared trial denial
// lives in the shared half.

describe("requireSoftwareFeatureUser", () => {
  beforeEach(() => {
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  });

  it("⛳ ALLOWS a paying LITE user — the whole point of the guard", () => {
    // Written as the FIRST case deliberately: if this one ever goes red the
    // owner's ruling has been reverted, whatever else still passes.
    mockUserFindUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_real",
      trialDecisionMade: true,
    });

    return requireSoftwareFeatureUser().then((result) => {
      expect(result.userId).toBe("u1");
      expect(result.error).toBeNull();
    });
  });

  it("and requireProUser still REFUSES that same LITE user", async () => {
    // The other half of the difference. Without this, widening
    // `PRO_TIER_PLANS` to contain LITE would make the case above pass while
    // silently handing LITE the VA seats — a human being's working hours.
    mockUserFindUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_real",
      trialDecisionMade: true,
    });

    const result = await requireProUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("blocks a FREE user with 403 — FREE is the lapsed state, not a sold tier", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("BLOCKS a trial-funded user, exactly as requireProUser does", async () => {
    // ⚠️ THE ASSERTION THAT MAKES THE WIDENING SAFE. `effectivePlan` resolves an
    // active undecided trial to MAX, which IS in SOFTWARE_FEATURE_PLANS — so
    // the tier set alone would admit every free trial. `requirePlanAccess`'s
    // `isTrialFunded` denial is what stops it, and it is shared, not
    // re-implemented. If this goes red, the trial has silently been given the
    // whole feature set.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("allows an ADMIN user", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "ADMIN", trialEndsAt: null });

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("passes through the upstream session error without hitting the DB", async () => {
    const unauth = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauth });

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBeNull();
    expect(result.error).toBe(unauth);
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the session is valid but the user row is gone", async () => {
    mockUserFindUnique.mockResolvedValue(null);

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(404);
  });
});

// ── requireProUser / requireMaxUser ──────────────────────────────────────────

describe("requireProUser", () => {
  beforeEach(() => {
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  });

  it("passes through the upstream session error (401) without hitting the DB", async () => {
    const unauth = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauth });

    const result = await requireProUser();

    expect(result.userId).toBeNull();
    expect(result.error).toBe(unauth);
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the session is valid but the user row is gone", async () => {
    mockUserFindUnique.mockResolvedValue(null);

    const result = await requireProUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(404);
  });

  it("blocks a FREE user with 403 and a Pro upsell message", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });

    const result = await requireProUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
    const body = await result.error!.json();
    expect(body.error).toContain("Pro");
  });

  it("allows a paid PRO user", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });

    const result = await requireProUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("allows an ADMIN user", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "ADMIN", trialEndsAt: null });

    const result = await requireProUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  // ── INVERTED 2026-08-14 ──────────────────────────────────────────────────
  // This case used to be "allows a FREE user inside an active trial (effective
  // MAX ∈ allowed)". Owner ruling: the trial is "5 videos with auto-posting,
  // auto-warmup and auto-editing" — the PRO-tier FEATURE set requireProUser
  // gates (Drive import, inspiration/research agent, …) was never part of that
  // promise. requirePlanAccess (lib/plan.ts) now also refuses a trial-funded
  // account even though `allowedPlans` admits its effective MAX — see
  // lib/plan-entitlement.ts#isProTierFeatureEligible. Inverted, not deleted.
  it("BLOCKS a trial-funded user (effective MAX, no subscription) — not part of the 5-video trial (was: allowed)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireProUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("still allows a paying subscriber even with a stray future trialEndsAt (a real sub always wins)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: "sub_live123",
      trialDecisionMade: true,
    });

    const result = await requireProUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });
});

describe("requireMaxUser", () => {
  beforeEach(() => {
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  });

  it("blocks a paid PRO user from a Max-only feature (403, Max message)", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });

    const result = await requireMaxUser();

    expect(result.error?.status).toBe(403);
    const body = await result.error!.json();
    expect(body.error).toContain("Max");
  });

  it("allows MAX and ADMIN", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "MAX", trialEndsAt: null });
    expect((await requireMaxUser()).userId).toBe("u1");

    mockUserFindUnique.mockResolvedValue({ plan: "ADMIN", trialEndsAt: null });
    expect((await requireMaxUser()).userId).toBe("u1");
  });
});

// ── cancelStripeSubscription ─────────────────────────────────────────────────

describe("cancelStripeSubscription", () => {
  it("cancels a real sub_ subscription directly (no list fallback)", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_real",
    });
    mockSubCancel.mockResolvedValue({});

    await cancelStripeSubscription("u1");

    expect(mockSubCancel).toHaveBeenCalledWith("sub_real", { prorate: false });
    expect(mockSubList).not.toHaveBeenCalled();
  });

  it("falls back to list+cancel-all for the admin-override sentinel (not a real sub)", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "admin-override",
    });
    mockSubList.mockResolvedValue({ data: [{ id: "sub_a" }, { id: "sub_b" }] });
    mockSubCancel.mockResolvedValue({});

    await cancelStripeSubscription("u1");

    expect(mockSubList).toHaveBeenCalledWith({
      customer: "cus_1",
      status: "active",
      limit: 10,
    });
    expect(mockSubCancel).toHaveBeenCalledWith("sub_a", { prorate: false });
    expect(mockSubCancel).toHaveBeenCalledWith("sub_b", { prorate: false });
    expect(mockSubCancel).toHaveBeenCalledTimes(2);
  });

  it("lists and cancels active subs when only a customerId is known (no sub id)", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });
    mockSubList.mockResolvedValue({ data: [{ id: "sub_x" }] });
    mockSubCancel.mockResolvedValue({});

    await cancelStripeSubscription("u1");

    expect(mockSubCancel).toHaveBeenCalledWith("sub_x", { prorate: false });
  });

  it("is a no-op when the user has neither a sub id nor a customer id", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    await cancelStripeSubscription("u1");

    expect(mockSubCancel).not.toHaveBeenCalled();
    expect(mockSubList).not.toHaveBeenCalled();
  });

  it("is a no-op when the user row does not exist", async () => {
    mockUserFindUnique.mockResolvedValue(null);

    await cancelStripeSubscription("ghost");

    expect(mockSubCancel).not.toHaveBeenCalled();
    expect(mockSubList).not.toHaveBeenCalled();
  });

  it("swallows a Stripe failure (best-effort — never throws into the delete path)", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_real",
    });
    mockSubCancel.mockRejectedValue(new Error("stripe 500"));

    await expect(cancelStripeSubscription("u1")).resolves.toBeUndefined();
  });

  // ── { atPeriodEnd: true } — the V2 merge-day shape ─────────────────────────
  // The owner's 2026-08-31 ruling: the NEXT charge must not happen, but the
  // cycle they already paid for is honoured in full. Same helper, one option —
  // scripts/v2-merge-day-lite-migration.mts must never grow a second
  // cancellation path.

  it("schedules the end instead of cancelling when atPeriodEnd is set", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_real",
    });
    mockSubUpdate.mockResolvedValue({});

    await cancelStripeSubscription("u1", { atPeriodEnd: true });

    expect(mockSubUpdate).toHaveBeenCalledWith("sub_real", {
      cancel_at_period_end: true,
    });
    // ⛔ NOTHING is cancelled outright — that would take back paid-for time and
    // open a refund conversation nobody asked for.
    expect(mockSubCancel).not.toHaveBeenCalled();
  });

  it("still cancels immediately by default — every pre-existing caller is unchanged", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_real",
    });
    mockSubCancel.mockResolvedValue({});

    await cancelStripeSubscription("u1");

    expect(mockSubCancel).toHaveBeenCalledWith("sub_real", { prorate: false });
    expect(mockSubUpdate).not.toHaveBeenCalled();
  });

  it("applies atPeriodEnd to every subscription on the customer-wide fallback", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });
    mockSubList.mockResolvedValue({ data: [{ id: "sub_a" }, { id: "sub_b" }] });
    mockSubUpdate.mockResolvedValue({});

    await cancelStripeSubscription("u1", { atPeriodEnd: true });

    expect(mockSubUpdate).toHaveBeenCalledWith("sub_a", {
      cancel_at_period_end: true,
    });
    expect(mockSubUpdate).toHaveBeenCalledWith("sub_b", {
      cancel_at_period_end: true,
    });
    expect(mockSubCancel).not.toHaveBeenCalled();
  });

  it("swallows a Stripe failure on the atPeriodEnd path too — the sweep must verify, not trust", async () => {
    mockUserFindUnique.mockResolvedValue({
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_real",
    });
    mockSubUpdate.mockRejectedValue(new Error("stripe 500"));

    await expect(
      cancelStripeSubscription("u1", { atPeriodEnd: true }),
    ).resolves.toBeUndefined();
  });
});

// ── redirectIfNotPro / redirectIfNotMax ──────────────────────────────────────

async function expectRedirect(
  fn: () => Promise<void>,
  target: string,
): Promise<void> {
  await expect(fn()).rejects.toThrow(`NEXT_REDIRECT:${target}`);
  expect(mockRedirect).toHaveBeenCalledWith(target);
}

describe("redirectIfNotPro / redirectIfNotMax", () => {
  it("redirects an unauthenticated visitor to /login", async () => {
    mockGetServerSession.mockResolvedValue(null);
    await expectRedirect(redirectIfNotPro, "/login");
  });

  it("redirects to /login when the session has a user but no id", async () => {
    mockGetServerSession.mockResolvedValue({ user: {} });
    await expectRedirect(redirectIfNotPro, "/login");
  });

  it("redirects to /login when the user row is missing", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue(null);
    await expectRedirect(redirectIfNotPro, "/login");
  });

  it("redirects a FREE user to /billing for a Pro-gated page", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
    await expectRedirect(redirectIfNotPro, "/billing");
  });

  it("does NOT redirect a PRO user on a Pro-gated page", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });

    await expect(redirectIfNotPro()).resolves.toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("redirects a PRO user to /billing for a MAX-gated page", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    await expectRedirect(redirectIfNotMax, "/billing");
  });

  // ── INVERTED 2026-08-14 ──────────────────────────────────────────────────
  // Was "does NOT redirect an active-trial FREE user (effective MAX) on a
  // MAX-gated page". `redirectIfMissingAccess` now also refuses a trial-
  // funded user — see the matching requireProUser inversion above and
  // lib/plan-entitlement.ts#isProTierFeatureEligible.
  it("redirects a trial-funded user (effective MAX, no subscription) to /billing on a MAX-gated page (was: no redirect)", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await expectRedirect(redirectIfNotMax, "/billing");
  });

  it("does NOT redirect a paying subscriber even with a stray future trialEndsAt", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: "sub_live123",
      trialDecisionMade: true,
    });

    await expect(redirectIfNotMax()).resolves.toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});
