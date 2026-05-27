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
 * Re-enabled — "+ New page" / "+ Add to status" clicks now POST to
 * /api/posts/draft so the row is persisted in the DB immediately and
 * survives slideout-close-without-save. Editing in the slideout PATCHes
 * the same row. Empty drafts are user-managed: they show in the planner
 * until the user explicitly X's them.
 *
 * Default on. Set `PLANNER_OPTIMISTIC_DRAFTS=false` in the env to disable
 * the endpoint (returns 410).
 */
export const PLANNER_OPTIMISTIC_DRAFTS: boolean =
  process.env.PLANNER_OPTIMISTIC_DRAFTS !== "false";
