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
const layout = fs.readFileSync(
  path.join(process.cwd(), "app/credits/layout.tsx"),
  "utf8",
);

/**
 * ⚠️ MOVED TO THE 2026-10-23 RULING. Plans and trials grant no credits
 * ("Just offer editing services for Pro and Max. Don't offer any credits."),
 * so there is no trial grant and no monthly allotment left to mislabel, and a
 * Max trial counts as MAX for packs. The invariant is unchanged: a money
 * surface states what will actually happen. The assertions now pin that the
 * page promises no refill of any kind and that only a credit-metered account
 * reaches it.
 */
describe("journey-06 — the trial's credit copy", () => {
  it("promises no monthly allotment, to a trial or anyone", () => {
    expect(page).not.toContain('<Stat label="Every month">');
    expect(page).not.toContain("monthlyAllotmentCredits");
    expect(page).not.toContain("Added on top of whatever is left");
    expect(page).not.toMatch(/credits a month/i);
  });

  it("has no trial refusal branch: a Max trial buys packs like Max", () => {
    expect(page).not.toContain('refusal === "TRIAL"');
    expect(page).not.toContain("aren't part of the free trial");
  });

  it("only a credit-metered account reaches the page; everyone else goes to /billing", () => {
    expect(layout).toContain('if (!creditMetered) redirect("/billing");');
  });
});
