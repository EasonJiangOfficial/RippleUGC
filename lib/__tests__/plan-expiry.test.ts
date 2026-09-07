/**
 * `needsExpiredPlanDecision` — the reader that finally makes `planExpiresAt`
 * mean something (lib/plan-expiry.ts).
 *
 * Before it, the column was written by four call sites and read by two
 * PRESENTATION surfaces, so a past date granted and denied nothing. Everything
 * pinned here is a case where getting it wrong either walls a paying customer
 * or fails to wall a wound-down one.
 */
import { describe, it, expect } from "vitest";

import {
  COMMUNITY_FUNDED_BRAND_ID,
  COMMUNITY_FUNDING_ENDS_AT,
  needsExpiredPlanDecision,
} from "@/lib/plan-expiry";

const NOW = new Date("2026-09-20T00:00:00.000Z");
const user = (over: Partial<Parameters<typeof needsExpiredPlanDecision>[0]> = {}) => ({
  planExpiresAt: null,
  plan: "MAX",
  isCoachingAccount: false,
  ...over,
});

describe("the expiry wall fires exactly when access has ended", () => {
  it("walls a row whose expiry is in the past", () => {
    expect(
      needsExpiredPlanDecision(user({ planExpiresAt: COMMUNITY_FUNDING_ENDS_AT }), NOW),
    ).toBe(true);
  });

  it("does NOT wall a row whose expiry is still in the future", () => {
    // A cancel-at-period-end subscriber is exactly this shape, and they have
    // paid through the period. Walling them would be taking away access they
    // are owed.
    const future = new Date(NOW.getTime() + 86_400_000);
    expect(needsExpiredPlanDecision(user({ planExpiresAt: future }), NOW)).toBe(false);
  });

  it("does NOT wall a row with no expiry recorded at all", () => {
    // Every ordinary paying customer, and this is the whole product.
    expect(needsExpiredPlanDecision(user(), NOW)).toBe(false);
  });

  it("treats the exact instant as ended, not as still-valid", () => {
    expect(
      needsExpiredPlanDecision(
        user({ planExpiresAt: NOW }),
        NOW,
      ),
    ).toBe(true);
  });
});

describe("the two carve-outs, which mirror needsFreePlanUpgrade exactly", () => {
  it("never walls an ADMIN, whose tier is operator-granted", () => {
    expect(
      needsExpiredPlanDecision(
        user({ plan: "ADMIN", planExpiresAt: COMMUNITY_FUNDING_ENDS_AT }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never walls a coaching account, which is a role and not a subscription", () => {
    expect(
      needsExpiredPlanDecision(
        user({ isCoachingAccount: true, planExpiresAt: COMMUNITY_FUNDING_ENDS_AT }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("it does not read the subscription id, and that is load-bearing", () => {
  it("walls a wound-down member holding the admin-override sentinel", () => {
    // Five Creator Catalyst rows store the literal string `admin-override` in
    // `stripeSubscriptionId`, and one stores a `sub_` id that no longer
    // resolves. Every predicate next door treats ANY truthy id as "committed"
    // and would exempt all six, so a subscription-aware version of this wall
    // would silently miss them. The shape below simply has no such field.
    expect(
      needsExpiredPlanDecision(
        { planExpiresAt: COMMUNITY_FUNDING_ENDS_AT, plan: "MAX", isCoachingAccount: false },
        NOW,
      ),
    ).toBe(true);
  });
});

describe("the wind-down constants", () => {
  it("the cutoff is the first instant of 2026-09-15 UTC", () => {
    // Chosen so Stripe ends the five subscriptions that renew ON the 15th
    // before their renewal is reached, leaving no dangling cycle. Nobody is
    // charged under either reading: a 100% coupon makes every renewal $0.00.
    expect(COMMUNITY_FUNDING_ENDS_AT.toISOString()).toBe("2026-09-15T00:00:00.000Z");
  });

  it("names the Creator Catalyst brand id the wind-down targets", () => {
    expect(COMMUNITY_FUNDED_BRAND_ID).toBe("cmq2rfc8i0002la04nfghbk8v");
  });
});

/**
 * ═══ 15 SEPTEMBER: ONLY CANCEL THEM IF THEY HAVE NOT ALREADY CHOSEN ════════
 *
 * Owner, 2026-08-31, verbatim: *"For September 15th only cancel the plan if
 * they have not already chosen one of the new plans"*.
 *
 * `planExpiresAt` is a SECOND, INDEPENDENT expiry mechanism next to Stripe's
 * own `cancel_at`, so "the Stripe side was fixed" does not answer this. The
 * question this file has to settle is narrow and mechanical: on the cutoff, is
 * a member who bought a V2 plan beforehand walled?
 *
 * The answer is decided ENTIRELY by whether the purchase nulled the column, and
 * both purchase roads do null it:
 *   · NO live subscription (23 with no id, 4 `admin-override`, 1 dead `sub_`)
 *     → a fresh Stripe Checkout → `activatePro` writes
 *       `planExpiresAt = subscription.cancel_at ?? null` = null
 *       (app/api/stripe/webhook/route.ts:236, :254).
 *   · A LIVE `sub_` (24 of them) → the in-place price swap at
 *     app/api/stripe/checkout/route.ts, which sends BOTH
 *     `cancel_at_period_end: false` AND `cancel_at: null` and writes
 *     `planExpiresAt` back from the response.
 *
 * ⚠️ THAT SECOND ROAD WAS BROKEN UNTIL 2026-08-31 and this is the shape of the
 * damage: the wind-down sets an explicit `cancel_at` timestamp, which
 * `cancel_at_period_end: false` does not clear, so the member's row came back
 * still holding the cutoff and the assertion below was FALSE for them. Pinned
 * at the route in app/api/stripe/__tests__/checkout-route.test.ts; pinned as a
 * consequence here.
 */
describe("15 September only walls a Catalyst member who has NOT already chosen", () => {
  const CUTOFF = COMMUNITY_FUNDING_ENDS_AT;

  it("does NOT wall a member who bought a V2 plan on 1 September", () => {
    // The purchase nulls the column — that is the whole mechanism.
    const bought = user({ planExpiresAt: null });
    expect(needsExpiredPlanDecision(bought, CUTOFF)).toBe(false);
    // And still not walled a month later, because nothing re-dates the column.
    expect(
      needsExpiredPlanDecision(bought, new Date("2026-10-15T00:00:00.000Z")),
    ).toBe(false);
  });

  it("DOES wall a member who never chose — the wind-down date still fires", () => {
    const neverChose = user({ planExpiresAt: CUTOFF });
    // Not before the cutoff...
    expect(
      needsExpiredPlanDecision(neverChose, new Date("2026-09-14T23:59:59.000Z")),
    ).toBe(false);
    // ...and exactly at it. `<= now`, so the first instant of the 15th counts.
    expect(needsExpiredPlanDecision(neverChose, CUTOFF)).toBe(true);
  });

  it("⛔ a member who bought and was left holding the cutoff WOULD be walled — the bug, stated", () => {
    // This is the state the pre-fix checkout path produced: paid on 1 Sept,
    // row still carrying 2026-09-15. Asserted so the mechanism is not mistaken
    // for something the date itself decides — it is decided by the purchase
    // nulling the column, and nothing else.
    expect(needsExpiredPlanDecision(user({ planExpiresAt: CUTOFF }), CUTOFF)).toBe(
      true,
    );
  });
});
