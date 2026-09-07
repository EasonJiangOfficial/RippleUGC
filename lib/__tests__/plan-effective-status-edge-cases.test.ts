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
import { trialDaysLeft } from "@/app/trial-copy";

/** The instant every `getPlanStatus` case below is frozen at (see setSystemTime). */
const NOW = new Date("2026-06-06T12:00:00.000Z");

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
    // The trial's USAGE bound. `main`'s copy of this helper predated the post
    // budget and accepted the four date/flag fields only; the merged gate ends
    // a trial on SEVEN DAYS **or** FIVE POSTED VIDEOS, so the cases that prove
    // the count have to be able to supply rows.
    scheduledPosts?: readonly { createdAt: Date }[];
    creatorTrialGrantedAt?: Date | null;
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
      // ⬅️ RESTORED. The merge replaced this with "MAX" while leaving the case
      // name and its comment intact — the whole point is that a SPENT trial
      // must NOT fall back to the stored MAX.
    ).toBe("FREE");
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "gates the exact
  // boundary — the FIFTH posted video, not the sixth". The owner deleted that
  // boundary: *"theres no 5 posts and the trial is over, the person can use
  // normal api posting, they have enough credits for 5 boosted posts"*. There
  // is no post boundary left, so the case pins that there is none — at 4, at
  // 5 and past it — and the boundary that DOES exist gets the case below.
  it("no post count is a boundary — 4, 5 and 50 all keep MAX", () => {
    const withPosts = (n: number) =>
      mk({
        plan: "MAX",
        trialEndsAt: new Date("2026-06-13T12:00:00.000Z"),
        scheduledPosts: Array.from({ length: n }, (_, i) => ({
          createdAt: new Date(2026, 0, i + 1),
        })),
      });
    expect(effectivePlan(withPosts(4))).toBe("MAX");
    expect(effectivePlan(withPosts(5))).toBe("MAX");
    expect(effectivePlan(withPosts(50))).toBe("MAX");
    // …and a past date collapses every one of them.
    expect(
      effectivePlan({
        ...withPosts(0),
        trialEndsAt: new Date("2026-06-01T12:00:00.000Z"),
      }),
    ).toBe("FREE");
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

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. Same two fixtures, opposite
  // claim: the DATE is what decides, at five published videos as at zero.
  it("five posted videos follow the date — FREE past it, MAX before it", () => {
    expect(
      effectivePlan({
        ...mk({ plan: "MAX", trialEndsAt: new Date("2020-01-01T00:00:00.000Z") }),
        trialPostsPublished: 5,
      }),
    ).toBe("FREE");
    expect(
      effectivePlan({
        ...mk({ plan: "MAX", trialEndsAt: new Date("2026-06-13T12:00:00.000Z") }),
        trialPostsPublished: 5,
      }),
    ).toBe("MAX");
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
      trialEndsAt: null,
      trialPostsUsed: 0,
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
    // ⛳ `trial.daysLeft` WAS REMOVED FROM THE PAYLOAD AT THE v2 MERGE
    // (2026-08-31): a day count computed on the server goes stale in the
    // client within the hour. The CLOCK IS STILL ENFORCED — this case is
    // not weakened — so the same number is asserted where it now lives,
    // `trialDaysLeft(trialEndsAt, now)` (app/trial-copy.ts).
    expect(trialDaysLeft(status!.trial.trialEndsAt, NOW)).toBe(3);
    // limits should be MAX limits (effective plan), not FREE.
    // ⬅️ 2026-08-08: MAX's daily cap is 100 (owner: "for max do 100").
    expect(status!.limits.postsPerDay).toBe(100);
    expect(status!.posts.limit).toBe(100);
  });

  it("ceil-rounds a sub-24h remaining trial to 1 day left", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-06T13:00:00.000Z") }), // +1h
    );

    const status = await getPlanStatus("u1");
    expect(trialDaysLeft(status!.trial.trialEndsAt, NOW)).toBe(1);
    expect(status!.trial.isTrialing).toBe(true);
  });

  it("reports 0 days left and trialExpired for an expired-trial FREE user", async () => {
    mockUserFindUnique.mockResolvedValue(
      userRow({ trialEndsAt: new Date("2026-06-05T12:00:00.000Z") }), // yesterday
    );

    const status = await getPlanStatus("u1");

    expect(status!.plan).toBe("FREE"); // trial no longer upgrades
    expect(status!.isPro).toBe(false);
    expect(status!.trialUser).toBe(false);
    expect(status!.trial.isTrialing).toBe(false);
    expect(trialDaysLeft(status!.trial.trialEndsAt, NOW)).toBe(0);
    // trialExpired is `!isPro && trialExpired` → surfaced for a now-FREE user.
    expect(status!.trial.trialExpired).toBe(true);
    // An expired-trial, undecided, sub-less user must be gated to decide.
    expect(status!.needsDecision).toBe(true);
  });

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It asserted `trialExpired`
  // once five videos were posted, on EITHER side of the date. Publishing ends
  // nothing now, so `trialExpired` must track the DATE at that same count —
  // both fixtures kept, the verdict split by which side of the clock they are.
  it("reports trialExpired by the DATE, whatever the video count", async () => {
    for (const trialEndsAt of [
      new Date("2026-06-05T12:00:00.000Z"), // yesterday — expired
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
      expect(status!.trialUser).toBe(false);
      expect(status!.needsDecision).toBe(true);
    }

    // …and the OTHER fixture, three days out, at the SAME five videos: still
    // trialing. That is the half the owner corrected.
    mockUserFindUnique.mockResolvedValue(
      userRow({
        trialEndsAt: new Date("2026-06-09T12:00:00.000Z"),
        scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
          createdAt: new Date(`2026-06-0${i + 1}T00:00:00.000Z`),
        })),
      }),
    );
    const live = await getPlanStatus("u1");
    expect(live!.trial.isTrialing).toBe(true);
    expect(live!.trial.trialExpired).toBe(false);
    expect(live!.needsDecision).toBe(false);
    // ⬅️ DROPPED 2026-08-31: `postsRemaining` (and the four other trial
    // post-budget fields) are gone from the payload — no reader, and a
    // `scheduledPost.count` per plan fetch behind them. The property this line
    // carried, "the count reports and does not gate", is pinned in full by
    // `lib/__tests__/trial-five-posts-is-not-a-bound.test.ts`.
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

    // The two assertions this case was written for are unchanged.
    expect(status!.trialUser).toBe(false);
    expect(status!.needsDecision).toBe(false);

    // FLIPPED FROM `true` AT THE v2 MERGE (2026-08-31), BECAUSE THE FIELD
    // CHANGED MEANING. On `main`, `trial.isTrialing` was a bare date test
    // (`trialEndsAt > now`), so a PAYING subscriber who still carried a trial
    // marker read as "trialing". On this branch it is `isTrialFunded`, which
    // asks the question the rail actually needs — IS RIPPLE PAYING FOR THIS
    // ACCOUNT RIGHT NOW — and a real `sub_...` answers no. Lighting the trial
    // rail over a paying customer's app is the exact bug that change fixed, so
    // asserting the old value here would re-pin the defect.
    expect(status!.trial.isTrialing).toBe(false);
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
    // ⬅️ 2026-09-02: PRO is capped at 5 UGC Deals again (owner: *"Just Five
    // total, boosted or normal"*), so this is a finite number the dashboard
    // renders as "2 of 5". MAX and ADMIN are still `Infinity`.
    expect(status!.campaigns.limit).toBe(5);
    // uploads mirror posts (legacy alias).
    expect(status!.uploads.today).toBe(4);
  });

});
