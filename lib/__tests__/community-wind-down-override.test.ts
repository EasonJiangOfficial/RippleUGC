/**
 * lib/__tests__/community-wind-down-override.test.ts
 *
 * ═══ THE CREATOR CATALYST WIND-DOWN, AS AN EFFECTIVE-PLAN OVERRIDE ═════════
 *
 * Owner, 2026-09-06, verbatim, after being shown that this strips editing,
 * boosted posting and the VA seats and cuts posting 100/60 → 40:
 * *"Force LITE anyway — I want the cost off my books"*.
 *
 * ═══ WHY THIS SUITE IS SHAPED THE WAY IT IS (docs/METHOD.md — THE CLOCK) ═══
 * The whole feature is a DATE, so the cases here are the three the clock
 * demands and not a plan matrix:
 *
 *   · THE BOUNDARY — one millisecond before {@link COMMUNITY_FUNDING_ENDS_AT}
 *     the override is on; at the instant itself and after, it is off, because
 *     the row's access has genuinely ended by then and
 *     `needsExpiredPlanDecision` is the wall. Two reasons for one refusal is
 *     how a wind-down becomes unremovable.
 *   · A MEMBER WHO ALREADY BOUGHT — `applyLivePlanChange` clears `cancel_at`
 *     and the webhook nulls `planExpiresAt`, so `hasPendingPlanExpiry` goes
 *     false and the override lifts ON THE SAME REQUEST. That is the property
 *     that makes "a paying member immediately gets what they paid for" free
 *     rather than a second code path, and it is asserted, not assumed.
 *   · A NON-MEMBER CONTROL — an ordinary PRO/MAX subscriber who happens to
 *     have cancelled, i.e. carries a pending expiry, must be COMPLETELY
 *     unaffected. This is the case that would have made the override a
 *     product-wide downgrade instead of a 55-row wind-down.
 *
 * ═══ AND IT PROVES THE CHARGE PATH, NOT THE UI ═════════════════════════════
 * `loadEffectivePlan` is what `lib/scheduling/hooks.ts` (777, 828, 949, 1389)
 * and `worker/index.ts` resolve the plan with when no route threaded one. If
 * the override lived only in `getPlanStatus`, the editing UI would hide while
 * the engine went on metering this cohort at MAX — the cost unchanged and the
 * work LOOKING shipped. The first describe block is that proof.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    brandMembership: { count: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  communityWindDownPending,
  hasCatalystMembership,
  isCommunityWoundDown,
  loadEffectivePlan,
  resolveEffectivePlan,
} from "@/lib/credits/effective-plan";
import { effectivePlan, applyCommunityWindDown } from "@/lib/plan-entitlement";
import { effectivePlanForHandoff } from "@/lib/scheduling/destination";
import {
  COMMUNITY_FUNDED_BRAND_ID,
  COMMUNITY_FUNDING_ENDS_AT,
} from "@/lib/plan-expiry";
import { isCreditMeteredPlan } from "@/lib/credits/plans";
import { isEditRequestEligiblePlan } from "@/lib/editor/requests";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { PLAN_LIMITS } from "@/lib/plan-features";
import type { PlanTier } from "@/lib/plan-tiers";

/** One millisecond before the cutoff — the last instant the override is live. */
const JUST_BEFORE = new Date(COMMUNITY_FUNDING_ENDS_AT.getTime() - 1);
/** The cutoff itself. The wind-down is OVER; the expiry wall owns them now. */
const AT_CUTOFF = new Date(COMMUNITY_FUNDING_ENDS_AT.getTime());

/**
 * A settled Creator Catalyst member: comped MAX, no live trial, and a
 * `planExpiresAt` written AT the constant by the wind-down script.
 */
function catalystRow(over: Record<string, unknown> = {}) {
  return {
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: "admin-override",
    trialDecisionMade: true,
    creatorTrialGrantedAt: null,
    scheduledPosts: [],
    planExpiresAt: COMMUNITY_FUNDING_ENDS_AT,
    isCoachingAccount: false,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.brandMembership.count.mockResolvedValue(1);
});

