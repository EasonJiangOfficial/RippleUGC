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
 * POSTING_ENABLED: false while the post-scheduling pipeline is being reworked.
 *
 * UX rule: keep the Post Planner page visible (templates, calendar, performance
 * graph) so users can preview what's coming, but grey out any UI that actually
 * schedules a new post (block click → slideout, batch upload, Drive Auto-Post)
 * and overlay a "Coming Soon" banner.
 *
 * Override per-environment with `NEXT_PUBLIC_POSTING_ENABLED=true`.
 */
export const POSTING_ENABLED: boolean =
  process.env.NEXT_PUBLIC_POSTING_ENABLED === "true";

export const POSTING_COMING_SOON_MESSAGE =
  "Scheduling posts is coming soon — we're polishing this up.";
