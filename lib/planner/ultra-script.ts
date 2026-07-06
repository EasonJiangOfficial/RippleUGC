/**
 * Pure helpers for the planner's Ultra "Script to film" row state.
 *
 * Rows stamped by the daily Ultra script-drop cron carry
 * `ScheduledPost.ultraScriptDroppedAt`. Kept out of PostPlannerTable so
 * production code and tests call the same logic (lib/planner/drive-fill.ts).
 */

export const SCRIPT_TO_FILM_LABEL = "Script to film";

/** Minimal post shape the helpers need (subset of the planner's ApiPost). */
export interface UltraScriptPostLike {
  readonly ultraScriptDroppedAt?: string | null;
}

/** True when the Ultra script-drop cron created this row today. */
export function isUltraScriptDropped(post: UltraScriptPostLike): boolean {
  return Boolean(post.ultraScriptDroppedAt);
}
