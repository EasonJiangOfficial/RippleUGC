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
            include: {
              // PR-A item 8 (inspiration read hygiene): exclude soft-retired
              // rows. lib/popular-creator-sync.ts's retention age-out stamps
              // `retiredAt` on videos that fell outside the 7-day active
              // window (their metrics stop being refreshed — see
              // worker/popular-creator-metric-refresh.ts's `retiredAt: null`
              // filter). Without this, script-drop and this campaign
              // inspiration surface kept ranking stale-metric retired rows
              // above fresh ones. No `take` cap needed — retention already
              // bounds how many active rows exist per creator.
              videos: {
                where: { retiredAt: null },
                orderBy: { postedAt: "desc" },
              },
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
): Promise<CampaignInspirationSourceDto[]> {
  return listCampaignInspirationSourcesFromTargets(campaignId);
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
              // verifier round 1, item 7 (correctness F1) — the list-getter
              // above (listCampaignInspirationSourcesFromTargets) filters
              // out soft-retired videos via `retiredAt: null`; this
              // single-link getter queried the SAME publicCreator.videos
              // relation without that filter, so a GET-by-linkId returned a
              // divergent DTO that could surface stale-metric retired rows
              // the list surface deliberately excludes. Mirror the filter.
              videos: {
                where: { retiredAt: null },
                orderBy: { postedAt: "desc" },
              },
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
