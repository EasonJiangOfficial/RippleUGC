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
