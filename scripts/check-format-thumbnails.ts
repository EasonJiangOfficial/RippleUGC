/**
 * Inspect TrendingFormat example videos to see if thumbnails exist.
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main(): Promise<void> {
  const examples = await prisma.trendingFormatExampleVideo.findMany({
    take: 20,
    select: {
      id: true,
      platform: true,
      thumbnailUrl: true,
      postUrl: true,
      viewCount: true,
      caption: true,
    },
  });
  // eslint-disable-next-line no-console
  console.log(`Total in sample: ${examples.length}`);
  let withThumb = 0;
  let withoutThumb = 0;
  for (const e of examples) {
    if (e.thumbnailUrl && e.thumbnailUrl.trim()) withThumb++;
    else withoutThumb++;
  }
  // eslint-disable-next-line no-console
  console.log(`withThumbnailUrl: ${withThumb}`);
  // eslint-disable-next-line no-console
  console.log(`withoutThumbnailUrl: ${withoutThumb}`);
  for (const e of examples.slice(0, 5)) {
    // eslint-disable-next-line no-console
    console.log({
      id: e.id,
      platform: e.platform,
      hasThumb: !!e.thumbnailUrl,
      thumbDomain: e.thumbnailUrl
        ? new URL(e.thumbnailUrl).hostname
        : "(none)",
      views: e.viewCount,
    });
  }
}
main()
  .catch((e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
