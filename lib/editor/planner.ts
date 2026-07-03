/**
 * Editor RESTRICTED planner data — the assigned students' EDITING-phase posts,
 * projected into the money- and account-free planner wire shape.
 *
 * This feeds the read-mostly planner mounted on /editor (components/posts/
 * PlannerViewerBoard.tsx via PostPlannerTable viewerRole="EDITOR"). It mirrors
 * lib/editor/videos.ts (same EDITING filter + same assignment scoping) but
 * returns the planner-shaped `{ campaigns, posts }` the reused planner consumes.
 *
 * IDOR: every query is bounded to the caller's assigned `creatorUserIds` — the
 * exact set requireEditor() resolved (assigned to THIS editor AND still a member
 * of THIS org). A NOT_STARTED row, or a post owned by a creator outside the set,
 * can never appear: the `creativePhase: "EDITING"` + `userId: { in: ... }` where
 * clause excludes both at the database.
 *
 * MONEY-SAFETY: the projection (VIEWER_POST_SELECT) selects no hashtags, no
 * PostTarget / connected account, and no pay/earnings column.
 */
import { prisma } from "@/lib/prisma";
import {
  VIEWER_POST_SELECT,
  buildViewerPlanner,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";
import type { ViewerPlanner } from "@/lib/planner/viewer-post";

/**
 * Resolve the editor's assigned students' EDITING-phase posts as a restricted
 * planner payload. Editors get the raw video `url` (they download it to edit).
 *
 * Empty assignment set → empty payload, no DB read.
 */
export async function getEditorPlanner(
  creatorUserIds: string[],
): Promise<ViewerPlanner> {
  if (creatorUserIds.length === 0) return { campaigns: [], posts: [] };

  const rows = (await prisma.scheduledPost.findMany({
    // "EDITING" is the ONLY phase an editor may see — the creator hands a row
    // off by moving it into EDITING; NOT_STARTED / FILMING / FEEDBACK / POSTED
    // are all excluded. String literal to avoid depending on the generated enum.
    where: {
      userId: { in: creatorUserIds },
      creativePhase: "EDITING",
    },
    select: VIEWER_POST_SELECT,
    orderBy: [{ sortOrder: "desc" }, { scheduledAt: "asc" }],
  })) as unknown as ProjectableScheduledPost[];

  return buildViewerPlanner(rows, /* includeVideoUrl */ true);
}
