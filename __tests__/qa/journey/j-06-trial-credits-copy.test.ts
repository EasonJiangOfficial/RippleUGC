/**
 * journey-06 — /credits PROMISES A TRIALING CREATOR 27.5 CREDITS EVERY MONTH,
 * AND SENDS THEM TO A PAGE THAT SAYS THEIR PLAN DOES NOT USE CREDITS.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey)
 * as a trialing creator (stored plan MAX, `trialEndsAt` 7 days out, no
 * subscription). /credits says, verbatim:
 *
 *   "EVERY MONTH   + 27.5   Added on top of whatever is left. Nothing expires."
 *   "Buy a pack — One payment. Credits never expire and stack on top of your
 *    monthly allowance."
 *   "Credit packs are for plans that use credits, so there is nothing here to
 *    buy on yours."
 *
 * Two untruths on one screen:
 *   1. The trial is funded ONCE. `rollUserCycle` returns early for a
 *      trial-funded account, so nothing is added next month. The API knows —
 *      app/api/credits/balance/route.ts:143-155 sets
 *      `monthlyAllotmentCredits = TRIAL_CREDIT_GRANT` precisely to avoid
 *      "imply a refill that never arrives" — and the page then renders that
 *      number under the label "Every month" (app/credits/page.tsx:558-563),
 *      re-implying exactly the refill the route was avoiding.
 *   2. The plan DOES use credits: the same page shows a balance, per-action
 *      prices, and the sidebar's "Get more credits" link points here. The
 *      refusal is `trialFunded` (app/api/credits/packs/route.ts:86), not
 *      "plans that use credits" — the sentence names the wrong reason and
 *      offers no way forward. It is the same dead end the owner screenshotted
 *      for ADMIN and that was fixed for ADMIN only.
 *
 * INVARIANT: a money surface states what will actually happen, and a refusal
 * names its real reason and a way out.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const page = fs.readFileSync(
  path.join(process.cwd(), "app/credits/page.tsx"),
  "utf8",
);

describe("journey-06 — the trial's credit copy", () => {
  it("the page labels the allotment 'Every month' with no trial branch", () => {
    const block = page.slice(
      page.indexOf('<Stat label="Every month">'),
      page.indexOf('<Stat label="Every month">') + 600,
    );
    expect(block).toContain("balance.monthlyAllotmentCredits");
    expect(block).toContain("Added on top of whatever is left");
    // FAILS: nothing here distinguishes a one-off trial grant from a renewing
    // subscription allowance, so a trialing creator is promised a refill.
    expect(
      /trial/i.test(block),
      "the 'Every month' stat renders TRIAL_CREDIT_GRANT for a trialing " +
        "creator with no trial-aware wording",
    ).toBe(true);
  });

  it("FAILS: the unavailable-packs sentence blames the plan, not the trial", () => {
    expect(page).toContain(
      "Credit packs are for plans that use credits, so there is nothing here to buy on yours.",
    );
    const around = page.slice(
      page.indexOf("Credit packs are for plans that use credits") - 900,
      page.indexOf("Credit packs are for plans that use credits") + 300,
    );
    expect(
      /trial/i.test(around),
      "a trialing creator IS credit-metered; the refusal is `trialFunded` and " +
        "the copy must say so and name the way out",
    ).toBe(true);
  });
});
