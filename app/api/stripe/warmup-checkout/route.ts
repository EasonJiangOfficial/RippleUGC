/**
 * POST /api/stripe/warmup-checkout
 * Body: { interval?: "monthly" | "yearly" }  (default monthly)
 *
 * Starts a Stripe Checkout session for the VA-warmup ADD-ON — a SEPARATE
 * subscription (its own price, STRIPE_WARMUP_PRICE_ID) billed on the ORG's
 * Stripe customer, distinct from the org's plan subscription.
 *
 * AUTHZ: org OWNER/MANAGER ONLY (requireOrgManager → the acting user's TRUE
 * BrandTeamMember.role, so a VA/EDITOR collapsed to teamRole "MANAGER" can NOT
 * initiate paid checkout against the org's Stripe customer). The subscription is
 * bound to the resolved ORG id server-side — a client
 * can never supply the org. MONEY-SAFETY: this route only OPENS checkout; it
 * NEVER writes `WarmupEntitlement.active`. The entitlement flips ACTIVE solely
 * from the signature-verified Stripe webhook once payment settles, so a leader
 * cannot grant themselves warmup without actually paying.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgManager } from "@/lib/community/auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { stripe, WARMUP_ADDON } from "@/lib/stripe";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";
import { isWarmupEntitled } from "@/lib/warmup/entitlement";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const schema = z.object({
  interval: z.enum(["monthly", "yearly"]).default("monthly"),
});

export async function POST(req: NextRequest) {
  // Raw-role gate: a VA/EDITOR staff member must NOT be able to initiate paid
  // checkout against the org's Stripe customer (session teamRole collapses them
  // to MANAGER — requireOrgManager re-checks the true BrandTeamMember.role).
  const { orgId, error } = await requireOrgManager();
  if (error) return error;

  // Billing mutations are blocked while an admin is acting-as this account.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid interval" }, { status: 400 });
  }

  // NOTE (B1): the ULTRA self-serve-plan-checkout block
  // (lib/stripe/checkout-guard assertSelfServePlanCheckoutAllowed) is
  // deliberately NOT applied here. The VA-warmup ADD-ON is a SEPARATE
  // subscription an Ultra ORG is allowed to buy — gating it on the org owner's
  // ULTRA plan would wrongly block a legitimate add-on purchase. The add-on's
  // own idempotency guard below prevents double-billing.

  // Already entitled → nothing to buy (idempotent, avoids a duplicate add-on
  // subscription that would double-bill the org).
  if (await isWarmupEntitled(orgId)) {
    return NextResponse.json(
      { error: "Warmup add-on is already active" },
      { status: 409 },
    );
  }

  const priceId =
    parsed.data.interval === "yearly"
      ? WARMUP_ADDON.yearlyPriceId
      : WARMUP_ADDON.monthlyPriceId;

  if (!priceId?.trim()) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
      code: ALERT_CODES.STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED,
      message: `Missing Stripe price id for warmup add-on (${parsed.data.interval})`,
      context: { interval: parsed.data.interval, kind: "warmup" },
    });
    return NextResponse.json(
      { error: "The warmup add-on isn't configured yet. Please contact support." },
      { status: 503 },
    );
  }

  // The add-on bills the ORG, so resolve the ORG account's Stripe customer
  // (NOT the acting team member's). requireOrgManager already proved this user
  // is a true OWNER/MANAGER of `orgId`.
  const org = await prisma.user.findUnique({
    where: { id: orgId },
    select: { id: true, email: true, name: true, stripeCustomerId: true },
  });
  if (!org) {
    return NextResponse.json({ error: "Org not found" }, { status: 404 });
  }

  try {
    const customerId = await getOrCreateStripeCustomer(org);

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "subscription",
      allow_promotion_codes: true,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${process.env.NEXTAUTH_URL}/community/warmup-qa?warmup=active`,
      cancel_url: `${process.env.NEXTAUTH_URL}/community/warmup-qa`,
      // `kind: "warmup"` disambiguates the checkout; the entitlement is keyed
      // on the org (customer → org resolution in the webhook), and orgId is
      // carried for audit. The webhook routes purely on the price id.
      metadata: { kind: "warmup", orgId: org.id },
      subscription_data: {
        metadata: { kind: "warmup", orgId: org.id },
      },
    });

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[stripe/warmup-checkout] Failed to start checkout:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
      code: ALERT_CODES.STRIPE_CHECKOUT_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: { orgId, interval: parsed.data.interval, kind: "warmup" },
    });
    return NextResponse.json(
      { error: "Couldn't start checkout. Please try again." },
      { status: 502 },
    );
  }
}
