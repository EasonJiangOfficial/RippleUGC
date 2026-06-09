/**
 * Edge-case + adversarial coverage for under-tested lib/plan.ts surface:
 *
 *   - effectivePlan: ADMIN passthrough, active/expired/null trial, the exact
 *     boundary instant, and the trial-only-upgrades-FREE-to-MAX contract.
 *   - getPlanStatus: daysLeft ceil boundaries, trialUser (trialing & no sub),
 *     trialExpired masking when the effective plan is paid, ADMIN-with-trial,
 *     and the null-user path.
 *   - canCreateWarmupSession: the FREE plan's warmupsPerDay=0 "Pro/Max only"
 *     message vs ADMIN unlimited.
 *   - isRealStripeSubscriptionId: null/undefined/sentinel/empty/prefix edges.
 *
 * effectivePlan/getPlanStatus/canCreateWarmupSession all read the DB via
 * prisma, so prisma + stripe are mocked — no live DB, no Stripe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockUserFindUnique = vi.fn();
const mockScheduledPostCount = vi.fn();
const mockCampaignCount = vi.fn();
const mockEngagementSessionCount = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    scheduledPost: { count: (...a: unknown[]) => mockScheduledPostCount(...a) },
    campaign: { count: (...a: unknown[]) => mockCampaignCount(...a) },
    engagementSession: {
      count: (...a: unknown[]) => mockEngagementSessionCount(...a),
    },
  },
}));

vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: { subscriptions: { cancel: vi.fn(), list: vi.fn() } },
}));

import {
  canCreateWarmupSession,
  effectivePlan,
  getPlanStatus,
  isRealStripeSubscriptionId,
  type Plan,
} from "@/lib/plan";

// ── effectivePlan (pure — no DB) ─────────────────────────────────────────────

describe("effectivePlan", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-06T12:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("returns ADMIN regardless of trial state", () => {
    expect(
      effectivePlan({ plan: "ADMIN", trialEndsAt: new Date(0) }),
    ).toBe("ADMIN");
    expect(
      effectivePlan({
        plan: "ADMIN",
        trialEndsAt: new Date("2030-01-01T00:00:00.000Z"),
      }),
    ).toBe("ADMIN");
    expect(effectivePlan({ plan: "ADMIN", trialEndsAt: null })).toBe("ADMIN");
  });

  it("upgrades a FREE user with an active future trial to MAX", () => {
    expect(
      effectivePlan({
        plan: "FREE",
        trialEndsAt: new Date("2026-06-06T12:00:01.000Z"),
      }),
    ).toBe("MAX");
  });

  it("falls back to the stored plan when the trial has expired", () => {
    expect(
      effectivePlan({
        plan: "FREE",
        trialEndsAt: new Date("2026-06-06T11:59:59.000Z"),
      }),
    ).toBe("FREE");
  });

  it("falls back to the stored plan when trialEndsAt is null", () => {
    expect(effectivePlan({ plan: "PRO", trialEndsAt: null })).toBe("PRO");
    expect(effectivePlan({ plan: "FREE", trialEndsAt: null })).toBe("FREE");
  });

  it("treats the exact boundary instant (trialEndsAt === now) as EXPIRED", () => {
    // isTrialActive uses strict `>` (getTime() > Date.now()), so a trial that
    // ends at exactly `now` is no longer active. This is intentionally the
    // OPPOSITE of needsTrialDecision (lib/trial-gate.ts), which uses `<=` and
    // DOES gate at the boundary — pinning both keeps the two in lockstep at the
    // edge: the moment the trial ends, the effective plan drops AND the user is
    // gated to decide. (No grace window where they keep MAX but aren't gated.)
    expect(
      effectivePlan({
        plan: "FREE",
        trialEndsAt: new Date("2026-06-06T12:00:00.000Z"),
      }),
    ).toBe("FREE");
  });

  it("does NOT downgrade a paid MAX user whose trial expired (keeps MAX)", () => {
    // A genuinely-paid MAX user with an old/expired trialEndsAt stays MAX via
    // the stored plan, not via the trial branch.
    expect(
      effectivePlan({
        plan: "MAX",
        trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
      }),
    ).toBe("MAX");
  });

  it("does NOT downgrade a PRO user whose trial is still active (trial would only ever UP it to MAX)", () => {
    // The trial branch returns MAX for any active trial regardless of stored
    // plan — so a PRO user inside an active trial is effectively MAX.
    expect(
      effectivePlan({
        plan: "PRO",
        trialEndsAt: new Date("2026-06-13T12:00:00.000Z"),
      }),
    ).toBe("MAX");
  });
});

// ── isRealStripeSubscriptionId ───────────────────────────────────────────────

describe("isRealStripeSubscriptionId", () => {
  it("accepts only a sub_-prefixed string", () => {
    expect(isRealStripeSubscriptionId("sub_123")).toBe(true);
    expect(isRealStripeSubscriptionId("sub_")).toBe(true);
  });

  it("rejects null, undefined, empty and the admin-override sentinel", () => {
    expect(isRealStripeSubscriptionId(null)).toBe(false);
    expect(isRealStripeSubscriptionId(undefined)).toBe(false);
    expect(isRealStripeSubscriptionId("")).toBe(false);
    expect(isRealStripeSubscriptionId("admin-override")).toBe(false);
  });

  it("rejects strings that merely contain sub_ but do not start with it", () => {
    expect(isRealStripeSubscriptionId("not_a_sub_123")).toBe(false);
    expect(isRealStripeSubscriptionId(" sub_123")).toBe(false);
  });
});

// ── canCreateWarmupSession — FREE (zero quota) vs ADMIN (unlimited) ───────────

describe("canCreateWarmupSession — quota edges", () => {
  beforeEach(() => vi.clearAllMocks());

  it("blocks a FREE user with the Pro/Max upsell message (warmupsPerDay = 0)", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });

    const result = await canCreateWarmupSession("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toBe("Auto warmup is available on Pro and Max plans.");
    }
    // The zero-quota branch must short-circuit BEFORE counting sessions.
    expect(mockEngagementSessionCount).not.toHaveBeenCalled();
  });

  it("allows an ADMIN user unconditionally (Infinity quota) without counting", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "ADMIN", trialEndsAt: null });

    const result = await canCreateWarmupSession("u1");

    expect(result).toEqual({ allowed: true });
    expect(mockEngagementSessionCount).not.toHaveBeenCalled();
  });

  it("returns User not found when the user row is missing", async () => {
    mockUserFindUnique.mockResolvedValue(null);

    const result = await canCreateWarmupSession("ghost");

    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toBe("User not found");
  });

  it("treats an active-trial FREE user as MAX (warmup allowed, counted against 25)", async () => {
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
    });
    mockEngagementSessionCount.mockResolvedValue(24);

    const result = await canCreateWarmupSession("u1");

    expect(result).toEqual({ allowed: true });
    // It reached the count step (so it did NOT take the zero-quota FREE branch).
    expect(mockEngagementSessionCount).toHaveBeenCalledTimes(1);
  });
});

// ── getPlanStatus — trial boundaries + flags ─────────────────────────────────

describe("getPlanStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-06T12:00:00.000Z"));
    mockScheduledPostCount.mockResolvedValue(0);
    mockCampaignCount.mockResolvedValue(0);
  });
  afterEach(() => vi.useRealTimers());

  function userRow(overrides: Record<string, unknown> = {}) {
    return {
      plan: "FREE" as Plan,
      planExpiresAt: null,
      trialEndsAt: null,
      trialPostsUsed: 0,
      trialCampaignsUsed: 0,
      trialDecisionMade: false,
      stripeSubscriptionId: null,
      ...overrides,
    };
  }

  it("returns null when the user row does not exist", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    expect(await getPlanStatus("ghost")).toBeNull();
  });

  it("reports an active-trial FREE user as a trialUser on the MAX plan", async () => {
    // Trial ends in ~3 full days from now → ceil = 3.
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-09T12:00:00.000Z") }),
    );

    const status = await getPlanStatus("u1");

    expect(status).not.toBeNull();
    expect(status!.plan).toBe("MAX");
    expect(status!.storedPlan).toBe("FREE");
    expect(status!.isPro).toBe(true);
    expect(status!.isMax).toBe(true);
    expect(status!.isAdmin).toBe(false);
    expect(status!.trialUser).toBe(true);
    expect(status!.trial.isTrialing).toBe(true);
    expect(status!.trial.daysLeft).toBe(3);
    // limits should be MAX limits (effective plan), not FREE.
    expect(status!.limits.postsPerDay).toBe(25);
    expect(status!.posts.limit).toBe(25);
  });

  it("ceil-rounds a sub-24h remaining trial to daysLeft = 1", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-06T13:00:00.000Z") }), // +1h
    );

    const status = await getPlanStatus("u1");
    expect(status!.trial.daysLeft).toBe(1);
    expect(status!.trial.isTrialing).toBe(true);
  });

  it("reports daysLeft = 0 and trialExpired for an expired-trial FREE user", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-05T12:00:00.000Z") }), // yesterday
    );

    const status = await getPlanStatus("u1");

    expect(status!.plan).toBe("FREE"); // trial no longer upgrades
    expect(status!.isPro).toBe(false);
    expect(status!.trialUser).toBe(false);
    expect(status!.trial.isTrialing).toBe(false);
    expect(status!.trial.daysLeft).toBe(0);
    // trialExpired is `!isPro && trialExpired` → surfaced for a now-FREE user.
    expect(status!.trial.trialExpired).toBe(true);
    // An expired-trial, undecided, sub-less user must be gated to decide.
    expect(status!.needsDecision).toBe(true);
  });

  it("does NOT flag trialExpired for a PAID user whose trial date is in the past", async () => {
    // Paid PRO (real sub) with a stale past trialEndsAt: effectivePlan = PRO,
    // isPro = true, so trialExpired is masked to false (no false 'expired' UI).
    mockUserFindUnique.mockResolvedValue(
      userRow({
        plan: "PRO",
        stripeSubscriptionId: "sub_live",
        trialEndsAt: new Date("2026-06-01T12:00:00.000Z"),
      }),
    );

    const status = await getPlanStatus("u1");

    expect(status!.plan).toBe("PRO");
    expect(status!.isPro).toBe(true);
    expect(status!.trial.trialExpired).toBe(false);
    // A real subscriber is never trial-gated.
    expect(status!.needsDecision).toBe(false);
    expect(status!.trialUser).toBe(false);
  });

  it("treats a trialing user WITH a real subscription as NOT a trialUser", async () => {
    // trialUser requires NO subscription; a paying customer inside a Stripe
    // trial is committed, so trialUser must be false even while isTrialing.
    mockUserFindUnique.mockResolvedValue(
      userRow({
        plan: "PRO",
        stripeSubscriptionId: "sub_live",
        trialEndsAt: new Date("2026-06-09T12:00:00.000Z"),
      }),
    );

    const status = await getPlanStatus("u1");

    expect(status!.trial.isTrialing).toBe(true);
    expect(status!.trialUser).toBe(false);
    expect(status!.needsDecision).toBe(false);
  });

  it("reports ADMIN as isAdmin/isPro/isMax and never trial-gated even with an expired trial", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({
        plan: "ADMIN",
        trialEndsAt: new Date("2026-06-05T12:00:00.000Z"), // expired
      }),
    );

    const status = await getPlanStatus("u1");

    expect(status!.plan).toBe("ADMIN");
    expect(status!.isAdmin).toBe(true);
    expect(status!.isPro).toBe(true);
    expect(status!.isMax).toBe(true);
    expect(status!.needsDecision).toBe(false);
    expect(status!.limits.campaigns).toBe(Infinity);
  });

  it("surfaces live post/campaign counts from the DB", async () => {
    mockUserFindUnique.mockResolvedValue(userRow({ plan: "PRO" }));
    mockScheduledPostCount.mockResolvedValue(4);
    mockCampaignCount.mockResolvedValue(2);

    const status = await getPlanStatus("u1");

    expect(status!.posts.today).toBe(4);
    expect(status!.posts.limit).toBe(10); // PRO postsPerDay
    expect(status!.campaigns.used).toBe(2);
    expect(status!.campaigns.limit).toBe(3); // PRO campaigns
    // uploads mirror posts (legacy alias).
    expect(status!.uploads.today).toBe(4);
  });
});
