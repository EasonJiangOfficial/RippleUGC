/**
 * The session creator's OWN portfolio, matched by their account email (the
 * portfolio maker is otherwise a no-login, email + magic-link flow). Powers the
 * in-app "My Portfolio" dashboard page so a creator who already built one sees
 * manage options instead of a blank form.
 *
 *  - GET  /api/portfolio/mine        → a public-safe summary, or { portfolio: null }
 *  - POST /api/portfolio/mine        → mint a fresh MANAGE magic link for the
 *                                      owner; returns the edit + status URLs so
 *                                      the dashboard hands off to the existing
 *                                      token-authed manage flows.
 *
 * Session-authed (`requireSession`); the portfolio is resolved from the session
 * user's verified email — never a client-supplied id (no IDOR).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createMagicLink } from "@/lib/portfolio/magic-link";
import { appUrl } from "@/lib/email/app-url";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const MINE_SELECT = {
  id: true,
  slug: true,
  status: true,
  subdomain: true,
  customDomain: true,
  customDomainVerified: true,
  vercelDeploymentUrl: true,
  regenerationCount: true,
  regenLimit: true,
  paidAt: true,
  trialEndsAt: true,
} as const;

type MinePortfolio = {
  status: string;
  subdomain: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  vercelDeploymentUrl: string | null;
};

/** The creator's most-recent non-deleted portfolio for this email, or null. */
async function findMine(email: string) {
  return prisma.portfolio.findFirst({
    where: { email: email.toLowerCase(), status: { not: "DELETED" } },
    orderBy: { createdAt: "desc" },
    select: MINE_SELECT,
  });
}

/** The public site URL once deployed: custom domain (verified) → subdomain → Vercel. */
function liveUrl(p: MinePortfolio): string | null {
  if (p.customDomain && p.customDomainVerified) return `https://${p.customDomain}`;
  if (p.subdomain) return `https://${p.subdomain}`;
  return p.vercelDeploymentUrl ?? null;
}

async function sessionEmail(): Promise<{ userId: string; email: string } | null> {
  const { userId, error } = await requireSession();
  if (error || !userId) return null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  if (!user?.email) return null;
  return { userId, email: user.email };
}

export async function GET() {
  const me = await sessionEmail();
  if (!me) return NextResponse.json({ portfolio: null });

  const p = await findMine(me.email);
  if (!p) return NextResponse.json({ portfolio: null });

  const isLive = p.status === "LIVE_TRIAL" || p.status === "PAID";
  return NextResponse.json({
    portfolio: {
      slug: p.slug,
      status: p.status,
      liveUrl: isLive ? liveUrl(p) : null,
      isLive,
      // `paid` is consumed by the dashboard as "kept forever", so it must mean
      // PERMANENT, not "money changed hands". Deriving it from `paidAt` alone
      // was correct only while the portfolio cost $50; now that it is included
      // free on every plan (2026-08-08) a granted portfolio has `paidAt: null`
      // and would have rendered as a still-expiring trial — i.e. the free
      // majority would look WORSE off than the handful of legacy payers.
      paid: p.status === "PAID" || !!p.paidAt,
      trialEndsAt: p.trialEndsAt ? p.trialEndsAt.toISOString() : null,
      regenerationCount: p.regenerationCount,
      regenLimit: p.regenLimit,
    },
  });
}

async function postHandler() {
  const me = await sessionEmail();
  if (!me) return NextResponse.json({ error: "Sign in to manage your portfolio." }, { status: 401 });

  const p = await findMine(me.email);
  if (!p) return NextResponse.json({ error: "No portfolio found for your account." }, { status: 404 });

  const { rawToken } = await createMagicLink({
    portfolioId: p.id,
    email: me.email.toLowerCase(),
    purpose: "MANAGE",
  });
  const base = appUrl();
  const t = encodeURIComponent(rawToken);
  return NextResponse.json({
    editUrl: `${base}/portfolio-maker/edit?id=${encodeURIComponent(p.id)}&token=${t}`,
    statusUrl: `${base}/portfolio-maker/status?token=${t}`,
  });
}

export const POST = withJsonErrorBoundary("portfolio/mine POST", postHandler);
