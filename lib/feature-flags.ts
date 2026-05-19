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
 * Added now so the admin community routes can import this without
 * breaking the build — the actual gating semantics inside those routes
 * are owned by the community feature team.
 */
export const COMMUNITY_ENABLED: boolean =
  process.env.NEXT_PUBLIC_COMMUNITY_ENABLED === "true";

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
 * Comma-separated list of emails that bypass the posting gate without
 * needing platform admin. Use for App Review reviewer accounts so they can
 * record/exercise the posting flow while keeping `adminRole === "USER"`
 * (which leaves them blocked from /admin* by middleware).
 *
 * Set `REVIEWER_EMAILS=reviewer@yourdomain.com[,more@...]` in production.
 * Falls back to `reviewer@rippleugc.com` for backwards compat with the
 * existing seed script.
 *
 * NEXT_PUBLIC_-prefixed so the client-side gate in PlannerSlideout sees
 * the same list as the server-side gate.
 */
const REVIEWER_EMAIL_LIST: string[] = (
  process.env.NEXT_PUBLIC_REVIEWER_EMAILS ?? "reviewer@rippleugc.com"
)
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

/**
 * Per-user posting gate. Returns true if:
 *   - POSTING_ENABLED is on for everyone (post-launch), OR
 *   - the user has adminRole === "ADMIN" (internal staff), OR
 *   - the user's email is in REVIEWER_EMAIL_LIST (App Review reviewer).
 *
 * Keep server- and client-side calls symmetric: API routes pass values
 * from the session, the UI passes the same values from `useSession()`.
 *
 * Reviewers go through the email allowlist (not adminRole) so they keep
 * USER role — which means middleware.ts still blocks them from /admin*
 * and /api/admin (no access to platform-wide cost/usage/user data).
 */
export function canPostForUser(
  adminRole: string | null | undefined,
  email?: string | null,
): boolean {
  if (POSTING_ENABLED) return true;
  if (adminRole === "ADMIN") return true;
  if (email && REVIEWER_EMAIL_LIST.includes(email.toLowerCase())) return true;
  return false;
}

export const POSTING_COMING_SOON_MESSAGE =
  "Scheduling posts is coming soon — we're polishing this up.";

/**
 * Server-side guard: returns a 403 NextResponse if the caller can't post,
 * otherwise null. EVERY API path that enqueues or directly performs a
 * publish must call this — not just POST /api/posts. Other write paths to
 * protect:
 *   - /api/posts/[id]/approve         (brand approval → enqueue publish)
 *   - /api/posts/[id]/retry-target    (direct publish for a single platform)
 *   - /api/posts/[id]/route.ts PATCH  (reschedule a failed post)
 *   - /api/videos/from-drive-batch    (bulk schedule from Drive)
 *
 * Import lazily inside route handlers (NextResponse can't be in the same
 * module as client-imported feature flags without breaking the bundler).
 */
export function buildPostingGateErrorJson(): { error: string; comingSoon: true } {
  return { error: POSTING_COMING_SOON_MESSAGE, comingSoon: true };
}
