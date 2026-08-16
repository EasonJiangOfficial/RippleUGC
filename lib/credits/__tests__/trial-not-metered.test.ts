/**
 * THE FREE TRIAL IS OUTSIDE THE CREDIT SYSTEM — the LITE guarantee, second
 * tenant.
 *
 * Owner, 2026-08-13: *"honestly just dont even do credits for the trial"*.
 *
 * ═══ WHY THIS FILE IS NOT PARANOIA ═════════════════════════════════════════
 * lib/credits/plans.ts's header names the single most damaging regression this
 * codebase can ship: modelling a non-metered plan as "a metered plan whose
 * allotment happens to be 0". It reads identically in a table and it blocks
 * every affected user permanently the moment a credit gate goes live.
 *
 * The trial is now MORE exposed to that failure than LITE ever was, because
 * unlike LITE it resolves to a METERED TIER. `effectivePlan` returns MAX for an
 * active trial, `isCreditMeteredPlan("MAX")` is true, and `grantTrialCredits`
 * has been deleted — so ANY path that asks the tier-level question instead of
 * the user-level one sees "metered, balance 0" and refuses the creator's very
 * first post. That is the exact bug, arrived at from a new direction.
 *
 * So: every entry point is asserted, not just the one that happens to be
 * top-of-mind.
 */
import { describe, expect, it } from "vitest";
import {
  isCreditMeteredPlan,
  isCreditMeteredUser,
} from "@/lib/credits/plans";
import { isTrialFunded } from "@/lib/trial-gate";

const NOW = new Date("2026-08-13T12:00:00.000Z");
const FUTURE = new Date("2026-08-18T12:00:00.000Z");
const PAST = new Date("2026-08-08T12:00:00.000Z");

/** A creator mid-trial, exactly as registration writes them. */
const trialing = {
  plan: "MAX" as const,
  stripeSubscriptionId: null,
  trialEndsAt: FUTURE,
};

describe("a trialing creator is NOT credit-metered", () => {
  it("is not metered even though their tier IS", () => {
    // Both halves asserted together on purpose: if the first ever stops being
    // true, this test would pass for the wrong reason.
    expect(isCreditMeteredPlan(trialing.plan)).toBe(true);
    expect(isCreditMeteredUser(trialing, NOW)).toBe(false);
  });

  it("is not metered on a trialing PRO either", () => {
    expect(
      isCreditMeteredUser({ ...trialing, plan: "PRO" }, NOW),
    ).toBe(false);
  });

  it("agrees with isTrialFunded — one rule, not two", () => {
    // The predicate must never develop its own opinion about what a trial is;
    // `lib/editor/trial-subsidy.ts` enforces the edit cap off the SAME
    // predicate, and a divergence would mean an account was trial-funded for
    // edits and metered for posts at the same time.
    expect(isTrialFunded(trialing, NOW)).toBe(true);
  });
});

describe("⚠️ IT DOES NOT LEAK — everyone else is still metered", () => {
  it("meters a MAX subscriber whose trial has lapsed", () => {
    expect(
      isCreditMeteredUser(
        { plan: "MAX", stripeSubscriptionId: "sub_live", trialEndsAt: PAST },
        NOW,
      ),
    ).toBe(true);
  });

  it("meters a PAYING subscriber whose trialEndsAt is still in the FUTURE", () => {
    // Converting mid-trial does not clear `trialEndsAt`, so a real subscriber
    // carries a future trial date for days. A naive `trialEndsAt > now` check
    // would hand them free credits — this is the shape that breaks it.
    expect(
      isCreditMeteredUser(
        { plan: "MAX", stripeSubscriptionId: "sub_live", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(true);
  });

  it.each(["admin-override", "dual-account-max"])(
    "meters a comped account carrying the %s sentinel",
    (sentinel) => {
      // ANY truthy subscription id means somebody DECIDED to give this account
      // access. That is not a free trial and must not be metered as one.
      expect(
        isCreditMeteredUser(
          { plan: "MAX", stripeSubscriptionId: sentinel, trialEndsAt: FUTURE },
          NOW,
        ),
      ).toBe(true);
    },
  );

  it("meters a MAX account that never had a trial at all", () => {
    // lib/team/provision.ts provisions exactly this shape.
    expect(
      isCreditMeteredUser(
        { plan: "MAX", stripeSubscriptionId: null, trialEndsAt: null },
        NOW,
      ),
    ).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "treats the exact expiry instant
  // as EXPIRED, not trialing", which asserted `trialEndsAt === now` alone ends
  // the trial and turns metering back on. Owner ruling: the trial ends on 5
  // posted videos, not a date, so `trialEndsAt` sitting exactly on `now` no
  // longer means anything — `isTrialFunded` never reads `now`. The scenario's
  // MEANING survives with the trigger swapped: a trial whose 5-post BUDGET is
  // spent is metered again, on either side of any date.
  it("meters a trial whose 5-post budget is fully spent, regardless of trialEndsAt", () => {
    expect(
      isCreditMeteredUser(
        {
          plan: "MAX",
          stripeSubscriptionId: null,
          trialEndsAt: NOW,
          trialPostsPublished: 5,
        },
        NOW,
      ),
    ).toBe(true);
  });
});

describe("the tiers that were never metered stay never metered", () => {
  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s is not metered, trial or no trial",
    (plan) => {
      expect(
        isCreditMeteredUser({ plan, stripeSubscriptionId: null, trialEndsAt: null }, NOW),
      ).toBe(false);
      expect(
        isCreditMeteredUser({ plan, stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW),
      ).toBe(false);
    },
  );
});

describe("⚠️ THE ZERO-BALANCE TRAP — the regression this all exists to prevent", () => {
  it("answers 'not metered', never 'metered with 0 credits'", () => {
    // There is no third state and there must never be one. `isCreditMeteredUser`
    // returning false is what makes `debitCreditsInTx` return
    // NOT_CREDIT_METERED *before* it reads a balance, so a trialing creator
    // cannot be refused INSUFFICIENT_CREDITS and cannot have a CreditAccount
    // materialised as a side effect of scheduling a post.
    expect(isCreditMeteredUser(trialing, NOW)).toBe(false);
    // And the tier-level predicate — the one a careless caller reaches for —
    // is the trap: it says true. That asymmetry IS the bug class, pinned here
    // so nobody "simplifies" the user-level predicate back into it.
    expect(isCreditMeteredPlan("MAX")).toBe(true);
  });
});
