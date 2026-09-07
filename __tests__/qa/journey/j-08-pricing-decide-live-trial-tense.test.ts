/**
 * journey-07 (lane brief item 7) — /pricing/decide TOLD A CREATOR WITH SEVEN
 * DAYS LEFT THAT THEIR TRIAL HAD ENDED.
 *
 * Reproduced black box on lane `journey` as journey-creator@qa.ripple.local
 * (`trialEndsAt` +7 days, `trialDecisionMade` false, no subscription): opening
 * http://localhost:3104/pricing/decide rendered `TRIAL_ENDED_HEADLINE` — "Your
 * 7 day free trial has ended" — and invited them to pay.
 *
 * The page already had a tense switch, and it was built for the COMMUNITY
 * cohort alone: `communityFundingEndsAt` flips that half to the future tense
 * and names the date, with the page's own comment saying the page "can now be
 * visited EARLY". Nothing did the same for a live trial, and the trial cohort
 * reaches this page without being dragged — the sidebar's trial branch links
 * here and the URL is typeable.
 *
 * INVARIANT: a page reachable before an event does not describe the event in
 * the past tense.
 *
 * ⛔ THE TENSE IS THE SERVER'S CALL. The page picks on `trial.isTrialing`
 * (server-side `isTrialOver`, lib/trial-gate.ts) — the SAME authority
 * `needsTrialDecision` uses for the wall — not on a browser clock comparison,
 * so a skewed client cannot flip the copy and the headline cannot disagree
 * with the gate.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  TRIAL_ENDED_HEADLINE,
  trialEndingBody,
  trialEndingHeadline,
} from "@/app/trial-copy";

const page = fs.readFileSync(
  path.join(process.cwd(), "app/pricing/decide/page.tsx"),
  "utf8",
);

const ENDS_AT = new Date("2026-09-12T00:00:00.000Z");

describe("journey — /pricing/decide and a trial that is still running", () => {
  it("the live-trial copy is future tense and names the date", () => {
    const headline = trialEndingHeadline(ENDS_AT);
    expect(headline).toMatch(/ends on/);
    expect(headline).not.toMatch(/has ended/);
    expect(headline).not.toBe(TRIAL_ENDED_HEADLINE);

    const body = trialEndingBody(ENDS_AT);
    expect(body).toMatch(/without a break/);
    expect(body).not.toMatch(/has ended/);
    // Both name the SAME rendered date, from the one label helper.
    const day = headline.match(/\d{1,2}, \d{4}/)?.[0];
    expect(day).toBeDefined();
    expect(body).toContain(day!);
  });

  it("the ended headline survives — it is still true once the clock runs out", () => {
    expect(TRIAL_ENDED_HEADLINE).toMatch(/has ended/);
    expect(page).toContain("TRIAL_ENDED_HEADLINE");
  });

  it("the page switches tense on the SERVER's active trial, not a stale paid-account deadline", () => {
    expect(page).toContain("data?.trial?.isTrialing === true");
    expect(page).toContain("trialEndingHeadline(new Date(trialEndsAt))");
    expect(page).toContain("trialEndingBody(new Date(trialEndsAt))");
    // No Date.now()/new Date() comparison decides the trial cohort's tense.
    expect(page).not.toMatch(/new Date\(trialEndsAt\)\s*[<>]/);
  });
});
