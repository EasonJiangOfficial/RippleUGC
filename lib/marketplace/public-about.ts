/**
 * Resolve marketplace "about" (headline + bio) for a set of creators
 * (server-only) — the PUBLIC-SAFE fallback source for the community creator
 * list's About column and the "Use my marketplace bio" prefill.
 *
 * ONE batch query, no N+1. Mirrors the "has a LISTED, non-deleted portfolio"
 * query used by `getPublicProfileUrls` (lib/marketplace/public-url.ts) but adds
 * the SAME public-visibility gate the /creators/[slug] page enforces
 * (lib/marketplace/profile.ts::resolveCreatorBySlug): the owning user must be
 * `role = CREATOR` AND NOT `marketplaceHidden`. A hidden creator, a non-creator,
 * or a creator with no listed/non-deleted portfolio maps to
 * `{ headline: null, bio: null }` — their unlisted/hidden `formData` is NEVER
 * surfaced. This is a LEAN read (no live stats/videos/brands) built for list
 * rendering.
 *
 * Precedence (matches profile.ts::assemble + the creator-list contract §3.1):
 *   - headline = Portfolio.headline ?? formData.tagline  (both ≤160)
 *   - bio      = formData.bio, TRUNCATED to 1000 chars for display (the source
 *     PortfolioFormSchema bio is max(1200); the creator-owned creatorBio field
 *     is VarChar(1000), so the fallback is truncated to match — CR-7).
 *
 * A creator whose `formData` fails schema validation is treated as having no
 * curated "about" (matches profile.ts's own fallback-to-default behavior when
 * it can't parse the row).
 */
import { prisma } from "@/lib/prisma";
import { PortfolioFormSchema } from "@/lib/portfolio/schema";

export interface MarketplaceAbout {
  headline: string | null;
  bio: string | null;
}

/** Max characters surfaced for a fallback bio (mirrors creatorBio VarChar(1000)). */
const MARKETPLACE_BIO_DISPLAY_MAX = 1000;

/** Trim + cap a fallback string, returning null for blank/absent input. */
function normalize(value: string | null | undefined, max: number): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

export async function getMarketplaceAbout(
  userIds: readonly string[],
): Promise<Map<string, MarketplaceAbout>> {
  const map = new Map<string, MarketplaceAbout>();
  if (userIds.length === 0) return map;

  const rows = await prisma.portfolio.findMany({
    where: {
      userId: { in: [...userIds] },
      marketplaceListed: true,
      status: { not: "DELETED" },
      // PUBLIC-SAFE gate: only surface the "about" of a creator who is actually
      // publicly visible. A hidden creator or a non-CREATOR role never leaks
      // their portfolio `formData` here (mirrors resolveCreatorBySlug).
      user: { is: { role: "CREATOR", marketplaceHidden: false } },
    },
    orderBy: { createdAt: "desc" },
    select: { userId: true, headline: true, formData: true },
  });

  for (const r of rows) {
    // Most-recent wins; a partial unique index already caps listed portfolios
    // at one per claimed creator, but stay defensive against legacy dupes.
    if (!r.userId || map.has(r.userId)) continue;

    const parsed = PortfolioFormSchema.safeParse(r.formData);
    if (!parsed.success) {
      // Corrupt formData → treat like the no-curated-about default, same as
      // profile.ts falling back to assembleDefault when it can't parse the row.
      map.set(r.userId, { headline: null, bio: null });
      continue;
    }
    map.set(r.userId, {
      headline: normalize(r.headline ?? parsed.data.tagline ?? null, 160),
      bio: normalize(parsed.data.bio ?? null, MARKETPLACE_BIO_DISPLAY_MAX),
    });
  }

  return map;
}
