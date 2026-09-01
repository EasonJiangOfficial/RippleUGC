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
    /** The trial's post budget — the rows EFFECTIVE_PLAN_SELECT returns. */
    scheduledPosts?: { createdAt: Date }[];
    creatorTrialGrantedAt?: Date | null;
  }) {
    return {
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      creatorTrialGrantedAt: null,
      scheduledPosts: [] as { createdAt: Date }[],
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
  it("downgrades a SPENT, undecided, unpaid trial to FREE (was the free-MAX leak)", () => {
    // Registration sets plan="MAX"; the five free videos are posted; the user
    // never decided and has no real subscription. effectivePlan must not fall
    // back to user.plan ("MAX") and hand them free MAX access. → FREE.
    // ⚠️ UPDATED FOR THE OWNER RULING (2026-08-15): this used to be spelled as
    // a PAST trialEndsAt. A past date ends nothing now — the fifth post does.
    expect(
      effectivePlan(
        mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
            createdAt: new Date(2026, 0, i + 1),
          })),
          stripeSubscriptionId: null,
          trialDecisionMade: false,
        }),
      ),
      // ⬅️ RESTORED. The merge replaced this with "MAX" while leaving the case
      // name and its comment intact — the whole point is that a SPENT trial
      // must NOT fall back to the stored MAX.
    ).toBe("FREE");
  });

  it("gates the exact boundary — the FIFTH posted video, not the sixth", () => {
    // ⚠️ THE FIXTURE'S DATE MOVED TO A LIVE ONE (2026-08-31). It was
    // `2026-06-06T12:00` — the frozen `now` exactly — which was a harmless
    // marker while a date ended nothing and is now the trial's LAST INSTANT.
    // Left alone, both halves would have resolved FREE on the clock and this
    // case would have stopped testing the count at all.
    const withPosts = (n: number) =>
      mk({
        plan: "MAX",
        trialEndsAt: new Date("2026-06-13T12:00:00.000Z"),
        scheduledPosts: Array.from({ length: n }, (_, i) => ({
          createdAt: new Date(2026, 0, i + 1),
        })),
      });
    expect(effectivePlan(withPosts(4))).toBe("MAX");
    expect(effectivePlan(withPosts(5))).toBe("FREE");
  });

  // ⚠️ RESTORED, NOT NEW (2026-08-31). The case above used to be titled
  // "gates the exact boundary instant (trialEndsAt === now)" before the
  // 2026-08-15 ruling replaced the instant with a count. The owner has since
  // overridden that ruling himself — *"When I said there was no clock, I didn't
  // think about the system enough back then. Override that and implement the
  // seven-day trial thing again"* — so the instant is a boundary again, and
  // both boundaries now get their own case instead of sharing one.
  it("gates the exact boundary instant — trialEndsAt === now is OVER", () => {
    expect(
      effectivePlan(mk({ plan: "MAX", trialEndsAt: new Date("2026-06-06T12:00:00.000Z") })),
    ).toBe("FREE");
    expect(
      effectivePlan(
        mk({ plan: "MAX", trialEndsAt: new Date("2026-06-06T12:00:00.001Z") }),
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

  // ⚠️ INVERTED TWICE, NEVER DELETED. Original: a lapsed trial resolves FREE.
  // 2026-08-15: "still gets MAX — the date ends nothing". 2026-08-31: back to
  // the original, by the owner's own override — *"When I said there was no
  // clock, I didn't think about the system enough back then. Override that and
  // implement the seven-day trial thing again"*. This is the STRICT direction:
  // an account whose seven days are up stops resolving to the paid tier, on
  // either stored plan, and is asked to choose.
  it("an EXISTING trial user with a PAST date resolves FREE — the seven days ended it", () => {
    expect(
      effectivePlan(
        mk({
          plan: "MAX",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: false,
        }),
      ),
    ).toBe("FREE");
    expect(
      effectivePlan(
        mk({
          plan: "FREE",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          trialDecisionMade: false,
        }),
      ),
    ).toBe("FREE");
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

  it("four posted videos keep MAX — the 5th video is the one that ends it", () => {
    // ⚠️ THE DATE MOVED FROM 2020 TO A LIVE ONE (2026-08-31): with the clock
    // back, a 2020 date ends the trial before the count is consulted and this
    // case would have proved nothing about four videos.
    expect(
      effectivePlan({
        ...mk({
          plan: "MAX",
          trialEndsAt: new Date("2026-06-13T12:00:00.000Z"),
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
      // MARKER only — never an expiry (owner ruling 2026-08-15).
      trialEndsAt: null,
      creatorTrialGrantedAt: null,
      // The trial budget: settled ScheduledPost rows selected by
      // EFFECTIVE_PLAN_SELECT. `trialPostsUsed` (the column) is a tombstone.
      scheduledPosts: [] as { createdAt: Date }[],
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

  it("reports a trial FREE user with posts left as a trialUser on the MAX plan", async () => {
    // ⚠️ UPDATED FOR THE OWNER RULING (2026-08-15): the trial is 5 POSTED
    // VIDEOS with no clock, so "3 days left" became "2 of 5 posted". The
    // trialEndsAt date is now only the marker that a trial exists.
    mockUserFindUnique.mockResolvedValue(
      userRow({
        trialEndsAt: new Date("2026-06-09T12:00:00.000Z"),
        scheduledPosts: [
          { createdAt: new Date("2026-06-02T00:00:00.000Z") },
          { createdAt: new Date("2026-06-03T00:00:00.000Z") },
        ],
      }),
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
    expect(status!.trial.trialPostsUsed).toBe(2);
    expect(status!.trial.trialPostsLimit).toBe(5);
    // limits should be MAX limits (effective plan), not FREE.
    // ⬅️ 2026-08-08: MAX's daily cap is 100 (owner: "for max do 100").
    expect(status!.limits.postsPerDay).toBe(100);
    expect(status!.posts.limit).toBe(100);
  });

  it("a trial on its LAST video is still trialing (4 of 5 posted)", async () => {
    // ⚠️ REPLACES "ceil-rounds a sub-24h remaining trial to daysLeft = 1".
    // There is no sub-24h any more (owner ruling 2026-08-15); the equivalent
    // last-moment case is the fifth video not yet posted.
    mockUserFindUnique.mockResolvedValue(
      userRow({
        trialEndsAt: new Date("2026-06-06T13:00:00.000Z"),
        scheduledPosts: Array.from({ length: 4 }, (_, i) => ({
          createdAt: new Date(`2026-06-0${i + 1}T00:00:00.000Z`),
        })),
      }),
    );

    const status = await getPlanStatus("u1");
    expect(status!.trial.trialPostsUsed).toBe(4);
    expect(status!.trial.isTrialing).toBe(true);
    expect(status!.needsDecision).toBe(false);
  });

  it("reports trialExpired for a FREE user who has posted all five free videos", async () => {
    // ⚠️ UPDATED FOR THE OWNER RULING (2026-08-15): a PAST trialEndsAt no
    // longer ends anything. What ends the trial is the fifth posted video.
    mockUserFindUnique.mockResolvedValue(
      userRow({
        trialEndsAt: new Date("2026-06-05T12:00:00.000Z"),
        scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
          createdAt: new Date(`2026-06-0${i + 1}T00:00:00.000Z`),
        })),
      }),
    );

    const status = await getPlanStatus("u1");

    expect(status!.plan).toBe("FREE"); // trial no longer upgrades
    expect(status!.isPro).toBe(false);
    expect(status!.trialUser).toBe(false);
    expect(status!.trial.isTrialing).toBe(false);
    expect(status!.trial.trialPostsUsed).toBe(5);
    // trialExpired is `!isPro && trialExpired` → surfaced for a now-FREE user.
    expect(status!.trial.trialExpired).toBe(true);
    // An expired-trial, undecided, sub-less user must be gated to decide.
    expect(status!.needsDecision).toBe(true);
  });

  // The replacement for what the case above used to prove: the trial DOES end,
  // and this is the only thing that ends it.
  it("reports trialExpired once the 5 videos are posted, on EITHER side of the date", async () => {
    for (const trialEndsAt of [
      new Date("2026-06-05T12:00:00.000Z"), // yesterday
      new Date("2026-06-09T12:00:00.000Z"), // three days out
    ]) {
      // ⬅️ The budget rides on the ROW now (EFFECTIVE_PLAN_SELECT carries the
      // at-most-five settled posts), which is how every neighbouring case
      // spells it. `scheduledPost.count` is the DAILY create counter and says
      // nothing about the trial.
      mockUserFindUnique.mockResolvedValue(
        userRow({
          trialEndsAt,
          scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
            createdAt: new Date(`2026-06-0${i + 1}T00:00:00.000Z`),
          })),
        }),
      );

      const status = await getPlanStatus("u1");

      expect(status!.trial.isTrialing).toBe(false);
      expect(status!.trial.trialExpired).toBe(true);
      expect(status!.trial.postsRemaining).toBe(0);
      expect(status!.trialUser).toBe(false);
      expect(status!.needsDecision).toBe(true);
    }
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

  it("a paying subscriber is NEITHER a trialUser NOR trialing on Ripple's free trial", async () => {
    // ⚠️ `isTrialing` USED TO BE TRUE HERE. It was a bare date comparison, so a
    // paying customer holding a future `trialEndsAt` (a STRIPE-NATIVE trial —
    // a different thing) read as being on Ripple's free trial. Since the owner
    // ruling (2026-08-15) `isTrialing` is `isTrialFunded`: is RIPPLE paying for
    // this account's access? For a `sub_` holder the answer is no. Nothing
    // regresses for the client gates that read it — they check
    // `isPro || trial.isTrialing`, and `isPro` is already true for this row.
    mockUserFindUnique.mockResolvedValue(
      userRow({
        plan: "PRO",
        stripeSubscriptionId: "sub_live",
        trialEndsAt: new Date("2026-06-09T12:00:00.000Z"),
      }),
    );

    const status = await getPlanStatus("u1");

    expect(status!.isPro).toBe(true);
    expect(status!.trial.isTrialing).toBe(false);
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

});
