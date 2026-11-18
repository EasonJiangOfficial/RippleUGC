/** Server-only pipeline read. Client consumers must import pipeline-types instead. */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  filterSessionControlledCampaigns,
  scopeAdmitsPersonalCampaigns,
} from "@/lib/community/session-scope";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import { PLANNER_HIDDEN_SHELL_WHERE } from "@/lib/planner/visible-rows-where";
import {
  emptyPipelineCounts,
  PIPELINE_PHASES,
  PIPELINE_VIDEOS_PER_PHASE,
  type CreatorPipelineResponse,
  type PipelineCampaignRow,
} from "./pipeline-types";

interface PipelineOptions {
  /** undefined = every deal; null = campaignless ("No deal") videos only. */
  campaignId?: string | null;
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

  // Counts exactly what the planner lists: the same hidden-shell rule as
  // GET /api/posts listWhere, and no status exclusion beyond it.
  const visibleWhere: Prisma.ScheduledPostWhereInput = {
    userId,
    ...scopedScheduledWhere,
    NOT: PLANNER_HIDDEN_SHELL_WHERE,
  };
  // AND preserves the View-as campaign set even for an out-of-scope picker id,
  // and makes "No deal" (null) return zeros under a scope that admits none.
  const videoWhere: Prisma.ScheduledPostWhereInput = campaignId !== undefined
    ? { AND: [visibleWhere, { campaignId }] }
    : visibleWhere;

  const [groups, phasePosts] = await Promise.all([
    prisma.scheduledPost.groupBy({
      by: ["campaignId", "creativePhase"],
      where: visibleWhere,
      _count: { _all: true },
    }),
    // One list per phase, so a full phase can never push another out of view.
    Promise.all(PIPELINE_PHASES.map((creativePhase) => prisma.scheduledPost.findMany({
      where: { AND: [videoWhere, { creativePhase }] },
      orderBy: [{ scheduledAt: "desc" }, { id: "desc" }],
      take: PIPELINE_VIDEOS_PER_PHASE + 1,
      select: {
        id: true,
        campaignId: true,
        description: true,
        scheduledAt: true,
        status: true,
        creativePhase: true,
        video: { select: { filename: true, thumbnailPath: true } },
        // No `campaign: { select: { name } }` here. A nested relation is one more
        // statement per list (six in all), and the one read below already
        // loads every name these rows can need (2026-11-16 audit, finding R4).
      },
    }))),
  ]);
  // Both sources: the lists are a subset of the groups, but they are two reads,
  // so a row written between them must still find its deal's name.
  const campaignIds = [...new Set([...groups, ...phasePosts.flat()].flatMap((row) =>
    row.campaignId === null ? [] : [row.campaignId],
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
    if (campaignId === undefined || group.campaignId === campaignId) {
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
    videos: phasePosts.flatMap((posts) => posts.slice(0, PIPELINE_VIDEOS_PER_PHASE)).map((post) => ({
      id: post.id,
      title: post.description.split(/\r?\n/).map((line) => line.trim())
        .find(Boolean)?.slice(0, 80) || post.video?.filename || "Untitled video",
      campaignId: post.campaignId,
      campaignName: post.campaignId === null
        ? "No deal"
        : nameById.get(post.campaignId) ?? "Untitled deal",
      phase: post.creativePhase,
      status: post.status,
      scheduledAt: post.scheduledAt.toISOString(),
      thumbnailUrl: getPublicUrlSafe(post.video?.thumbnailPath),
    })),
    truncatedPhases: PIPELINE_PHASES.filter((_, i) => phasePosts[i].length > PIPELINE_VIDEOS_PER_PHASE),
  };
}
