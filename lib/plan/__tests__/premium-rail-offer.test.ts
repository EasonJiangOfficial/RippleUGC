/**
 * THE PREMIUM RAIL'S OFFER RULE — what the composer may SHOW, and when.
 *
 * The server-side rail decision (`resolvePublishRouting`) already has a suite.
 * This one pins the DIFFERENT question the UI has to answer, and the reason it
 * is a different question is the whole point of the module under test:
 *
 *   `resolvePublishRouting` NEVER THROWS. An opt-in from an ineligible tier, or
 *   on a deployment whose handoff Sheet is unconfigured, is silently downgraded
 *   to the free API rail and NOT charged. That is correct for a stray flag and
 *   catastrophic for a rendered control — the creator flips a switch, is charged
 *   nothing, gets the ordinary API post, and believes they bought the premium
 *   one.
 *
 * So the invariant these tests exist to hold is:
 *
 *   ⛳ THE TOGGLE IS NEVER OFFERED IN A STATE THE SERVER WOULD DOWNGRADE.
 *
 * and it is pinned in BOTH directions — a hide that cannot fire is as useless
 * as no hide at all — plus the two conditions that DISABLE rather than hide,
 * plus spec Q8 (no credit words on a plan outside the credit system).
 */
import { describe, expect, it } from "vitest";

import { priceCredits, isHalfCreditMultiple } from "@/lib/credits/rates";
import { CREDIT_METERED_PLANS } from "@/lib/credits/plans";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import {
  EXTERNAL_HANDOFF_PLANS,
  isExternalHandoffPlan,
  resolvePublishRouting,
  PREMIUM_RAIL_OPT_IN_DEFAULT,
} from "@/lib/plan/publish-routing";
import {
  PREMIUM_RAIL_CREDIT_COST,
  approveSpendsCreditsCopy,
  evaluatePremiumRailOffer,
  mayBeOfferedPremiumRail,
  premiumApproveCredits,
  premiumApproveCreditsForPlatforms,
  facebookCrosspostUnits,
  premiumRailCostNote,
  premiumRailCredits,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";

/** An eligible, available, funded, unfrozen MAX creator — the offer case. */
function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 50,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

describe("the price is READ from the rate table, never written", () => {
  it("equals priceCredits('PREMIUM_POST', 1) — the same call the charge makes", () => {
    // lib/scheduling/hooks.ts charges `priceCredits(SCHEDULED_POST_BILLABLE_ACTION, 1)`.
    // A literal here would be a second price a rate-table version bump cannot move.
    expect(PREMIUM_RAIL_CREDIT_COST).toBe(priceCredits("PREMIUM_POST", 1));
  });

  it("is a positive half-credit-multiple amount (guards the guard)", () => {
    // If the table ever priced it at 0 the affordability check below would pass
    // vacuously for a broke creator. ⬅️ 2026-08-12: no longer whole-only —
    // PREMIUM_POST prices at 0.5 credits/platform (rate table v3).
    expect(isHalfCreditMultiple(PREMIUM_RAIL_CREDIT_COST)).toBe(true);
    expect(PREMIUM_RAIL_CREDIT_COST).toBeGreaterThan(0);
  });
});

describe("⛳ NEVER OFFERED WHERE THE SERVER SILENTLY DOWNGRADES", () => {
  it.each(PLAN_TIERS)(
    "%s: the offer agrees with resolvePublishRouting, tier for tier",
    (plan) => {
      // THE CENTRAL PROPERTY, derived from the tree rather than listed: for
      // every tier in the Plan enum, "would the UI offer it?" must equal
      // "would an opt-in actually reach the partner?". Adding a tier without
      // deciding its rail fails here as well as in publish-routing's own suite.
      const serverWouldHonour =
        resolvePublishRouting({
          plan,
          premiumRail: true,
          premiumRailAvailable: true,
          // Keep the CAMPAIGN gate clear so this asserts the tier alone —
          // `evaluatePremiumRailOffer` below defaults `campaignBoosted` to
          // `true` too (see its own describe block for the `false` case).
          campaignBoosted: true,
        }) === "EXTERNAL_HANDOFF";

      const offer = evaluatePremiumRailOffer(
        gate({
          plan,
          planEligible: isExternalHandoffPlan(plan),
          // Keep the OTHER blockers clear so this asserts the tier alone.
          creditMetered: true,
          balanceCredits: 999,
        }),
      );
      expect(offer.offered).toBe(serverWouldHonour);
    },
  );

  it("hides for an INELIGIBLE tier — LITE/FREE/ADMIN get no control at all", () => {
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      expect(isExternalHandoffPlan(plan)).toBe(false);
      const offer = evaluatePremiumRailOffer(gate({ plan, planEligible: false }));
      expect(offer).toEqual({ offered: false, reason: "PLAN_INELIGIBLE" });
    }
  });

  it("hides when the handoff Sheet is UNCONFIGURED — true in every environment today", () => {
    // lib/sheets/handoff-config.ts: "nothing here is present in the repo today".
    // The server downgrades on this, so the control must not exist. Rendering a
    // "temporarily unavailable" plate instead would be a coming-soon affordance
    // for every PRO/MAX creator, forever.
    const offer = evaluatePremiumRailOffer(gate({ railAvailable: false }));
    expect(offer).toEqual({ offered: false, reason: "RAIL_UNAVAILABLE" });
  });

  it("hides while the gate is still LOADING — never flash a control that may vanish", () => {
    expect(evaluatePremiumRailOffer(null)).toEqual({
      offered: false,
      reason: "LOADING",
    });
  });

  it("the tier check is answered BEFORE any credit figure is read (spec Q8's substance)", () => {
    // An ineligible creator must never be shown a credit upsell for a rail they
    // cannot reach. Same ordering discipline as evaluateEditRequestReadiness.
    const offer = evaluatePremiumRailOffer(
      gate({ planEligible: false, creditMetered: true, balanceCredits: 0 }),
    );
    expect(offer.offered).toBe(false);
    expect(offer).not.toHaveProperty("shortfallCredits");
  });

  it("an INELIGIBLE tier is hidden even when the rail IS available (both hides fire independently)", () => {
    // Guards the guard: if the two hide conditions were accidentally ANDed,
    // one of them alone would stop working and this would be the case that
    // still passed.
    expect(
      evaluatePremiumRailOffer(gate({ planEligible: false, railAvailable: true })),
    ).toEqual({ offered: false, reason: "PLAN_INELIGIBLE" });
    expect(
      evaluatePremiumRailOffer(gate({ planEligible: true, railAvailable: false })),
    ).toEqual({ offered: false, reason: "RAIL_UNAVAILABLE" });
  });
});

