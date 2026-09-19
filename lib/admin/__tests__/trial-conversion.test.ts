/**
 * Trial → paid conversion: organic self-pay only.
 *
 * Excludes Creator Catalyst cover, org-paid seats, and admin-comped plans.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ADMIN_OVERRIDE_SUBSCRIPTION_ID,
  DUAL_ACCOUNT_SUBSCRIPTION_ID,
} from "@/lib/plan";
import {
  classifyTrialConversion,
  summarizeTrialConversion,
  type TrialConversionUser,
} from "../trial-conversion";

const NOW = new Date("2026-09-18T12:00:00.000Z");

function user(over: Partial<TrialConversionUser> = {}): TrialConversionUser {
  return {
    trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
    creatorTrialGrantedAt: null,
    creatorTrialAcceptedAt: null,
    stripeSubscriptionId: null,
    stripePriceAmountCents: null,
    role: "USER",
    isCoachingAccount: false,
    catalystMember: false,
    billedOnOrgCustomer: false,
    ...over,
  };
}

describe("classifyTrialConversion", () => {
  it("counts a real billed sub after a trial as organic conversion", () => {
    expect(
      classifyTrialConversion(
        user({
          stripeSubscriptionId: "sub_live_abc",
          stripePriceAmountCents: 14900,
          creatorTrialAcceptedAt: new Date("2026-08-10T00:00:00.000Z"),
        }),
        NOW,
      ),
    ).toBe("converted_organic");
  });

  it("leaves an admin-override out — they did not pay", () => {
    expect(
      classifyTrialConversion(
        user({ stripeSubscriptionId: ADMIN_OVERRIDE_SUBSCRIPTION_ID }),
        NOW,
      ),
    ).toBe("excluded_manual");
  });

  it("leaves dual-account-max out — same manual sentinel", () => {
    expect(
      classifyTrialConversion(
        user({ stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID }),
        NOW,
      ),
    ).toBe("excluded_manual");
  });

  it("leaves a Catalyst member who never bought their own plan out", () => {
    expect(
      classifyTrialConversion(user({ catalystMember: true }), NOW),
    ).toBe("excluded_catalyst");
  });

  it("counts a Catalyst member who later paid themselves", () => {
    expect(
      classifyTrialConversion(
        user({
          catalystMember: true,
          creatorTrialAcceptedAt: new Date("2026-09-16T00:00:00.000Z"),
          stripeSubscriptionId: "sub_own_card",
          stripePriceAmountCents: 14900,
        }),
        NOW,
      ),
    ).toBe("converted_organic");
  });

  it("leaves a $0 Catalyst coupon sub out", () => {
    expect(
      classifyTrialConversion(
        user({
          catalystMember: true,
          stripeSubscriptionId: "sub_zero",
          stripePriceAmountCents: 0,
        }),
        NOW,
      ),
    ).toBe("excluded_catalyst");
  });

  it("leaves a coaching seat and a brand-billed customer out", () => {
    expect(
      classifyTrialConversion(user({ isCoachingAccount: true }), NOW),
    ).toBe("excluded_org_paid");
    expect(
      classifyTrialConversion(
        user({
          billedOnOrgCustomer: true,
          stripeSubscriptionId: "sub_org",
          stripePriceAmountCents: 14900,
        }),
        NOW,
      ),
    ).toBe("excluded_org_paid");
  });

  it("leaves a $0 org coupon out even without Catalyst membership", () => {
    expect(
      classifyTrialConversion(
        user({
          stripeSubscriptionId: "sub_comp_coupon",
          stripePriceAmountCents: 0,
        }),
        NOW,
      ),
    ).toBe("excluded_org_paid");
  });

  it("marks an open trial with no sub as still_trial", () => {
    expect(
      classifyTrialConversion(
        user({ trialEndsAt: new Date("2026-09-25T00:00:00.000Z") }),
        NOW,
      ),
    ).toBe("still_trial");
  });

  it("marks an ended trial with no sub as not_converted", () => {
    expect(classifyTrialConversion(user(), NOW)).toBe("not_converted");
  });

  it("ignores brand rows and people who never had a trial", () => {
    expect(classifyTrialConversion(user({ role: "BRAND" }), NOW)).toBe(
      "never_trialed",
    );
    expect(
      classifyTrialConversion(
        user({
          trialEndsAt: null,
          creatorTrialGrantedAt: null,
          creatorTrialAcceptedAt: null,
        }),
        NOW,
      ),
    ).toBe("never_trialed");
  });
});

describe("summarizeTrialConversion", () => {
  it("rates only the organic cohort — 2 paid of 4 starters is 50%", () => {
    const summary = summarizeTrialConversion(
      [
        user({
          stripeSubscriptionId: "sub_a",
          stripePriceAmountCents: 14900,
        }),
        user({
          stripeSubscriptionId: "sub_b",
          stripePriceAmountCents: 34900,
        }),
        user(),
        user({ trialEndsAt: new Date("2026-09-25T00:00:00.000Z") }),
        user({ stripeSubscriptionId: ADMIN_OVERRIDE_SUBSCRIPTION_ID }),
        user({ catalystMember: true }),
        user({ isCoachingAccount: true }),
      ],
      NOW,
    );

    expect(summary.converted).toBe(2);
    expect(summary.started).toBe(4);
    expect(summary.ratePercent).toBe(50);
    expect(summary.excludedManual).toBe(1);
    expect(summary.excludedCatalyst).toBe(1);
    expect(summary.excludedOrgPaid).toBe(1);
  });

  it("is 0 when nobody started a countable trial", () => {
    expect(summarizeTrialConversion([], NOW).ratePercent).toBe(0);
  });
});

describe("trial → paid wiring", () => {
  const route = readFileSync(
    path.join(process.cwd(), "app/api/admin/route.ts"),
    "utf8",
  );
  const stats = readFileSync(
    path.join(process.cwd(), "app/admin/components/AdminStatsTab.tsx"),
    "utf8",
  );

  it("GET /api/admin loads the organic conversion summary", () => {
    expect(route).toContain("loadTrialConversionStats");
    expect(route).toMatch(/trialConversion:\s*canSeeMoney/);
  });

  it("Stats tab shows the rate and names the three exclusions", () => {
    expect(stats).toContain("Trial → paid");
    expect(stats).toContain("Leaves out Catalyst, org-paid, and admin comps.");
  });
});
