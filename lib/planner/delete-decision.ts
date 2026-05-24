/**
 * Pure decision helper for the planner's row-level X icon (FIX 2).
 *
 * Maps a post's `(id, status)` to the action the UI should take when
 * the user clicks the X. Three modes:
 *
 *   - "dismiss"   — synthetic placeholder row; drop from local state,
 *                   no API call.
 *   - "confirm"   — real post in a "will-publish" status (SCHEDULED /
 *                   PUBLISHING); show a confirm dialog before DELETE.
 *   - "delete"    — real post in an early phase (NOT_STARTED /
 *                   FILMING / EDITING / FEEDBACK pre-publish); fire
 *                   DELETE immediately (optimistic + rollback).
 *   - "hidden"    — POSTED row; the icon shouldn't render at all.
 *
 * Extracted into its own module so the decision can be unit-tested
 * without booting React.
 */
import { isPlaceholderRow } from "./placeholder-rows";

export type DeleteAction = "dismiss" | "confirm" | "delete" | "hidden";

export interface DeleteDecisionInput {
  readonly postId: string;
  readonly status: string;
  readonly creativePhase: string;
}

/** Statuses for which we ask the user to confirm before destruction. */
const CONFIRM_STATUSES = new Set(["SCHEDULED", "PUBLISHING"]);

/** Phases where the icon doesn't render. */
const HIDDEN_PHASES = new Set(["POSTED"]);

export function deleteActionFor(input: DeleteDecisionInput): DeleteAction {
  if (isPlaceholderRow(input.postId)) {
    // Placeholder slot — dismiss locally even if the phase coincidentally
    // landed on POSTED via some upstream bug (defensive).
    return "dismiss";
  }
  if (HIDDEN_PHASES.has(input.creativePhase)) return "hidden";
  if (CONFIRM_STATUSES.has(input.status)) return "confirm";
  return "delete";
}
