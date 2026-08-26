/**
 * Resolve public marketplace portfolio URLs for a set of creators (server-only).
 *
 * Used by the brand + community dashboards to add a "View portfolio" link per
 * creator. ONE batch query (no N+1): a creator gets a URL when they are a
 * non-hidden CREATOR with a marketplaceSlug. A listed Portfolio row is NOT
 * required. Hidden creators (and missing/blank slugs) are omitted.
 * Returns a Map<userId, "/portfolio/[slug]">.
 */
import { prisma } from "@/lib/prisma";

export async function getPublicProfileUrls(
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (userIds.length === 0) return map;
  const rows = await prisma.user.findMany({
    where: {
      id: { in: [...userIds] },
      role: "CREATOR",
      marketplaceHidden: false,
      marketplaceSlug: { not: null },
    },
    select: { id: true, marketplaceSlug: true },
  });
  for (const r of rows) {
    const slug = r.marketplaceSlug?.trim();
    if (slug) map.set(r.id, `/portfolio/${slug}`);
  }
  return map;
}