describe("⛳ THE AFFORDABILITY PRE-CHECK — disabled, not hidden", () => {
  it("offers and unblocks a creator who can pay", () => {
    const offer = evaluatePremiumRailOffer(gate());
    expect(offer).toMatchObject({ offered: true, blocked: null, shortfallCredits: 0 });
  });

  it("blocks EXACTLY below the price, and not at it — the boundary is the price", () => {
    const atPrice = evaluatePremiumRailOffer(
      gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST }),
    );
    expect(atPrice).toMatchObject({ offered: true, blocked: null });

    const oneShort = evaluatePremiumRailOffer(
      gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST - 1 }),
    );
    expect(oneShort).toMatchObject({
      offered: true,
      blocked: { reason: "INSUFFICIENT_CREDITS" },
      shortfallCredits: 1,
    });
  });

  it("still RENDERS the control when short — the creator is told what to do", () => {
    // The house rule from ComposerAssetsStep: "a disabled control with a reason
    // teaches the rule in one read". It applies to a blocker the creator can
    // CLEAR, which this one is.
    const offer = evaluatePremiumRailOffer(gate({ balanceCredits: 0 }));
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("unreachable");
    expect(offer.blocked?.detail).toContain(
      premiumRailCredits(PREMIUM_RAIL_CREDIT_COST),
    );
    expect(offer.blocked?.detail).toMatch(/top up/i);
  });

  it("a FROZEN account outranks the balance — 'top up' would be the wrong instruction", () => {
    // A frozen account cannot spend a credit it holds. Telling a creator with
    // 500 credits to buy more is the failure this ordering prevents.
    const offer = evaluatePremiumRailOffer(
      gate({ accountStatus: "FROZEN", balanceCredits: 500 }),
    );
    expect(offer).toMatchObject({
      offered: true,
      blocked: { reason: "ACCOUNT_FROZEN" },
    });
    if (!offer.offered) throw new Error("unreachable");
    expect(offer.blocked?.detail).not.toMatch(/top up/i);
  });
});

