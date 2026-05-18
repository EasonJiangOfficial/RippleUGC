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
 * POSTING_ENABLED: false in production until each platform's posting
 * permission is approved (Meta `instagram_business_content_publish`, TikTok
 * `video.publish`, etc.). While false, normal users see a "Coming Soon" CTA;
 * admins still have access so a platform reviewer (seeded as an ADMIN user)
 * can record the end-to-end posting flow for app review.
 *
 * Override per-environment with `NEXT_PUBLIC_POSTING_ENABLED=true`.
 */
export const POSTING_ENABLED: boolean =
  process.env.NEXT_PUBLIC_POSTING_ENABLED === "true";

/**
 * Per-user posting gate. Returns true if:
 *   - POSTING_ENABLED is on for everyone (post-launch), OR
 *   - the user has adminRole === "ADMIN" (App Review reviewer / internal).
 *
 * Keep the server-side and client-side checks symmetric: API routes call this
 * with the session's adminRole, and the UI calls it with the same value from
 * `useSession()`.
 */
export function canPostForUser(adminRole: string | null | undefined): boolean {
  return POSTING_ENABLED || adminRole === "ADMIN";
}

export const POSTING_COMING_SOON_MESSAGE =
  "Scheduling posts is coming soon — we're polishing this up.";
