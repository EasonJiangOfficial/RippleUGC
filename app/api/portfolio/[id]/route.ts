/**
 * GET /api/portfolio/[id]?token=<raw>
 *
 * Public, no-auth — authorized solely by a valid magic-link token whose
 * `portfolioId` matches `[id]`. Returns a sanitized status view. Used by the
 * status page to poll generation progress.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { verifyMagicLink } from "@/lib/portfolio/magic-link";
import { toPublicPortfolioView } from "@/lib/portfolio/serialize";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Light per-IP limit — the status page polls.
  const rl = await checkRateLimit(`pf:get:${getClientIp(req)}`, {
    maxRequests: 120,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429 },
    );
  }

  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "Missing token" }, { status: 401 });
  }

  const verified = await verifyMagicLink(token);
  if (!verified || verified.portfolioId !== id) {
    return NextResponse.json(
      { error: "Invalid or expired link" },
      { status: 401 },
    );
  }

  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ portfolio: toPublicPortfolioView(portfolio) });
}
