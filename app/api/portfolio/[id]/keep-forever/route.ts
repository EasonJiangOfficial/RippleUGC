/**
 * POST /api/portfolio/[id]/keep-forever?token=<raw>
 *
 * Public, no-auth — authorized by a MANAGE magic-link token. Makes the
 * portfolio permanent, for free, and redeploys it if it had been taken down.
 *
 * This replaced `POST /api/portfolio/[id]/checkout`, which created a $50 Stripe
 * Checkout session. The portfolio is included free on every plan since
 * 2026-08-08, so there is no session to create and no Stripe env to read — see
 * lib/portfolio/grant-free.ts for the single write and why `paidAt` stays null.
 */
import { NextRequest, NextResponse } from "next/server";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { verifyManageLink } from "@/lib/portfolio/magic-link";
import { grantFreePortfolio } from "@/lib/portfolio/grant-free";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const rl = await checkRateLimit(`pf:keep-forever:${getClientIp(req)}`, {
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

  const outcome = await grantFreePortfolio(id);
  if (!outcome.granted) {
    if (outcome.reason === "not-found") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json(
      {
        error:
          "Your portfolio isn't ready yet. It becomes permanent on its own as soon as the build finishes.",
      },
      { status: 409 },
    );
  }

  return NextResponse.json({
    granted: true,
    alreadyPermanent: outcome.alreadyPermanent,
    restored: outcome.restored,
  });
}