describe("⛳ THE CAMPAIGN GATE (owner, 2026-08-12): DISABLED, not hidden, and it is fixable", () => {
  // Owner, verbatim: "premium posts are boosted posts from boosted campaigns
  // enabled, if it's a normal campaign it shouldnt allow the premium boosted
  // posting only the api posting." Unlike PLAN_INELIGIBLE/RAIL_UNAVAILABLE,
  // this IS fixable from right here ("boost this campaign"), so it is a
  // BLOCKED reason — rendered, greyed, with the reason — not a third HIDDEN
  // state.

  it("blocks with CAMPAIGN_NOT_BOOSTED when campaignBoosted is false", () => {
    const offer = evaluatePremiumRailOffer(gate(), 1, false);
    expect(offer).toMatchObject({
      offered: true,
      blocked: { reason: "CAMPAIGN_NOT_BOOSTED" },
    });
  });

  it("defaults to `true` for a caller that has not been updated (the batch quote)", () => {
    // The batch quote prices N items across possibly different campaigns and
    // cannot represent "boosted" as one flag — see the `campaignBoosted`
    // param's own docblock. Every existing 1-arg / 2-arg call in this file
    // keeps working because of this default.
    const offer = evaluatePremiumRailOffer(gate());
    expect(offer).toMatchObject({ offered: true, blocked: null });
  });

  it("outranks the money checks — a non-boosted campaign has nothing to do with the balance", () => {
    const offer = evaluatePremiumRailOffer(
      gate({ balanceCredits: 0, accountStatus: "FROZEN" }),
      1,
      false,
    );
    expect(offer).toMatchObject({
      offered: true,
      blocked: { reason: "CAMPAIGN_NOT_BOOSTED" },
    });
  });

  it("is outranked by the two HIDE conditions — an ineligible tier is still hidden, not just blocked", () => {
    const offer = evaluatePremiumRailOffer(
      gate({ planEligible: false }),
      1,
      false,
    );
    expect(offer).toEqual({ offered: false, reason: "PLAN_INELIGIBLE" });
  });

  it("carries a real explanation, not a bare 'unavailable'", () => {
    const offer = evaluatePremiumRailOffer(gate(), 1, false);
    if (!offer.offered || !offer.blocked) throw new Error("unreachable");
    expect(offer.blocked.detail).toMatch(/boost/i);
    expect(offer.blocked.detail.length).toBeGreaterThan(10);
  });

  it("still reports creditMetered/requiredCredits honestly while blocked (the composer may still show the price)", () => {
    const offer = evaluatePremiumRailOffer(gate({ balanceCredits: 42 }), 1, false);
    expect(offer).toMatchObject({
      offered: true,
      blocked: { reason: "CAMPAIGN_NOT_BOOSTED" },
      creditMetered: true,
      requiredCredits: PREMIUM_RAIL_CREDIT_COST,
      balanceCredits: 42,
      shortfallCredits: 0,
    });
  });
});

describe("SPEC Q8 — nothing credit-worded on a plan outside the credit system", () => {
  it("PARITY: every premium-eligible tier is credit-metered, and vice versa", () => {
    // The two predicates live in different modules and nothing forces them to
    // agree. They agree TODAY (PRO, MAX). If that ever changes, this fails and
    // the non-metered branch below stops being dead code — which is exactly
    // when someone needs to read it.
    expect([...EXTERNAL_HANDOFF_PLANS].sort()).toEqual(
      [...CREDIT_METERED_PLANS].sort(),
    );
  });

  it("an eligible-but-unmetered plan is offered with NO price and NO balance", () => {
    // Unreachable today (see the parity test above) and written anyway: the
    // alternative is a future tier being quoted a price it cannot be charged.
    const offer = evaluatePremiumRailOffer(gate({ creditMetered: false }));
    expect(offer).toMatchObject({
      offered: true,
      blocked: null,
      creditMetered: false,
      balanceCredits: 0,
      shortfallCredits: 0,
    });
    expect(premiumRailCostNote(offer)).toBeNull();
  });

  it("the cost note is present for a metered creator and absent for everyone else", () => {
    // Q8 is STRUCTURAL: the caller renders whatever comes back and never has to
    // remember the rule.
    expect(premiumRailCostNote(evaluatePremiumRailOffer(gate()))).toContain(
      premiumRailCredits(PREMIUM_RAIL_CREDIT_COST),
    );
    expect(
      premiumRailCostNote(evaluatePremiumRailOffer(gate({ planEligible: false }))),
    ).toBeNull();
    expect(premiumRailCostNote(evaluatePremiumRailOffer(null))).toBeNull();
  });
});

