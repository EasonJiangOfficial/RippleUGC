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

/*
 * HISTORY — there is deliberately no `canPostForUser` here any more.
 *
 * A user-level posting gate once hid scheduling behind a disabled "Schedule
 * Post (Coming Soon)" button while Meta `instagram_business_content_publish`
 * and TikTok `video.publish` were in App Review. Every one of those
 * permissions was approved, so the gate was reduced to a back-compat shim
 * whose entire body was `return true;` — which made the PlannerSlideout's
 * disabled arm unreachable dead code that still SHIPPED the words "Coming
 * Soon" to users. Owner directive 2026-08-08 ("in v2 remove coming soon from
 * everything") retired both: the shim and its one call site are gone.
 *
 * Read this before adding anything like it back. Posting is enabled for
 * everyone; provider selection (direct Meta/TikTok vs Post for Me) is decided
 * per CONNECTED ACCOUNT at OAuth-connect time and re-read from
 * `ConnectedAccount.provider` on every publish — see lib/providers/README.md.
 * A client-side role/email check is not how that decision is made, and a
 * disabled submit button with no explanation is exactly the dead end this
 * repo keeps having to delete.
 */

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
 * platforms suspend for. Owner decision 2026-07-12: VAs do warmups by hand
 * instead of a bot — see `lib/va/warmup-queue.ts` for the human replacement.
 *
 *   - backend: `isWarmupEligibleAccount` returns false while this flag is
 *     off, so the creation route never marks a post warmup-scheduled.
 *   - API: the auto-warmup enable route rejects while this is false.
 *   - UI: the per-account toggle is greyed out; the /engagement page
 *     redirects to the dashboard.
 *
 * Tier B cleanup (this commit) went further and DELETED the bot engine
 * (`lib/engagement/warmup-bot.ts`, `fingerprint.ts`, `humanize.ts`,
 * `instagram-bot.ts`, `tiktok-bot.ts`, `comments.ts`), the engagement worker
 * + its BullMQ consumer, and every route that only existed to feed the bot
 * (`/api/engagement/warmup*`, `/api/accounts/[id]/engagement`,
 * `/api/accounts/[id]/proxy`, `/api/engagement/session(s)`,
 * `/api/engagement/link-popup`). Flipping this flag back to `true` no
 * longer restores the feature by itself — restoring the bot now requires
 * reverting the Tier B strip commit (or re-implementing the engine) IN
 * ADDITION to flipping this flag. Schema fields (`autoWarmup`, `proxyUrl`,
 * `fingerprintSeed`, `recordWarmup`, `warmupScheduled`, `recordingUrl`) were
 * deliberately left in place so a revert has somewhere to write.
 */
export const WARMUP_FEATURE_ENABLED: boolean =
  process.env.WARMUP_FEATURE_ENABLED === "true";

/**
 * Stripe Connect creator payouts are now controlled by a DB-backed admin toggle
 * (`SiteSettings.stripeConnectEnabled`, default ON) rather than an env flag —
 * read it via `getStripeConnectEnabled()` from `@/lib/site-settings`. The old
 * `STRIPE_CONNECT_ENABLED` env const was removed (owner requirement) so no code
 * path depends on `process.env.STRIPE_CONNECT_ENABLED` anymore.
 */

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
 * Inspiration Ask agent (OpenAI Responses RAG chat) master kill-switch —
 * owner decision 2026-07-11 (originally for Claude CLI subscription quota;
 * 2026-07-27 Ask moved to metered OpenAI `gpt-4o-mini` + optional
 * `web_search`; 2026-07-31 moved again to `gpt-5.6-luna` @
 * `reasoning: { effort: "max" }` — owner: "for the research agent use gpt
 * 5.6 luna on max" — this flag still kills the feature at both seams).
 *
 * Lives here (not in worker/) so `app/api/inspiration/ask/route.ts` can
 * import it directly — the repo rule is "never import worker code into the
 * Next.js app", and this file is the shared, both-sides-safe home for
 * exactly that kind of flag (see WARMUP_FEATURE_ENABLED above for the same
 * pattern).
 *
 * Wired at two seams so the feature fails FAST instead of silently:
 *   - API: `POST /api/inspiration/ask` returns 503 before creating a
 *     TrendAskQuery row or enqueueing a job — no orphaned "pending" rows
 *     that spin forever waiting for a worker that will never answer them.
 *   - worker: `worker/inspiration-ask.ts`'s job processor short-circuits
 *     (logs once, returns) without touching Prisma or calling OpenAI — a
 *     second guard in case a job was already queued before this flag
 *     flipped on, or enqueued by a client racing the 503.
 *
 * Flip to `true` to kill the feature; leave `false` for normal operation.
 */
export const INSPIRATION_ASK_DISABLED: boolean = false;

/**
 * Client mirror for referral nav visibility. The page and APIs still gate on
 * {@link REFERRAL_PROGRAM_ENABLED} plus the admin toggle via
 * `isReferralProgramActive()`.
 */
export const NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED: boolean =
  process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true";

