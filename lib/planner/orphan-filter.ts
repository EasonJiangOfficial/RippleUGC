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


/** Server-side shape for auto-shell detection (no video relation needed). */
export interface AutoShellFields {
  readonly status: string;
  readonly videoId: string | null;
  readonly creativePhase: string;
  readonly description: string | null;
  readonly targetCount: number;
  /**
   * ⛳ A ROW SOMEBODY PAID AN EDITOR FOR IS NOT AN EMPTY SLOT.
   *
   * The Plan flow mints its planner row lazily (`POST /api/posts/draft`) and
   * the clips step sends it to an editor BEFORE the caption, platform and
   * schedule steps are answered. Abandon the flow there and the row is,
   * column for column, an untouched daily shell: no video, no targets, no
   * description, `NOT_STARTED`. So the planner offered it the shell dismiss
   * X, the dismiss soft-cancelled it, and `GET /api/posts` then hid every
   * soft-cancelled shell — the creator was 4 EDIT credits down with no row to
   * open and no way to collect the cut.
   *
   * `plannedEditRequests` is the fact that separates the two, so it is read
   * here rather than re-derived per caller. Optional so the existing callers
   * that genuinely cannot have one (pure fixtures, the client-side shape) are
   * unchanged; absent reads as "no request", the old behaviour exactly.
   */
  readonly hasEditRequest?: boolean;
  /**
   * ⛳ TYPED HASHTAGS, WITH NO CAPTION, ARE STILL SOMEBODY'S WORK.
   *
   * Owner, 2026-08-31: *"once they change anything, including the post name,
   * caption, whatever, it should be added to the post planner"*. A caption
   * already lands as `description`, which every arm below reads. Hashtags were
   * the one field the composer can save that NOTHING here looked at, so a row
   * carrying only them stayed a disposable shell.
   *
   * ⚠️ THE COLUMN MEANS "A HUMAN TYPED THIS", and that is a property of the
   * WRITERS, not of this file. Neither `POST /api/posts/draft` nor
   * `ensureDailyRows` writes it, so a shell is always `null`; and the composer
   * only ever autosaves it behind `hashtagsTouchedRef`, never the value it
   * seeded from the campaign's defaults. If a future writer starts stamping a
   * default here, this arm stops being safe and the planner fills with empty
   * rows — the exact reverse of the bug it was added for.
   *
   * Optional for the same reason `hasEditRequest` is: absent reads as blank,
   * which is the old behaviour exactly.
   */
  readonly hashtags?: string | null;
}

/** Blank-or-absent, the one spelling both shell predicates use. */
function untyped(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === "";
}

/**
 * Empty planner slot row created by ensure-daily-rows (or legacy draft path).
 * User "delete" on these soft-cancels so todayCount still counts toward quota.
 */
export function isAutoGeneratedShell(post: AutoShellFields): boolean {
  if (post.hasEditRequest) return false;
  if (!untyped(post.hashtags)) return false;
  return (
    post.status === "SCHEDULED" &&
    post.videoId === null &&
    post.targetCount === 0 &&
    post.creativePhase === "NOT_STARTED" &&
    (post.description === "" || post.description === null)
  );
}

/** Soft-cancelled auto shell — hidden from planner lists but still in DB. */
export function isDismissedAutoShell(post: AutoShellFields): boolean {
  if (post.hasEditRequest) return false;
  if (!untyped(post.hashtags)) return false;
  return (
    post.status === "CANCELLED" &&
    post.videoId === null &&
    post.targetCount === 0 &&
    post.creativePhase === "NOT_STARTED" &&
    (post.description === "" || post.description === null)
  );
}
