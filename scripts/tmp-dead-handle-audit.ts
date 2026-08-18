/** TEMP READ-ONLY audit — deleted after run. SELECT only. */
import { prisma } from "@/lib/prisma";

async function main() {
  const out: Record<string, unknown> = {};

  const dead = await prisma.publicCreator.findMany({
    where: { scrapeError: { contains: "does not exist" } },
    select: {
      id: true, username: true, platform: true, lastScrapedAt: true,
      scrapeError: true, isPopular: true, source: true, autoActive: true,
      followerCount: true, profileSyncedAt: true, createdAt: true,
      _count: { select: { videos: true, refreshTargets: true } },
      refreshTargets: {
        select: {
          id: true, lastRefreshedAt: true, kind: true, createdAt: true,
          _count: { select: { campaignLinks: true } },
          campaignLinks: {
            select: { campaign: { select: { id: true, archivedAt: true, isMaster: true } } },
          },
        },
      },
    },
    orderBy: [{ platform: "asc" }, { username: "asc" }],
  });
  out.deadCount = dead.length;
  out.dead = dead;

  const restricted = await prisma.publicCreator.findMany({
    where: { scrapeError: { contains: "restricted profile" } },
    select: {
      id: true, username: true, platform: true, lastScrapedAt: true,
      scrapeError: true, isPopular: true, source: true, autoActive: true,
      _count: { select: { videos: true, refreshTargets: true } },
    },
    orderBy: [{ platform: "asc" }, { username: "asc" }],
  });
  out.restrictedCount = restricted.length;
  out.restricted = restricted;

  // distinct error buckets overall
  const errRows = await prisma.$queryRawUnsafe<{ bucket: string; n: bigint }[]>(
    `SELECT CASE
       WHEN "scrapeError" ILIKE '%does not exist%' THEN 'does-not-exist'
       WHEN "scrapeError" ILIKE '%restricted profile%' THEN 'restricted'
       WHEN "scrapeError" IS NULL THEN 'none'
       ELSE 'other' END AS bucket, COUNT(*)::bigint AS n
     FROM "PublicCreator" GROUP BY 1 ORDER BY 2 DESC`,
  );
  out.errorBuckets = errRows.map((r) => ({ ...r, n: Number(r.n) }));

  const otherErrors = await prisma.$queryRawUnsafe<{ scrapeError: string; n: bigint }[]>(
    `SELECT left("scrapeError", 90) AS "scrapeError", COUNT(*)::bigint AS n
     FROM "PublicCreator" WHERE "scrapeError" IS NOT NULL
       AND "scrapeError" NOT ILIKE '%does not exist%'
       AND "scrapeError" NOT ILIKE '%restricted profile%'
     GROUP BY 1 ORDER BY 2 DESC LIMIT 40`,
  );
  out.otherErrors = otherErrors.map((r) => ({ ...r, n: Number(r.n) }));

  // URL-shaped usernames
  const urlRows = await prisma.publicCreator.findMany({
    where: {
      OR: [
        { username: { startsWith: "http" } },
        { username: { contains: "instagram.com" } },
        { username: { contains: "tiktok.com" } },
      ],
    },
    select: {
      id: true, username: true, platform: true, scrapeError: true,
      lastScrapedAt: true, isPopular: true, source: true, autoActive: true,
      _count: { select: { videos: true, refreshTargets: true } },
      refreshTargets: { select: { id: true, lastRefreshedAt: true, _count: { select: { campaignLinks: true } } } },
    },
  });
  out.urlUsernameCount = urlRows.length;
  out.urlUsernames = urlRows;

  out.totalPublicCreators = await prisma.publicCreator.count();
  const settings = await prisma.siteSettings.findFirst({
    select: { inspirationMaxScrapePerRun: true, inspirationAutoRefresh: true, autoRefreshEnabled: true },
  });
  out.settings = settings;

  // stray pool size (rotation arm)
  const { POPULAR_OR_LINKED_SELECTION_WHERE } = await import("@/lib/popular-creator-sync");
  const popularOrLinkedCount = await prisma.publicCreator.count({ where: POPULAR_OR_LINKED_SELECTION_WHERE });
  const strayCount = await prisma.publicCreator.count({
    where: { platform: { notIn: ["YOUTUBE", "FACEBOOK"] }, NOT: { OR: POPULAR_OR_LINKED_SELECTION_WHERE.OR } },
  });
  out.popularOrLinkedCount = popularOrLinkedCount;
  out.strayCount = strayCount;

  // Which arm each dead row falls into
  const deadIds = dead.map((d) => d.id);
  out.deadInPopularOrLinked = deadIds.length
    ? (await prisma.publicCreator.findMany({
        where: { AND: [{ id: { in: deadIds } }, POPULAR_OR_LINKED_SELECTION_WHERE] },
        select: { id: true, username: true, platform: true, isPopular: true, source: true, autoActive: true },
      }))
    : [];
  out.deadInStray = deadIds.length
    ? (await prisma.publicCreator.findMany({
        where: {
          AND: [
            { id: { in: deadIds } },
            { platform: { notIn: ["YOUTUBE", "FACEBOOK"] } },
            { NOT: { OR: POPULAR_OR_LINKED_SELECTION_WHERE.OR } },
          ],
        },
        select: { id: true, username: true, platform: true },
      }))
    : [];

  console.log(JSON.stringify(out, null, 2));
  await prisma.$disconnect();
}
main();
