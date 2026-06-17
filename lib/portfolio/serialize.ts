/**
 * Sanitized serialization of a `Portfolio` for the public status page.
 *
 * Strips every internal/sensitive field (Stripe ids, raw error stacks, Vercel
 * project id, generation logs) and exposes only what the creator needs to see.
 */
import type { Portfolio } from "@prisma/client";
import { trialMsRemaining } from "@/lib/portfolio/lifecycle";

export interface PublicPortfolioView {
  id: string;
  slug: string;
  status: Portfolio["status"];
  liveUrl: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  isPaid: boolean;
  trialEndsAt: string | null;
  trialMsRemaining: number;
  regenerationCount: number;
  regenLimit: number;
  /** A friendly, non-leaking failure message — never the raw error. */
  generationFailed: boolean;
  /** True once linked to a Ripple account (no identity leaked). */
  claimed: boolean;
  createdAt: string;
}

/** Produce the sanitized view a magic-link holder may see. */
export function toPublicPortfolioView(
  portfolio: Portfolio,
): PublicPortfolioView {
  const host =
    portfolio.customDomain && portfolio.customDomainVerified
      ? portfolio.customDomain
      : portfolio.subdomain;
  const liveUrl =
    host &&
    (portfolio.status === "LIVE_TRIAL" || portfolio.status === "PAID")
      ? `https://${host}`
      : null;

  return {
    id: portfolio.id,
    slug: portfolio.slug,
    status: portfolio.status,
    liveUrl,
    customDomain: portfolio.customDomain,
    customDomainVerified: portfolio.customDomainVerified,
    isPaid: portfolio.status === "PAID",
    trialEndsAt: portfolio.trialEndsAt?.toISOString() ?? null,
    trialMsRemaining: trialMsRemaining(portfolio),
    regenerationCount: portfolio.regenerationCount,
    regenLimit: portfolio.regenLimit,
    generationFailed: portfolio.status === "GENERATION_FAILED",
    claimed: portfolio.userId != null,
    createdAt: portfolio.createdAt.toISOString(),
  };
}
