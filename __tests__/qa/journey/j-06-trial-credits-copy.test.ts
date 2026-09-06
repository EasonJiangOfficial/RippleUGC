/**
 * journey-06 — /credits PROMISED A TRIALING CREATOR 27.5 CREDITS EVERY MONTH,
 * AND SENT THEM TO A PAGE THAT SAID THEIR PLAN DOES NOT USE CREDITS.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey)
 * as a trialing creator (stored plan MAX, `trialEndsAt` 7 days out, no
 * subscription). /credits said, verbatim:
 *
 *   "EVERY MONTH   + 27.5   Added on top of whatever is left. Nothing expires."
 *   "Credit packs are for plans that use credits, so there is nothing here to
 *    buy on yours."
 *
 * Two untruths on one money screen:
 *   1. The trial is funded ONCE. `rollUserCycle` returns early for a
 *      trial-funded account, so nothing is added next month. The API knows —
 *      app/api/credits/balance/route.ts sets
 *      `monthlyAllotmentCredits = TRIAL_CREDIT_GRANT` precisely to avoid
 *      "imply a refill that never arrives" — and the page rendered that number
 *      under the label "Every month", re-implying exactly the refill the route
 *      was avoiding.
 *   2. The plan DOES use credits: the same page shows a balance, per-action
 *      prices, and the sidebar's "Get more credits" link points here. The
 *      refusal is `trialFunded` (app/api/credits/packs/route.ts), not "plans
 *      that use credits" — the sentence named the wrong reason and offered no
 *      way forward. It is the same dead end the owner screenshotted for ADMIN
 *      and that was fixed for ADMIN only.
 *
 * INVARIANT: a money surface states what will actually happen, and a refusal
 * names its real reason and a way out.
 *
 * ⚠️ MOVED TO THE NEW RULING 2026-09-05. This file used to assert the DEFECT
 * (a `<Stat label="Every month">` with no trial branch, and the plan-blaming
 * sentence) and fail on it. The fix is `reason` on the packs response —
 * `"TRIAL"` is exactly `trialFunded`, and it is the only trial fact this page
 * is sent, because `useCreditBalance`'s view carries none — so the assertions
 * below now pin the branches that reason drives.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const page = fs.readFileSync(
  path.join(process.cwd(), "app/credits/page.tsx"),
  "utf8",
);

/** The refusal token is what the page branches on; without it nothing else holds. */
const READS_THE_REASON =
  page.includes("CreditPacksRefusal") && page.includes('body.reason ?? null');

describe("journey-06 — the trial's credit copy", () => {
  it("reads the packs route's named refusal, rather than re-deriving it", () => {
    expect(READS_THE_REASON).toBe(true);
  });

  it("does not label a one-off trial grant 'Every month'", () => {
    // The trial branch comes FIRST and owns the allotment figure for a trial.
    const trialStat = page.slice(
      page.indexOf('{refusal === "TRIAL" ? ('),
      page.indexOf('<Stat label="Every month">'),
    );
    expect(trialStat.length).toBeGreaterThan(0);
    expect(trialStat).toContain("balance.monthlyAllotmentCredits");
    // It must deny the refill in words, not merely omit the promise.
    expect(trialStat).toContain("nothing is added next month");
    expect(trialStat).not.toContain("Added on top of whatever is left");

    // The subscription branch keeps the honest monthly copy for the cohort it
    // is actually true for.
    const monthlyStat = page.slice(
      page.indexOf('<Stat label="Every month">'),
      page.indexOf('<Stat label="Every month">') + 400,
    );
    expect(monthlyStat).toContain("Added on top of whatever is left");
  });

  it("the unavailable-packs sentence blames the trial, not the plan, and names a way out", () => {
    const around = page.slice(
      page.indexOf("Credit packs are for plans that use credits") - 1200,
      page.indexOf("Credit packs are for plans that use credits") + 900,
    );
    // The plan sentence survives — it is TRUE for LITE/FREE — but only on the
    // branch that is not the trial.
    expect(around).toContain('refusal === "TRIAL"');
    expect(around).toContain("aren't part of the free trial");
    // A refusal names the one thing that resolves it.
    expect(around).toContain("TRIAL_UPGRADE_HREF");
    expect(around).toContain("credit-packs-trial-upgrade");
  });
});
