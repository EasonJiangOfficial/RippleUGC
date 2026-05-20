/**
 * Feature flags for gating in-development capabilities.
 *
 * YOUTUBE_ENABLED: false until Google OAuth verification + YouTube Data API
 * quota uplift are approved. Default 10k units/day project quota = ~6 Shorts
 * uploads/day across ALL users — would brick the app at any meaningful scale.
 *
 * Override per-environment with `NEXT_PUBLIC_YOUTUBE_ENABLED=true`. The flag is
 * NEXT_PUBLIC so client-side gating uses the same value as server-side checks.
 */
export const YOUTUBE_ENABLED: boolean =
  process.env.NEXT_PUBLIC_YOUTUBE_ENABLED === "true";

/**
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
