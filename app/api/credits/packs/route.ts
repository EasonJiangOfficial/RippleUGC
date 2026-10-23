/**
 * `GET /api/credits/packs` — what this runtime can actually SELL.
 *
 * ═══ WHY THIS ROUTE HAD TO EXIST ══════════════════════════════════════════
 * `sellablePacks()` has been in lib/credits/packs.ts since the packs landed and
 * had ZERO production callers — it was reachable only from its own unit test.
 * The reason is structural, not an oversight: sellability is `Boolean(
 * process.env[pack.priceEnvVar])`, and /credits is a client component, so the
 * page had no way to ask. It therefore rendered ALL FOUR packs unconditionally
 * and three of their Buy buttons led to a pack the runtime cannot charge for.
 *
 * A server route is the only honest fix. The page asks, and offers exactly what
 * can be bought.
 *
 * ═══ THE WIRE CARRIES NO ENV VAR — NOT ITS VALUE AND NOT ITS NAME ═════════
 * `toPublicPack` drops `priceEnvVar`. The value is obviously secret-ish (a
 * Stripe price id), but the NAME is withheld too: publishing "we look for
 * STRIPE_CREDIT_PACK_STUDIO_PRICE_ID" tells an attacker precisely which
 * server-side config gap to probe for, and the client has no use for it. The
 * browser sends back only `id`, and `POST /api/credits/topup` re-resolves the
 * price server-side from the same closed table.
 *
 * ═══ Q8 — A NON-METERED PLAN IS TOLD, NOT SOLD ════════════════════════════
 * LITE/FREE are outside the credit system, and `POST /api/credits/topup` 403s
 * them. So this route reports `purchasable: false` for them rather than a pack
 * list the page would render as buttons that fail. `purchasable` is a BOOLEAN
 * and carries no figure — the Q8 rule is that a non-metered creator is never
 * shown a credit NUMBER, and this route sends none: no balance, no allotment,
 * no price. The pack list is empty for them, so not even a pack size leaks.
 *
 * ═══ ADMIN *CAN* BUY — REVERSED 2026-08-31 ════════════════════════════════
 * This route used to answer `purchasable: false` for ADMIN, on the reasoning
 * that ADMIN is unmetered and `POST /api/credits/topup` 403s it on the same
 * `creditMetered` gate. That produced a DEAD END the owner walked into and
 * screenshotted: `SidebarCredits` deliberately shows an admin the "Get more
 * credits" link (owner: *"there should be a buy credits button that goes to a
 * page where I can buy credits"*, pinned by `__tests__/SidebarCredits.test.tsx`),
 * and the link landed on a page that said *"there is nothing here to buy on
 * yours."* Two owner rulings, in contradiction, with the refusal winning.
 *
 * The refusal is the half that gives. ADMIN is now `purchasable: true` here and
 * the top-up route admits it on the same rule, so list and purchase still
 * AGREE — which was the real invariant, not the refusal itself. What has NOT
 * changed: LITE/FREE and a funded trial stay `purchasable: false`, and this
 * route still sends a non-purchasable creator no numbers at all (Q8).
 *
 * ⚠️ An admin's own posting is never charged, so credits bought on an ADMIN
 * account sit unspent on it. The page says so rather than implying they need
 * them. Granting credits to a DIFFERENT account is a separate admin tool and
 * is not what this route does.
 */
import { NextResponse } from "next/server";
import { sellablePacks, toPublicPack, type PublicCreditPack } from "@/lib/credits/packs";
import { packPriceLosesMoney } from "@/lib/credits/pack-floor";
import { packPriceCents } from "@/lib/stripe/pack-prices";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { isCreditExempt } from "@/lib/credits/debit";

/**
 * WHY THE REFUSAL IS NOW NAMED, NOT JUST FLAGGED.
 *
 * `purchasable: false` used to be the whole answer, and it FLATTENS two
 * completely different refusals into one boolean:
 *
 *   · LITE/FREE  — outside the credit system. "Your plan doesn't use credits"
 *     is true, and there is nothing to be short of.
 *   · a funded TRIAL — credit-metered, holding a real balance, spending real
 *     credits, and genuinely able to run short. Owner, 2026-08-31: *"don't
 *     allow them to buy credits on trial. If they try to, tell them to upgrade
 *     to one of the plans"*. Not "you don't use credits" — "not on the trial".
 *
 * Every client of this route re-derived the SAME wrong sentence from that one
 * boolean: `startCreditTopup` toasted "Your plan doesn't use credits." at a
 * trialing creator who had just been told they were 3.5 credits short, and
 * /credits printed "Credit packs are for plans that use credits" on a screen
 * showing that creator's balance two inches above. Naming the reason here is
 * the only place the two can be told apart once, rather than wrongly twice.
 *
 * ⚠️ Q8 IS UNTOUCHED. A reason is a closed TOKEN, not a figure — no balance,
 * no allotment, no price. A non-metered creator still receives no number.
 */
