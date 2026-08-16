/**
 * Edge-case + adversarial coverage for under-tested lib/plan.ts surface:
 *
 *   - effectivePlan: ADMIN passthrough, active/expired/null trial, the exact
 *     boundary instant, and the trial-only-upgrades-FREE-to-MAX contract.
 *   - getPlanStatus: daysLeft ceil boundaries, trialUser (trialing & no sub),
 *     trialExpired masking when the effective plan is paid, ADMIN-with-trial,
 *     and the null-user path.
 *   - isRealStripeSubscriptionId: null/undefined/sentinel/empty/prefix edges.
 *
 * TOMBSTONE (2026-08-08): a `canCreateWarmupSession` block also lived here (the
 * FREE plan's warmupsPerDay=0 "Pro/Max only" message vs ADMIN unlimited). That
 * function went with the in-app warmup product.
 *
 * effectivePlan/getPlanStatus both read the DB via prisma, so prisma + stripe
 * are mocked — no live DB, no Stripe.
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

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "downgrades a LAPSED, undecided,
  // unpaid trial to FREE (was the free-MAX leak)", which asserted that a past
  // `trialEndsAt` alone drops a stored-MAX row to FREE. Owner ruling: the
  // trial ends on 5 posted videos, not a date, so a past date now resolves
  // NOTHING here — `EffectivePlanUser` carries no post count at all, so
  // `needsTrialDecision` reads the absent count as 0 (< 5) and stays false,
  // and the row falls through to the stored plan unchanged. (The budget-spent
  // path this used to guard is still covered below, in getPlanStatus's
  // "reports trialExpired once the 5 videos are posted" — the shape that
  // actually carries a live count.)
  it("a MAX row with a PAST trial date keeps MAX — a date resolves nothing without a post count", () => {
    expect(
      effectivePlan(
        mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          stripeSubscriptionId: null,
          trialDecisionMade: false,
        }),
      ),
    ).toBe("MAX");
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "gates the exact boundary
  // instant (trialEndsAt === now) to FREE", which asserted a date-equality
  // boundary ends the trial. Owner ruling: the trial ends on 5 posted videos,
  // not a date, so the exact-instant boundary is no longer meaningful — with
  // no post count on this shape, the row falls through to the stored plan
  // exactly as any other past date does.
  it("the exact boundary instant (trialEndsAt === now) also keeps the stored plan — there is no clock", () => {
    expect(
      effectivePlan(
        mk({ plan: "MAX", trialEndsAt: new Date("2026-06-06T12:00:00.000Z") }),
      ),
    ).toBe("MAX");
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

  it("an EXISTING trial user with a PAST date still gets MAX — the date ends nothing", () => {
    expect(
      effectivePlan(
        mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: false,
        }),
      ),
    ).toBe("MAX");
    expect(
      effectivePlan(
        mk({
          plan: "FREE",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: false,
        }),
      ),
    ).toBe("MAX");
  });

  it("a declined FREE user keeps FREE even when trialEndsAt is still in the future", () => {
    expect(
      effectivePlan(
        mk({
          plan: "FREE",
          trialEndsAt: new Date("2026-06-13T12:00:00.000Z"),
          trialDecisionMade: true,
        }),
      ),
    ).toBe("FREE");
  });

  it("five posted videos resolve to FREE on either side of the date", () => {
    for (const trialEndsAt of [
      new Date("2020-01-01T00:00:00.000Z"),
      new Date("2026-06-13T12:00:00.000Z"),
    ]) {
      expect(
        effectivePlan({
          ...mk({ plan: "MAX", trialEndsAt }),
          trialPostsPublished: 5,
        }),
      ).toBe("FREE");
    }
  });

  it("four posted videos keep MAX — the 6th video is the one that ends it", () => {
    expect(
      effectivePlan({
        ...mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
        }),
        trialPostsPublished: 4,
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
      trialPostsPublished: 0,
      trialCampaignsUsed: 0,
      trialDecisionMade: false,
      stripeSubscriptionId: null,
      // The V2 free-plan wall's ONLY carve-out (needsFreePlanUpgrade). Keyed on
      // this column, never on `trialEndsAt: null` — both live writers of a FREE
      // creator row NULL that date, so it exempted cancelled ex-customers and
      // caught trial-recyclers instead of coaches.
      isCoachingAccount: false,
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
    // ⚠️ Was `expect(status!.trial.daysLeft).toBe(3)`. There is no daysLeft —
    // the trial is measured in videos (owner ruling, 2026-08-15).
    expect(status!.trial).not.toHaveProperty("daysLeft");
    expect(status!.trial.postsRemaining).toBe(5);
    // limits should be MAX limits (effective plan), not FREE.
    // ⬅️ 2026-08-08: MAX's daily cap is 100 (owner: "for max do 100").
    expect(status!.limits.postsPerDay).toBe(100);
    expect(status!.posts.limit).toBe(100);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "ceil-rounds a sub-24h remaining
  // trial to daysLeft = 1" — a correct assertion about a countdown that no
  // longer exists. The same input must now produce no day number at all, and an
  // hour from `trialEndsAt` must be indistinguishable from a week from it.
  it("emits NO daysLeft, however close trialEndsAt is", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-06T13:00:00.000Z") }), // +1h
    );

    const status = await getPlanStatus("u1");
    expect(status!.trial).not.toHaveProperty("daysLeft");
    expect(status!.trial.isTrialing).toBe(true);
    expect(status!.trial.postsRemaining).toBe(5);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "reports daysLeft = 0 and
  // trialExpired for an expired-trial FREE user" — the assertion that a PAST
  // `trialEndsAt` ends the trial. It does not. A creator who signed up months
  // ago and never posted still has all five videos.
  it("a PAST trialEndsAt with no posts is STILL trialing, NOT expired", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-05T12:00:00.000Z") }), // yesterday
    );

    const status = await getPlanStatus("u1");

    expect(status!.trial.isTrialing).toBe(true);
    expect(status!.trial.trialExpired).toBe(false);
    expect(status!.trial).not.toHaveProperty("daysLeft");
    expect(status!.trial.postsRemaining).toBe(5);
    // The date fires NOTHING. This row is still gated, but by the V2 FREE-plan
    // wall (`needsFreePlanUpgrade`, raw plan is FREE), never by a trial clock.
    expect(status!.needsDecision).toBe(true);
  });

  // The replacement for what the case above used to prove: the trial DOES end,
  // and this is the only thing that ends it.
  it("reports trialExpired once the 5 videos are posted, on EITHER side of the date", async () => {
    for (const trialEndsAt of [
      new Date("2026-06-05T12:00:00.000Z"), // yesterday
      new Date("2026-06-09T12:00:00.000Z"), // three days out
    ]) {
      mockUserFindUnique.mockResolvedValue(userRow({ trialEndsAt }));
      mockScheduledPostCount.mockResolvedValue(5); // all 5 videos settled

      const status = await getPlanStatus("u1");

      expect(status!.trial.isTrialing).toBe(false);
      expect(status!.trial.trialExpired).toBe(true);
      expect(status!.trial.postsRemaining).toBe(0);
      expect(status!.trialUser).toBe(false);
      expect(status!.needsDecision).toBe(true);
    }
    mockScheduledPostCount.mockResolvedValue(0);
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

  // ═══════════════════════════════════════════════════════════════════════
  // needsDecision — V2: the free plan was retired (owner, 2026-08-11)
  // ═══════════════════════════════════════════════════════════════════════
  //
  // getPlanStatus is THE seam both auth paths funnel through: requireSession()
  // (lib/session.ts) resolves only a userId from the NextAuth session — it
  // never reads which provider authenticated the request — and getPlanStatus
  // re-reads plan/trial fields fresh from the DB by that userId alone. So a
  // FREE user login is walled off identically whether they signed in via
  // CredentialsProvider or GoogleProvider (lib/auth.ts): there is no branch
  // here, or anywhere between requireSession and this function, that could
  // treat the two differently.
  describe("needsDecision — genuinely-FREE creators are walled off (needsFreePlanUpgrade)", () => {
    it("gates a stored-FREE creator (decided, real trial history) — needsDecision true", async () => {
      // This is exactly the shape a click of the OLD "decline" button on
      // /pricing/decide left behind, and exactly the population the owner's
      // ruling targets: FREE, decided, done, but no longer allowed to stay.
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "FREE",
          trialEndsAt: new Date("2026-01-01T00:00:00.000Z"),
          trialDecisionMade: true,
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.storedPlan).toBe("FREE");
      expect(status!.plan).toBe("FREE");
      expect(status!.needsDecision).toBe(true);
    });

    it("gates a stored-FREE creator with an undecided, long-lapsed trial too (both triggers agree)", async () => {
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "FREE",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: false,
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.needsDecision).toBe(true);
    });

    it("does NOT gate a coaching account: FREE plan, isCoachingAccount, never decided", async () => {
      // lib/team/provision.ts's exact shape. Must reach the org workspace, not
      // /pricing/decide — a coach is not a creator subscription.
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "FREE",
          isCoachingAccount: true,
          trialEndsAt: null,
          trialDecisionMade: false,
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.needsDecision).toBe(false);
    });

    it("DOES gate a cancelled ex-customer on FREE with a null trialEndsAt", async () => {
      // The cohort the old `trialEndsAt !== null` carve-out silently exempted:
      // `deactivatePro` writes exactly this shape, and `needsTrialDecision`
      // short-circuits on the null date, so nothing else was left to gate them.
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "FREE",
          isCoachingAccount: false,
          trialEndsAt: null,
          trialDecisionMade: true,
        }),
      );

      expect((await getPlanStatus("u1"))!.needsDecision).toBe(true);
    });

    it("does not gate LITE — the V2 migration target for former PRO/MAX", async () => {
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "LITE",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: true,
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.needsDecision).toBe(false);
    });

    it("does not gate ADMIN, even with a lapsed trial in the row (\"admin plans stay admin\")", async () => {
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "ADMIN",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: false,
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.plan).toBe("ADMIN");
      expect(status!.needsDecision).toBe(false);
    });

    it("does not gate an active-trial MAX user (mid-trial, never touched FREE)", async () => {
      mockUserFindUnique.mockResolvedValue(
        userRow({
          plan: "MAX",
          trialEndsAt: new Date("2026-06-09T12:00:00.000Z"),
          trialDecisionMade: false,
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.needsDecision).toBe(false);
    });
  });
});
