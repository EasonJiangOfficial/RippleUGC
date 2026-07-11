/**
 * Inspect the data sources that feed the Inspiration page so we can tell
 * why "Trending Now" is empty. Reports:
 *   - TrendVideo total + recent count (last 14 days, last 30 days)
 *   - TrendingFormat total + published count
 *   - PublicCreator total + isPopular count
 *   - Niche total
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());
const days = (d: number) => new Date(Date.now() - d * 24 * 60 * 60 * 1000);

async function main(): Promise<void> {
  const [
    trendTotal,
    trend14,
    trend30,
    formatTotal,
    formatPublished,
    creatorTotal,
    creatorPopular,
    nicheTotal,
  ] = await Promise.all([
    prisma.trendVideo.count(),
    prisma.trendVideo.count({ where: { postedAt: { gte: days(14) } } }),
    prisma.trendVideo.count({ where: { postedAt: { gte: days(30) } } }),
    prisma.trendingFormat.count(),
    prisma.trendingFormat.count({ where: { isPublished: true } }),
    prisma.publicCreator.count(),
    prisma.publicCreator.count({ where: { isPopular: true } }),
    prisma.niche.count(),
  ]);

  // eslint-disable-next-line no-console
  console.log(`TrendVideo  total=${trendTotal}  last14d=${trend14}  last30d=${trend30}`);
  // eslint-disable-next-line no-console
  console.log(`TrendingFormat  total=${formatTotal}  published=${formatPublished}`);
  // eslint-disable-next-line no-console
  console.log(`PublicCreator  total=${creatorTotal}  popular=${creatorPopular}`);
  // eslint-disable-next-line no-console
  console.log(`Niche  total=${nicheTotal}`);
}

main()
  .catch((e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
