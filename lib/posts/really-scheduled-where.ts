/**
 * The SQL half of ONE definition of "really scheduled".
 *
 * PR #1195 (task #129) established the creator-facing rule in
 * `lib/posts/targetless-status.ts`: a SCHEDULED row with zero publish targets
 * is a promise the system will never keep, UNLESS it is legitimately
 * mid-production (`hasActiveProductionMarker`) and has no finished video yet.
 * The planner, the calendar, the post card and the post-detail page all call
 * that JS predicate to draw the red "Incomplete" pill.
 *
 * THE DRIFT VECTOR THIS FILE CLOSES: every surface that COUNTS scheduled posts
 * does so with a Prisma `count` / `_count`, and a Prisma filter cannot call a
 * JS predicate. So each counting surface had hand-rolled `status: "SCHEDULED"`
 * — a second, weaker definition — and there was nothing stopping the next one
 * from inventing a third. This module is the Prisma mirror of
 * `isTargetlessIncomplete === false`, so the badge and the number are derived
 * from the same rule, and `__tests__/really-scheduled-where.test.ts` fails the
 * build if the two ever disagree on any input.
 *
 * Boolean algebra (kept explicit so the mirror is checkable by eye):
 *
 *   isTargetlessIncomplete(p)
 *     = p.status === "SCHEDULED"
 *       && p.targetCount === 0
 *       && !(p.videoId === null && hasActiveProductionMarker(p))
 *
 *   reallyScheduled(p)
 *     = p.status === "SCHEDULED" && !isTargetlessIncomplete(p)
 *     = p.status === "SCHEDULED"
 *       && ( p.targetCount > 0
 *            || (p.videoId === null && hasActiveProductionMarker(p)) )
 *
 * Type-only Prisma import, so this stays cheap to import from a server route
 * without dragging a client at module scope.
 */
import type { Prisma } from "@prisma/client";

/**
 * "This row can still plausibly publish" — the mirror of
 * `!isTargetlessIncomplete(post)`, WITHOUT the status test (callers that
 * already constrain status shouldn't pay for it twice).
 *
 * Nested under `AND` by {@link reallyScheduledWhere} so it can never collide
 * with a caller's own sibling `OR`.
 */
export const PUBLISHABLE_ROW_CLAUSE: Prisma.ScheduledPostWhereInput = {
  OR: [
    // Has at least one publish target → the SCHEDULED claim is honest.
    { targets: { some: {} } },
    // Videoless AND carrying an active-production marker → legitimately
    // mid-pipeline (planner grid slot / Ultra script drop), see
    // lib/posts/active-production-marker.ts. A row with a FINISHED video and
    // no targets is never excused, which is why `videoId: null` gates this
    // whole branch.
    {
      videoId: null,
      OR: [
        { campaignId: { not: null } },
        { ultraScriptDroppedAt: { not: null } },
        { script: { not: null } },
        { referenceVideoId: { not: null } },
        { creativePhase: { not: "NOT_STARTED" } },
      ],
    },
  ],
};

/**
 * The one where-clause every "how many scheduled posts" count must use.
 *
 * `extra` is merged so callers keep their own scoping (`userId`, `campaignId`,
 * impersonation tenant binding); any `AND` the caller passes is preserved
 * rather than clobbered.
 *
 * @example
 *   prisma.scheduledPost.count({ where: reallyScheduledWhere({ campaignId }) })
 *   _count: { select: { scheduledPosts: reallyScheduledWhere() } }  // ← {where}
 */
export function reallyScheduledWhere(
  extra: Prisma.ScheduledPostWhereInput = {},
): Prisma.ScheduledPostWhereInput {
  const extraAnd =
    extra.AND === undefined
      ? []
      : Array.isArray(extra.AND)
        ? extra.AND
        : [extra.AND];
  return {
    ...extra,
    status: "SCHEDULED",
    AND: [...extraAnd, PUBLISHABLE_ROW_CLAUSE],
  };
}
