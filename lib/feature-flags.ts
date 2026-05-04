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
 * POSTING_ENABLED: defaults to TRUE on this experimental branch so posting
 * actually works for development/QA. On `main` this defaults to FALSE so the
 * "Schedule Post" button shows a Coming Soon state while the scheduling
 * pipeline is being reworked.
 *
 * Override per-environment with `NEXT_PUBLIC_POSTING_ENABLED=false` to force
 * the gate on this branch.
 */
export const POSTING_ENABLED: boolean =
  process.env.NEXT_PUBLIC_POSTING_ENABLED !== "false";

export const POSTING_COMING_SOON_MESSAGE =
  "Scheduling posts is coming soon — we're polishing this up.";
