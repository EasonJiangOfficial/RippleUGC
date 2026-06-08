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

/**
 * Warm-up / engagement browser-bot automation. GLOBAL kill-switch.
 *
 * The headless-browser engagement bot (likes / follows / comments / views via
 * Patchright Chromium) is the highest account-ban-risk surface in the product.
 * It was SHELVED (2026-06) and is now RESTORED but SCOPED to brand-sponsored
 * campaigns only (Campaign.brandId != null AND the brand isn't a COMMUNITY org
 * — see `isBrandSponsoredCampaign` in lib/posts/warmup-gate.ts). Own/creator
 * campaigns and community orgs can never auto-warmup, even with this flag ON.
 *
 * This flag stays the authoritative server-side kill-switch (default OFF):
 *   - backend: `isWarmupEligibleAccount` returns false when this is false, so
 *     neither the creation route marks a post warmup-scheduled nor the worker
 *     enqueues any warmup session — regardless of stored autoWarmup.
 *   - API: the enable + manual-trigger routes reject while this is false, and
 *     reject non-brand-sponsored accounts even while it's true.
 *   - worker: the warmup job skips any account not on a brand-sponsored campaign.
 *
 * Set `WARMUP_FEATURE_ENABLED=true` in the env to activate the backend path.
 * The UI render gate uses the public mirror below (must also be set to show
 * the toggle in the browser).
 */
export const WARMUP_FEATURE_ENABLED: boolean =
  process.env.WARMUP_FEATURE_ENABLED === "true";

/**
 * Client-visible mirror of {@link WARMUP_FEATURE_ENABLED} for UI render gating.
 *
 * Non-`NEXT_PUBLIC_` env vars are inlined as `undefined` in the browser bundle,
 * so a client component reading WARMUP_FEATURE_ENABLED would always see false.
 * The accounts + campaign pages use THIS flag to decide whether to render the
 * Auto Warmup toggle (alongside the brand-sponsored check). Set
 * `NEXT_PUBLIC_WARMUP_FEATURE_ENABLED=true` to surface the toggle; the server
 * kill-switch above still authoritatively gates the backend.
 */
export const WARMUP_FEATURE_ENABLED_PUBLIC: boolean =
  process.env.NEXT_PUBLIC_WARMUP_FEATURE_ENABLED === "true";

/**
 * Email-code 2FA master kill-switch. ON by default (so removing the env keeps
 * 2FA enabled); set `TWO_FACTOR_ENABLED=false` in the env to turn 2FA OFF
 * entirely — credential logins then proceed on password alone, with NO emailed
 * code on unrecognized devices.
 *
 * Wired at two seams: `passesTwoFactorGate` short-circuits to `true` (so the
 * NextAuth `authorize` gate admits any valid-password login), and
 * `POST /api/auth/2fa/start` returns `{ status: "ok" }` without sending a code.
 * Credential VALIDATION (bcrypt + email-verified + rate limit) is unaffected —
 * only the second factor is bypassed. Safety valve for when code-email delivery
 * is unreliable; flip back to unset/`true` to re-enable 2FA.
 */
export const TWO_FACTOR_ENABLED: boolean =
  process.env.TWO_FACTOR_ENABLED !== "false";
