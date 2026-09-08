/**
 * VA RESTRICTED planner data — the assigned creators' handed-off posts,
 * projected into the money- and account-free planner wire shape.
 *
 * Feeds the read-mostly planner mounted on /va (components/posts/
 * PlannerViewerBoard.tsx via PostPlannerTable viewerRole="VA").
 *
 * STATUS FILTER (see ownerInputNeeded): a VA sees every post the creator has
 * MOVED PAST "not started" — i.e. `creativePhase != NOT_STARTED` (FILMING,
 * EDITING, FEEDBACK, POSTED). NOT_STARTED rows (nothing handed off yet) are
 * excluded, matching the editor rule of "only rows the creator handed off".
 *
 * IDOR: bounded to requireVa()'s `creatorIds` (assigned to THIS VA AND a member
 * of THIS org). MONEY-SAFETY: VIEWER_POST_SELECT carries no hashtags, no
 * connected account / token, and no pay column. VAs also never receive the raw
 * video `url` (thumbnail only) — they don't edit the asset.
 */
import { prisma } from "@/lib/prisma";
import {
  VIEWER_POST_SELECT,
  buildViewerPlanner,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";
import type { ViewerPlanner } from "@/lib/planner/viewer-post";

export async function getVaPlanner(
  creatorIds: string[],
): Promise<ViewerPlanner> {
  if (creatorIds.length === 0) return { campaigns: [], posts: [] };

  const rows = (await prisma.scheduledPost.findMany({
    // Everything the creator has moved out of NOT_STARTED. String literal to
    // avoid depending on the generated CreativePhase enum type.
    where: {
      userId: { in: creatorIds },
      creativePhase: { not: "NOT_STARTED" },
    },
    select: VIEWER_POST_SELECT,
    orderBy: [{ sortOrder: "desc" }, { scheduledAt: "asc" }],
  })) as unknown as ProjectableScheduledPost[];

  const planner = buildViewerPlanner(rows, /* includeVideoUrl */ false);
  const providerTimes = await loadSwelloTargetTimes(rows);
  return { ...planner, posts: planner.posts.map(post => ({ ...post, providerTimes: providerTimesForPost(providerTimes, post.id) })) };
}
import { loadSwelloTargetTimes, providerTimesForPost } from "@/lib/swello/target-schedule";
