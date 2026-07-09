/**
 * POST /api/portfolio/[id]/keep
 *
 * Public, no-auth — the public static portfolio at `<slug>.rippleugc.com`
 * cannot carry a magic-link token safely (every visitor would see it), so the
 * relay form on `/portfolio/[id]/keep` instead asks the creator to confirm
 * the email the portfolio was registered with. This endpoint verifies the
 * email matches server-side, then creates a Stripe one-time Checkout
 * session for the $50 "keep my portfolio" payment.
 *
 * Security:
 *   - Enumeration-safe: WRONG-EMAIL and MISSING-PORTFOLIO return the SAME
 *     generic 401 error so an attacker can't probe which emails are on
 *     file.
 *   - Rate-limited per-IP AND per-portfolio (failClosed) — caps brute-force
 *     guesses against any one portfolio even from a distributed botnet.
 *   - Email comparison is timing-safe.
 *   - Already-PAID portfolios get a distinct 409 (the page above also
 *     short-circuits to an "already paid" view, but the API still handles
 *     the race where the webhook lands between page render and submit).
 *
 * On success we ALSO mint a fresh MANAGE magic-link tied to the verified
 * email and use its raw token for the Stripe success/cancel URLs, so the
 * creator lands back on a usable status page after paying / cancelling.
 *
 * Required env: STRIPE_SECRET_KEY, STRIPE_PORTFOLIO_PRICE_ID.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { isPortfolioFreeForEmail } from "@/lib/portfolio/entitlement";
import { getStripe } from "@/lib/stripe";
import { getClientIp } from "@/lib/rate-limit";
import {
  limitKeepLiveByIp,
  limitKeepLiveByPortfolio,
} from "@/lib/portfolio/rate-limit";
import { createMagicLink, buildStatusUrl } from "@/lib/portfolio/magic-link";

const bodySchema = z.object({
  email: z.string().email().max(254),
});

/** Generic 401 used for every ownership-failure branch (no enumeration). */
const GENERIC_UNAUTHORIZED = {
  error:
    "We couldn't verify that email. Double-check the address you used when creating this portfolio.",
};

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Cheap input-shape guard before touching the DB — see the page-level
  // check for the same regex; portfolio ids are cuid-shaped.
  if (!isWellFormedPortfolioId(id)) {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  // Per-IP rate limit — failClosed protects against Redis outages.
  const ip = getClientIp(req);
  const ipRl = await limitKeepLiveByIp(ip);
  if (!ipRl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429 },
    );
  }

  // Per-portfolio rate limit — caps distributed brute-force email guesses.
  const pfRl = await limitKeepLiveByPortfolio(id);
  if (!pfRl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }
  const submittedEmail = parsed.data.email.toLowerCase().trim();

  // Pre-check the env BEFORE doing any portfolio work — a misconfigured
  // worker should never burn a verified-email + create a magic-link for a
  // checkout that can never start.
  const priceId = process.env.STRIPE_PORTFOLIO_PRICE_ID;
  if (!priceId) {
    console.error("[portfolio/keep] STRIPE_PORTFOLIO_PRICE_ID not set");
    return NextResponse.json(
      { error: "Checkout is temporarily unavailable" },
      { status: 503 },
    );
  }

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { id: true, email: true, status: true },
  });

  // Missing / deleted: generic 401 (enumeration-safe).
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  // Already paid: distinct 409 so the UI can show a friendly "already paid"
  // message. The page-level branch already covers the common case; this
  // handles the race where the webhook lands between page render + submit.
  if (portfolio.status === "PAID") {
    return NextResponse.json(
      { error: "This portfolio is already paid for." },
      { status: 409 },
    );
  }

  // Plan entitlement: MAX/ADMIN owners get the portfolio free — never charge
  // them. Promote to PAID so the status page reflects it immediately.
  if (await isPortfolioFreeForEmail(portfolio.email)) {
    await prisma.portfolio.update({
      where: { id: portfolio.id },
      data: { status: "PAID", takenDownAt: null, purgeAfter: null },
    });
    return NextResponse.json(
      { error: "Your plan includes a portfolio for free, no payment needed.", entitled: true },
      { status: 409 },
    );
  }

  // Status allowlist — never let a user pay for a portfolio that is not in a
  // payable state. The page-level guard rejects DELETED + PAID up front, but
  // PENDING / GENERATING / GENERATION_FAILED reach this route through both
  // the page form AND direct API calls; charging them would let a user pay
  // for a site that may never publish (refund mess). LIVE_TRIAL is the
  // happy path; TAKEN_DOWN intentionally also goes through here so a
  // creator can restore a lapsed site within the 30-day purge window.
  if (portfolio.status !== "LIVE_TRIAL" && portfolio.status !== "TAKEN_DOWN") {
    return NextResponse.json(
      {
        error:
          "Your portfolio isn't ready for checkout yet. Please try again once it is live.",
      },
      { status: 409 },
    );
  }

  // Timing-safe email compare. The stored email is always lowercased on
  // submit (lib/portfolio/schema), so case-fold the input and direct
  // length-mismatched comparisons never reach timingSafeEqual.
  const stored = portfolio.email.toLowerCase();
  if (!emailsEqualConstantTime(submittedEmail, stored)) {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  try {
    // Mint a FRESH MANAGE link so success_url / cancel_url drop the creator
    // back into a working status page. We rely on the magic-link 30-day TTL
    // for both — sufficient for any reasonable Stripe round-trip + late
    // post-payment return.
    const link = await createMagicLink({
      portfolioId: portfolio.id,
      email: stored,
      purpose: "MANAGE",
    });

    // B1: the ULTRA self-serve-plan-checkout guard (assertSelfServePlanCheckoutAllowed)
    // is deliberately NOT applied here — this is a one-time $50 Portfolio Maker
    // charge, a different product/buyer that an Ultra creator is allowed to buy.
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      allow_promotion_codes: true,
      customer_email: stored,
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: portfolio.id,
      metadata: { portfolioId: portfolio.id, kind: "portfolio" },
      payment_intent_data: {
        metadata: { portfolioId: portfolio.id, kind: "portfolio" },
      },
      success_url: buildStatusUrl(link.rawToken),
      cancel_url: buildStatusUrl(link.rawToken),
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
    console.error("[portfolio/keep] failed:", err);
    return NextResponse.json(
      { error: "Could not start checkout. Please try again." },
      { status: 500 },
    );
  }
}

/** Constant-time email comparison — see magic-link.ts for the same pattern. */
function emailsEqualConstantTime(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Portfolio ids are cuid-shaped (alphanumeric, 24-30 chars in practice).
 * Mirrors the page-level guard so the API can be reached directly without
 * leaking the absence of a portfolio.
 */
function isWellFormedPortfolioId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(id);
}
