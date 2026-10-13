import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * Editor RESTRICTED planner data — the assigned students' EDITING-phase posts,
 * projected into the money- and account-free planner wire shape.
 *
 * This feeds the read-mostly planner mounted on /editor (components/posts/
 * PlannerViewerBoard.tsx via PostPlannerTable viewerRole="EDITOR"). It mirrors
 * lib/editor/videos.ts (same assignment scoping) but returns the planner-shaped
 * `{ campaigns, posts }` the reused planner consumes.
 *
 * SECTIONS (req C): the board shows BOTH the EDITING section (in-flight work)
 * AND the FEEDBACK section (posts the editor finished, awaiting the creator's
 * review). The board groups by `creativePhase`, so surfacing FEEDBACK is purely
 * this data-source widening — the editor's write guards (Start/Pause/Finish in
 * lib/editor/workflow.ts) still reject any non-EDITING row, so FEEDBACK rows are
 * effectively read-only/DONE on the board.
 *
 * IDOR: every query is bounded to the caller's assigned `creatorUserIds` — the
 * exact set requireEditor() resolved (assigned to THIS editor AND still a member
 * of THIS org). A post owned by a creator outside the set can never appear: the
 * `userId: { in: ... }` where clause excludes it at the database.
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
  // The viewing (or previewed) editor. The hand-off note shows only on rows
  // naming them; absent/null fails closed to no note.
  viewerEditorUserId: string | null = null,
): Promise<ViewerPlanner> {
  if (creatorUserIds.length === 0) return { campaigns: [], posts: [] };

  const rows = (await prisma.scheduledPost.findMany({
    // EDITING (in-flight) + FEEDBACK (finished, awaiting review) are the two
    // phases the editor board sections on (req C). NOT_STARTED / FILMING /
    // POSTED stay excluded. String literals to avoid depending on the enum type.
    where: {
      userId: { in: creatorUserIds },
      // FEEDBACK only when an editor actually finished it (FINISH and the pool
      // delivery both stamp DONE). The column alone is a creator's label: a card
      // they dragged into Feedback was never sent, so its editor must not see it.
      // No pool request of either kind (single or batch): a pool delivery also
      // stamps DONE, and that cut belongs to the pool editor, not this board.
      OR: [OUT_AT_EDITOR_WHERE, { creativePhase: "FEEDBACK", editorState: "DONE", plannedEditRequests: { none: {} }, batchEditRequest: null }],
    },
    select: VIEWER_POST_SELECT,
    orderBy: [{ sortOrder: "desc" }, { scheduledAt: "asc" }],
  })) as unknown as ProjectableScheduledPost[];

  const basePlanner = buildViewerPlanner(rows, /* includeVideoUrl */ true, {
    editorUserId: viewerEditorUserId,
  });
  const providerTimes = await loadSwelloTargetTimes(rows);
  const planner = { ...basePlanner, posts: basePlanner.posts.map(post => ({ ...post, providerTimes: providerTimesForPost(providerTimes, post.id) })) };

  // Attach the currently-OPEN break per post (req D pause affordance): a single
  // query over the visible posts. A paused post carries `openBreak`; the board
  // renders "Resume editing" for it and stays in the EDITING section.
  const postIds = planner.posts.map((p) => p.id);
  if (postIds.length === 0) return planner;

  // Durable revision note (owner directive 2026-07-10): the non-Ultra
  // durability-gap fix — a direct-assigned editor (this restricted planner)
  // has no EditTask.revisionNote (that's the Ultra shared-pool field, see
  // components/editor/EditorQueueView.tsx). Thread the LATEST
  // PostRevisionEvent note per visible post instead, from ANY source (VA
  // brand decision or the creator's own self-revision).
  const [openBreaks, revisionEvents] = await Promise.all([
    prisma.editBreak.findMany({
      where: { scheduledPostId: { in: postIds }, endedAt: null },
      select: { id: true, scheduledPostId: true, startedAt: true },
    }),
    prisma.postRevisionEvent.findMany({
      where: { scheduledPostId: { in: postIds } },
      orderBy: { createdAt: "asc" },
      select: { scheduledPostId: true, note: true },
    }),
  ]);
  if (openBreaks.length === 0 && revisionEvents.length === 0) return planner;

  const openByPost = new Map(openBreaks.map((b) => [b.scheduledPostId, b]));
  // Ascending order → the LAST write per post wins, so a later (even
  // null-note) event correctly overrides an earlier one — "latest wins".
  const latestNoteByPost = new Map<string, string | null>();
  for (const ev of revisionEvents) {
    latestNoteByPost.set(ev.scheduledPostId, ev.note);
  }

  const posts = planner.posts.map((p) => {
    const ob = openByPost.get(p.id);
    const hasNote = latestNoteByPost.has(p.id);
    return {
      ...p,
      ...(ob
        ? { openBreak: { id: ob.id, startedAt: ob.startedAt.toISOString() } }
        : {}),
      ...(hasNote ? { latestRevisionNote: latestNoteByPost.get(p.id) } : {}),
    };
  });

  return { ...planner, posts };
}
import { loadSwelloTargetTimes, providerTimesForPost } from "@/lib/swello/target-schedule";
