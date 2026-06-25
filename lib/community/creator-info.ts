/**
 * Helpers for the community leader's per-member personal-info card.
 *
 * The portfolio auto-fill resolves a member's LIVE Ripple portfolio URL so the
 * leader can one-click populate the portfolio link instead of typing it. The
 * URL-building rule mirrors app/api/portfolio/mine/route.ts.
 */
import { prisma } from "@/lib/prisma";

export interface PortfolioUrlParts {
  status: string;
  subdomain: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  vercelDeploymentUrl: string | null;
}

/**
 * The public site URL once deployed: a VERIFIED custom domain wins, else the
 * subdomain, else the raw Vercel deployment URL. Returns null when nothing is
 * deployed yet. Pure — unit-tested.
 */
export function portfolioLiveUrl(p: PortfolioUrlParts): string | null {
  if (p.customDomain && p.customDomainVerified) return `https://${p.customDomain}`;
  if (p.subdomain) return `https://${p.subdomain}`;
  return p.vercelDeploymentUrl ?? null;
}

/**
 * Resolve a member's LIVE Ripple portfolio URL for auto-fill, or null. Matches a
 * portfolio claimed by the member's account (userId) OR created under their
 * email; only LIVE_TRIAL/PAID portfolios are "live" (DELETED/PENDING excluded);
 * most-recent wins.
 */
export async function resolveMemberPortfolioUrl(member: {
  id: string;
  email: string | null;
}): Promise<string | null> {
  const or: Array<{ userId: string } | { email: string }> = [{ userId: member.id }];
  if (member.email) or.push({ email: member.email.toLowerCase() });

  const p = await prisma.portfolio.findFirst({
    where: {
      OR: or,
      status: { in: ["LIVE_TRIAL", "PAID"] },
    },
    orderBy: { createdAt: "desc" },
    select: {
      status: true,
      subdomain: true,
      customDomain: true,
      customDomainVerified: true,
      vercelDeploymentUrl: true,
    },
  });
  if (!p) return null;
  return portfolioLiveUrl(p);
}
