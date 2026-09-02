/**
 * THE FREE TRIAL IS *INSIDE* THE CREDIT SYSTEM AGAIN.
 *
 * ⚠️ THIS FILE WAS `trial-not-metered.test.ts` UNTIL 2026-09-01, and it pinned
 * the exact opposite. Renamed and rewritten, never deleted: several assertions
 * below are money-path guards that still hold, and the ones that moved are more
 * useful inverted than gone — a reader who finds this file learns which way the
 * rule went and when.
 *
 * ═══ THE RULING ════════════════════════════════════════════════════════════
 * Owner, 2026-08-31, verbatim: *"trial is run out of time"* / *"but still issue
 * credits"*. And on the funding: *"I'm subsidizing the trial credits"* /
 * *"Credit running out during the trial is not a worry for me. That's fine."*
 *
 * This SUPERSEDES 2026-08-13 (*"honestly just dont even do credits for the
 * trial"*), which is what the old version of this file pinned.
 *
 * So a trialing creator is metered exactly like a paying MAX: granted 27.5 at
 * trial start (`grantTrialCredits`), charged for EDIT and PREMIUM_POST, and
 * shown their balance. What ENDS their trial is the seven-day clock and
 * nothing else.
 *
 * ═══ WHAT DID NOT CHANGE, AND IS THE REASON THIS FILE SURVIVES ═════════════
 * lib/credits/plans.ts's header names the single most damaging regression this
 * codebase can ship: modelling a non-metered plan as "a metered plan whose
 * allotment happens to be 0". It reads identically in a table and it blocks
 * every affected user permanently the moment a credit gate goes live. LITE,
 * FREE and ADMIN are still outside the system for their own reasons, and the
 * trial coming back IN must not drag any of them with it. That half of the old
 * file is asserted here unchanged.
 */
import { describe, expect, it } from "vitest";
import {
  isCreditMeteredPlan,
  isCreditMeteredUser,
} from "@/lib/credits/plans";
import { isTrialFunded, isTrialOver } from "@/lib/trial-gate";

const NOW = new Date("2026-08-13T12:00:00.000Z");
const FUTURE = new Date("2026-08-18T12:00:00.000Z");
const PAST = new Date("2026-08-08T12:00:00.000Z");

/** A creator mid-trial, exactly as registration writes them. */
const trialing = {
  plan: "MAX" as const,
  stripeSubscriptionId: null,
  trialEndsAt: FUTURE,
};

describe("a trialing creator IS credit-metered", () => {
  it("is metered, and so is their tier — the two agree again", () => {
    // ⚠️ THE INVERSION. `isCreditMeteredUser` returned FALSE here from
    // 2026-08-13 to 2026-08-31, and that one value made a trialing creator
    // credit-INVISIBLE on ~10 surfaces at once.
    expect(isCreditMeteredPlan(trialing.plan)).toBe(true);
    expect(isCreditMeteredUser(trialing, NOW)).toBe(true);
  });

  it("is metered on a trialing PRO too", () => {
    expect(isCreditMeteredUser({ ...trialing, plan: "PRO" }, NOW)).toBe(true);
  });

  it("⛔ is STILL trial-funded — metering did not end anyone's trial", () => {
    // `isTrialFunded` is a DIFFERENT question and it did not move. It is still
    // what gates the trial's entitlements (the one included boosted campaign,
    // the 5-edit subsidy cap, the top-up refusal, the nightly cron's skip), and
    // every one of those depends on it staying true for a metered trial.
    expect(isTrialFunded(trialing, NOW)).toBe(true);
  });
});

describe("⛔ THE CLOCK IS THE ONLY ENDING — credits end nothing", () => {
  it("a trial with days left is not over, whatever its balance", () => {
    // Owner, 2026-08-31: *"trial is run out of time"*. `isTrialOver` reads ONE
    // column and compares it to `now`. There is deliberately no balance, no
    // post count and no second condition in it — the rule has been rewritten
    // three times and each rewrite was one line ONLY because there is one line.
    expect(isTrialOver(trialing, NOW)).toBe(false);
  });

  it("a trial whose seven days are up IS over, whatever its balance", () => {
    expect(
      isTrialOver({ plan: "MAX", stripeSubscriptionId: null, trialEndsAt: PAST }, NOW),
    ).toBe(true);
  });

  it("⛔ a spent trial keeps its trial state — zero credits is not an ending", () => {
    // The whole point of the owner's *"Credit running out during the trial is
    // not a worry for me"*. A creator who has spent all 27.5 credits on day two
    // is STILL trialing on day six: they keep MAX's features and keep posting
    // on the free API rail. They simply cannot buy the paid actions.
    //
    // Neither predicate can even SEE a balance, which is what makes that true
    // by construction rather than by remembering to check.
    expect(isTrialFunded(trialing, NOW)).toBe(true);
    expect(isTrialOver(trialing, NOW)).toBe(false);
  });
});

describe("⚠️ IT DOES NOT LEAK — the tiers outside the system stay outside", () => {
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
    // carries a future trial date for days.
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
});

describe("⛔ LITE, FREE and ADMIN are UNTOUCHED by the trial coming back", () => {
  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s is not metered, trial marker or no trial marker",
    (plan) => {
      // ⚠️ THE SECOND CASE IS THE ONE THAT MATTERS. A LITE row carrying a live
      // `trialEndsAt` is nonsense in production, but it is the shape that would
      // break if anyone ever "simplified" the user predicate into reading the
      // trial columns first. The TIER answer has to win for a non-metered tier.
      expect(
        isCreditMeteredUser({ plan, stripeSubscriptionId: null, trialEndsAt: null }, NOW),
      ).toBe(false);
      expect(
        isCreditMeteredUser({ plan, stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW),
      ).toBe(false);
    },
  );

  it("LITE gets a zero-credit ANSWER from nowhere — not metered, never 'metered with 0'", () => {
    // lib/credits/plans.ts's founding rule, and the reason LITE has no entry in
    // MONTHLY_CREDIT_ALLOTMENT at all rather than an entry of 0. There is no
    // third state and there must never be one.
    expect(isCreditMeteredPlan("LITE")).toBe(false);
    expect(isCreditMeteredUser({ plan: "LITE", stripeSubscriptionId: null, trialEndsAt: null }))
      .toBe(false);
  });

  it("ADMIN is unmetered because it is never charged, not because of a trial", () => {
    expect(isCreditMeteredPlan("ADMIN")).toBe(false);
    expect(
      isCreditMeteredUser({ plan: "ADMIN", stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW),
    ).toBe(false);
  });
});
