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
 * Warm-up / engagement browser-bot automation.
 *
 * SHELVED (2026-06): the headless-browser engagement bot (likes / follows /
 * comments / views via Patchright Chromium) is the highest account-ban-risk
 * surface in the product — exactly the "inauthentic automated behavior"
 * platforms suspend for. It is turned OFF end-to-end while we reassess:
 *   - backend: `isWarmupEligibleAccount` returns false, so neither the
 *     creation route marks a post warmup-scheduled nor the worker enqueues
 *     any warmup session — even for accounts that previously enabled it.
 *   - API: the enable + manual-trigger routes reject while this is false.
 *   - UI: the per-account toggle is greyed out; the /engagement page already
 *     redirects to the dashboard.
 *
 * Flip to `true` (or unset the env override) to fully restore the feature —
 * no other code change is needed for the backend path.
 */
export const WARMUP_FEATURE_ENABLED: boolean =
  process.env.WARMUP_FEATURE_ENABLED === "true";

/**
 * Stripe Connect creator payouts. Default OFF until the platform Connect
 * profile is activated and the full test-mode flow is verified.
 */
export const STRIPE_CONNECT_ENABLED: boolean =
  process.env.STRIPE_CONNECT_ENABLED === "true";

/**
 * Financial Connections balance retrieval for the brand funding source
 * (pre-cycle funds check). Default OFF. Keep it off until the Stripe Financial
 * Connections product registration is COMPLETE in live mode — otherwise adding
 * the `balances` permission to the SetupIntent makes bank-connect fail with
 * "… cannot request the ['balances'] permissions … without first activating
 * this product". When ON, new/reconnected banks grant the `balances`
 * permission and the payments UI shows a snapshot balance + low-funds warning
 * before a brand closes a pay cycle. Costs per Stripe FC retrieval, so the UI
 * prefetches on connect and refreshes only on explicit user action.
 */
export const STRIPE_FC_BALANCES_ENABLED: boolean =
  process.env.STRIPE_FC_BALANCES_ENABLED === "true";

/**
 * Payday-morning view refresh. ON by default (owner-requested) — a daily cron
 * re-syncs creator analytics for brands whose pay cycle pays TODAY, so payouts
 * close on fresh numbers. This is a TARGETED re-enable of automated scraping
 * (paydays only, only that brand's roster), distinct from the global daily
 * auto-view-sync which stays off. Set `PAYDAY_VIEW_REFRESH_ENABLED=false` to
 * kill it (e.g. if scraping cost spikes).
 */
export const PAYDAY_VIEW_REFRESH_ENABLED: boolean =
  process.env.PAYDAY_VIEW_REFRESH_ENABLED !== "false";

/**
 * Sapient "Video Feedback" (brain-response scoring) creator feature. Default
 * OFF — needs a real `SAPIENT_API_KEY` (the host is www.thesapientcompany.com)
 * and the gating tier wired up. When OFF the page 404s and no scan can be
 * submitted. The scoring lib (lib/sapient/*) is pure + always safe to import.
 */
export const SAPIENT_FEEDBACK_ENABLED: boolean =
  process.env.SAPIENT_FEEDBACK_ENABLED === "true";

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


/**
 * Refresh system Phase 3 — read inspiration sources via CampaignRefreshLink
 * instead of InspirationSource. Phase 5 — defaults ON; set REFRESH_READ_FROM_TARGETS=false to rollback.
 */
export const REFRESH_READ_FROM_TARGETS: boolean =
  process.env.REFRESH_READ_FROM_TARGETS !== "false";

/**
 * Native creator referral program. Default OFF until admin enables in
 * Referrals settings and attribution/payout flows are verified in test mode.
 */
export const REFERRAL_PROGRAM_ENABLED: boolean =
  process.env.REFERRAL_PROGRAM_ENABLED === "true";

/**
 * Client mirror for referral nav visibility. The page and APIs still gate on
 * {@link REFERRAL_PROGRAM_ENABLED} plus the admin toggle via
 * `isReferralProgramActive()`.
 */
export const NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED: boolean =
  process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true";

