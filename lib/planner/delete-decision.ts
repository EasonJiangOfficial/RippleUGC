/**
 * Pure decision helper for the planner's row-level X icon.
 *
 * Maps a post's `(id, creativePhase)` to the action the UI should take
 * when the user clicks the X. Three modes:
 *
 *   - "dismiss"   — synthetic placeholder row; drop from local state,
 *                   no API call.
 *   - "delete"    — real post in any non-POSTED phase; fire DELETE
 *                   immediately (optimistic + rollback). The internal
 *                   PostStatus pipeline (SCHEDULED / PUBLISHING / …) is
 *                   no longer user-visible, so there's nothing to gate
 *                   the destructive action on.
 *   - "hidden"    — live or POSTED rows; the icon shouldn't render at all.
 *
 * Extracted into its own module so the decision can be unit-tested
 * without booting React.
 */
import { isPlaceholderRow } from "./placeholder-rows";

export type DeleteAction = "dismiss" | "delete" | "hidden";

export interface DeleteDecisionInput {
  readonly postId: string;
  readonly status: string;
  readonly creativePhase: string;
}

/** Phases where the icon doesn't render (fully live on all targets). */
const HIDDEN_PHASES = new Set(["POSTED"]);

/** Statuses with at least one live platform post — never hard-delete from planner. */
const LIVE_STATUSES = new Set(["PUBLISHED", "PARTIALLY_PUBLISHED"]);

export function deleteActionFor(input: DeleteDecisionInput): DeleteAction {
  if (isPlaceholderRow(input.postId)) {
    // Placeholder slot — dismiss locally even if the phase coincidentally
    // landed on POSTED via some upstream bug (defensive).
    return "dismiss";
  }
  if (HIDDEN_PHASES.has(input.creativePhase)) return "hidden";
  if (LIVE_STATUSES.has(input.status)) return "hidden";
  return "delete";
}
