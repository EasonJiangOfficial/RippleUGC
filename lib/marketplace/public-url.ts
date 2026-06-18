/**
 * Resolve public marketplace profile URLs for a set of creators (server-only).
 *
 * Used by the brand + community dashboards to add a "View profile" link per
 * creator. ONE batch query (no N+1): a creator gets a URL only when they have a
 * LISTED, non-deleted portfolio. Returns a Map<userId, "/creators/[slug]">;
 * absent userIds simply have no public profile.
 */
import { prisma } from "@/lib/prisma";

export async function getPublicProfileUrls(
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (userIds.length === 0) return map;
  const rows = await prisma.portfolio.findMany({
    where: {
      userId: { in: [...userIds] },
      marketplaceListed: true,
      status: { not: "DELETED" },
    },
    select: { userId: true, slug: true },
  });
  for (const r of rows) {
    if (r.userId) map.set(r.userId, `/creators/${r.slug}`);
  }
  return map;
}
