/** Server-only pipeline read. Client consumers must import pipeline-types instead. */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  filterSessionControlledCampaigns,
  scopeAdmitsPersonalCampaigns,
} from "@/lib/community/session-scope";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import {
  emptyPipelineCounts,
  PIPELINE_VIDEO_CAP,
  type CreatorPipelineResponse,
  type PipelineCampaignRow,
} from "./pipeline-types";

interface PipelineOptions {
  campaignId?: string;
  scopeOrgId: string | null;
  impersonating: boolean;
}

export async function getCreatorPipeline(
  userId: string,
  { campaignId, scopeOrgId, impersonating }: PipelineOptions,
): Promise<CreatorPipelineResponse> {
  let scopedScheduledWhere: Prisma.ScheduledPostWhereInput = {};
  if (impersonating) {
    const allCampaigns = await prisma.campaign.findMany({
      where: { userId },
      select: { id: true, userId: true, brandId: true, masterCampaignId: true },
    });
    const owned = await filterSessionControlledCampaigns(scopeOrgId!, allCampaigns);
    const admitPersonal = await scopeAdmitsPersonalCampaigns(scopeOrgId!);
    const ownedIds = owned.map((campaign) => campaign.id);
    scopedScheduledWhere = admitPersonal
      ? { OR: [{ campaignId: { in: ownedIds } }, { campaignId: null }] }
      : { campaignId: { in: ownedIds } };
  }

  const visibleWhere: Prisma.ScheduledPostWhereInput = {
    userId,
    ...scopedScheduledWhere,
    status: { notIn: ["CANCELLED", "REJECTED"] },
    // Mirrors the planner listWhere in app/api/posts/route.ts; the two must
    // change together. Terminal statuses are additionally excluded above.
    NOT: {
      status: "CANCELLED",
      videoId: null,
      targets: { none: {} },
      description: "",
      creativePhase: "NOT_STARTED",
      plannedEditRequests: { none: {} },
      hashtags: null,
    },
  };
  // AND preserves the View-as campaign set even for an out-of-scope picker id.
  const videoWhere: Prisma.ScheduledPostWhereInput = campaignId
    ? { AND: [visibleWhere, { campaignId }] }
    : visibleWhere;

  const [groups, posts] = await Promise.all([
    prisma.scheduledPost.groupBy({
      by: ["campaignId", "creativePhase"],
      where: visibleWhere,
      _count: { _all: true },
    }),
    prisma.scheduledPost.findMany({
      where: videoWhere,
      orderBy: [{ scheduledAt: "desc" }, { id: "desc" }],
      take: PIPELINE_VIDEO_CAP + 1,
      select: {
        id: true,
        campaignId: true,
        description: true,
        scheduledAt: true,
        status: true,
        creativePhase: true,
        video: { select: { filename: true, thumbnailPath: true } },
        campaign: { select: { name: true } },
      },
    }),
  ]);
  const campaignIds = [...new Set(groups.flatMap((group) =>
    group.campaignId === null ? [] : [group.campaignId],
  ))];
  const names = await prisma.campaign.findMany({
    where: { id: { in: campaignIds } },
    select: { id: true, name: true },
  });
  const nameById = new Map(names.map((campaign) => [campaign.id, campaign.name]));
  const rows = new Map<string | null, PipelineCampaignRow>();
  const counts = emptyPipelineCounts();
  let total = 0;
  for (const group of groups) {
    let row = rows.get(group.campaignId);
    if (!row) {
      row = {
        campaignId: group.campaignId,
        campaignName: group.campaignId === null
          ? "No deal"
          : nameById.get(group.campaignId) ?? "Untitled deal",
        counts: emptyPipelineCounts(),
        total: 0,
      };
      rows.set(group.campaignId, row);
    }
    const count = group._count._all;
    row.counts[group.creativePhase] += count;
    row.total += count;
    if (!campaignId || group.campaignId === campaignId) {
      counts[group.creativePhase] += count;
      total += count;
    }
  }

  return {
    counts,
    total,
    campaigns: [...rows.values()].sort((a, b) =>
      b.total - a.total || a.campaignName.localeCompare(b.campaignName),
    ),
    videos: posts.slice(0, PIPELINE_VIDEO_CAP).map((post) => ({
      id: post.id,
      title: post.description.split(/\r?\n/).map((line) => line.trim())
        .find(Boolean)?.slice(0, 80) || post.video?.filename || "Untitled video",
      campaignId: post.campaignId,
      campaignName: post.campaignId === null
        ? "No deal"
        : post.campaign?.name ?? nameById.get(post.campaignId) ?? "Untitled deal",
      phase: post.creativePhase,
      status: post.status,
      scheduledAt: post.scheduledAt.toISOString(),
      thumbnailUrl: getPublicUrlSafe(post.video?.thumbnailPath),
    })),
    videosTruncated: posts.length > PIPELINE_VIDEO_CAP,
  };
}
