/**
 * Feature flags for gating in-development capabilities.
 */

/**
 * Reviewer role: posts via direct Meta / TikTok APIs (for Meta + TikTok App
 * Review screencasts). USER and ADMIN both post via Post for Me.
 *
 * Role is sourced from `User.adminRole` in the DB and threaded through the
 * session — no email allowlist needed anymore.
 */
export function isReviewer(adminRole: string | null | undefined): boolean {
  return adminRole === "REVIEWER";
}

/**
 * Backwards-compat shim for the pre-redesign PlannerSlideout.
 *
 * The "Coming Soon" posting gate was removed when each platform's publish
 * permission was approved; posting is enabled for everyone now. The shim
 * lets the older slideout component keep its call site without re-introducing
 * the gating logic. Returns true unconditionally.
 */
export function canPostForUser(
  _adminRole: string | null | undefined,
  _email?: string | null,
): boolean {
  return true;
}

/**
 * Backwards-compat shim for the pre-redesign PlannerSlideout.
 *
 * The pre-redesign slideout gated YouTube accounts behind this flag while
 * Google OAuth verification was pending. Verification is complete; default
 * to true. `NEXT_PUBLIC_YOUTUBE_ENABLED=false` still hides YouTube if needed.
 */
export const YOUTUBE_ENABLED: boolean =
  process.env.NEXT_PUBLIC_YOUTUBE_ENABLED !== "false";

/**
 * Disabled per hotfix — was creating orphan-draft rows users couldn't
 * delete cleanly. The planner no longer calls POST /api/posts/draft
 * (see hotfix #27). This flag stays off so a future regression that
 * re-wires the endpoint has to flip it explicitly.
 *
 * Default off. To re-enable for an experiment, set
 *   PLANNER_OPTIMISTIC_DRAFTS=true
 * in the relevant env file.
 */
export const PLANNER_OPTIMISTIC_DRAFTS: boolean =
  process.env.PLANNER_OPTIMISTIC_DRAFTS === "true";
