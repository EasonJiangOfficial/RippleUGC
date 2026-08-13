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
 * ⚠️ ADMIN is `purchasable: true`. It is unmetered because it is never CHARGED,
 * not because it is outside the product — but `POST /api/credits/topup`
 * currently 403s ADMIN alongside LITE. That divergence is real and is called
 * out where it is visible, on /credits, rather than papered over here: this
 * route reports what the PLAN is, and the page reports what the purchase does.
 * Read-only either way; nothing here can charge anything.
 */
import { NextResponse } from "next/server";
import { sellablePacks, toPublicPack, type PublicCreditPack } from "@/lib/credits/packs";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";

export interface CreditPacksResponse {
  /** Can THIS creator's plan spend credits at all? (Owner spec Q8.) */
  purchasable: boolean;
  /**
   * Packs with a configured Stripe price, smallest first. EMPTY is a legitimate
   * answer — an unconfigured runtime sells nothing, and the page says so
   * instead of rendering a button that 503s.
   */
  packs: PublicCreditPack[];
}

export async function GET(): Promise<NextResponse> {
  const { plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  // A trialing creator is not credit-metered, so they are never sold credits.
  const purchasable = creditMetered;

  return NextResponse.json({
    purchasable,
    // Not merely hidden by the client: a non-metered creator is never SENT the
    // list, so no future render path can surface it.
    packs: purchasable ? sellablePacks().map(toPublicPack) : [],
  } satisfies CreditPacksResponse);
}
