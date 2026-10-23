/**
 * journey-04 — THE BOOSTED WIZARD SELLS A TRIAL THREE INCLUDED DEALS AND THE
 * SERVER GIVES ONE.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey),
 * as a TRIALING creator (stored plan MAX, `trialEndsAt` in 7 days, no
 * subscription):
 *
 *   /campaigns/new step 1 "Normal or boosted", and again on step 7
 *   "Review & finish", say verbatim:
 *       "3 left of 3 included"
 *       "This one is included. The next: 30 credits a month, no cap"
 *
 *   The server, on the same account, answers:
 *       GET  /api/campaigns/<id>/boost  -> {"entitledCount":1,"remainingIncluded":1,"ceilingCount":1}
 *       POST /api/campaigns/<second>/boost -> 403
 *         {"error":"Your trial includes 1 boosted campaign. Upgrade to Pro or
 *           Max to boost more.","reason":"TRIAL_BOOST_CAP","upgradeRequired":true}
 *
 * So a trialing creator walks all seven wizard steps for a second boosted deal
 * on the strength of "3 left of 3", and is refused at the end.
 *
 * CAUSE: `components/campaigns/BoostedDealCostSummary.tsx:88` reads
 * `includedBoostedCampaigns(plan)` — the plan TABLE, where a trial resolves to
 * MAX's 3 — while the entitlement the server enforces is
 * `TRIAL_BOOSTED_CAMPAIGN_CAP` (1) via `boostedCampaignAllowance`
 * (lib/plan/boosted-campaigns.ts:495). The chip never consults the trial.
 * `TRIAL_INCLUDED_BOOSTED_CAMPAIGNS` (lib/credits/trial-grant.ts:80), the
 * constant that records the owner's "one included with their trial", has no
 * reader anywhere in the tree.
 *
 * INVARIANT: the number a purchase surface shows is the number the charge path
 * enforces.
 */
import { describe, expect, it } from "vitest";
import {
  INCLUDED_BOOSTED_CAMPAIGNS,
  TRIAL_BOOSTED_CAMPAIGN_CAP,
  boostedCampaignEntitlement,
  includedBoostedCampaigns,
} from "@/lib/plan/boosted-campaigns";
import { TRIAL_INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/credits/trial-grant";

/**
 * ⛳ MOVED TO THE RULING, 2026-09-06.
 *
 * The second case used to assert that `includedBoostedCampaigns("MAX")` is BOTH
 * `INCLUDED_BOOSTED_CAMPAIGNS.MAX` (3) and `TRIAL_BOOSTED_CAMPAIGN_CAP` (1) —
 * a contradiction with no green state, because the only way to satisfy it is to
 * make MAX's plan-table inclusion 1, which is wrong for every PAYING MAX. The
 * plan table was never the bug.
 *
 * The bug was the CHIP reading the plan table at all. It now reads the SERVER's
 * clamped allowance — `entitledCount` from `GET /api/campaigns/boosted-picker`,
 * the same request it was already making for `usedIncluded` — because
 * `trialFunded` is a server fact a client cannot compute. So the invariant
 * ("the number a purchase surface shows is the number the charge path
 * enforces") is asserted where it lives: the clamp itself, and the absence of
 * the plan-table read from the component.
 */
describe("journey-04 — the boosted inclusion a trial is shown", () => {
  // SPEC CHANGE (owner 2026-10-21: "boosted campaigns no longer exist"): a
  // trial includes no boosted deal. The boost door that read the cap below is
  // retired (`boostCampaign` refuses everyone), so the cap is history.
  it("a trial includes no boosted deal now boosted posting has ended", () => {
    expect(TRIAL_INCLUDED_BOOSTED_CAMPAIGNS).toBe(0);
  });

  it("the plan table still says three for MAX — that is correct, and not what the chip may read", () => {
    expect(includedBoostedCampaigns("MAX")).toBe(INCLUDED_BOOSTED_CAMPAIGNS.MAX);
  });

  it("the enforced allowance clamps a TRIAL-funded MAX to the trial cap", () => {
    // `creditMetered: false` is `!trialFunded` — exactly what the boost route
    // and the picker route pass. This is the number `TRIAL_BOOST_CAP` refuses
    // against, so it is the number a purchase surface must show.
    expect(boostedCampaignEntitlement("MAX", 0, false)).toBe(
      TRIAL_BOOSTED_CAMPAIGN_CAP,
    );
    // A paying MAX is untouched by the clamp.
    expect(boostedCampaignEntitlement("MAX", 0, true)).toBe(
      INCLUDED_BOOSTED_CAMPAIGNS.MAX,
    );
  });
});
