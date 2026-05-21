/**
 * Feature flags for gating in-development capabilities.
 *
 * COMMUNITY_ENABLED: gates the community-licenses admin routes. Default
 * false; flip on per-environment via NEXT_PUBLIC_COMMUNITY_ENABLED=true.
 */
export const COMMUNITY_ENABLED: boolean =
  process.env.NEXT_PUBLIC_COMMUNITY_ENABLED === "true";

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
