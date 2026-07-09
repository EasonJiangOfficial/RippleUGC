/**
 * POST /api/portfolio/[id]/checkout?token=<raw>
 *
 * Public, no-auth — authorized by a MANAGE magic-link token. Creates a Stripe
 * one-time ($50) Checkout session to keep the portfolio permanently. Returns
 * the Checkout URL the client redirects to.
 *
 * Required env: STRIPE_SECRET_KEY, STRIPE_PORTFOLIO_PRICE_ID.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isPortfolioFreeForEmail } from "@/lib/portfolio/entitlement";
import { getStripe } from "@/lib/stripe";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { verifyManageLink, buildStatusUrl } from "@/lib/portfolio/magic-link";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const rl = await checkRateLimit(`pf:checkout:${getClientIp(req)}`, {
    maxRequests: 10,
    windowSec: 600,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "Missing token" }, { status: 401 });
  }
  const verified = await verifyManageLink(token);
  if (!verified || verified.portfolioId !== id) {
    return NextResponse.json(
      { error: "Invalid or expired link" },
      { status: 401 },
    );
  }

  const priceId = process.env.STRIPE_PORTFOLIO_PRICE_ID;
  if (!priceId) {
    console.error("[portfolio/checkout] STRIPE_PORTFOLIO_PRICE_ID not set");
    return NextResponse.json(
      { error: "Checkout is temporarily unavailable" },
      { status: 503 },
    );
  }

  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (portfolio.status === "PAID") {
    return NextResponse.json(
      { error: "This portfolio is already paid for" },
      { status: 409 },
    );
  }
  // Plan entitlement: MAX/ADMIN owners get the portfolio free — never charge
  // them. Promote to PAID (permanent) so the status page reflects it
  // immediately rather than waiting on the hourly lifecycle sweep.
  if (await isPortfolioFreeForEmail(portfolio.email)) {
    await prisma.portfolio.update({
      where: { id },
      data: { status: "PAID", takenDownAt: null, purgeAfter: null },
    });
    return NextResponse.json(
      { error: "Your plan includes a portfolio for free, no payment needed.", entitled: true },
      { status: 409 },
    );
  }

  try {
    // B1: the ULTRA self-serve-plan-checkout guard (assertSelfServePlanCheckoutAllowed)
    // is deliberately NOT applied here — this is a one-time $50 Portfolio Maker
    // charge, a different product/buyer that an Ultra creator is allowed to buy.
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      allow_promotion_codes: true,
      customer_email: portfolio.email,
      line_items: [{ price: priceId, quantity: 1 }],
      // portfolioId is the webhook's only trusted linkage. client_reference_id
      // is a belt-and-suspenders identifier (also visible in the Stripe
      // dashboard) — webhook auth still relies on metadata.portfolioId +
      // stripeCheckoutSessionId match.
      client_reference_id: portfolio.id,
      metadata: { portfolioId: portfolio.id, kind: "portfolio" },
      payment_intent_data: {
        metadata: { portfolioId: portfolio.id, kind: "portfolio" },
      },
      success_url: buildStatusUrl(token),
      cancel_url: buildStatusUrl(token),
    });

    if (!session.url) {
      throw new Error("Stripe returned no checkout URL");
    }

    await prisma.portfolio.update({
      where: { id: portfolio.id },
      data: { stripeCheckoutSessionId: session.id },
    });

    return NextResponse.json({ checkoutUrl: session.url });
  } catch (err) {
    console.error("[portfolio/checkout] failed:", err);
    return NextResponse.json(
      { error: "Could not start checkout. Please try again." },
      { status: 500 },
    );
  }
}
