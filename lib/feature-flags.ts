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
 * POSTING_ENABLED: gates the post creation/scheduling/editing experience while
 * the feature is being reworked. When false:
 *   - /posts/create and /posts/[id] render a "Coming Soon" placeholder
 *   - "Create Post" / "Schedule Post" CTAs across the app are greyed out
 *   - The "Post Planner" sidebar link shows a "Soon" badge and is non-clickable
 *   - Posting/mutation API routes return 503 (read-only GETs still work)
 *
 * Override with `NEXT_PUBLIC_POSTING_ENABLED=true`. NEXT_PUBLIC so client-side
 * gating matches the server-side guard.
 */
export const POSTING_ENABLED: boolean =
  process.env.NEXT_PUBLIC_POSTING_ENABLED === "true";

/**
 * Standard message used by the "coming soon" UI and 503 responses so the
 * copy stays consistent across the app.
 */
export const POSTING_DISABLED_MESSAGE =
  "Posting is temporarily disabled — coming soon.";