describe("the default", () => {
  it("is OFF, and that is the owner's stated product", () => {
    // "I keep the normal api posting for all plans … then have OPTION".
    expect(PREMIUM_RAIL_OPT_IN_DEFAULT).toBe(false);
  });

  it("mayBeOfferedPremiumRail is the routing table, not a second list", () => {
    for (const plan of PLAN_TIERS) {
      expect(mayBeOfferedPremiumRail(plan)).toBe(isExternalHandoffPlan(plan));
    }
  });
});

describe("premiumRailCredits", () => {
  it("singularises — a hard-coded plural reads as a bug to whoever has one left", () => {
    expect(premiumRailCredits(1)).toBe("1 credit");
    expect(premiumRailCredits(0)).toBe("0 credits");
    expect(premiumRailCredits(2)).toBe("2 credits");
  });
});

describe("approveSpendsCreditsCopy — the approval-screen charge sentence", () => {
  it("prices per platform, not at the 1-platform floor", () => {
    expect(premiumApproveCredits(3)).toBe(PREMIUM_RAIL_CREDIT_COST * 3);
    expect(premiumApproveCredits(0)).toBe(PREMIUM_RAIL_CREDIT_COST);
  });

  it("M2: a billed Facebook crosspost is one more unit; explicit choice wins, null follows the deal, an unlinked Page is unbilled", () => {
    const ig = (igFacebookCrosspost: boolean | null, facebookLinked: boolean | null = true, provider = "PARTNER") => ({ igFacebookCrosspost, connectedAccount: { platform: "INSTAGRAM", provider, swelloAccountMapping: { facebookLinked } } });
    expect(facebookCrosspostUnits([ig(true)], false)).toBe(1);
    expect(facebookCrosspostUnits([ig(null)], true)).toBe(1);
    expect(facebookCrosspostUnits([ig(null)], false)).toBe(0);
    expect(facebookCrosspostUnits([ig(false)], true)).toBe(0);
    expect(facebookCrosspostUnits([ig(true, false)], true)).toBe(0);
    expect(facebookCrosspostUnits([ig(true, true, "META_DIRECT")], true)).toBe(0);
    expect(facebookCrosspostUnits([{ igFacebookCrosspost: true, connectedAccount: { platform: "SNAPCHAT", provider: "PARTNER", swelloAccountMapping: { facebookLinked: true } } }], true)).toBe(0);
    expect(premiumApproveCreditsForPlatforms(["INSTAGRAM", "SNAPCHAT"], 1)).toBe(PREMIUM_RAIL_CREDIT_COST * 3);
  });

  it("Snapchat targets are priced like every platform (owner 2026-10-19)", () => {
    expect(premiumApproveCreditsForPlatforms(["SNAPCHAT"])).toBe(PREMIUM_RAIL_CREDIT_COST);
    expect(premiumApproveCreditsForPlatforms(["INSTAGRAM", "SNAPCHAT"])).toBe(PREMIUM_RAIL_CREDIT_COST * 2);
    expect(premiumApproveCreditsForPlatforms(["INSTAGRAM", "TIKTOK", "SNAPCHAT"])).toBe(PREMIUM_RAIL_CREDIT_COST * 3);
    expect(premiumApproveCreditsForPlatforms([])).toBe(PREMIUM_RAIL_CREDIT_COST);
    for (const audience of ["reviewer", "creator"] as const) {
      expect(approveSpendsCreditsCopy({ audience, credits: 0 })).not.toMatch(/snapchat|free/i);
      expect(approveSpendsCreditsCopy({ audience, credits: 0.5 })).toMatch(/0\.5 credits/);
    }
  });

  it("the anonymous page names the spend and that it cannot be undone here", () => {
    const copy = approveSpendsCreditsCopy({ audience: "anonymous" });
    expect(copy).toMatch(/spends this creator's credits/i);
    expect(copy).toMatch(/will not get those credits back/i);
    expect(copy).not.toMatch(/\d/);
  });

  it("a reviewer sees the amount when we have one", () => {
    expect(approveSpendsCreditsCopy({ audience: "reviewer", credits: 1.5 })).toBe(
      "Approving spends 1.5 credits from this creator. Charged now, not at publish.",
    );
  });

  it("the creator sees their own charge", () => {
    expect(approveSpendsCreditsCopy({ audience: "creator", credits: 0.5 })).toBe(
      "Approving spends 0.5 credits. Charged when you approve.",
    );
  });
});
