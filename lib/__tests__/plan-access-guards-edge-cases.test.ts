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
  requireInspirationUser,
  requireMaxUser,
  requireProUser,
  requireResearchAgentUser,
  requireSoftwareFeatureUser,
} from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ── requireInspirationUser ───────────────────────────────────────────────────
//
// The guard added on 2026-09-03 for the INSPIRATION LIBRARY. Owner, verbatim:
// *"limit the inspiration page to pro and max plan no lite, adjust the pricing
// cards throughout the interface to reflect this"* and *"also adjust the
// gating"*.
//
// It sits BETWEEN the two guards this file already covers, and the cohort that
// separates it from each is what these cases pin:
//   · from `requireSoftwareFeatureUser` — a paying LITE subscriber, who keeps
//     the software set and loses the library;
//   · from `requireResearchAgentUser` — a paying PRO subscriber, who gets the
//     library and not the agent (owner, 2026-08-31).
// Both rulings are live, and each is only one tier wide. A change that makes
// either of those two cohorts agree with its neighbour has collapsed a tier.

describe("requireInspirationUser", () => {
  beforeEach(() => {
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  });

  const payingOn = (plan: string) => ({
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: "sub_real",
    trialDecisionMade: true,
  });

  it("⛔ REFUSES a paying LITE user with 403 — the whole point of the guard", async () => {
    // First case deliberately: if this goes red today's ruling has been
    // reverted, whatever else still passes.
    mockUserFindUnique.mockResolvedValue(payingOn("LITE"));

    const result = await requireInspirationUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
    // The SHAPE matters as much as the status: every client that renders an
    // upgrade wall off a refusal reads this body.
    await expect(result.error!.json()).resolves.toEqual({
      error: "This is a Pro feature. Upgrade to access it.",
    });
  });

  it("and requireSoftwareFeatureUser still ADMITS that same LITE user", async () => {
    // The other half of the difference, and the fence around the ruling. The
    // owner took ONE feature off LITE; without this, "no inspiration for LITE"
    // could be implemented by dropping LITE from `SOFTWARE_FEATURE_PLANS` and
    // silently take Drive batch import, AI Video Feedback, Discord/Slack
    // auto-feedback and view refreshes with it.
    mockUserFindUnique.mockResolvedValue(payingOn("LITE"));

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("ALLOWS a paying PRO user — owner, 2026-08-31: PRO keeps the inspiration page", async () => {
    mockUserFindUnique.mockResolvedValue(payingOn("PRO"));

    const result = await requireInspirationUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("but requireResearchAgentUser still REFUSES that same PRO user", async () => {
    // *"allow the new pro plan to have the inspiration page but don't allow
    // them to have the ripple agent"*. PRO is the one cohort where the library
    // and the agent disagree, so collapsing the Ask routes onto this new guard
    // would hand PRO a metered LLM feature it is explicitly denied.
    mockUserFindUnique.mockResolvedValue(payingOn("PRO"));

    const result = await requireResearchAgentUser();

    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("ALLOWS a paying MAX user and an ADMIN", async () => {
    mockUserFindUnique.mockResolvedValue(payingOn("MAX"));
    await expect(requireInspirationUser()).resolves.toMatchObject({
      userId: "u1",
      error: null,
    });

    mockUserFindUnique.mockResolvedValue(payingOn("ADMIN"));
    await expect(requireInspirationUser()).resolves.toMatchObject({
      userId: "u1",
      error: null,
    });
  });

  it("ALLOWS an active trial — it resolves to MAX (owner: 'Trial gets max feature set')", async () => {
    // Today's narrowing must not re-hide the Inspiration nav row from a
    // trialling account. That was a LIVE bug the owner reported on 2026-08-31,
    // and it is exactly what a plan-name check written here would reproduce.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireInspirationUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("REFUSES a FREE user and a LAPSED trial with 403", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
    await expect(requireInspirationUser()).resolves.toMatchObject({
      userId: null,
    });

    // The clock, not the post count, is what ends a trial — see the
    // requireSoftwareFeatureUser cases below. A lapsed trial resolves to FREE,
    // and FREE is in no set, so it does NOT fall back to LITE's entitlement.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    const lapsed = await requireInspirationUser();
    expect(lapsed.userId).toBeNull();
    expect(lapsed.error?.status).toBe(403);
  });

  it("passes an upstream session error straight through, unwrapped", async () => {
    const authError = NextResponse.json({ error: "no" }, { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: authError });

    const result = await requireInspirationUser();

    expect(result.error).toBe(authError);
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });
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

  // ── INVERTED 2026-08-31 ─────────────────────────────────────────────────
  // WAS "BLOCKS a trial-funded user, exactly as requireProUser does", on the
  // 2026-08-14 ruling that the trial was five videos with auto-posting,
  // auto-warmup and auto-editing and nothing else.
  //
  // Owner, 2026-08-31, verbatim: *"Trial gets max feature set"*. Reported after
  // the Inspiration nav row was hidden from the owner's own trial account —
  // this denial, in `requirePlanAccess`, is what hid it. `effectivePlan` has
  // always resolved an active undecided trial to MAX; every gate now agrees
  // with it. Inverted, not deleted.
  it("ALLOWS a trial-funded user — owner, 2026-08-31: the trial gets the MAX feature set (was: blocked)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireSoftwareFeatureUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("ALLOWS a trial that published five videos, and BLOCKS a LAPSED one", async () => {
    // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "a SPENT trial is
    // refused — the five-video budget is what ends it". The owner struck that
    // bound: *"it should be 7 days, theres no 5 posts and the trial is over,
    // the person can use normal api posting, they have enough credits for 5
    // boosted posts"*. So five published videos keep the MAX feature set, and
    // what still collapses the row to FREE is the CLOCK — asserted below, so
    // this file still proves the trial ENDS as well as that it was widened.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
        id: `p${i}`,
        status: "POSTED",
        postedAt: new Date(),
        scheduledFor: new Date(),
      })),
    });
    expect((await requireSoftwareFeatureUser()).userId).toBe("u1");

    // The CLOCK, with nothing published, is what still returns 403.
    mockUserFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    const lapsed = await requireSoftwareFeatureUser();
    expect(lapsed.userId).toBeNull();
    expect(lapsed.error?.status).toBe(403);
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

  // ── INVERTED TWICE. 2026-08-14 blocked it; 2026-08-31 allows it again. ───
  // Originally "allows a FREE user inside an active trial (effective MAX ∈
  // allowed)". The 2026-08-14 ruling narrowed the trial to five videos with
  // auto-posting, auto-warmup and auto-editing, so `requirePlanAccess` refused
  // a trial-funded account even though `allowedPlans` admitted its effective
  // MAX. Owner, 2026-08-31, verbatim: *"Trial gets max feature set"* — that
  // denial is gone from the shared guard. Inverted, never deleted, so the
  // history of the rule is readable from the test that pins it.
  it("ALLOWS a trial-funded user (effective MAX, no subscription) — owner, 2026-08-31 (was: blocked)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireProUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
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

  // ── INVERTED TWICE, back to the original. 2026-08-14 redirected it;
  // 2026-08-31 does not. Owner: *"Trial gets max feature set"*, so a page-level
  // gate must let a trialling creator through exactly as a MAX creator is.
  // The matching `requireProUser` inversion is above.
  it("does NOT redirect a trial-funded user (effective MAX) on a MAX-gated page — owner, 2026-08-31", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    await expect(redirectIfNotMax()).resolves.toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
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

// ── requireResearchAgentUser ─────────────────────────────────────────────────
//
// NEW 2026-08-31. Owner, verbatim: *"Allow the new pro plan to have the
// inspiration page but don't allow them to have the ripple agent"*, and for
// what PRO gets instead: *"they should just do it on the support page and also
// have the help or help support bot in the corner"*.
//
// It is `requirePlanAccess(RESEARCH_AGENT_PLANS)` — MAX, ADMIN, and an active
// trial. LITE moves with PRO: it previously had a CAPPED research agent, and
// the cheaper tier cannot keep a feature the tier above it is denied.
//
// ⛔ It is NOT `requireMaxUser`, which stays a tombstone with zero non-test
// callers (lib/__tests__/plan-pro-max-feature-parity.test.ts pins that).
describe("requireResearchAgentUser", () => {
  const PAYING = { trialEndsAt: null, stripeSubscriptionId: "sub_real", trialDecisionMade: true };

  beforeEach(() => {
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  });

  it.each(["MAX", "ADMIN"] as const)("ALLOWS a paying %s user", async (plan) => {
    mockUserFindUnique.mockResolvedValue({ plan, ...PAYING });

    const result = await requireResearchAgentUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it.each(["PRO", "LITE", "FREE"] as const)(
    "REFUSES a %s user with 403 — the library stays open, the agent does not",
    async (plan) => {
      mockUserFindUnique.mockResolvedValue({ plan, ...PAYING });

      const result = await requireResearchAgentUser();

      expect(result.userId).toBeNull();
      expect(result.error?.status).toBe(403);
    },
  );

  it("ALLOWS a trial-funded user — the trial gets the MAX feature set", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const result = await requireResearchAgentUser();

    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });

  it("and requireSoftwareFeatureUser still ADMITS the same PRO and LITE users", async () => {
    // The single difference between the two guards, pinned from both sides. If
    // this goes red, PRO or LITE has lost the inspiration library as well as
    // the agent, which is not what the owner ruled.
    for (const plan of ["PRO", "LITE"] as const) {
      mockUserFindUnique.mockResolvedValue({ plan, ...PAYING });
      const result = await requireSoftwareFeatureUser();
      expect(result.userId, plan).toBe("u1");
      expect(result.error, plan).toBeNull();
    }
  });
});
