/**
 * Claim a portfolio — link an anonymously-created portfolio to a Ripple account.
 *
 *   POST /api/portfolio/[id]/claim   → set Portfolio.userId = session user
 *
 * A portfolio is created anonymously (by email + magic link, no account). A
 * logged-in Ripple user whose ACCOUNT email matches the portfolio's email can
 * claim it, linking it to their account. The match is against the user's stored
 * account email (looked up by session id) — never a client-supplied value.
 *
 * Idempotent: claiming a portfolio you already own returns 200. A portfolio
 * already linked to a different account returns 409 (shouldn't happen given
 * User.email is unique + the email-match gate, but guarded defensively).
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const normalizeEmail = (e: string): string => e.trim().toLowerCase();

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) {
    return NextResponse.json(
      { error: "Sign in to claim this portfolio." },
      { status: 401 },
    );
  }

  const [portfolio, user] = await Promise.all([
    prisma.portfolio.findUnique({
      where: { id },
      select: { id: true, email: true, status: true, userId: true, slug: true },
    }),
    prisma.user.findUnique({
      where: { id: sessionUserId },
      select: { email: true },
    }),
  ]);

  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!user?.email) {
    return NextResponse.json(
      { error: "Your account has no email on file." },
      { status: 403 },
    );
  }

  // Already claimed?
  if (portfolio.userId) {
    if (portfolio.userId === sessionUserId) {
      return NextResponse.json({ claimed: true, alreadyOwned: true });
    }
    return NextResponse.json(
      { error: "This portfolio is already linked to another account." },
      { status: 409 },
    );
  }

  // The account email must match the portfolio's email (case-insensitive).
  if (normalizeEmail(user.email) !== normalizeEmail(portfolio.email)) {
    return NextResponse.json(
      {
        error:
          "This portfolio was created with a different email. Sign in with the account that matches the portfolio's email to claim it.",
      },
      { status: 403 },
    );
  }

  await prisma.portfolio.update({
    where: { id: portfolio.id },
    data: { userId: sessionUserId },
  });

  return NextResponse.json({ claimed: true, slug: portfolio.slug });
}

export const POST = withJsonErrorBoundary("portfolio/[id]/claim POST", postHandler);
