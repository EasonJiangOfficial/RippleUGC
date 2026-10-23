/**
 * THE PRICE BELOW WHICH A CREDIT PACK LOSES MONEY.
 *
 * Owner, 2026-09-06, on being shown that Studio and Agency were underwater:
 * *"there shuold never be a case where credits give me negative margin how is
 * that possible"*. This module is the answer to "how", and the guard that stops
 * it happening again.
 *
 * ═══ HOW IT HAPPENED ═══════════════════════════════════════════════════════
 * Two numbers were set in different places, months apart, and nobody checked
 * one against the other:
 *
 *   · A credit is $1 (`CREDIT_CENTS`), an edit costs 4 credits, and an editor
 *     is paid $3.50 (`EDITOR_PAY_RATE_CENTS_V3`). So a credit REDEEMED ON
 *     EDITING costs 87.5c — a 12.5% margin, and the THINNEST thing Ripple
 *     sells.
 *   · The packs then sold credits at a VOLUME DISCOUNT reaching 20% (Agency:
 *     1800 credits for $1440, i.e. 80c a credit).
 *
 * Selling an 80c credit that costs 87.5c to redeem loses 7.5c, every time. At
 * Agency's size that was -$135 on one purchase, and -$177 once Stripe's fee is
 * counted. Creator (-$0.63) and Studio (-$38) were underwater too.
 *
 * ⛳ THE RULE, IN ONE LINE: the biggest volume discount must be SMALLER than
 * the thinnest redemption margin. 12.5% was the ceiling; the ladder went to 20%.
 *
 * ═══ WHY THIS IS DERIVED AND NOT TYPED ═════════════════════════════════════
 * Every input is imported. Change the editor's pay, or what an edit costs, and
 * the floor moves on its own — which is the entire point, because the original
 * defect was two numbers that could drift apart silently. A hardcoded floor
 * here would be a third number to drift.
 *
 * ⚠️ IT ASSUMES THE WORST REDEMPTION, DELIBERATELY, AND SINCE 2026-10-21 IT IS
 * THE ONLY ONE. Credits pay for editing and nothing else (owner: "Editing
 * only"), so every credit sold is redeemed at 87.5c. The floor already held for
 * an all-editing buyer before that ruling, which is why the corrected ladder
 * (`__tests__/pack-floor.test.ts`) needed no change, and the top-up webhook
 * refuses to credit any pack priced below it (lib/stripe/credit-topup.ts).
 */
import { priceCredits } from "@/lib/credits/rates";
import { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/pay-rate-constants";

/**
 * Stripe's standard card fee: 2.9% + 30c, taken off every charge.
 *
 * ⚠️ COUNTED, because leaving it out is what made Creator look like it cleared
 * by $7.50 when it actually lost 63c. The fee is small per credit and decisive
 * at the margins this ladder runs on.
 */
export const STRIPE_PERCENT_FEE = 0.029;
export const STRIPE_FIXED_FEE_CENTS = 30;

/**
 * What ONE credit costs Ripple when it is redeemed the most expensive way.
 *
 * Today that is editing: `EDITOR_PAY_RATE_CENTS_V3` (350) divided by what an
 * edit charges (`priceCredits("EDIT")`, 4) = 87.5c.
 *
 * ⛔ If a future action is added whose cost-per-credit is HIGHER than editing,
 * it belongs in this maximum. The floor is only as honest as the worst case it
 * knows about.
 */
export function worstRedemptionCostCentsPerCredit(): number {
  const editCredits = priceCredits("EDIT");
  return EDITOR_PAY_RATE_CENTS_V3 / editCredits;
}

/**
 * The least Ripple may charge for a pack of `credits` and still not lose money
 * if the buyer spends every one of them on editing.
 *
 * Solves `net(price) >= credits x worstCostPerCredit` for price, where
 * `net(p) = p(1 - 2.9%) - 30c`. Rounded UP to the cent: rounding down would
 * reintroduce the exact defect this file exists to prevent.
 */
export function minimumSellablePackCents(credits: number): number {
  if (!Number.isFinite(credits) || credits <= 0) return 0;
  const cost = credits * worstRedemptionCostCentsPerCredit();
  return Math.ceil((cost + STRIPE_FIXED_FEE_CENTS) / (1 - STRIPE_PERCENT_FEE));
}

/** True when this price would lose money on a fully-edited redemption. */
export function packPriceLosesMoney(credits: number, priceCents: number): boolean {
  return priceCents < minimumSellablePackCents(credits);
}
