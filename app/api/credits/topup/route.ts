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
import { CREDIT_PACKS } from "@/lib/credits/packs";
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
 * buying credits from the edit-request block wants to land back where they were
 * blocked and send the request — but echoing a client-supplied `next` into
 * `success_url` puts an open-redirect surface on a money route for a two-page
 * problem. The client sends a token; the SERVER owns the URL.
 *
 * ⚠️ `editing` IS A LEGACY TOKEN AND NO LONGER NAMES ITS OWN PAGE. Owner,
 * 2026-08-08: "editing shouldnt be it's own page. this should be built into the
 * plan post flow and also the auto poster slideout when I click on a row." The
 * edit-request block now lives in the planner row slideout, so the surface a
 * blocked creator returns to IS /posts/create — the same place `create` names.
 *
 * It is kept rather than deleted because a browser tab holding the PREVIOUS
 * client bundle still sends `from: "editing"`, and an unknown token silently
 * falls back to `create` anyway — but a token that resolves by accident and a
 * token that resolves on purpose read identically at the call site, and only
 * one of them survives someone tightening `returnPath` to reject unknowns.
 *
 * ⚠️ NO QUERY STRINGS IN THESE VALUES. `success_url`/`cancel_url` append
 * `?topup=success|cancelled`; a path that already carried a `?` would produce a
 * URL with two of them.
 */
const RETURN_PATHS = {
  create: "/posts/create",
  editing: "/posts/create",
} as const;
type ReturnKey = keyof typeof RETURN_PATHS;

function returnPath(raw: unknown): string {
  return RETURN_PATHS[raw as ReturnKey] ?? RETURN_PATHS.create;
}

/**
 * Which pack the creator picked on /credits.
 *
 * Same rule as RETURN_PATHS and for the same reason: the client sends a TOKEN
 * and the SERVER resolves the Stripe price and the credit count. A route that
 * accepted a price id — or worse an amount — from the browser would let anyone
 * mint credits at a price of their choosing. Both halves (what Stripe charges,
 * what the webhook credits) are resolved here, together, from the same entry.
 *
 * A pack whose env var is unset is NOT sellable and falls through to null, so
 * an unconfigured pack 503s exactly like an unconfigured default rather than
 * charging for one pack and crediting another.
 */
function resolvePack(
  raw: unknown,
): { credits: number; priceId: string } | null {
  const pack = CREDIT_PACKS.find((p) => p.id === raw);
  if (!pack) return null;
  const priceId = process.env[pack.priceEnvVar]?.trim();
  if (!priceId) return null;
  return { credits: pack.credits, priceId };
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

  const body = (await req.json().catch(() => null)) as
    | { from?: unknown; pack?: unknown }
    | null;
  const back = returnPath(body?.from);

  // A named pack from /credits overrides the single default pack. Unknown or
  // unconfigured tokens fall back to the default rather than erroring, so an
  // older client that sends no `pack` keeps working unchanged.
  const picked = body?.pack === undefined ? null : resolvePack(body.pack);
  const packCredits = picked?.credits ?? CREDIT_TOPUP_PACK_CREDITS;
  const packPriceId = picked?.priceId ?? priceId;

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
      line_items: [{ price: packPriceId, quantity: 1 }],
      // The ONLY linkage the webhook trusts — set here, server-side, never by
      // the browser (same rule as the portfolio payment's metadata.portfolioId).
      metadata: {
        kind: CREDIT_TOPUP_KIND,
        userId: user.id,
        credits: String(packCredits),
      },
      payment_intent_data: {
        metadata: { kind: CREDIT_TOPUP_KIND, userId: user.id },
      },
      success_url: `${process.env.NEXTAUTH_URL}${back}?topup=success`,
      cancel_url: `${process.env.NEXTAUTH_URL}${back}?topup=cancelled`,
    });

    return NextResponse.json({ url: session.url, credits: packCredits });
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
