/**
 * Refresh system — inspiration GET read path via CampaignRefreshLink (#177).
 */
import { prisma } from "@/lib/prisma";
import type { InspirationOrigin } from "@prisma/client";

export interface CampaignInspirationSourceDto {
  readonly id: string;
  readonly origin: InspirationOrigin;
  readonly platform: string;
  readonly username: string;
  /** PublicCreator.popularNicheId — drives the Same niche video filter. */
  readonly popularNicheId: string | null;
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

/**
 * Every stored video of a campaign's inspiration creator, newest first.
 *
 * NO `retiredAt` filter. `retiredAt` is the daily sync's metric-refresh marker
 * (lib/popular-creator-sync.ts retireStaleVideos stamps every video older than
 * 7 days). Reading it here HID most of the library: on 2026-10-17, 195 of the
 * 288 creators with 30+ stored videos showed fewer than 10 on this surface.
 * Owner: a re-scrape must never wipe or hide old posts. A retired row keeps its
 * last-known metrics, which beats not showing it.
 *
 * ponytail: `take` is a payload cap (the largest creator has ~760 rows, each
 * with a transcript); page it if a surface ever needs the full back catalog.
 */
const CAMPAIGN_SOURCE_VIDEOS = {
  orderBy: { postedAt: "desc" },
  take: 200,
} as const;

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

export async function listCampaignInspirationSourcesFromTargets(
  campaignId: string,
  opts: { popularOnly?: boolean } = {},
): Promise<CampaignInspirationSourceDto[]> {
  const links = await prisma.campaignRefreshLink.findMany({
    where: {
      campaignId,
      target: {
        kind: "PUBLIC_CREATOR",
        publicCreatorId: { not: null },
        // A viewer outside the deal sees only its admin-curated popular
        // creators (what Popular creators already shows), never the
        // members' handles or their manual adds.
        ...(opts.popularOnly
          ? { publicCreator: { isPopular: true, popularCampaignId: campaignId } }
          : {}),
      },
    },
    include: {
      target: {
        include: {
          publicCreator: {
            include: {
              videos: CAMPAIGN_SOURCE_VIDEOS,
            },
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
        popularNicheId: pc.popularNicheId,
        lastScrapedAt: pc.lastScrapedAt,
        scrapeError: pc.scrapeError,
        publicCreatorId: pc.id,
        videos: mapPublicCreatorVideos(pc.videos),
      };
    });
}

export async function listCampaignInspirationSources(
  campaignId: string,
  opts: { popularOnly?: boolean } = {},
): Promise<CampaignInspirationSourceDto[]> {
  return listCampaignInspirationSourcesFromTargets(campaignId, opts);
}

export async function getCampaignInspirationSourceByLinkId(
  linkId: string,
  campaignId?: string,
): Promise<CampaignInspirationSourceDto | null> {
  const link = await prisma.campaignRefreshLink.findFirst({
    where: {
      id: linkId,
      ...(campaignId ? { campaignId } : {}),
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    include: {
      target: {
        include: {
          publicCreator: {
            include: {
              // Same shape as the list-getter, so the two DTOs never diverge.
              videos: CAMPAIGN_SOURCE_VIDEOS,
            },
          },
        },
      },
    },
  });

  if (!link?.target.publicCreator) return null;
  const pc = link.target.publicCreator;
  return {
    id: link.id,
    origin: link.origin,
    platform: pc.platform,
    username: pc.username,
    popularNicheId: pc.popularNicheId,
    lastScrapedAt: pc.lastScrapedAt,
    scrapeError: pc.scrapeError,
    publicCreatorId: pc.id,
    videos: mapPublicCreatorVideos(pc.videos),
  };
}
