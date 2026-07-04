import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";

export interface EnqueueTagRefreshResult {
  queued: number;
  totalTagged: number;
  capped: boolean;
  creators: Array<{ id: string; username: string }>;
}

/** Enqueue scrape jobs for all PUBLIC_CREATOR targets on a tag (cap: inspirationMaxScrapePerRun). */
export async function enqueueTagRefresh(
  tagId: string,
): Promise<EnqueueTagRefreshResult> {
  const settings = await getSiteSettings();
  const maxCreators = settings.inspirationMaxScrapePerRun;

  const rows = await prisma.refreshTagOnTarget.findMany({
    where: {
      tagId,
      target: {
        kind: "PUBLIC_CREATOR",
        publicCreatorId: { not: null },
        publicCreator: { platform: { not: "YOUTUBE" } },
      },
    },
    select: {
      target: {
        select: {
          publicCreator: {
            select: { id: true, username: true, lastScrapedAt: true },
          },
        },
      },
    },
  });

  const seen = new Set<string>();
  const creators = rows
    .map((row) => row.target.publicCreator)
    .filter((creator): creator is NonNullable<typeof creator> => creator != null)
    .filter((creator) => {
      if (seen.has(creator.id)) return false;
      seen.add(creator.id);
      return true;
    })
    .sort((a, b) => {
      const aTime = a.lastScrapedAt?.getTime() ?? 0;
      const bTime = b.lastScrapedAt?.getTime() ?? 0;
      return aTime - bTime;
    });

  const totalTagged = creators.length;
  const toQueue = creators.slice(0, maxCreators);

  if (toQueue.length === 0) {
    return { queued: 0, totalTagged: 0, capped: false, creators: [] };
  }

  const { scrapeQueue } = await import("@/lib/queue");
  const ts = Date.now();
  await Promise.all(
    toQueue.map((creator) =>
      scrapeQueue.add(
        `tag-${tagId}-${creator.id}`,
        { creatorId: creator.id },
        { jobId: `tag-${tagId}-${creator.id}-${ts}` },
      ),
    ),
  );

  return {
    queued: toQueue.length,
    totalTagged,
    capped: totalTagged > maxCreators,
    creators: toQueue.map((c) => ({ id: c.id, username: c.username })),
  };
}
