/**
 * SOURCE GUARD — the four pricing-decision routes must ask the SAME question
 * about subscription state, in the same way.
 *
 * WHY A SOURCE GUARD AND NOT MORE BEHAVIOUR TESTS. The Blocker-3 defect was not
 * a wrong idea, it was DRIFT: `lite` and `pro` hand-rolled
 * `stripeSubscriptionId.startsWith("sub_")`, `free` used the shared
 * `isRealStripeSubscriptionId`, and the `max` copy had additionally grown a raw
 * `user.plan === "MAX" &&` conjunct — which let a paying PRO subscriber open a
 * SECOND Stripe subscription ($149 + $349/mo, simultaneously, with no automated
 * cleanup). Each route's own behaviour tests passed the whole time, because a
 * per-route test cannot see that its sibling has diverged. This one can.
 *
 * Deliberately mechanical, and deliberately not clever: it reads the four files
 * off disk and asserts the same three facts about each. Adding a fifth decision
 * route means adding it here — the list is asserted non-empty and every entry is
 * re-read, so a rename fails loudly rather than passing vacuously.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Every route under app/api/pricing/decision that touches subscription state.
 * `lite` left this list on 2026-10-21: LITE is off sale and that route now
 * refuses every request before reading any subscription (see
 * app/api/pricing/decision/__tests__/lite.test.ts).
 */
const DECISION_ROUTES = ["free", "pro", "max"] as const;

function source(name: string): string {
  return readFileSync(
    join(process.cwd(), `app/api/pricing/decision/${name}/route.ts`),
    "utf8",
  );
}

/** Strip block + line comments so a rule never matches its own explanation. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

describe("the pricing-decision routes share one subscription check", () => {
  it("covers every decision route on disk", () => {
    expect(DECISION_ROUTES.length).toBe(3);
    for (const name of DECISION_ROUTES) {
      expect(source(name).length).toBeGreaterThan(0);
    }
  });

  it.each(DECISION_ROUTES)(
    "%s asks `isRealStripeSubscriptionId`, never a hand-rolled sub_ prefix test",
    (name) => {
      const src = code(source(name));
      expect(src).toContain("isRealStripeSubscriptionId");
      // The exact shape that drifted. A local prefix check is how three
      // near-identical guards came to disagree in the first place.
      expect(src).not.toMatch(/startsWith\(\s*["']sub_["']\s*\)/);
    },
  );

  it.each(DECISION_ROUTES)(
    "%s never branches on a raw plan NAME — that is what let a PRO subscriber buy MAX",
    (name) => {
      // `user.plan === "MAX"` was the bug. Plan names are also the wrong
      // authority generally in this codebase: a trialing user's STORED plan and
      // their EFFECTIVE plan disagree, which is why `effectivePlan` /
      // `isCreditMeteredUser` exist. No decision route needs either — the only
      // question here is whether Stripe already has a subscription.
      expect(code(source(name))).not.toMatch(/\.plan\s*===/);
    },
  );

  it.each(DECISION_ROUTES)(
    "%s is guarded against admin act-as — every one of these is a billing mutation",
    (name) => {
      // `guardAdminImpersonation`'s docblock already claims "Stripe billing
      // mutations (checkout / portal / trial-decision downgrade)" as covered.
      // Only `free` actually called it; the three checkout routes did not.
      expect(code(source(name))).toContain("guardAdminImpersonation()");
    },
  );

  it("no decision route cancels a Stripe subscription", () => {
    // Blocker 2: /decision/free cancelled a live customer's subscription
    // because its only guard was skipped for anyone who had already decided.
    // Cancelling belongs to the billing surfaces (portal / webhook), so no
    // route in this folder should hold the ability at all.
    for (const name of DECISION_ROUTES) {
      expect(code(source(name))).not.toContain("cancelStripeSubscription");
    }
  });
});