export type CreditPacksRefusal =
  /** Credit-metered, but on the free trial. `/pricing/decide` is the way out. */
  | "TRIAL"
  /** LITE/FREE — outside the credit system entirely. */
  | "PLAN_NOT_METERED";

export interface CreditPacksResponse {
  /** Can THIS creator's plan spend credits at all? (Owner spec Q8.) */
  purchasable: boolean;
  /** Why not. Present only when `purchasable` is false. */
  reason?: CreditPacksRefusal;
  /**
   * Packs with a configured Stripe price, smallest first. EMPTY is a legitimate
   * answer — an unconfigured runtime sells nothing, and the page says so
   * instead of rendering a button that 503s.
   */
  packs: PublicCreditPack[];
}

export async function GET(): Promise<NextResponse> {
  const { userId, plan, creditMetered, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  // A trialing creator is never sold credits. Owner, 2026-08-31: *"don't allow
  // them to buy credits on trial. If they try to, tell them to upgrade to one
  // of the plans"*.
  //
  // ⚠️ `trialFunded` IS TESTED EXPLICITLY AND FIRST, not left to fall out of
  // `creditMetered`. It used to fall out of it — a funded trial is not metered
  // — but the SAME 2026-08-31 ruling funds the trial with real credits
  // (lib/credits/trial-grant.ts), and the moment that makes a trial read as
  // metered this line would start offering packs to the one cohort the owner
  // excluded. `POST /api/credits/topup` refuses on exactly this flag, in
  // exactly this order, so the list and the purchase cannot drift apart —
  // which is the invariant the ADMIN reversal above was about.
  //
  // ADMIN is the one unmetered plan that MAY buy — see the docblock. A FULL
  // admin resolves to MAX and is unmetered too (2026-10-12), so it is asked
  // for by name, not by plan; the read only runs when `creditMetered` is false.
  const purchasable =
    !trialFunded && (creditMetered || plan === "ADMIN" || (await isCreditExempt(userId)));

  // Not merely hidden by the client: a non-metered creator is never SENT the
  // list, so no future render path can surface it. Q8 also means the Stripe
  // lookup below never runs for them — a price IS a number, and they get none.
  if (!purchasable) {
    // ⚠️ `trialFunded` FIRST, matching the order the flag is tested in above
    // and in `POST /api/credits/topup`. A funded trial is not credit-metered
    // today, so testing `creditMetered` first would label the trial
    // PLAN_NOT_METERED and re-create the exact sentence this token exists to
    // stop.
    return NextResponse.json({
      purchasable,
      reason: trialFunded ? "TRIAL" : "PLAN_NOT_METERED",
      packs: [],
    } satisfies CreditPacksResponse);
  }

  // ═══ THE PRICE RIDES ALONG SO THE DISCOUNT CAN BE DERIVED ════════════════
  // Owner, 2026-09-01: *"As the credit packages increase add some discounts"*.
  // The page computes each pack's per-credit rate and its saving against the
  // entry rung from THIS number, so the badge is always the discount Stripe
  // will actually charge. `packPriceCents` fails open: an unresolvable amount
  // simply omits `priceCents`, and the pack is still sold with no badge.
  const configured = sellablePacks();
  const amounts = await packPriceCents(configured);
  // A pack whose Stripe price is below the editing floor is never offered:
  // checkout refuses it (POST /api/credits/topup) and the webhook would not
  // credit it. An amount this runtime could not read stays listed, and the
  // checkout check is what decides.
  const sellable = configured.filter((pack) => {
    const cents = amounts.get(pack.id);
    return cents === undefined || !packPriceLosesMoney(pack.credits, cents);
  });

  return NextResponse.json({
    purchasable,
    packs: sellable.map((pack) => toPublicPack(pack, amounts.get(pack.id))),
  } satisfies CreditPacksResponse);
}
