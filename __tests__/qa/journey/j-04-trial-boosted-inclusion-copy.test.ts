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
  includedBoostedCampaigns,
} from "@/lib/plan/boosted-campaigns";
import { TRIAL_INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/credits/trial-grant";

describe("journey-04 — the boosted inclusion a trial is shown", () => {
  it("the server's trial cap is one", () => {
    expect(TRIAL_BOOSTED_CAMPAIGN_CAP).toBe(1);
    expect(TRIAL_INCLUDED_BOOSTED_CAMPAIGNS).toBe(1);
  });

  it("FAILS: the chip's own input says three for a trialing creator", () => {
    // `BoostedDealCostSummary` renders `<spare ?? included> left of <included>`
    // from exactly this call, with the trial's EFFECTIVE plan (MAX).
    const shown = includedBoostedCampaigns("MAX");
    expect(shown).toBe(INCLUDED_BOOSTED_CAMPAIGNS.MAX); // 3 — the value rendered
    expect(
      shown,
      "the wizard tells a trial '3 left of 3 included' while POST /boost " +
        "refuses the second with TRIAL_BOOST_CAP",
    ).toBe(TRIAL_BOOSTED_CAMPAIGN_CAP);
  });
});
