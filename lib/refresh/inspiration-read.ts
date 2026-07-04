/**
 * Refresh system Phase 3 — inspiration GET read path via CampaignRefreshLink.
 *
 * When REFRESH_READ_FROM_TARGETS=true, list inspiration sources from refresh
 * targets instead of InspirationSource. Response shape is identical.
 */
import { prisma } from "@/lib/prisma";
import { REFRESH_READ_FROM_TARGETS } from "@/lib/feature-flags";
import type { InspirationOrigin } from "@prisma/client";

export interface CampaignInspirationSourceDto {
  readonly id: string;
  readonly origin: InspirationOrigin;
  readonly platform: string;
  readonly username: string;
  readonly lastScrapedAt: Date | null;
  readonly scrapeError: string | null;
  readonly publicCreatorId: string;
  readonly videos: Array<{
    readonly id: string;
    readonly platformVideoId: string;
    readonly caption: string | null;
    readonly thumbnailUrl: string | null;
    readonly postUrl: string | null;
    readonly viewCount: number;
    readonly likeCount: number;
    readonly commentCount: number;
    readonly postedAt: Date;
    readonly transcript: string | null;
  }>;
}

function mapPublicCreatorVideos(
  videos: Array<{
    id: string;
    platformVideoId: string;
    caption: string | null;
    thumbnailUrl: string | null;
    postUrl: string | null;
    viewCount: number;
    likeCount: number;
    commentCount: number;
    postedAt: Date;
    transcript: string | null;
  }>,
) {
  return videos.map((v) => ({
    id: v.id,
    platformVideoId: v.platformVideoId,
    caption: v.caption,
    thumbnailUrl: v.thumbnailUrl,
    postUrl: v.postUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt: v.postedAt,
    transcript: v.transcript ?? null,
  }));
}

export async function listCampaignInspirationSourcesLegacy(
  campaignId: string,
): Promise<CampaignInspirationSourceDto[]> {
  const sources = await prisma.inspirationSource.findMany({
    where: { campaignId, publicCreatorId: { not: null } },
    include: {
      publicCreator: {
        include: { videos: { orderBy: { postedAt: "desc" } } },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return sources.map((s) => ({
    id: s.id,
    origin: s.origin,
    platform: s.publicCreator!.platform,
    username: s.publicCreator!.username,
    lastScrapedAt: s.publicCreator!.lastScrapedAt,
    scrapeError: s.publicCreator!.scrapeError,
    publicCreatorId: s.publicCreator!.id,
    videos: mapPublicCreatorVideos(s.publicCreator!.videos),
  }));
}

export async function listCampaignInspirationSourcesFromTargets(
  campaignId: string,
): Promise<CampaignInspirationSourceDto[]> {
  const links = await prisma.campaignRefreshLink.findMany({
    where: {
      campaignId,
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    include: {
      target: {
        include: {
          publicCreator: {
            include: { videos: { orderBy: { postedAt: "desc" } } },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return links
    .filter((l) => l.target.publicCreator)
    .map((l) => {
      const pc = l.target.publicCreator!;
      return {
        id: l.id,
        origin: l.origin,
        platform: pc.platform,
        username: pc.username,
        lastScrapedAt: pc.lastScrapedAt,
        scrapeError: pc.scrapeError,
        publicCreatorId: pc.id,
        videos: mapPublicCreatorVideos(pc.videos),
      };
    });
}

export async function listCampaignInspirationSources(
  campaignId: string,
): Promise<CampaignInspirationSourceDto[]> {
  if (REFRESH_READ_FROM_TARGETS) {
    return listCampaignInspirationSourcesFromTargets(campaignId);
  }
  return listCampaignInspirationSourcesLegacy(campaignId);
}
