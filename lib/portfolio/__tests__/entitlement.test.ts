import { describe, it, expect } from "vitest";
import { isFreePortfolioPlan } from "@/lib/portfolio/entitlement";
import { planTierFromDb } from "@/lib/plan-tiers";

const REAL_SUB = "sub_123abc";

describe("isFreePortfolioPlan — who gets the portfolio free", () => {
  it("PAYING MAX (real Stripe sub) is entitled", () => {
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: REAL_SUB, adminRole: "USER" }),
    ).toBe(true);
  });

  it("MAX TRIAL (no real sub) is NOT entitled — pays $50 or uses a coupon", () => {
    // Registration grants an immediate MAX trial; without a real sub the
    // trialing user must go through the $50 keep checkout (coupon-eligible).
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(false);
    // A non-"sub_" placeholder (e.g. a stale/cancelled marker) is not paying.
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: "trialing", adminRole: "USER" }),
    ).toBe(false);
  });

  it("ADMIN plan is entitled (internal comp tier)", () => {
    expect(
      isFreePortfolioPlan({ plan: "ADMIN", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(true);
  });

  it("ADMIN role is entitled regardless of plan/sub", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "ADMIN" }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({ plan: "PRO", stripeSubscriptionId: null, adminRole: "ADMIN" }),
    ).toBe(true);
  });

  it("FREE is NOT entitled — normal $50 flow", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(false);
  });

  it("PRO (even paying) is NOT entitled — portfolio-free is a MAX perk", () => {
    expect(
      isFreePortfolioPlan({ plan: "PRO", stripeSubscriptionId: REAL_SUB, adminRole: "USER" }),
    ).toBe(false);
  });

  /**
   * ⚠️ SPEC Q17 §3 IS DELIBERATELY UNRESOLVED, AND THIS PINS THE INTERIM POLICY.
   *
   * An `if (owner.plan === "ULTRA") return true;` branch used to sit at the top
   * of `isFreePortfolioPlan`: the tier was operator-granted, usually carried the
   * `admin-override` sentinel instead of a `sub_…` id, and got a ~$50 portfolio
   * free. Q17 deleted the tier and says its entitlements land in PRO and MAX —
   * but it flags THIS one as OPEN, because extending the waiver to PRO+MAX would
   * hand free portfolios to the 83 non-subscribed MAX rows. The waiver is
   * therefore NOT re-granted anywhere.
   *
   * `PortfolioOwnerPlan.plan` is the NARROWED `PlanTier`, so a residual ULTRA
   * byte cannot even reach this function as "ULTRA" — it arrives as MAX via
   * `planTierFromDb`, and the migration's step-1 sentinel (`admin-override`) is
   * not a real Stripe subscription. So the re-homed row lands on "MAX without a
   * real sub", which is exactly the case the policy already refuses.
   *
   * That is the whole waiver decision, expressed as behaviour: re-adding the
   * grant — for the sentinel, or for PRO/MAX generally — fails here.
   */
  it("a re-homed ULTRA row (MAX + operator sentinel) is NOT entitled — the waiver was not re-granted", () => {
    expect(planTierFromDb("ULTRA")).toBe("MAX");
    expect(
      isFreePortfolioPlan({
        plan: planTierFromDb("ULTRA"),
        stripeSubscriptionId: "admin-override",
        adminRole: "USER",
      }),
    ).toBe(false);
    // Nor with no subscription at all (an ULTRA row the migration has not run
    // against yet, narrowed on read).
    expect(
      isFreePortfolioPlan({
        plan: planTierFromDb("ULTRA"),
        stripeSubscriptionId: null,
        adminRole: "USER",
      }),
    ).toBe(false);
    // …and the waiver was not widened to PRO either, sentinel or not.
    expect(
      isFreePortfolioPlan({
        plan: "PRO",
        stripeSubscriptionId: "admin-override",
        adminRole: "USER",
      }),
    ).toBe(false);
  });

  it("REVIEWER role does not grant entitlement on its own", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "REVIEWER" }),
    ).toBe(false);
  });
});
