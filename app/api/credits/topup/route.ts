/**
 * `POST /api/credits/topup` — buy a pack of Hyper Credits.
 *
 * Opens a one-time Stripe Checkout session for {@link CREDIT_TOPUP_PACK_CREDITS}
 * credits and returns its URL. NOTHING is credited here: the balance moves only
 * when the paid `checkout.session.completed` (or `async_payment_succeeded`)
 * webhook posts the `TOPUP` entry — see lib/stripe/credit-topup.ts. That split
 * is deliberate; a route that credited optimistically on session creation would
 * hand out credits for abandoned checkouts.
 *
 * ═══ Q8 — LITE NEVER BUYS CREDITS ═════════════════════════════════════════
 * "LITE isn't credit-metered at all" (owner spec Q8). A non-metered plan is
 * refused with 403 rather than sold a pack it can never spend. This mirrors
 * `/api/credits/balance`, which sends a LITE creator no numbers whatsoever, and
 * the two upsell buttons, which never render for them.
 *
 * ═══ FAIL CLOSED ON MISSING CONFIG ════════════════════════════════════════
 * `STRIPE_CREDIT_TOPUP_PRICE_ID` must name a one-time Stripe price selling
 * exactly one pack. Unset ⇒ 503 + a CRITICAL alert, exactly like
 * `/api/stripe/checkout` does for a missing plan price. It is never a silent
 * no-op and never an empty price handed to Stripe.
 */
import { NextRequest, NextResponse } from "next/server";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isCreditMeteredPlan } from "@/lib/credits/plans";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import {
  CREDIT_TOPUP_KIND,
  CREDIT_TOPUP_PACK_CREDITS,
  creditTopupPriceId,
} from "@/lib/stripe/credit-topup";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";

/**
 * Where Stripe sends the creator back.
 *
 * A CLOSED MAP keyed by a short token, never a caller-supplied path. Somebody
 * buying credits from the edit-request block wants to land back on /editing and
 * send the request they were blocked on — but echoing a client-supplied `next`
 * into `success_url` puts an open-redirect surface on a money route for a
 * two-page problem. The client sends a token; the SERVER owns the URL.
 */
const RETURN_PATHS = {
  create: "/posts/create",
  editing: "/editing",
} as const;
type ReturnKey = keyof typeof RETURN_PATHS;

function returnPath(raw: unknown): string {
  return RETURN_PATHS[raw as ReturnKey] ?? RETURN_PATHS.create;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const { userId, plan, error } = await requireCreatorWithPlan();
  if (error) return error;

  // Billing mutations are blocked while an admin is acting as this account.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  if (!isCreditMeteredPlan(plan)) {
    return NextResponse.json(
      { error: "Your plan doesn't use credits." },
      { status: 403 },
    );
  }

  const priceId = creditTopupPriceId();
  if (!priceId) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_CREDITS_TOPUP,
      code: ALERT_CODES.STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED,
      message:
        "STRIPE_CREDIT_TOPUP_PRICE_ID is not set — credit top-ups cannot be sold in this runtime",
      context: { packCredits: CREDIT_TOPUP_PACK_CREDITS },
    }).catch(() => {});
    return NextResponse.json(
      { error: "Credit top-ups aren't available yet. Please contact support." },
      { status: 503 },
    );
  }

  const body = (await req.json().catch(() => null)) as { from?: unknown } | null;
  const back = returnPath(body?.from);

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, stripeCustomerId: true },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const customerId = await getOrCreateStripeCustomer(user);

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "payment",
      // Quantity 1 of a fixed pack, and NO `adjustable_quantity`: the metadata
      // below is what the webhook credits, so the amount charged and the amount
      // credited must not be separately variable.
      line_items: [{ price: priceId, quantity: 1 }],
      // The ONLY linkage the webhook trusts — set here, server-side, never by
      // the browser (same rule as the portfolio payment's metadata.portfolioId).
      metadata: {
        kind: CREDIT_TOPUP_KIND,
        userId: user.id,
        credits: String(CREDIT_TOPUP_PACK_CREDITS),
      },
      payment_intent_data: {
        metadata: { kind: CREDIT_TOPUP_KIND, userId: user.id },
      },
      success_url: `${process.env.NEXTAUTH_URL}${back}?topup=success`,
      cancel_url: `${process.env.NEXTAUTH_URL}${back}?topup=cancelled`,
    });

    return NextResponse.json({ url: session.url, credits: CREDIT_TOPUP_PACK_CREDITS });
  } catch (err) {
    console.error("[credits/topup] failed to start top-up checkout:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_CREDITS_TOPUP,
      code: ALERT_CODES.STRIPE_CHECKOUT_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: { userId, plan },
    }).catch(() => {});
    return NextResponse.json(
      { error: "Couldn't start the top-up. Please try again." },
      { status: 502 },
    );
  }
}
