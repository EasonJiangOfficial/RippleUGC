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
 * ═══ PRO AND MAX ONLY (owner, 2026-10-23) ═══════════════════════════════
 * `purchasable` is `creditMetered` (`isCreditMeteredUser` on the EFFECTIVE
 * plan): PRO and MAX. LITE, FREE, the ADMIN plan, a full admin and a trial
 * get `purchasable: false` — the same set `POST /api/credits/topup` 403s, so
 * the list and the purchase cannot drift. A trial is refused because its edits
 * are never debited and stop at TRIAL_EDIT_LIMIT, so a pack would buy nothing
 * (owner, 2026-08-31: "don't allow them to buy credits on trial").
 *
 * ═══ Q8 — A REFUSED PLAN IS TOLD, NOT SOLD ═══════════════════════════════
 * `purchasable` is a BOOLEAN and carries no figure. A refused creator is sent
 * no balance, no allotment, no price, and an empty pack list, so not even a
 * pack size leaks.
 */
import { NextResponse } from "next/server";
import { sellablePacks, toPublicPack, type PublicCreditPack } from "@/lib/credits/packs";
import { packPriceLosesMoney } from "@/lib/credits/pack-floor";
import { packPriceCents } from "@/lib/stripe/pack-prices";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { monthlyEditingPaused } from "@/lib/editor/monthly-edit-budget";
import { prisma } from "@/lib/prisma";

/**
 * Why `purchasable` is false. A closed TOKEN, never a figure (Q8).
 *
 */
export type CreditPacksRefusal =
  /** On the trial. `/pricing/decide` is the way out. */
  | "TRIAL"
  /** The plan's monthly edit limit is 0: credits would buy nothing. */
  | "EDITING_PAUSED"
  /** Not PRO/MAX (LITE, FREE, the ADMIN plan, a full admin). */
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
  const { plan, creditMetered, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  const paused = creditMetered && !trialFunded && (await monthlyEditingPaused(prisma, plan));
  const purchasable = creditMetered && !trialFunded && !paused;

  // Not merely hidden by the client: a refused creator is never SENT the
  // list, so no future render path can surface it. Q8 also means the Stripe
  // lookup below never runs for them — a price IS a number, and they get none.
  if (!purchasable) {
    return NextResponse.json({
      purchasable,
      reason: trialFunded ? "TRIAL" : paused ? "EDITING_PAUSED" : "PLAN_NOT_METERED",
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
