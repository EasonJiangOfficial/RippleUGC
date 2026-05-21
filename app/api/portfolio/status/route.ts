/**
 * GET /api/portfolio/status?token=<raw>
 *
 * Public, no-auth — authorized by a magic-link token alone (no id needed).
 * The status page only has the token from the emailed URL; this resolves the
 * token to its portfolio and returns the sanitized view.
 *
 * `GET /api/portfolio/[id]` remains for callers that already hold an id.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { verifyMagicLink } from "@/lib/portfolio/magic-link";
import { toPublicPortfolioView } from "@/lib/portfolio/serialize";

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(`pf:status:${getClientIp(req)}`, {
    maxRequests: 120,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "Missing token" }, { status: 401 });
  }

  const verified = await verifyMagicLink(token);
  if (!verified) {
    return NextResponse.json(
      { error: "Invalid or expired link" },
      { status: 401 },
    );
  }

  const portfolio = await prisma.portfolio.findUnique({
    where: { id: verified.portfolioId },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({
    portfolio: toPublicPortfolioView(portfolio),
    canManage: verified.purpose === "MANAGE",
  });
}
