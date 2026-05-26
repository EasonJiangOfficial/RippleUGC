/**
 * Orphan-draft filter for the post planner.
 *
 * An "orphan draft" is a ScheduledPost row left behind by the pre-hotfix-#27
 * optimistic-draft path (POST /api/posts/draft). The endpoint persisted a
 * minimal stub row the moment the user clicked "+ Add", before they picked
 * a video / wrote copy / attached target accounts. If the user closed the
 * slideout without filling anything in, the row stayed in the DB:
 *
 *   - description = "" (or null after some edits)
 *   - videoId     = null
 *   - targets     = []
 *   - creativePhase = "NOT_STARTED"
 *
 * These rows render in the planner as bare "No description" cards with no
 * thumbnail or affordances — pure noise. Hotfix #27 disabled the endpoint
 * at the UI level, but rows created beforehand still exist for every user
 * who clicked "+ Add" without finishing.
 *
 * This filter hides those rows from the planner display. They remain in
 * the DB (no destructive action here) so a separate one-shot cleanup
 * script can sweep them after we're confident the filter is correct. See
 * `scripts/cleanup-orphan-drafts.ts`.
 *
 * The function is intentionally pure and dependency-free so it can be
 * unit tested without React or Prisma involvement.
 */

import type { PlannerPost } from "./grouping";

/**
 * True if `post` is an orphan draft (no description, no video, no targets,
 * and still in NOT_STARTED). Conservative: every one of those conditions
 * must hold so we never hide a row that has any content attached.
 */
export function isOrphanDraft(post: PlannerPost): boolean {
  const descriptionEmpty =
    post.description === null ||
    post.description === undefined ||
    post.description.trim() === "";
  if (!descriptionEmpty) return false;

  // No video attached. PlannerPost exposes the relation; null/undefined
  // both indicate "no video" for the orphan-draft pattern.
  if (post.video) return false;

  // No platform targets attached.
  const targets = post.targets ?? [];
  if (targets.length > 0) return false;

  // Only ever land orphan drafts in NOT_STARTED — every other phase
  // implies user action that should preserve the row.
  if (post.creativePhase !== "NOT_STARTED") return false;

  return true;
}
