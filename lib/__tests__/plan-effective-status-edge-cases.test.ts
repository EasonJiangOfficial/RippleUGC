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

  // Fill the subscription + decision fields effectivePlan now requires; tests
  // override only what matters per case. Defaults = a fresh, never-paid user.
  function mk(over: {
    plan: "FREE" | "PRO" | "MAX" | "ADMIN";
    trialEndsAt?: Date | null;
    stripeSubscriptionId?: string | null;
    trialDecisionMade?: boolean;
  }) {
    return {
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      ...over,
    };
  }

  it("returns ADMIN regardless of trial state", () => {
    expect(effectivePlan(mk({ plan: "ADMIN", trialEndsAt: new Date(0) }))).toBe(
      "ADMIN",
    );
    expect(
      effectivePlan(
        mk({ plan: "ADMIN", trialEndsAt: new Date("2030-01-01T00:00:00.000Z") }),
      ),
    ).toBe("ADMIN");
    expect(effectivePlan(mk({ plan: "ADMIN", trialEndsAt: null }))).toBe("ADMIN");
  });

  it("upgrades a user with an active future trial to MAX", () => {
    expect(
      effectivePlan(
        mk({ plan: "MAX", trialEndsAt: new Date("2026-06-06T12:00:01.000Z") }),
      ),
    ).toBe("MAX");
  });

  it("falls back to the stored plan when trialEndsAt is null (decided/paid user)", () => {
    expect(
      effectivePlan(
        mk({ plan: "PRO", trialEndsAt: null, trialDecisionMade: true }),
      ),
    ).toBe("PRO");
    expect(
      effectivePlan(
        mk({ plan: "FREE", trialEndsAt: null, trialDecisionMade: true }),
      ),
    ).toBe("FREE");
  });

  // ── THE LEAK FIX ──────────────────────────────────────────────────────────
  it("downgrades a LAPSED, undecided, unpaid trial to FREE (was the free-MAX leak)", () => {
    // Registration sets plan="MAX"; the trial expired; the user never decided
    // and has no real subscription. Previously effectivePlan fell back to
    // user.plan ("MAX") and handed them free MAX access. Now → FREE.
    expect(
      effectivePlan(
        mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          stripeSubscriptionId: null,
          trialDecisionMade: false,
        }),
      ),
    ).toBe("FREE");
  });

  it("gates the exact boundary instant (trialEndsAt === now) to FREE", () => {
    // needsTrialDecision uses `<=`, so the moment the trial ends the lapsed
    // undecided user drops to FREE.
    expect(
      effectivePlan(
        mk({ plan: "MAX", trialEndsAt: new Date("2026-06-06T12:00:00.000Z") }),
      ),
    ).toBe("FREE");
  });

  it("does NOT downgrade a PAID MAX user whose trial expired (real sub keeps MAX)", () => {
    // A genuinely-paid MAX user: stripeSubscriptionId set → needsTrialDecision
    // is false → falls back to the stored plan ("MAX"), not the trial branch.
    expect(
      effectivePlan(
        mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          stripeSubscriptionId: "sub_paid123",
        }),
      ),
    ).toBe("MAX");
  });

  it("does NOT downgrade a DECIDED FREE→stayed user (trialDecisionMade keeps stored plan)", () => {
    // Lapsed trial who explicitly chose to keep a paid plan or was reconciled:
    // trialDecisionMade=true → not gated → stored plan wins.
    expect(
      effectivePlan(
        mk({
          plan: "PRO",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: true,
        }),
      ),
    ).toBe("PRO");
  });

  it("does NOT downgrade a user whose trial is still active (active trial → MAX)", () => {
    expect(
      effectivePlan(
        mk({ plan: "PRO", trialEndsAt: new Date("2026-06-13T12:00:00.000Z") }),
      ),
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
      // The staff-fulfilment roster relation getPlanStatus selects. Null =
      // unrostered, which is what every production row is today.
      managedByVa: null,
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
    // ⬅️ 2026-08-08: MAX's daily cap is 100 (owner: "for max do 100").
    expect(status!.limits.postsPerDay).toBe(100);
    expect(status!.posts.limit).toBe(100);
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
    expect(status!.posts.limit).toBe(60); // PRO postsPerDay (owner, 2026-08-08)
    expect(status!.campaigns.used).toBe(2);
    // ⬅️ Unlimited normal campaigns on every sold tier since 2026-08-08.
    expect(status!.campaigns.limit).toBe(Infinity);
    // uploads mirror posts (legacy alias).
    expect(status!.uploads.today).toBe(4);
  });

  // ── isVaManaged — drives the Drive READY-folder field (DriveReadyFolderField)
  // Regression coverage for the seam that produces the value: nothing
  // previously asserted on this field, so a future edit could silently drop
  // or mis-derive it (component tests only inject the flag as a prop and can't
  // catch that).
  //
  // ⚠️ Spec Q17 renamed this from `isUltra` and — more importantly — CHANGED THE
  // QUESTION it answers, from a plan tier to roster MEMBERSHIP. The field feeds
  // a staff-fulfilment UI (a VA drops edited cuts into the creator's Drive READY
  // folder), which is only meaningful for a creator a VA is actually filling
  // for. Deriving it from PRO/MAX instead would show that UI to all 140 paying
  // creators, none of whom have a VA.
  describe("isVaManaged", () => {
    it("is true when the creator holds a VaAssignment", async () => {
      mockUserFindUnique.mockResolvedValue(
        userRow({ plan: "PRO", managedByVa: { id: "va-assignment-1" } }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.isVaManaged).toBe(true);
    });

    it.each(["FREE", "PRO", "MAX", "ADMIN"] as const)(
      "is false for EVERY plan when there is no roster row (%s)",
      async (plan) => {
        mockUserFindUnique.mockResolvedValue(userRow({ plan }));

        const status = await getPlanStatus("u1");

        expect(status!.plan).toBe(plan);
        expect(status!.isVaManaged).toBe(false);
      },
    );

    it("is INDEPENDENT of the effective plan: an active-trial FREE user (effective MAX) is not managed", async () => {
      // Stored plan is FREE; an active trial upgrades the EFFECTIVE plan to
      // MAX (isPro/isMax become true). isVaManaged must NOT piggyback on that
      // upgrade — a trial grants entitlements, never a staff assignment — so it
      // stays false even though isPro/isMax flip true.
      mockUserFindUnique.mockResolvedValue(
        userRow({ trialEndsAt: new Date("2026-06-09T12:00:00.000Z") }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.storedPlan).toBe("FREE");
      expect(status!.plan).toBe("MAX");
      expect(status!.isPro).toBe(true);
      expect(status!.isMax).toBe(true);
      expect(status!.isVaManaged).toBe(false);
    });

    it("the two axes are orthogonal: a rostered FREE creator is managed but NOT entitled", async () => {
      // The entitlement/membership split spec Q17 introduced, in one assertion.
      mockUserFindUnique.mockResolvedValue(
        userRow({ plan: "FREE", managedByVa: { id: "va-assignment-1" } }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.isVaManaged).toBe(true);
      expect(status!.isPro).toBe(false);
      expect(status!.isMax).toBe(false);
    });
  });
});