// ══════════════════════════════════════════════════════════════════════════
describe("⛳⛳ THE CREDIT CHARGE PATH resolves LITE — not just the UI", () => {
  it("loadEffectivePlan returns LITE for a Catalyst member inside the window", async () => {
    prismaMock.user.findUnique.mockResolvedValue(catalystRow());
    await expect(loadEffectivePlan("u-catalyst", prismaMock as never, JUST_BEFORE))
      .resolves.toBe("LITE");
    // The membership existence check actually ran, against the Catalyst brand.
    expect(prismaMock.brandMembership.count).toHaveBeenCalledWith({
      where: { creatorId: "u-catalyst", brandId: COMMUNITY_FUNDED_BRAND_ID },
      take: 1,
    });
  });

  it("and LITE is outside the credit system, which is what takes the cost off", () => {
    // `recordScheduledPostsCreated` / `recordScheduledPostPublishable`
    // (lib/scheduling/hooks.ts) both return at `if (!isCreditMeteredPlan(plan))`,
    // and the destination resolver refuses the partner rail for the same tier.
    // Those two facts together are the money: no 4-credit edit debit, and no
    // ~$0.53/post of partner spend.
    expect(isCreditMeteredPlan("LITE")).toBe(false);
    expect(isExternalHandoffPlan("LITE" as PlanTier)).toBe(false);
    expect(isEditRequestEligiblePlan("LITE")).toBe(false);
  });

  // 2026-10-23 ruling: Lite posts 5 a day and Pro 20, so a wound-down member
  // moving MAX → LITE would drop 40 → 5. The window closed 2026-09-15, so the
  // override is inert; the cap stays a CREATION-time meter either way.
  it("the posting cap drops 40 → 5 across the wind-down, and it is a CREATION-time meter", () => {
    expect(PLAN_LIMITS.max.postsPerDay).toBe(40);
    expect(PLAN_LIMITS.pro.postsPerDay).toBe(20);
    expect(PLAN_LIMITS.lite.postsPerDay).toBe(5);
  });

  it("the load takes NO extra query for a row with no scheduled expiry", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      catalystRow({ planExpiresAt: null, stripeSubscriptionId: "sub_live" }),
    );
    await expect(loadEffectivePlan("u-healthy", prismaMock as never, JUST_BEFORE))
      .resolves.toBe("MAX");
    expect(prismaMock.brandMembership.count).not.toHaveBeenCalled();
  });

  it("a missing user is still null — fail-CLOSED, unchanged", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(loadEffectivePlan("nobody", prismaMock as never, JUST_BEFORE))
      .resolves.toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("THE CLOCK — the boundary is exact, in both directions", () => {
  it("one millisecond BEFORE the cutoff the override is live", async () => {
    prismaMock.user.findUnique.mockResolvedValue(catalystRow());
    await expect(isCommunityWoundDown("u", prismaMock as never, JUST_BEFORE))
      .resolves.toBe(true);
  });

  it("AT the cutoff it is off, and costs not a single query", async () => {
    prismaMock.user.findUnique.mockResolvedValue(catalystRow());
    await expect(isCommunityWoundDown("u", prismaMock as never, AT_CUTOFF))
      .resolves.toBe(false);
    // The date is checked FIRST, before any read — this is what makes the gate
    // free on the publish path once the window closes.
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.brandMembership.count).not.toHaveBeenCalled();
  });

  it("AT the cutoff the member is walled by the EXPIRY rule instead, not by this", async () => {
    // Two reasons for one refusal is how a wind-down becomes unremovable. After
    // the cutoff `needsExpiredPlanDecision` (lib/plan-expiry.ts) owns the
    // cohort and the tier is whatever it always was.
    prismaMock.user.findUnique.mockResolvedValue(catalystRow());
    await expect(loadEffectivePlan("u", prismaMock as never, AT_CUTOFF))
      .resolves.toBe("MAX");
  });

  it("a pending expiry AFTER the cutoff is a normal cancellation, not this cohort", () => {
    // Their date is written AT the constant. An ordinary subscriber who
    // cancelled with a period end months out must never be swept in.
    const monthsOut = new Date(COMMUNITY_FUNDING_ENDS_AT.getTime() + 90 * 864e5);
    expect(
      communityWindDownPending(
        { plan: "MAX", planExpiresAt: monthsOut, isCoachingAccount: false },
        JUST_BEFORE,
      ),
    ).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("A MEMBER WHO ALREADY BOUGHT — the override lifts on the same request", () => {
  it("no pending expiry ⇒ no override, even for a Catalyst member", async () => {
    // `applyLivePlanChange` clears `cancel_at`; the webhook nulls
    // `planExpiresAt`. `hasPendingPlanExpiry` goes false immediately, so the
    // very next GET /api/user/plan resolves the tier they just paid for.
    prismaMock.user.findUnique.mockResolvedValue(
      catalystRow({ planExpiresAt: null, stripeSubscriptionId: "sub_new" }),
    );
    await expect(isCommunityWoundDown("u", prismaMock as never, JUST_BEFORE))
      .resolves.toBe(false);
    await expect(loadEffectivePlan("u", prismaMock as never, JUST_BEFORE))
      .resolves.toBe("MAX");
  });

  it("a member who bought PRO gets PRO, not LITE", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      catalystRow({ plan: "PRO", planExpiresAt: null, stripeSubscriptionId: "sub_new" }),
    );
    await expect(loadEffectivePlan("u", prismaMock as never, JUST_BEFORE))
      .resolves.toBe("PRO");
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("THE NON-MEMBER CONTROL — completely unaffected", () => {
  it("a PRO subscriber with a pending expiry inside the window keeps PRO", async () => {
    prismaMock.brandMembership.count.mockResolvedValue(0);
    prismaMock.user.findUnique.mockResolvedValue(
      catalystRow({ plan: "PRO", stripeSubscriptionId: "sub_live" }),
    );
    await expect(loadEffectivePlan("u-stranger", prismaMock as never, JUST_BEFORE))
      .resolves.toBe("PRO");
  });

  it("a plain MAX subscriber never reaches the membership read at all", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      catalystRow({ planExpiresAt: null, stripeSubscriptionId: "sub_live" }),
    );
    await expect(loadEffectivePlan("u-normal", prismaMock as never, JUST_BEFORE))
      .resolves.toBe("MAX");
    expect(prismaMock.brandMembership.count).not.toHaveBeenCalled();
  });

  it("hasCatalystMembership is a `take: 1` existence check, never a scan", async () => {
    prismaMock.brandMembership.count.mockResolvedValue(0);
    await expect(hasCatalystMembership("u", prismaMock as never)).resolves.toBe(false);
    expect(prismaMock.brandMembership.count).toHaveBeenCalledWith({
      where: { creatorId: "u", brandId: COMMUNITY_FUNDED_BRAND_ID },
      take: 1,
    });
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("applyCommunityWindDown — it can only ever move a tier DOWN", () => {
  it.each([
    ["PRO", "LITE"],
    ["MAX", "LITE"],
    // FREE is the terminal lapsed state and must keep losing EVERYTHING;
    // promoting it to LITE would hand a lapsed trial a paid tier.
    ["FREE", "FREE"],
    // ADMIN is the operator tier, never downgraded by anything.
    ["ADMIN", "ADMIN"],
    // Already at LITE — nothing to do.
    ["LITE", "LITE"],
  ] as const)("%s ⇒ %s", (from, to) => {
    expect(applyCommunityWindDown(from, { communityWoundDown: true })).toBe(to);
    // …and with the flag off, or absent, every tier is returned untouched.
    expect(applyCommunityWindDown(from, { communityWoundDown: false })).toBe(from);
    expect(applyCommunityWindDown(from)).toBe(from);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("ALL THREE MIRRORS carry the identical override", () => {
  // The trial rule already has two 144-case drift sentinels because these three
  // resolvers have drifted before. The override is expressed ONCE
  // (`applyCommunityWindDown`) and delegated to by all three, so this asserts
  // the delegation rather than re-deriving the rule a fourth time.
  const row = {
    plan: "MAX" as const,
    trialEndsAt: null,
    stripeSubscriptionId: "admin-override",
    trialDecisionMade: true,
  };

  it("effectivePlan, resolveEffectivePlan and effectivePlanForHandoff agree", () => {
    expect(effectivePlan(row, { communityWoundDown: true })).toBe("LITE");
    expect(resolveEffectivePlan(row, JUST_BEFORE, { communityWoundDown: true })).toBe("LITE");
    expect(effectivePlanForHandoff(row, { communityWoundDown: true })).toBe("LITE");
  });

  it("and the arity-1 form is untouched — which is why the sentinels stay green", () => {
    expect(effectivePlan(row)).toBe("MAX");
    expect(resolveEffectivePlan(row, JUST_BEFORE)).toBe("MAX");
    expect(effectivePlanForHandoff(row)).toBe("MAX");
  });

  it("a LAPSED trial still resolves FREE, override or not — the trial rule wins first", () => {
    const lapsed = {
      plan: "MAX" as const,
      trialEndsAt: new Date(0),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      trialPostsPublished: 99,
    };
    expect(effectivePlan(lapsed)).toBe("FREE");
    expect(effectivePlan(lapsed, { communityWoundDown: true })).toBe("FREE");
  });
});
