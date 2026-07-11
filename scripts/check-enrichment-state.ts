/**
 * Check how many PublicCreatorVideos have been enriched.
 * Run after PR #53 to confirm whether the worker is producing data.
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main(): Promise<void> {
  const [total, enriched, withHook, withTranscript, popularTotal, popularEnriched] = await Promise.all([
    prisma.publicCreatorVideo.count(),
    prisma.publicCreatorVideo.count({ where: { enrichedAt: { not: null } } }),
    prisma.publicCreatorVideo.count({ where: { hook: { not: null } } }),
    prisma.publicCreatorVideo.count({ where: { transcript: { not: null } } }),
    prisma.publicCreatorVideo.count({ where: { creator: { isPopular: true } } }),
    prisma.publicCreatorVideo.count({
      where: { creator: { isPopular: true }, enrichedAt: { not: null } },
    }),
  ]);
  // eslint-disable-next-line no-console
  console.log({
    publicCreatorVideoTotal: total,
    enriched,
    withHook,
    withTranscript,
    popularCreatorVideoTotal: popularTotal,
    popularEnriched,
  });

  const sample = await prisma.publicCreatorVideo.findMany({
    where: { creator: { isPopular: true } },
    take: 5,
    select: {
      id: true,
      caption: true,
      hook: true,
      mediaUrl: true,
      enrichedAt: true,
      creator: { select: { username: true, platform: true } },
    },
  });
  // eslint-disable-next-line no-console
  for (const v of sample) {
    // eslint-disable-next-line no-console
    console.log({
      username: v.creator.username,
      platform: v.creator.platform,
      caption: v.caption?.slice(0, 50),
      hook: v.hook?.slice(0, 50) ?? "(none)",
      hasMediaUrl: !!v.mediaUrl,
      enrichedAt: v.enrichedAt?.toISOString() ?? "(never)",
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
