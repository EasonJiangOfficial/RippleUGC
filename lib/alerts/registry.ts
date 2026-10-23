/**
 * Registry of valid alert sources + codes for SystemAlert.
 *
 * Why a registry instead of free-form strings: source-string drift was a
 * codex-review finding. If every catch site invents its own source label,
 * the admin filter dropdown fills with near-duplicates ("worker/popular-creator-enrich"
 * vs "popular-creator-enrich-worker") and dedup-by-fingerprint stops
 * collapsing the same error from the same code path.
 *
 * Adding a new source / code:
 *   1. Add the key here (as a `const`-asserted literal).
 *   2. Import that literal at the call site:
 *        recordAlert({ source: ALERT_SOURCES.POPULAR_CREATOR_ENRICH, code: ALERT_CODES.ASR_FAILED, ... })
 *   3. TypeScript will narrow the type — typos surface at compile time.
 */

export const ALERT_SOURCES = {
  // Workers — keyed by their worker/<name>.ts file
  PUBLISH_POST: "worker/publish-post",
  POPULAR_CREATOR_ENRICH: "worker/popular-creator-enrich",
  POPULAR_CREATOR_DAILY_SYNC: "worker/popular-creator-daily-sync",
  MEDIA_URL_BACKFILL: "worker/media-url-backfill",
  VIDEO_MIRROR: "worker/video-mirror",
  POPULAR_CREATOR_METRIC_REFRESH: "worker/popular-creator-metric-refresh",
  FORMAT_DISCOVER: "worker/format-discover",
  TREND_INGEST: "worker/trend-ingest",
  TREND_ENRICH: "worker/trend-enrich",
  INSPIRATION_ASK: "worker/inspiration-ask",
  SCRAPE_CREATOR: "worker/scrape-creator",
  ENGAGEMENT: "worker/engagement",
  WARMUP: "worker/warmup",
  POST_REMINDER: "worker/post-reminder",
  DRIVE_WATCH: "worker/drive-watch",
  STRIPE_CONNECT_PAYOUTS: "worker/stripe-connect-payouts",
  WISE_BATCH_PAYOUTS: "worker/wise-batch-payouts",
  WORKER_PROCESS: "worker/process",
  MATCH_VIDEOS: "worker/match-videos",
  ALERT_WEBHOOK_DISPATCH: "worker/alert-webhook-dispatch",
  EXAMPLE_VIDEO: "worker/example-video",
  EMAIL_OUTBOX: "worker/email-outbox",
  LESSON_TRANSCODE: "worker/lesson-transcode",
  // Cron jobs (run inside the worker process)
  CRON_TOKEN_REFRESH: "cron/token-refresh",
  CRON_TOKEN_EXPIRY_ALERTS: "cron/token-expiry-alerts",
  CRON_TRIAL_END_ALERTS: "cron/trial-end-alerts",
  CRON_INSPIRATION_REFRESH: "cron/inspiration-refresh",
  CRON_BRAND_INSPIRATION_RECONCILER: "cron/brand-inspiration-reconciler",
  CRON_ALERT_CLEANUP: "cron/alert-cleanup",
  CRON_REFERRAL_WITHDRAWAL_RECONCILE: "cron/referral-withdrawal-reconcile",
  API_REFERRAL_WITHDRAWAL: "api/referral-withdrawal",
  // Pasted-reference attach (lib/posts/reference-from-url.ts, behind
  // app/api/posts/[id]/reference-video/from-url). This path runs an INLINE,
  // metered single-post scrape on Vercel with no fallback rung, and until
  // 2026-07-30 it failed COMPLETELY silently: the route returned 422 with the
  // scraper's message and recorded nothing — no alert, not even a
  // console.error — so "is this a billing 402, a dead provider, or a deleted
  // post?" could only be answered by reproducing it live against a metered
  // API. Alerts here are deduped per (platform, failure mode) rather than per
  // URL, so a provider outage is ONE row no matter how many users paste.
  API_REFERENCE_ATTACH: "api/reference-attach",
  CRON_STRIPE_RECONCILIATION: "cron/stripe-reconciliation",
  CRON_SUBSCRIPTION_PRICE_RESTORE: "cron/subscription-price-restore",
  // Discord trending-drops (tmp/PLAN-discord-trending-drops.md, U7) — the
  // scheduled sweep, the resume sweep, and the per-delivery send job all
  // share this one source; `code` + `context` carry the specifics.
  CRON_DISCORD_TREND_DROP: "cron/discord-trend-drop",
  // Discord private-channel provisioning sweep (worker/discord-member-
  // provision.ts, every 10 minutes). Until 2026-08-15 this source did not
  // exist at all (`git grep -c recordAlert -- lib/discord/` was zero) — a
  // revoked bot token made the sweep stop cold with an EMPTY summary
  // (seen/provisioned/failed/departed all 0), and worker/index.ts only logs
  // when one of those is non-zero, so the failure was PERFECTLY SILENT while
  // new creators got no channels and the E-2 overwrite-repair rotation
  // stopped running too. See DISCORD_MEMBER_PROVISION_SWEEP_FAILED below.
  DISCORD_MEMBER_PROVISION: "worker/discord-member-provision",
  // Discord guild health sweep (worker/discord-health.ts). Until this
  // source existed, runDiscordHealthChecks had exactly one caller: an
  // admin click. A dead invite or missing category stayed silent.
  CRON_DISCORD_HEALTH: "cron/discord-health",
  CRON_HEALTH_ALERT_DIGEST: "cron/health-alert-digest",
  CRON_CAPACITY_CHECK: "cron/capacity-check",
  CRON_CREATOR_TREND_ALERTS: "cron/creator-trend-alerts",
  CRON_EDITOR_TREND_ALERTS: "cron/editor-trend-alerts",
  // Editing-marketplace release reconciler (lib/alerts/editor-releases.ts),
  // folded into the existing 5-minute edit-request timeout sweep. Owner,
  // 2026-08-15: "if theres an editor thats cancelling a lot of jobs I should get
  // notified". Emits AND resolves per editor from the SAME rolling-window query,
  // never from "did anything happen this tick".
  CRON_EDITOR_RELEASE_ALERTS: "cron/editor-release-alerts",
  CRON_VA_TREND_ALERTS: "cron/va-trend-alerts",
  CRON_CAMPAIGN_PACE_ALERTS: "cron/campaign-pace-alerts",
  CRON_CREATOR_PERFORMANCE_EMAILS: "cron/creator-performance-emails",
  CRON_POST_MILESTONE_EMAILS: "cron/post-milestone-emails",
  // TOMBSTONE (2026-08-14): CRON_EDITOR_JOB_DIGEST lived here. The batched
  // digest (worker/editor-job-digest.ts) was replaced by a per-job email
  // (worker/editor-job-notify.ts, owner: "an email for every job") whose cron
  // uses the generic ALERT_SOURCES.WORKER_PROCESS on failure — the same
  // 5-minute-cadence pattern its sibling housekeeping sweeps already use, none
  // of which have a dedicated source either.
  CRON_AUTO_PAY_CYCLES: "cron/auto-pay-cycles",
  CRON_PAYDAY_VIEW_REFRESH: "cron/payday-view-refresh",
  CRON_SAPIENT_POLL_SWEEP: "cron/sapient-poll-sweep",
  CRON_STRIPE_CONNECT_PAYOUTS: "cron/stripe-connect-payouts",
  CRON_WISE_BATCH_PAYOUTS: "cron/wise-batch-payouts",
  // Editor-pool stale sweep (lib/editor/stale-nudge.ts): claimed >6h nudges the
  // editor, unclaimed >2h alerts an admin that the pool is not being drained.
  CRON_EDITOR_POOL_STALE_SWEEP: "cron/editor-pool-stale-sweep",
  // The Discord half of "may this editor be paid?" (lib/editor/onboarding.ts's
  // `noteEditorDiscordGateConfig`, fired from the two surfaces that read the
  // gate). NOT a worker: this condition is only ever observed on an editor's
  // own page load, so there is no sweep to hang it off. See
  // EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED below for why it had to exist at all.
  EDITOR_PAYOUT_DISCORD_GATE: "editor/payout-discord-gate",
  // their VA-tz day end and alerts admin per creator when the backlog builds.
  // Overdue-SCHEDULED recovery sweep (worker/index.ts, every 60s;
  // lib/posts/recover-scheduled.ts) — surfaces posts stranded past the
  // auto-publish window + genuinely-abandoned videoless shells.
  CRON_SCHEDULED_RECOVERY: "cron/scheduled-recovery",
  // Target-less Drive-shell recovery sweep (worker/index.ts, every 60s;
  // lib/drive/recover-targetless-shells.ts) — heals Drive-imported
  // ScheduledPosts that landed with a Video but zero PostTargets. Hardened
  // 2026-07-29 after a review found it could auto-publish arbitrarily stale
  // content and silently delete a user's S3 object + Video on rows the
  // repo's abandoned-shell policy protects; every non-recoverable branch now
  // alerts through this source instead of running silently.
  CRON_DRIVE_TARGETLESS_RECOVERY: "cron/drive-targetless-recovery",
  // Ripple V2 staff-Sheet handoff recovery sweep (worker/index.ts, every 60s;
  // lib/sheets/handoff-recovery.ts). Owner decision D6 (2026-08-03) requires
  // stale-Sheet-row alerting to ship WITH the handoff, because spec Q10 traded
  // customer-facing transparency away IN EXCHANGE for internal alerting: the
  // customer is never told a human is involved, so the ONLY signal that a
  // handed-off post never reached the Sheet is this source.
  CRON_SHEET_HANDOFF_RECOVERY: "cron/sheet-handoff-recovery",
  // Ripple V2 staff-Sheet WRITE-BACK sweep (worker/index.ts, every 60s;
  // lib/sheets/handoff-writeback.ts) — the RETURN leg of the same handoff.
  // Deliberately a SEPARATE source from the recovery sweep above even though
  // both run inside the same cron lock: they own DISJOINT row sets
  // (SHEET_PENDING vs SHEET_WRITTEN) and each resolves its own incidents when
  // its set empties. Sharing one source would make either sweep's "all clear"
  // close the other's open incident on the very next tick, so a genuinely
  // stuck row would flap resolved/reopened forever instead of staying visible.
  CRON_SHEET_HANDOFF_WRITEBACK: "cron/sheet-handoff-writeback",
  // Partner scrape refresh for boosted / partner-managed handles
  // (worker/partner-analytics-refresh.ts). CONFIG vs handle-unknown are
  // different remediations — do not collapse them.
  CRON_PARTNER_ANALYTICS: "cron/partner-analytics",
  // Escrow epic (U7) — daily reconciliation job (worker/escrow-reconcile.ts):
  // internal ledger-vs-cache invariant sweep, Ripple-treasury-vs-ledger drift
  // check, and stale-OPEN-reservation hygiene. Read-only — alerts only, never
  // mutates ledger state.
  CRON_ESCROW_RECONCILE: "cron/escrow-reconcile",
  // Cycle payout maturity window — nightly sweep (worker/index.ts) that
  // recomputes the delta for PENDING PayCycleMaturitySettlement rows whose
  // windowEndsAt has passed and flips them to READY/SKIPPED. Read + persist
  // only — never moves money.
  CRON_MATURITY_SETTLEMENT: "cron/maturity-settlement",
  // Cycle payout maturity window — the brand-confirm settle action itself
  // (lib/pay-cycle-service.ts's settleCycleMaturity, called from
  // app/api/brand/pay-cycles/[id]/maturity-settle). Mirrors ESCROW_CYCLE_CLOSE's
  // role for closePayCycle: files the MATURITY_SETTLEMENT_HELD warning when the
  // escrow gate can't cover the recomputed top-up. Distinct from the CRON_*
  // source above because this fires from a synchronous, brand-triggered action,
  // never from the nightly sweep.
  PAY_CYCLE_MATURITY_SETTLE: "pay-cycle/maturity-settle",
  // `refundUnplaceableScheduledPost` (lib/scheduling/hooks.ts) — the
  // compensating credit REFUND for a post that was charged but reached no
  // publish rail. Shared library code, not one worker or one API route (all
  // six ScheduledPost creators route through it), so it gets its own
  // domain-scoped source rather than borrowing API_POSTS_CREATE and
  // mislabeling a Drive-import or Ultra-drop refund as a POST /api/posts one.
  SCHEDULING_REFUND: "scheduling/refund",
  // Manual Wise "Pay Now" lane (app/api/brand/payments/[id]/payout/wise). Records
  // the SAME Wise-funding failure codes as the worker batch lane, but under an api/
  // source so ops can tell an operator-triggered Pay-Now apart from the auto-batch.
  API_BRAND_WISE_PAYOUT: "api/brand/wise-payout",
  // Brand-triggered PayPal payout lanes (app/api/brand/payments/[id]/payout/paypal
  // and the brand-credential half of the maturity sibling). The PayPal twin of
  // API_BRAND_WISE_PAYOUT: money moving from the BRAND'S own PayPal account on an
  // operator's click, so it is filed apart from ESCROW_DISBURSEMENT, which means
  // Ripple's own treasury.
  API_BRAND_PAYPAL_PAYOUT: "api/brand/paypal-payout",
  // Wise notifications endpoint (app/api/webhooks/wise). Post-CONFIRM reversals and
  // payout-failure/refund events that need operator/brand attention are filed here.
  API_WISE_WEBHOOK: "api/wise/webhook",
  // API routes — only the ones we actively wrap with withRouteAlerts
  API_STRIPE_WEBHOOK: "api/stripe/webhook",
  API_STRIPE_CHECKOUT: "api/stripe/checkout",
  /** Hyper Credits top-up purchase (app/api/credits/topup). */
  API_CREDITS_TOPUP: "api/credits/topup",
  API_OAUTH_INSTAGRAM: "api/oauth/instagram/callback",
  API_OAUTH_TIKTOK: "api/oauth/tiktok/callback",
  API_OAUTH_YOUTUBE: "api/oauth/youtube/callback",
  API_POSTS_CREATE: "api/posts (POST)",
  API_POSTS_UPDATE: "api/posts/[id] (PATCH)",
  // Cross-table transcript cache + ASR daily budget gate (lib/transcribe-budget.ts),
  // wired into POST /api/transcribe. Distinct from PROVIDER_GROQ (genuine ASR
  // call failures) — this source is specifically the cost-guard denial path.
  API_TRANSCRIBE: "api/transcribe",
  API_ADMIN_INSPIRATION_DISCOVER_FORMATS: "api/admin/inspiration/discover-formats",
  API_ADMIN_INSPIRATION_SYNC_POPULAR_CREATORS: "api/admin/inspiration/sync-popular-creators",
  // legacy PRO/MAX Stripe subscription; cancel failures are alerted here.
  API_RESEND_WEBHOOK: "api/resend/webhook",
  // Escrow epic (U6) — the admin break-glass manual ledger adjustment tool
  // (POST /api/admin/escrow/[brandId]/adjust). Every successful adjustment
  // files an alert here (not just failures) — spec §4.4 requires "every
  // adjustment alerts + is logged", since this is the one path that can move
  // an escrow balance without a Stripe/Wise/PayPal event behind it.
  API_ADMIN_ESCROW_ADJUST: "api/admin/escrow/[brandId]/adjust",
  // U6 fast-follow (H12) — the second-approver workflow. An APPROVED
  // proposal alerts through the SAME code as a direct adjustment
  // (ESCROW_MANUAL_ADJUSTMENT, below) since it results in the exact same
  // kind of ledger write; this source distinguishes "came from a proposal"
  // in the alert feed's source column.
  API_ADMIN_ESCROW_PROPOSAL_APPROVE: "api/admin/escrow/proposals/[proposalId]/approve",
  // Freeze/unfreeze admin actions (drill-in page).
  API_ADMIN_ESCROW_FREEZE: "api/admin/escrow/[brandId]/freeze",
  API_ADMIN_ESCROW_UNFREEZE: "api/admin/escrow/[brandId]/unfreeze",
  // A campaign transitions NORMAL -> BOOSTED (lib/plan/boosted-campaign-billing.ts's
  // boostCampaign) — the ops signal audit 2.4 flags as missing: staff had no
  // way to learn a creator boosted (or re-boosted, or self-attested the
  // partner call) other than stumbling on it in the admin list.
  API_CAMPAIGN_BOOST: "api/campaigns/[id]/boost",
  // A campaign is ARCHIVED (lib/campaign-archive.ts). NOT a route source on
  // purpose: the same write has two entry points — the creator's own
  // `POST /api/campaigns/[id]/archive` and the downgrade reconcile — and an
  // alert whose source depended on which one fired would split one failure mode
  // across two rows in the feed.
  INTERNAL_CAMPAIGN_ARCHIVE: "internal/campaign-archive",
  // The sweep that takes an ARCHIVED deal's rows back out of the staff Sheet
  // (lib/sheets/handoff-recovery.ts, retractArchivedCampaignHandoffs).
  CRON_SHEET_ARCHIVED_RETRACTION: "cron/sheet-archived-retraction",
  // Escrow epic U2 (deposit lifecycle). Not in the spec's U1-U8 unit table as
  // an explicit "owner" of lib/alerts/registry.ts (that's U6's path per the
  // unit table), but U2's own acceptance criteria ("R01 ... alerts") need a
  // source/codes that don't exist yet. Added here as a minimal, additive
  // deviation — flagged in the U2 build report.
  API_BRAND_ESCROW_DEPOSIT: "api/brand/escrow/deposit",
  // External provider integrations called from inside library code
  PROVIDER_POST_FOR_ME: "provider/post-for-me",
  PROVIDER_GROQ: "provider/groq",
  PROVIDER_OPENAI: "provider/openai",
  // Internal subsystems
  INTERNAL_NOTIFICATIONS: "internal/notifications",
  INTERNAL_ALERTS: "internal/alerts",
  INTERNAL_PLAN_SYNC: "internal/plan-sync",
  // Escrow epic (U3, spec §3.3/§4.5) — fired directly from closePayCycle's
  // escrow branch (lib/pay-cycle-service.ts), mirroring how STRIPE_CONNECT_PAYOUTS
  // / WISE_BATCH_PAYOUTS above are reused from the SAME call site rather than a
  // worker file. Only ever fires for an escrow-enabled brand (User.escrowEnabled).
  ESCROW_CYCLE_CLOSE: "escrow/cycle-close",
  // Anti-trial-recycle enforcement (lib/connected-account/trial-fingerprint.ts).
  // Platform-agnostic (called from every OAuth callback), so it gets its own
  // subsystem source rather than borrowing a per-platform OAuth source.
  INTERNAL_TRIAL_RECYCLE: "internal/trial-recycle",
  // Anomaly detector (Phase C) — lib/alerts/anomaly-check.ts records
  // influx/spike/outage anomalies under this source.
  INTERNAL_ANOMALY: "internal/anomaly",
  // Client-side observability — automatic browser error capture, ingested via
  // app/api/client-errors/route.ts. CLIENT_RUNTIME = window.onerror /
  // window.onunhandledrejection (components/observability/ClientErrorReporter.tsx);
  // CLIENT_RENDER = React render crashes caught by the App Router error
  // boundaries (app/error.tsx, app/global-error.tsx).
  CLIENT_RUNTIME: "client/runtime",
  CLIENT_RENDER: "client/render",
  // Escrow epic (U4) — the disbursement router (lib/escrow/disburse.ts +
  // worker/escrow-disburse.ts) that pays creators out of Ripple-held
  // balances for escrow-enabled brands.
  ESCROW_DISBURSEMENT: "escrow/disbursement",
  // Boosted posting status sync (lib/swello/status-sync.ts): what the posting
  // partner reports back about posts Ripple scheduled there.
  SWELLO_STATUS_SYNC: "swello/status-sync",
  // Boosted cancellations at the posting partner (lib/swello/remote-cancellation.ts).
  SWELLO_CANCELLATION: "swello/cancellation",
  // Boosted sends whose answer was lost (lib/swello/unknown-schedule-reconciliation.ts).
  SWELLO_RECONCILIATION: "swello/reconciliation",
} as const;

export type AlertSource = (typeof ALERT_SOURCES)[keyof typeof ALERT_SOURCES];

/**
 * Code identifies the specific failure mode within a source. Keep codes
 * generic enough that the same code can group multiple specific errors
 * (the human-readable `message` carries the runtime detail).
 *
 * If you find yourself writing two near-identical codes ("ASR_TIMEOUT"
 * + "ASR_TIMEOUT_LONG"), pick one and let `context` carry the
 * difference.
 */
export const ALERT_CODES = {
  // Discord member provisioning sweep (worker/discord-member-provision.ts).
  // ONE code for the whole sweep: a stopped tick, a thrown tick and a
  // never-configured production runtime all mean the same thing to an operator
  // ("nobody is getting channels or roles right now"), and `context` carries
  // which. Splitting it would only make the same outage dedupe into three rows.
  // Publish worker
  PUBLISH_FAILED: "PUBLISH_FAILED",
  PUBLISH_TOKEN_REFRESH_FAILED: "PUBLISH_TOKEN_REFRESH_FAILED",
  // RESERVED — no call site (verified 2026-08-22). The publish worker files
  // PUBLISH_FAILED for both of these today. Kept so a future split of that
  // catch-all does not have to re-mint the names.
  PUBLISH_VIDEO_MISSING: "PUBLISH_VIDEO_MISSING",
  PUBLISH_PROVIDER_INELIGIBLE: "PUBLISH_PROVIDER_INELIGIBLE",
  // The post went live and providerPostId was stored, but minting its
  // PlatformPost row failed (lib/sync/track-published-post.ts). NOT a publish
  // failure — the post is on the platform. The consequence is silent: without
  // that row the post gets no view-count or earnings tracking at all. Every
  // caller treats tracking as best-effort and swallows the throw, so this
  // alert is the only durable signal. Reconcile with
  // scripts/backfill-platform-post-mints.ts.
  PUBLISH_PLATFORM_POST_MINT_FAILED: "PUBLISH_PLATFORM_POST_MINT_FAILED",
  // Generic worker
  WORKER_UNHANDLED_ERROR: "WORKER_UNHANDLED_ERROR",
  WORKER_STALLED: "WORKER_STALLED",
  WORKER_JOB_FAILED: "WORKER_JOB_FAILED",
  // Enrichment
  // Speech-to-text (Groq) failures. Renamed from DEEPGRAM_FAILED when the
  // transcription stack consolidated onto Groq — historical SystemAlert rows
  // keep the old string; only newly-recorded alerts use this code.
  ASR_FAILED: "ASR_FAILED",
  // The shared daily ASR minutes budget (lib/inspiration/asr-budget.ts) is
  // fully spent — lib/transcribe-budget.ts's reserveTranscriptionBudget threw
  // AsrBudgetExhaustedError. Cost-guard denial, NOT a provider failure: fires
  // at most once per UTC day (Redis SET NX EX dedupe). `context` carries
  // { spentMinutes, limitMinutes, retryAt }.
  ASR_BUDGET_EXHAUSTED: "ASR_BUDGET_EXHAUSTED",
  OPENAI_FAILED: "OPENAI_FAILED",
  // RESERVED — no call site (verified 2026-08-22). Embedding failures ride
  // OPENAI_FAILED / ENRICHMENT_BATCH_FAILED.
  EMBEDDING_FAILED: "EMBEDDING_FAILED",
  ENRICHMENT_BATCH_FAILED: "ENRICHMENT_BATCH_FAILED",
  // A SINGLE video was classified TERMINAL by lib/inspiration/enrich-error-
  // classifier.ts and flipped to `unEnrichable = true` — it will never be
  // re-picked, so without this alert the row disappears from the pipeline
  // silently. Now that enrichment is enqueued automatically from every
  // producer, "it silently never enriched" is exactly the failure mode nobody
  // would notice.
  //
  // DELIBERATELY FILED WITH NO entityType/entityId, unlike most per-row
  // conditions: computeFingerprint() folds those into the dedup hash, so an
  // entity-scoped alert would mint ONE SystemAlert ROW PER DEAD VIDEO. One
  // deleted creator can strand hundreds of rows in a single batch, which is
  // how a health signal becomes a flood nobody reads. Filing it unscoped
  // collapses every terminal row into ONE row whose `occurrenceCount` is the
  // magnitude and whose `recentOccurrences` ring buffer carries the last few
  // ids/reasons — plus lib/alerts/throttle.ts caps the write rate globally.
  // WARN, not ERROR: a permanently-unenrichable video is an expected steady-
  // state trickle (deleted posts, private accounts), not an outage.
  ENRICHMENT_ROW_UNENRICHABLE: "ENRICHMENT_ROW_UNENRICHABLE",
  // Scrape
  SCRAPE_FAILED: "SCRAPE_FAILED",
  SCRAPE_RATE_LIMITED: "SCRAPE_RATE_LIMITED",
  // HTTP 402 Payment Required from a metered scrape provider (RapidAPI): the
  // plan is exhausted or the subscription is unpaid.
  //
  // Why this is not SCRAPE_RATE_LIMITED: 402 is a BILLING condition. It never
  // clears on its own, no backoff helps, and every retry spends another
  // metered call that cannot succeed — the only fix is the account owner
  // topping up or upgrading the plan. Filed under "rate limited" it read as
  // routine throttling and was ignored for 422 occurrences while Instagram
  // scraping was, in fact, dead.
  //
  // Distinct from ASR_BUDGET_EXHAUSTED (our OWN self-imposed daily ceiling,
  // which resets tomorrow) — this one is the PROVIDER refusing to serve us.
  // Also distinct from SCRAPE_FAILED: nothing is wrong with the creator.
  SCRAPE_PROVIDER_PAYMENT_REQUIRED: "SCRAPE_PROVIDER_PAYMENT_REQUIRED",
  // yt-dlp pin staleness (worker/scrape.ts): the deliberately-pinned yt-dlp
  // release is older than the review threshold (release tags are dates, so
  // this is pure offline date math — no network call in the boot path).
  // WARN, not an outage: extraction may still work, but TikTok/IG web-API
  // churn makes a stale extractor the classic silent failure mode — the pin
  // was introduced precisely because a stale binary killed TikTok scraping
  // in prod. Fingerprint-deduped, so the daily re-check increments one row.
  YT_DLP_PIN_STALE: "YT_DLP_PIN_STALE",
  // Inspiration rotation (daily refresh coverage, PR-A): the stray-creator
  // rotation tick's per-run cap (SiteSettings.inspirationMaxScrapePerRun) was
  // fully consumed — some stray creators were NOT covered this tick. WARN,
  // not an outage: the next tick (oldest-lastScrapedAt-first) picks up the
  // remainder, but a persistently-saturated rotation means the cap needs
  // raising in admin SiteSettings. `context` carries cap/totalStrays/remaining.
  INSPIRATION_ROTATION_SATURATED: "INSPIRATION_ROTATION_SATURATED",
  // Inspiration-refresh same-day error-retry catch-up (inspiration-fix FIX 4,
  // lib/inspiration-error-retry.ts): the sub-job errored
  // INSPIRATION_ERROR_RETRY_MAX_ATTEMPTS times in a row on the SAME UTC day —
  // the bounded same-day catch-up gives up until tomorrow's due tick. WARN,
  // not an outage on its own (a single day's inspiration refresh is delayed,
  // not lost), but a persistent same-day failure streak needs an operator's
  // eyes. `context` carries the attempt count + the last failure's message.
  INSPIRATION_REFRESH_RETRY_EXHAUSTED: "INSPIRATION_REFRESH_RETRY_EXHAUSTED",
  // Niche trend ingestion (worker/trend-ingest.ts) has produced NOTHING for
  // longer than its staleness threshold — the SILENT-ZERO failure mode.
  //
  // Why this code has to exist at all: every layer below the fan-out is
  // best-effort by design. `discoverTikTokByHashtag` catches provider errors
  // and returns `[]`; `ingestNiche` collects per-hashtag failures into
  // `result.errors` and RESOLVES rather than throwing. So `withWorkerAlerts`
  // (which only fires on a THROW) sees a clean success on every tick, and the
  // job reports `discovered=0 created=0` into stdout that nobody reads. The
  // pipeline can therefore write zero rows for WEEKS while every dashboard
  // says the worker is healthy — which is exactly what happened: TrendVideo's
  // newest row sat at 2026-07-22 with no signal in the alert feed at all.
  //
  // The probe reads `max(TrendVideoMetric.capturedAt)`, NOT TrendVideo's own
  // timestamps, because lib/inspiration/ingest.ts is the ONLY writer of that
  // table — the admin corpus tool (POST /api/admin/inspiration/
  // seed-trend-from-creators) creates TrendVideo rows with no metric sample,
  // so a manual seed can never mask a dead cron.
  //
  // Severity escalates WARN → ERROR with staleness (recordAlert only ever
  // raises severity, never lowers it), and the fan-out calls `resolveAlert`
  // once ingestion recovers so a LATER stall reopens as a fresh incident
  // rather than deduping into the stale row. Deliberately NOT fired while the
  // TREND_INGEST_ENABLED=false kill switch is engaged: an intentional halt is
  // a deferral, not a failure. `context` carries { lastIngestAt, ageHours,
  // thresholdHours, niches }.
  TREND_INGEST_STALLED: "TREND_INGEST_STALLED",
  // Per-PLATFORM companion to TREND_INGEST_STALLED, entity-scoped to
  // { entityType: "platform", entityId: <Platform> }.
  //
  // TREND_INGEST_STALLED measures max(TrendVideoMetric.capturedAt) across the
  // WHOLE corpus, so one healthy platform hides every other one: with TikTok
  // discovery restored in #1096 and writing hourly, an Instagram leg that
  // silently returns zero forever reads as a perfectly fresh pipeline. Measured
  // 2026-07-26 in production — TIKTOK last sample 0.7h old, INSTAGRAM 1,924
  // TrendVideo rows and ZERO metric samples ever — and the global watchdog is
  // green.
  //
  // Fires ONLY when the corpus overall is fresh (an all-platform stall is the
  // global alert's job, not N duplicates of it) and ONLY for a platform that HAS
  // produced samples before. A platform that has never ingested is not a silent
  // regression — it is a documented, deliberate absence (Instagram discovery is
  // unwired; see lib/scrape/hashtag-discovery.ts's bottom-of-file probe
  // evidence) — and alerting on it every hour forever would be noise nobody can
  // action. `context` carries { platform, lastIngestAt, ageHours,
  // thresholdHours }.
  TREND_INGEST_PLATFORM_STALLED: "TREND_INGEST_PLATFORM_STALLED",
  // OAuth
  OAUTH_TOKEN_EXCHANGE_FAILED: "OAUTH_TOKEN_EXCHANGE_FAILED",
  // RESERVED — no production call site (verified 2026-08-22), but referenced by
  // lib/alerts/__tests__/wrappers.test.ts, so deleting it breaks the suite.
  OAUTH_CALLBACK_INVALID: "OAUTH_CALLBACK_INVALID",
  // Stripe webhook
  STRIPE_WEBHOOK_INVALID_SIGNATURE: "STRIPE_WEBHOOK_INVALID_SIGNATURE",
  STRIPE_WEBHOOK_HANDLER_FAILED: "STRIPE_WEBHOOK_HANDLER_FAILED",
  STRIPE_WEBHOOK_SECRET_MISSING: "STRIPE_WEBHOOK_SECRET_MISSING",
  STRIPE_MULTIPLE_USERS_PER_CUSTOMER: "STRIPE_MULTIPLE_USERS_PER_CUSTOMER",
  STRIPE_INVOICE_PAID_NO_SUBSCRIPTION: "STRIPE_INVOICE_PAID_NO_SUBSCRIPTION",
  STRIPE_UNMAPPED_PRICE_ID: "STRIPE_UNMAPPED_PRICE_ID",
  // The 2026-10-21 price restore found a subscription on a RETIRED V2 price
  // that it will never move by itself (it has a subscription schedule).
  STRIPE_PRICE_RESTORE_NEEDS_MANUAL: "STRIPE_PRICE_RESTORE_NEEDS_MANUAL",
  // B2 (refund/dispute visibility): a PLATFORM plan/portfolio charge was
  // refunded or disputed. Alert-first — no auto-downgrade — so an operator
  // reviews whether the user's paid access should be revoked. Entity-scoped
  // per user so it dedupes. Connect FUNDING disputes use a different path.
  STRIPE_PLAN_CHARGE_REVERSED: "STRIPE_PLAN_CHARGE_REVERSED",
  STRIPE_RECONCILIATION_DIVERGENCE: "STRIPE_RECONCILIATION_DIVERGENCE",
  STRIPE_RECONCILIATION_FETCH_FAILED: "STRIPE_RECONCILIATION_FETCH_FAILED",
  // Connect payout money-strand: a funded creator was flipped PENDING→INELIGIBLE
  // at transfer time because their payout account is no longer READY — the
  // brand's money was collected but won't move via Connect. Entity-scoped per
  // (cycle, creator) so it dedupes. Operator must reconcile (manual payout).
  STRIPE_PAYOUT_ACCOUNT_INELIGIBLE: "STRIPE_PAYOUT_ACCOUNT_INELIGIBLE",
  // Connect payout money-strand: a funded creator's transfer amount computed to
  // zero (or less) after ACH fees, so it was flipped PENDING→INELIGIBLE and never
  // sent. Same money-strand class as above, distinct failure mode.
  STRIPE_PAYOUT_ZERO_AMOUNT: "STRIPE_PAYOUT_ZERO_AMOUNT",
  // Connect prep failed AFTER a pay cycle's close tx already committed. The cycle
  // is CLOSED and its Payment rows were sentinel-stamped STRIPE_CONNECT inside
  // the close tx, but the follow-up prep (which creates the PayCycleFunding /
  // PayoutTransfer rows AND unlocks ineligible creators back to the legacy lane)
  // threw — so the whole cycle is payable by NEITHER lane until prep is re-run.
  // Entity-scoped per cycle. Operators must re-run prep or reconcile by hand.
  STRIPE_CONNECT_PREP_FAILED: "STRIPE_CONNECT_PREP_FAILED",
  // Strand-recovery sweep found a CLOSED cycle whose Payment rows are sentinel-
  // locked STRIPE_CONNECT but which has ZERO PayCycleFunding rows (prep never
  // committed — a throw the try/catch missed, or a process crash between the
  // close-commit and prep), WHILE Stripe Connect is DISABLED. The sweep does not
  // auto-recover when OFF (a re-prep would create transfers the fund job won't
  // fire, and unattended sentinel-unlock on a money seam is too risky) — an
  // operator must decide. Entity-scoped per cycle so it dedupes across ticks.
  STRIPE_CONNECT_STRAND_DETECTED: "STRIPE_CONNECT_STRAND_DETECTED",
  // Wise batch enqueue failed AFTER a WISE-routed pay cycle's close tx already
  // committed. The cycle is CLOSED and its Payment rows were sentinel-stamped WISE
  // inside the close tx, but the follow-up `wiseBatchPayoutQueue.add` threw — so no
  // batch job will run. Rows stay PENDING+WISE (still payable by the manual Wise
  // "Pay Now" lane by hand). The strand observer also catches this durably; we alert
  // at the source so an operator sees it immediately. Entity-scoped per cycle.
  WISE_BATCH_ENQUEUE_FAILED: "WISE_BATCH_ENQUEUE_FAILED",
  // Strand observer found a CLOSED cycle with Payment rows sentinel-stamped WISE
  // still PENDING past the threshold — the batch job never claimed them (enqueue
  // failure, a job that errored before claiming, OR a legitimately unfunded/short
  // balance the brand hasn't topped up). An operator/brand must reconcile: top up
  // the Wise balance and re-run, or pay by hand. Entity-scoped per cycle (dedupes
  // across hourly ticks).
  WISE_BATCH_STRAND_DETECTED: "WISE_BATCH_STRAND_DETECTED",
  // Codex F3(b) — the INVISIBLE strand: a Payment claimed SENT + provider=WISE but
  // with providerPayoutId still NULL past the threshold. This is a row whose Wise
  // transfer creation never persisted an id — a worker kill in the ~40s send window,
  // or a FAILED-persist tx that threw before the id was saved. Such a row is invisible
  // to resolveEligiblePayouts (PENDING/APPROVED only), the track backstop (needs
  // providerPayoutId not-null), and the strand observer (PENDING/APPROVED only), so it
  // would sit SENT forever with nobody paid and no signal. The sweep alerts (alert-only:
  // the Wise client can't cleanly look a transfer up by customerTransactionId to
  // re-drive) so an operator reconciles by hand. Entity-scoped per payment.
  WISE_BATCH_SENT_NO_TRANSFER_ID: "WISE_BATCH_SENT_NO_TRANSFER_ID",
  // The STUCK non-terminal strand: a Payment SENT + provider=WISE with its
  // providerPayoutId SET (transfer created) but whose Wise transfer is STILL in a
  // non-terminal state (incoming_payment_waiting / processing / funds_converted, or
  // any state that maps to neither CONFIRMED nor FAILED) more than 6h after send.
  // The Codex F3(a) pre-fund id persist means a worker kill BETWEEN the transferId
  // persist and fundTransfer leaves the transfer created-but-UNFUNDED — Wise reports
  // it incoming_payment_waiting, which maps back to SENT, so the track backstop
  // no-ops on it forever and the null-id sweep skips it (its id IS set). The creator
  // sits unpaid with NO operator signal until Wise itself expires/cancels the
  // transfer days later. The track backstop alerts (alert-only: money state must not
  // be guessed — no auto-fund/auto-cancel) so an operator funds/re-drives or cancels
  // it in Wise by hand. Entity-scoped per payment (dedupes across hourly ticks).
  WISE_BATCH_SENT_STUCK_NONTERMINAL: "WISE_BATCH_SENT_STUCK_NONTERMINAL",
  // Codex G2 — the Wise batch was queued but the admin `wisePayoutsEnabled` kill
  // switch was flipped OFF before the job ran. The batch sent NOTHING; the cycle's
  // rows stay provider=WISE PENDING (recoverable via the operator retry endpoint
  // once the switch is turned back on). Alert-only so an operator knows a queued
  // batch was intentionally halted. Entity-scoped per cycle.
  WISE_BATCH_KILLED_BY_SWITCH: "WISE_BATCH_KILLED_BY_SWITCH",
  // Escrow epic (U3, spec §3.3/§4.5) — an escrow-enabled brand's pay cycle close
  // recomputed a positive owed total that EscrowAccount.availableCents can't
  // cover (or the account is FROZEN / has never received a deposit). The cycle
  // is set to PayCycleStatus.HELD instead of CLOSED — no Payment rows minted,
  // no money moves. `context` carries { payCycleId, brandId, owedCents,
  // availableCents, shortfallCents, accountStatus }. ERROR, raised from WARN
  // (#1416 follow-up): the fix is the brand funding their balance, but until
  // someone does that the creators' money is stuck, and nothing re-closes a
  // HELD cycle automatically — so it must reach the health digest rather than
  // sit unemailed. Not CRITICAL (which emails per occurrence); see the call
  // site in lib/pay-cycle-service.ts. Entity-
  // scoped per cycle so a repeated still-short retry dedupes to one row that
  // just bumps occurrenceCount, and a later sufficient retry lets the NEXT
  // distinct incident (a different cycle) file its own row.
  ESCROW_CYCLE_HELD: "ESCROW_CYCLE_HELD",
  // Cycle payout maturity window — settleCycleMaturity's escrow gate
  // (evaluateMaturitySettlementGate) found a positive owedCents that the
  // brand's EscrowAccount can't cover (or the account is FROZEN / missing).
  // The settlement stays in its pre-settle status (no PayCycleMaturityPayment
  // rows minted, no money moves) so the brand can retry after funding.
  // `context` carries { payCycleId, settlementId, brandId, owedCents,
  // availableCents, shortfallCents, accountStatus }. ERROR for the same reason
  // as ESCROW_CYCLE_HELD (held money, no self-healing path), same
  // dedupe/occurrenceCount shape, entity-scoped per settlement.
  MATURITY_SETTLEMENT_HELD: "MATURITY_SETTLEMENT_HELD",
  // Codex G3(b) — a Wise transfer's FUNDING was DEFINITIVELY rejected: the fund
  // endpoint returned an explicit non-COMPLETED business status (e.g. REJECTED with
  // errorCode transfer.insufficient_funds). No money moved; the Payment is marked
  // FAILED and the creator is NOT told "on the way". `context` carries the Wise
  // errorCode + transferId. Recorded by BOTH lanes (worker source for the batch,
  // api/brand/wise-payout for the manual Pay-Now). Entity-scoped per payment.
  WISE_FUND_REJECTED: "WISE_FUND_REJECTED",
  // Codex G3(b) — a Wise transfer's funding outcome is INDETERMINATE: a network
  // error/timeout/5xx after the transfer was created (transferId persisted) left us
  // unable to confirm whether Wise moved the money. The row is LEFT SENT (never
  // guessed FAILED) so the hourly track backstop + the 6h stuck alert reconcile it.
  // Alert-only. Entity-scoped per payment.
  WISE_FUND_INDETERMINATE: "WISE_FUND_INDETERMINATE",
  // The PayPal twin of WISE_FUND_INDETERMINATE: a payout POST timed out, could
  // not be reached, returned 5xx, or came back 2xx-but-unreadable, so we cannot
  // tell whether PayPal accepted the batch — OR PayPal refused it as a duplicate
  // sender_batch_id, which proves an EARLIER attempt WAS accepted.
  //
  // Either way the row is LEFT SENT with providerStatus FUNDING_INDETERMINATE
  // (never guessed FAILED, never guessed PAID), no PAYOUT ledger entry is posted,
  // and no escrow reservation is released or reopened — so the cents can never
  // become spendable again for money that may already have left. Nothing
  // resolves this automatically: PayPal exposes no create-time ambiguity signal
  // and we may hold no batch id, so MANUAL RECONCILIATION is required against
  // sender_batch_id `ripple-{paymentId}`. Alert-only. Entity-scoped per payment.
  PAYPAL_SEND_INDETERMINATE: "PAYPAL_SEND_INDETERMINATE",
  // Codex G5(a) — a Wise reversal-class state (bounced_back / funds_refunded /
  // charged_back) arrived for a Payment that is ALREADY CONFIRMED. Wise can send
  // funds_refunded AFTER outgoing_payment_sent, so money we already showed the
  // creator as paid was returned. The status model for post-CONFIRM reversals is an
  // owner accounting decision, so this is ALERT-ONLY (no status mutation) + a brand
  // notification: manual remediation required. High-severity. Entity-scoped per payment.
  WISE_PAYOUT_REVERSED_POST_CONFIRM: "WISE_PAYOUT_REVERSED_POST_CONFIRM",
  // Codex G5(b) — a Wise transfers#payout-failure or transfers#refund event. We
  // locate the Payment by transferId when possible and alert + notify the brand with
  // NO status mutation (accounting decision belongs to the owner). Unmatched events
  // log + return cleanly. Entity-scoped per payment when matched.
  WISE_PAYOUT_FAILURE_EVENT: "WISE_PAYOUT_FAILURE_EVENT",
  // Codex F5(a) — a Connect cycle's funding failed PRE-DEBIT (no ACH debit ever
  // succeeded: no usable brand funding source, or the PaymentIntent came back
  // requires_payment_method/canceled). Its PENDING transfers were cancelled and
  // its sentinel-locked Payment rows were unlocked back to the legacy lane so the
  // cycle is payable by hand — no money moved via Connect. Entity-scoped per cycle.
  STRIPE_CONNECT_FUNDING_RELEASED: "STRIPE_CONNECT_FUNDING_RELEASED",
  // Codex F5(b) — a creator whose funded transfer was flipped INELIGIBLE at
  // transfer time (account not READY, funds already collected) became READY again
  // via account.updated; the transfer was re-armed PENDING so the next transfer
  // tick pays them via Connect. Entity-scoped per transfer.
  STRIPE_CONNECT_TRANSFER_REARMED: "STRIPE_CONNECT_TRANSFER_REARMED",
  // A user with a Stripe Connect payout account was deleted; the cascade removed
  // our ConnectedPayoutAccount row but the Stripe Express account still exists
  // (unmanaged). Operators must deactivate/deauthorize it in Stripe. Context
  // carries { userId, stripeAccountId, country }. Deletion is NOT blocked (#830).
  STRIPE_CONNECT_ACCOUNT_ORPHANED_ON_DELETE:
    "STRIPE_CONNECT_ACCOUNT_ORPHANED_ON_DELETE",
  // Codex G11(a) — a dispute (chargeback) landed on a brand's Connect FUNDING charge
  // whose cycle ALREADY has TRANSFERRED PayoutTransfer rows: creators were already
  // paid out of money the brand is now clawing back via its bank. We mark the funding
  // DISPUTED as before (unchanged) but the money is NOT reversed on the creators (a
  // brand-side liability). HIGH-severity alert so finance decides whether to recover
  // from the brand. Auto-resume/liability policy is a DEFERRED owner decision — this
  // is alert-only. `context` names the paymentIntent, cycle, and transferred count/amount.
  // Entity-scoped per cycle so it dedupes.
  STRIPE_CONNECT_FUNDING_DISPUTED_WITH_TRANSFERS:
    "STRIPE_CONNECT_FUNDING_DISPUTED_WITH_TRANSFERS",
  // F4 — a dispute (chargeback) landed on a brand's Connect FUNDING charge. This ALWAYS
  // fires now (the pre-H code only alerted when transfers had already been sent), so a
  // dispute that lands BEFORE any transfer — which silently flips the funding DISPUTED
  // and blocks every creator — is finally visible. The higher-severity
  // STRIPE_CONNECT_FUNDING_DISPUTED_WITH_TRANSFERS still fires additionally when money
  // already left the platform. Entity-scoped per cycle so it dedupes.
  STRIPE_CONNECT_FUNDING_DISPUTED: "STRIPE_CONNECT_FUNDING_DISPUTED",
  // F4 — a dispute RESOLUTION (charge.dispute.closed) on a brand's Connect FUNDING
  // charge. Previously unregistered → dropped at the default ack. Alert-only on
  // resolution (won/lost): auto-resuming blocked creators on a dispute-win is a DEFERRED
  // owner decision (ACH disputes are effectively final), so this just makes the outcome
  // observable. Entity-scoped per cycle.
  STRIPE_CONNECT_FUNDING_DISPUTE_CLOSED: "STRIPE_CONNECT_FUNDING_DISPUTE_CLOSED",
  // F3 (supersedes Codex G11(b)) — a charge.refunded event mapped to a brand Connect
  // FUNDING charge (matched by the funding's stripePaymentIntentId). The brand's ACH
  // debit was reversed. Unlike the prior alert-only behaviour, this now ATOMICALLY moves
  // the funding to PayCycleFundingStatus.REFUNDED AND halts every UNSENT transfer
  // (PENDING + re-armable INELIGIBLE → FAILED) so no creator is paid from clawed-back
  // platform funds. Already-SENT transfers are NOT reversed (brand-side liability, per
  // the owner's alert-only-reversals decision). `context` carries the halted count.
  // Entity-scoped per cycle.
  STRIPE_CONNECT_FUNDING_REFUNDED: "STRIPE_CONNECT_FUNDING_REFUNDED",
  // Codex G11(c) — a transfer.reversed lifecycle event flipped a PayoutTransfer to
  // REVERSED / payoutStatus FAILED (existing bookkeeping, unchanged). Previously this
  // moved money-state with NO signal. Now we ALSO alert so an operator sees a reversed
  // creator transfer. `context` carries the transferId, payment (cycle+creator), and
  // amount. Entity-scoped per transfer.
  STRIPE_CONNECT_TRANSFER_REVERSED: "STRIPE_CONNECT_TRANSFER_REVERSED",
  // P-4 — the admin Stripe Connect kill switch was flipped OFF in the ~30s window AFTER a
  // payout row was durably claimed (PROCESSING) and passed the pre-send funding/route gates
  // but BEFORE createTransfer. The final send gate re-reads the toggle FRESH and, on OFF,
  // reverts the claim PROCESSING→PENDING (money untouched, nothing sent) so it resumes when
  // Connect is re-enabled — mirrors the Wise WISE_BATCH_KILLED_BY_SWITCH idiom. Alert-only so
  // an operator knows a fully-gated transfer was intentionally halted. Entity-scoped per row.
  STRIPE_CONNECT_KILLED_BY_SWITCH: "STRIPE_CONNECT_KILLED_BY_SWITCH",
  // Codex D6 — a referral withdrawal's transfers.create hit an INDETERMINATE Stripe
  // error (the transfer may or may not have been created). The withdrawal is HELD in
  // PROCESSING (never marked FAILED / commissions never released) so the reconciler can
  // adopt-or-fail against Stripe by transfer_group — a blind fail-then-retry would
  // double-pay. Entity-scoped per withdrawal.
  REFERRAL_WITHDRAWAL_INDETERMINATE_HELD:
    "REFERRAL_WITHDRAWAL_INDETERMINATE_HELD",
  // Plan sync (lib/plan.ts syncPlanFromStripe)
  PLAN_SYNC_FAILED: "PLAN_SYNC_FAILED",
  // Stripe checkout
  STRIPE_CHECKOUT_FAILED: "STRIPE_CHECKOUT_FAILED",
  STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED: "STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED",
  // Hyper Credits — money paths that must never fail silently.
  // The at-activation grant threw. The plan activation itself already
  // committed, so the creator is subscribed with no credits until the nightly
  // cron re-grants the same (user, cycle) idempotently. Degraded, not lost.
  // ⚠️ No emitter since 2026-10-23: the webhook and the live plan change no
  // longer grant on activation ("Don't offer any credits"). Kept only because
  // app/api/stripe/__tests__/checkout-route.test.ts still names it.
  CREDIT_ACTIVATION_GRANT_FAILED: "CREDIT_ACTIVATION_GRANT_FAILED",
  // A creator PAID for a credit pack and was not credited. Always CRITICAL —
  // it needs a hand-posted ADJUSTMENT, not a retry.
  CREDIT_TOPUP_UNCREDITED: "CREDIT_TOPUP_UNCREDITED",
  // The other direction: a PAID credit pack was REFUNDED or CHARGED BACK and
  // the credits are still spendable. Before this code existed the event fell
  // through to STRIPE_PLAN_CHARGE_REVERSED, which matches by
  // `stripeCustomerId` and told the operator "Plan charge refunded — review
  // whether paid access should be revoked". So a $100 pack chargeback read as
  // a SUBSCRIPTION refund and could prompt someone to revoke a live, fully
  // paid plan while the credits it was never about stayed in the balance.
  //
  // ⚠️ ALERT-ONLY BY DESIGN. No automatic claw-back: the credits may already
  // be spent, and a blind reversal drives the balance negative — a state the
  // debit authority has no defined behaviour for. `context` carries what an
  // operator needs to decide (credits granted, current balance, and how much
  // of the grant the balance could still cover) plus the ADJUSTMENT they would
  // post to act on it. See lib/stripe/credit-topup.ts.
  CREDIT_TOPUP_CHARGE_REVERSED: "CREDIT_TOPUP_CHARGE_REVERSED",
  // `refundUnplaceableScheduledPost` (lib/scheduling/hooks.ts) threw while
  // trying to give back credits for a post that was charged but never
  // reached a publish rail. Until this code existed the failure was ONLY
  // `console.error`'d — a creator owed a refund with nobody alerted. Always
  // CRITICAL for the same reason CREDIT_TOPUP_UNCREDITED is: the ledger and
  // the world now disagree, and only a human posting a manual REFUND/
  // ADJUSTMENT can close the gap.
  SCHEDULING_REFUND_FAILED: "SCHEDULING_REFUND_FAILED",
  // PFM / external providers
  // RESERVED — no call site (verified 2026-08-22). Named in the
  // PROVIDER_MODEL_UNAVAILABLE doc comment below as the contrasting
  // "clears on its own" class, so the names stay part of the taxonomy.
  PROVIDER_HTTP_ERROR: "PROVIDER_HTTP_ERROR",
  PROVIDER_AUTH_ERROR: "PROVIDER_AUTH_ERROR",
  PROVIDER_RATE_LIMITED: "PROVIDER_RATE_LIMITED",
  // A model string the code depends on is no longer served by the provider
  // account (retired / decommissioned / never had access). CRITICAL, not
  // ERROR and certainly not WARN, for one reason: it is PERMANENT. Unlike
  // PROVIDER_RATE_LIMITED or PROVIDER_HTTP_ERROR it cannot clear on its own
  // and no retry, backoff or waiting helps - the feature stays 100% dead
  // until somebody edits a constant and deploys. Same class as
  // STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED: a config fact went stale and took
  // a whole feature down with it.
  //
  // The incident that created it: Groq retired `llama-3.3-70b-versatile`,
  // every POST /api/help/chat 502'd with "temporarily unavailable", and
  // nothing alerted at all. Filed from BOTH directions - reactively by the
  // help-chat route on a permanent provider rejection, and proactively by the
  // daily groq-model-check cron (see lib/groq-models.ts) so the next
  // retirement surfaces before a user hits it. Entity-scoped per model
  // (entityType "groq-model") so a dead chat model and a dead Whisper model
  // are two rows, not one hiding the other.
  PROVIDER_MODEL_UNAVAILABLE: "PROVIDER_MODEL_UNAVAILABLE",
  // Format discovery
  FORMAT_DISCOVERY_FAILED: "FORMAT_DISCOVERY_FAILED",
  // RESERVED — no call site (verified 2026-08-22); format discovery files
  // FORMAT_DISCOVERY_FAILED for the whole run.
  FORMAT_LLM_NAMING_FAILED: "FORMAT_LLM_NAMING_FAILED",
  // Internal
  // RESERVED — no call site (verified 2026-08-22). The alert-webhook dispatch
  // worker has no failure alert yet (alerting on the alert pipe needs care to
  // avoid a loop); this is the name it will use.
  ALERT_WEBHOOK_DELIVERY_FAILED: "ALERT_WEBHOOK_DELIVERY_FAILED",
  ALERT_RECORD_DROPPED: "ALERT_RECORD_DROPPED",
  EMAIL_DELIVERY_FAILED: "EMAIL_DELIVERY_FAILED",
  // Email outbox (post-mortem #12)
  // SYSTEMIC: every provider failed for a reason that affects ALL sends
  // (a provider is unconfigured, or returned an auth/config 4xx). This is the
  // loud one — email is effectively down for everyone. ERROR severity.
  EMAIL_PROVIDER_DOWN: "EMAIL_PROVIDER_DOWN",
  // PER-RECIPIENT: a configured provider hard-rejected THIS recipient (invalid
  // address, suppression-list / hard-bounce 4xx). Email is NOT down — one
  // address is bad. Quieter, entity-scoped (deduped per recipient), WARN.
  EMAIL_RECIPIENT_REJECTED: "EMAIL_RECIPIENT_REJECTED",
  EMAIL_OUTBOX_DRAIN_FAILED: "EMAIL_OUTBOX_DRAIN_FAILED",
  // DEGRADED (task #182): the PRIMARY provider (Resend) SYSTEMICALLY failed but
  // a FALLBACK (SES) delivered the message. Mail still went out, so this is a
  // WARN, not an outage — but it must NOT stay silent: left unwatched, ~100% of
  // mail silently rides the fallback (the incident: Resend→SES for ~97% of
  // sends while the Resend dashboard showed a fraction of actual volume).
  EMAIL_PRIMARY_PROVIDER_DEGRADED: "EMAIL_PRIMARY_PROVIDER_DEGRADED",
  // Capacity early-warning (system-health/capacity feature)
  CAPACITY_NEAR_LIMIT: "CAPACITY_NEAR_LIMIT",
  STORAGE_READ_HEALTH_FAILED: "STORAGE_READ_HEALTH_FAILED",
  // Editor pool: a task sat AVAILABLE past the unclaimed SLA (~2h) — admin
  // visibility that the pool is not being drained.
  EDITOR_POOL_TASK_UNCLAIMED: "EDITOR_POOL_TASK_UNCLAIMED",
  // Drive watch (fail-closed): a folder with a RAW inbox has NO READY
  // folder configured — the poll SKIPS it entirely (never falls back to the
  // legacy single folder, which may be RAW) until admin sets readyFolderId.
  DRIVE_READY_FOLDER_MISSING: "DRIVE_READY_FOLDER_MISSING",
  // Target-less Drive-shell recovery sweep (lib/drive/recover-targetless-shells.ts),
  // added 2026-07-29 alongside the hardening that closed off its silent-publish
  // and silent-delete failure modes. All six codes below share
  // ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY and are entity-scoped to the
  // ScheduledPost (or Video, for the cleanup-failure code) so repeats
  // collapse into occurrenceCount instead of spamming.
  //
  // A rebuilt-targets post was too far past its scheduledAt (beyond the same
  // MAX_OVERDUE_MS floor lib/posts/recover-scheduled.ts enforces) to
  // auto-publish — previously it would have published immediately with no
  // review. WARN: held for a human, not lost.
  DRIVE_TARGETLESS_PUBLISH_HELD: "DRIVE_TARGETLESS_PUBLISH_HELD",
  // A target-less shell has no reliable signal (publishJobId null AND no
  // active-production marker) to tell a genuine crash-orphan (safe to rebuild
  // targets for) apart from a row whose original targets were deliberately
  // removed — so the sweep leaves it untouched rather than guessing. WARN.
  DRIVE_TARGETLESS_IDENTITY_UNKNOWN: "DRIVE_TARGETLESS_IDENTITY_UNKNOWN",
  // The row carries an ACTIVE_PRODUCTION_MARKERS signal (campaign, script,
  // reference video, or a creativePhase past NOT_STARTED)
  // and therefore must NOT be deleted, but it also isn't a rebuildable
  // crash-orphan — surfaced for manual triage instead of being silently
  // destroyed (the original codex-711 F2 finding: this branch had ZERO
  // logging). WARN.
  DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED:
    "DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED",
  // A genuinely-abandoned, unprotected target-less shell's Video + S3 object
  // were deleted by the sweep. WARN, not silent — every deletion this sweep
  // performs now has a corresponding alert row for audit.
  DRIVE_TARGETLESS_UNRECOVERABLE_DELETED: "DRIVE_TARGETLESS_UNRECOVERABLE_DELETED",
  // The sweep decided to delete a shell's Video/S3 object but the S3 delete
  // and/or the Prisma delete THREW — the previous code swallowed both
  // failures while still counting the row as cleared. ERROR: the result the
  // sweep returns can no longer be trusted for this row without a human
  // checking storage/DB state directly.
  DRIVE_TARGETLESS_CLEANUP_FAILED: "DRIVE_TARGETLESS_CLEANUP_FAILED",
  // Drive-watch new-row import transaction (worker/index.ts) threw AFTER its
  // Video was pre-created — e.g. P2028/deadlock/connection blip — stranding
  // the Video and its (userId, driveFileId) dedupe marker with no
  // ScheduledPost ever created. Cleaned up unconditionally (the transaction
  // is a simple 2-statement all-or-nothing unit, so Postgres guarantees full
  // rollback on any thrown error) so the next poll can re-import cleanly.
  // ERROR: an operator should know a transaction is failing even though this
  // path self-heals.
  DRIVE_IMPORT_TX_FAILED: "DRIVE_IMPORT_TX_FAILED",
  // Google refused a Drive token refresh for an AUTH reason — retrying can
  // NEVER fix it, so the folder stops importing until someone acts. Raised by
  // both the drive-watch poll and the proactive drive-token-refresh cron.
  //
  // Severity encodes WHO must act (lib/drive/access-token.ts DriveTokenAuthError):
  //   CONFIG (`invalid_client` / `unauthorized_client` / our missing-env
  //     preflight) => CRITICAL. Our OAuth client is wrong ON THIS SERVICE —
  //     typically GOOGLE_CLIENT_ID/SECRET unset on the worker that runs the
  //     `scrape` role. Every folder on the process is affected and NO user can
  //     fix it; an operator sets the env vars. This is the failure that went
  //     unnoticed for lack of an alert: a whole integration rotted behind a
  //     `console.error` in a per-folder catch, visible only by grepping logs.
  //   GRANT (`invalid_grant`) => ERROR. One user's consent was revoked/expired;
  //     only that user reconnecting Drive fixes it.
  //
  // Entity-scoped per folder so a persistent failure collapses into
  // occurrenceCount across the 2-min poll ticks instead of spamming; `context`
  // carries folderId/folderName/userId, the raw Google error, and the
  // actionable cause string.
  DRIVE_TOKEN_AUTH_FAILED: "DRIVE_TOKEN_AUTH_FAILED",
  // The SOCIAL-ACCOUNT twin of DRIVE_TOKEN_AUTH_FAILED, raised by the nightly
  // token-refresh cron (lib/token-refresh.ts `refreshExpiringTokens`).
  //
  // CONFIG-class ONLY, and therefore always CRITICAL: our OAuth client is
  // missing/blank/wrong ON THIS SERVICE (GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET
  // for YouTube, TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET for TikTok), so EVERY
  // account on that platform fails to refresh and NO user can fix it.
  //
  // It exists because the failure is otherwise indistinguishable from a dead
  // grant, and the two remediations are OPPOSITE: a dead grant means "that user
  // must reconnect"; a config fault means "an operator sets an env var and the
  // stored tokens are fine". The cron used to email every affected user
  // "reconnect your account" for BOTH — a re-consent that fixes nothing and
  // destroys the signal. Accounts counted here are deliberately EXCLUDED from
  // that email fan-out; `context` carries the platform, the required env var
  // names, and the affected account/user counts.
  //
  // Entity-scoped per PLATFORM so a persistent misconfiguration dedupes into
  // occurrenceCount across nightly runs rather than opening a new incident
  // every 24 h.
  TOKEN_REFRESH_CONFIG_FAILED: "TOKEN_REFRESH_CONFIG_FAILED",
  // Overdue-SCHEDULED recovery sweep (lib/posts/recover-scheduled.ts). Both are
  // aggregate-per-sweep backlogs, deduped on the (source, code) fingerprint so a
  // persistent backlog collapses into occurrenceCount across the 60s ticks
  // instead of spamming.
  //
  // ⚠️ THEY DO NOT SHARE A SEVERITY, AND THAT SPLIT IS THE POINT (2026-08-16).
  // This comment used to call both "WARN backlogs". STRANDED is now ERROR.
  // `lib/health/digest.ts` emails only CRITICAL and ERROR, so a WARN is not a
  // notification at all — it is a row somebody has to open an admin page to
  // find. STRANDED rows can be posts a creator was CHARGED for and never
  // received, and the bucket comment at the call site already said this "must
  // page on" it, which WARN cannot do.
  // ABANDONED stays WARN deliberately: no charge falls on a videoless shell, so
  // it is genuine operator-attention. Do not "make them consistent".
  // STRANDED: SCHEDULED posts overdue beyond MAX_OVERDUE_MS — never
  // auto-published (too stale for a silent late post); each needs a human
  // decision (publish late or cancel).
  SCHEDULED_POSTS_STRANDED: "SCHEDULED_POSTS_STRANDED",
  // ABANDONED: videoless/targetless SCHEDULED shells with NO campaign, script,
  // or reference video — genuine partial-create/abandoned
  // rows. (Rows that DO carry those signals are awaiting footage, not junk, and
  // are INFO-logged, not alerted.)
  SCHEDULED_SHELLS_ABANDONED: "SCHEDULED_SHELLS_ABANDONED",
  // TARGETLESS: SCHEDULED rows holding a FINISHED video but ZERO PostTarget rows
  // — a video the creator scheduled (and often shared for review) that has no
  // destination account, so nothing can ever publish it. Distinct from both
  // neighbours ON PURPOSE: it is NOT "awaiting footage" (the footage landed) and
  // NOT an abandoned empty shell (there is real content). Neither sweeper heals
  // it — `recoverOverdueScheduledPosts` requires `targets: { some: {} }` (the
  // worker throws on a targetless post) and `recoverDriveTargetlessShells` is
  // gated on `video.driveFileId != null`, i.e. Drive imports only, so a direct
  // upload is invisible to it. Age-unbounded window: the row is just as broken
  // at 30 days as at 15 hours, so this must not self-resolve as the row ages.
  // Found in production 2026-07-30 (4 rows, one the owner's own) while the
  // videoless buckets were reporting them as having "no video/targets".
  SCHEDULED_POSTS_TARGETLESS: "SCHEDULED_POSTS_TARGETLESS",
  // ── Ripple V2 staff-Sheet handoff (spec Q4/Q9/Q10, owner decision D6) ─────
  // A `ScheduledPost` marked `publishHandoff = SHEET_PENDING` is HANDED OFF but
  // NOT CONFIRMED WRITTEN. That state is excluded from every recovery sweep
  // (`NOT_HANDED_OFF_WHERE`) and blocked at the worker's publish claim, so a row
  // that stays there is in NO queue at all: not in the Sheet, not on the publish
  // rail, and — because Q10 forbids telling the customer a human is involved —
  // with nobody to notice. These two codes are the ONLY signal that exists.
  //
  // STALE: rows still SHEET_PENDING after the recovery sweep tried to place
  // them. Each is a creator's post that will not publish until a human acts.
  SHEET_HANDOFF_PENDING_STALE: "SHEET_HANDOFF_PENDING_STALE",
  // BLOCKED: the recovery sweep itself could not run while pending rows exist —
  // the four env vars are unset/blank on this service, Google refused the staff
  // refresh token, or the sheet could not be read. Distinct from STALE because
  // the remediation is an OPERATOR fixing configuration/credentials, not a human
  // publishing a post.
  SHEET_HANDOFF_SWEEP_BLOCKED: "SHEET_HANDOFF_SWEEP_BLOCKED",
  // ── Ripple V2 staff-Sheet WRITE-BACK (the return leg) ────────────────────
  // `SHEET_WRITTEN` says "the row is in front of staff". It never said "staff
  // published it", and nothing read that fact back — so a post a human DID
  // publish stayed SCHEDULED with SCHEDULED PostTargets and got no analytics
  // and no earnings tracking at all. `lib/sheets/handoff-writeback.ts` reads
  // the staff-filled "Posted at (UTC)" column and settles the row; these three
  // codes are what it says when it cannot.
  //
  // REJECTED: a staff row CLAIMS the post went out, but the sweep REFUSED to
  // act on it — an unparsable/out-of-range "Posted at", a post that was
  // cancelled/rejected meanwhile, or a post with no target left to publish.
  // Marking a post published is an irreversible write to real state, so every
  // one of these fails safe (writes NOTHING) and loudly. A human decides.
  SHEET_WRITEBACK_ROW_REJECTED: "SHEET_WRITEBACK_ROW_REJECTED",
  // BLOCKED: rows are waiting to be read back but the sweep could not read the
  // Sheet at all (unset env vars, revoked staff token, unreadable sheet). The
  // twin of SHEET_HANDOFF_SWEEP_BLOCKED for the return leg, and a SEPARATE code
  // because the two sweeps own disjoint row sets and each resolves its own
  // incident — sharing one would make them close each other's.
  SHEET_WRITEBACK_SWEEP_BLOCKED: "SHEET_WRITEBACK_SWEEP_BLOCKED",
  // OVERDUE: rows sitting SHEET_WRITTEN well past their scheduled slot with the
  // "Posted at (UTC)" cell still EMPTY. Either staff have not published them
  // (the creator's post is late and Q10 means the creator has not been told) or
  // they published without filling the column (so Ripple will never know). Both
  // need the same human, and without this code both are perfectly silent.
  SHEET_WRITEBACK_OVERDUE: "SHEET_WRITEBACK_OVERDUE",
  // PUBLISHED UNTRACKED: a staff-published target on a MINTABLE platform
  // (TikTok/YouTube/Facebook) reached PostTarget.PUBLISHED but no PlatformPost
  // was minted for it — either staff's pasted post_link did not resolve to
  // this account (ambiguous or unparseable) or the mint itself threw. The post
  // is live and earning nothing; without this it is indistinguishable from a
  // tracked post everywhere downstream. Deliberately does NOT fire for
  // Instagram (MINTABLE_PLATFORMS excludes it on purpose — see
  // handoff-writeback.ts) — that is expected, not a leak. ERROR: every
  // occurrence is a real, unrecovered tracking gap a human must reconcile.
  SHEET_WRITEBACK_PUBLISHED_UNTRACKED: "SHEET_WRITEBACK_PUBLISHED_UNTRACKED",
  // RETRACTION FAILED: a handed-off post LEFT the schedule — cancelled, hard
  // deleted, sent back for approval, or stripped of its video — and Ripple could
  // NOT write the "do not publish" marker into its Sheet row. The row is still
  // LIVE in front of staff with a blank `rippleStatus`, so a human may publish a
  // post the creator withdrew, to their real audience, irreversibly. There is no
  // sweep that repairs this: the row is Ripple's to retract and the post may no
  // longer exist to retry from. CRITICAL, entity-scoped, and it names the post
  // id an operator must go and strike out of the Sheet by hand.
  SHEET_HANDOFF_RETRACTION_FAILED: "SHEET_HANDOFF_RETRACTION_FAILED",
  // API routes
  ROUTE_UNHANDLED_ERROR: "ROUTE_UNHANDLED_ERROR",
  // RESERVED — no call site (verified 2026-08-22). withRouteAlerts files
  // ROUTE_UNHANDLED_ERROR; validation rejections are 4xx and not alerted.
  ROUTE_VALIDATION_FAILED: "ROUTE_VALIDATION_FAILED",
  // PATCH /api/posts/[id] retarget (accounts edit) collided with a concurrent
  // publish: under the parent row lock the post had left the editable set, its
  // publishJobId had changed, or an existing target was already
  // PUBLISHING/PUBLISHED. The retarget was REFUSED (409) rather than deleting
  // the record of a live/in-flight post. Entity-scoped per post; `context`
  // carries the collision reason + any live-target summary. WARN — the user is
  // told to retry, nothing is corrupted.
  POST_RETARGET_PUBLISH_CONFLICT: "POST_RETARGET_PUBLISH_CONFLICT",
  // A campaign just became BOOSTED (first time, or re-boosted after an
  // un-boost) and has no admin-attached account yet — a creator who paid and
  // booked the partner call is invisible until an admin stumbles on the
  // `/api/admin/campaigns/boosted` list otherwise. ERROR so the health digest
  // mails admin (WARN never leaves the inbox; digest stays CRITICAL + ERROR
  // only). Entity-scoped per campaign so each boost gets its own row rather
  // than collapsing into one.
  CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH: "CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH",
  // A BOOSTED UGC deal was ARCHIVED (owner ruling 2026-09-06: *"yeah raise
  // alert for partner"*). It stops being charged and stops eating a
  // plan-included slot the moment `archivedAt` is set — but the partner-run
  // handles are still attached and the deal's queued rows are still in the
  // staff Sheet until something takes them out. This is the ADMIN half of the
  // signal; the PARTNER half is the Sheet retraction
  // (retractArchivedCampaignHandoffs, lib/sheets/handoff-recovery.ts), because
  // the Sheet — not this feed — is the surface a partner actually works from.
  // ERROR for the same reason as its sibling above: the health digest only
  // mails CRITICAL + ERROR, and a WARN row never leaves the inbox. Entity-scoped
  // per campaign, so a repeat archive of the same deal folds into ONE row
  // instead of a new one per attempt.
  CAMPAIGN_BOOSTED_ARCHIVED: "CAMPAIGN_BOOSTED_ARCHIVED",
  // The archived-deal Sheet retraction could NOT delete a row. The deal is
  // archived in the database, and a live instruction for it is still sitting in
  // front of a partner. CRITICAL, entity-scoped per post. ⛳ Unlike
  // SHEET_HANDOFF_RETRACTION_FAILED, this one IS swept: the next tick retries
  // it, so the alert auto-resolves when the retraction finally lands.
  SHEET_ARCHIVED_RETRACTION_FAILED: "SHEET_ARCHIVED_RETRACTION_FAILED",
  // Client-side (browser) errors — ingested via /api/client-errors. The alert
  // `code` is one of these STABLE failure-mode literals; the route path + error
  // name are folded into the alert's entityType/entityId so the same failure on
  // the same page dedups into ONE SystemAlert row. The (variable) message is
  // NOT part of the fingerprint. Severity: RENDER_CRASH + CHUNK_LOAD_ERROR are
  // white-screen class → ERROR; the other two default to WARN.
  CLIENT_UNHANDLED_ERROR: "CLIENT_UNHANDLED_ERROR",
  CLIENT_UNHANDLED_REJECTION: "CLIENT_UNHANDLED_REJECTION",
  CLIENT_RENDER_CRASH: "CLIENT_RENDER_CRASH",
  CLIENT_CHUNK_LOAD_ERROR: "CLIENT_CHUNK_LOAD_ERROR",
  // Anomaly detector (Phase C). Filed under ALERT_SOURCES.INTERNAL_ANOMALY —
  // recorded when the failure-rate detector trips. INFLUX = global surge,
  // SPIKE = one source over its baseline, OUTAGE = sustained CRITICAL area.
  ANOMALY_INFLUX: "ANOMALY_INFLUX",
  ANOMALY_SPIKE: "ANOMALY_SPIKE",
  ANOMALY_OUTAGE: "ANOMALY_OUTAGE",
  // Escrow epic (U7) — daily reconciliation (spec §7 / §4.5). Money-adjacent:
  // every one of these is alert-only, NEVER an auto-correction.
  // (a) internal invariant sweep: an EscrowAccount's cached availableCents/
  // reservedCents diverged from the replayed-from-ledger truth
  // (lib/escrow/ledger.ts assertEscrowInvariant). CRITICAL — never auto-fixed.
  ESCROW_LEDGER_DRIFT: "ESCROW_LEDGER_DRIFT",
  // Treasury shortfall — INTENTIONALLY SHARED across two granularities (noted
  // cross-unit, not a naming defect): (b) U7's daily reconciliation cron:
  // Σ(brands' ledger obligation) drifted from Ripple's own physical
  // Stripe+Wise balances beyond tolerance, `context` carries the aggregate
  // per-rail breakdown, no entity scope (one row per day). AND U4's
  // disbursement router: a SPECIFIC leg's RIPPLE-OWNED physical balance is
  // SHORT of what that leg needs to pay right now, even though the escrow
  // LEDGER says it's funded — the whole leg is held (no partial sends),
  // `context` carries { rail, requiredCents, availableCents, reason },
  // entity-scoped per (payCycleId, rail) so repeated ticks dedupe. Both are
  // CRITICAL, owner-facing, and describe the same underlying failure mode
  // (Ripple's real cash is short of the ledger's promise) at different
  // points in time — U7 catches it on a daily sweep, U4 catches it live at
  // the moment of send.
  ESCROW_TREASURY_SHORT: "ESCROW_TREASURY_SHORT",
  // (b) U7's treasury check could NOT be evaluated this run — a required
  // rail's balance fetch failed (Stripe/Wise API error), so drift was
  // deliberately NOT asserted either way (never silently green, never
  // falsely CRITICAL).
  ESCROW_TREASURY_CHECK_FAILED: "ESCROW_TREASURY_CHECK_FAILED",
  // (c) reservation hygiene: an EscrowReservation has sat OPEN well past the
  // same-day reserve-at-close/disburse window — a stuck/abandoned disbursement
  // (kill switch left off, crashed job, or the cycle's campaign was deleted
  // mid-flight — schema.prisma cascades the reservation row away in that case,
  // so a still-existing OPEN row past the threshold is the observable signal).
  // WARN — informational, no money moved.
  ESCROW_RESERVATION_STALE: "ESCROW_RESERVATION_STALE",
  // (c2) reservation hygiene for the MATURITY table. Structurally invisible to
  // ESCROW_RESERVATION_STALE above, which only ever queried `escrowReservation`
  // — a stranded EscrowMaturityReservation produced no signal at all.
  //
  // The usual cause is NOT a slow disbursement: a definitively FAILED maturity
  // payout posts a MATURITY_PAYOUT_REVERSAL that credits its cents back into
  // the reservation for a retry, and if that retry never comes while the
  // settlement is already terminal, the cents are stranded — reserved forever,
  // owed to nobody. WARN, and NO money is moved by the alert: the reconciler is
  // read-only, and releasing is a deliberate operator action gated on
  // `releaseMaturityReservationLeftover`. The alert's `classification` says
  // whether releasing is even permitted, or whether a payout is still in
  // flight and the cents must stay put.
  ESCROW_MATURITY_RESERVATION_STALE: "ESCROW_MATURITY_RESERVATION_STALE",
  // Escrow epic (U4) — a disbursement leg could not even be ATTEMPTED
  // because Ripple's platform credentials for that rail are not configured
  // (missing env vars) — a clean, alerted HELD state, never a crash. Also
  // covers PayPal's documented balance-unverifiable gap (see
  // lib/escrow/treasury.ts). ERROR (operator-actionable, not yet a proven
  // money-safety incident like ESCROW_TREASURY_SHORT). `context` carries
  // { rail, reason }. Entity-scoped per (payCycleId, rail).
  ESCROW_PAYOUT_HELD: "ESCROW_PAYOUT_HELD",
  // Escrow payout EMERGENCY STOP (lib/escrow/kill-switch.ts) is ENGAGED and
  // has REFUSED a dispatch, or an operator has just engaged it. ALWAYS
  // CRITICAL — a kill switch nobody can see in the feed is its own outage.
  // `context` carries { engaged, actor/engagedBy, engagedAt,
  // killSwitchReason, rail }. Refusal alerts are entity-scoped per
  // (payCycleId, rail) so repeated 5-minute ticks dedupe through the
  // fingerprint throttle rather than flooding; the operator engage alert is
  // scoped to the singleton switch row (escrowKillSwitch:default).
  //
  // DISENGAGE does NOT record under this code — it RESOLVES the singleton
  // row, stamping "disengaged by <actor>" into resolvedBy. "Who restarted
  // payouts" still matters, but the fingerprint carries no direction, so
  // recording it here re-opened the very CRITICAL it meant to close and a
  // resumed platform showed a stuck CRITICAL forever.
  ESCROW_KILL_SWITCH_ENGAGED: "ESCROW_KILL_SWITCH_ENGAGED",
  // The kill-switch STORE could not be read at dispatch time. CRITICAL
  // regardless of which way it failed safe: an unreadable emergency brake is
  // an incident even when payouts correctly continued. `context.failingClosed`
  // distinguishes the latched (refusing) case from the default fail-open one.
  ESCROW_KILL_SWITCH_UNREADABLE: "ESCROW_KILL_SWITCH_UNREADABLE",
  // Escrow epic (U6) — an admin posted a manual ADJUSTMENT ledger entry via
  // the break-glass tool (app/admin/escrow/[brandId], POST .../adjust).
  // Always recorded (WARN — audited-but-expected, not a failure) so every
  // out-of-band balance change is visible in the alert feed with its actor,
  // amount, and reason. `context` carries { adminUserId, brandId,
  // amountCents, reason, ledgerEntryId }.
  ESCROW_MANUAL_ADJUSTMENT: "ESCROW_MANUAL_ADJUSTMENT",
  // U6 fast-follow (H12) — an account's FROZEN/ACTIVE status flipped via the
  // admin drill-in. `context` carries { adminUserId, brandId, reason }.
  ESCROW_ACCOUNT_FREEZE_TOGGLED: "ESCROW_ACCOUNT_FREEZE_TOGGLED",
  // Escrow epic U2 (deposit lifecycle) — see the ALERT_SOURCES.API_BRAND_ESCROW_DEPOSIT
  // comment above for why these are added outside the spec's nominal U6 ownership
  // of this file. Names match spec §4.5 exactly.
  //
  // A brand deposit (CARD dispute or ACH R01/late-return) failed pre-settlement,
  // or reversed AFTER settlement. `context` carries the depositId + method +
  // reversal kind so an operator can see exactly which top-up failed/reversed.
  ESCROW_DEPOSIT_FAILED: "ESCROW_DEPOSIT_FAILED",
  // A ledger bucket write was refused because it would have gone negative — the
  // account was FROZEN instead (never let a bucket go negative). CRITICAL:
  // needs an operator ADJUSTMENT + manual reconciliation.
  ESCROW_NEGATIVE_GUARD: "ESCROW_NEGATIVE_GUARD",
  // Scope addition (coordinator, U7 round 2): the hourly escrow-deposit-release
  // cron's call to U2's releaseDueEscrowDeposits() threw. ERROR (not CRITICAL —
  // self-healing: un-released deposits stay SETTLED_HELD and are retried next
  // tick; already-committed releases before the failure are not lost).
  ESCROW_DEPOSIT_RELEASE_FAILED: "ESCROW_DEPOSIT_RELEASE_FAILED",
  // Discord trending-drops (U7, plan §4.2/§7/§15). A 403/404 at any delivery
  // phase — no auto-retry until an admin clears it via "Retry now" (U9).
  DISCORD_TREND_DROP_BLOCKED: "DISCORD_TREND_DROP_BLOCKED",
  // A 401 on the org's bot token — the ORG-scoped circuit breaker
  // (DiscordTrendingFeedConfig.blockedAt), independent of the platform kill
  // switch. CRITICAL: this org's feed is now fully stopped.
  DISCORD_TREND_DROP_ORG_BLOCKED: "DISCORD_TREND_DROP_ORG_BLOCKED",
  // The known weak seam (plan §15 item 1): a /trending confirmation could not
  // be sent because the queue was backed up past Discord's 15-minute
  // interaction-token window (or the follow-up PATCH itself failed). The
  // PUBLIC drop, if any, still posted — only this private ack was lost.
  DISCORD_TREND_DROP_FOLLOWUP_EXPIRED: "DISCORD_TREND_DROP_FOLLOWUP_EXPIRED",
  // Inventory-leak fix (codex stop-gate, 2026-08-14): the embed itself never
  // sent (10 straight 429/5xx failures) — discordMessageId is still null, so
  // NOTHING was posted. The claim row is DELETED (not left FAILED_TERMINAL)
  // so `@@unique([feedConfigId, mediaIdentity])` releases the video for
  // reselection instead of permanently swallowing it. ERROR, not CRITICAL —
  // self-healing (the next sweep just picks it up again).
  DISCORD_TREND_DROP_EMBED_ABANDONED: "DISCORD_TREND_DROP_EMBED_ABANDONED",
  // ── EDITING MARKETPLACE: an editor is handing jobs back at a high rate ────
  // Owner, 2026-08-15: "if theres an editor thats cancelling a lot of jobs I
  // should get notified". ENTITY-SCOPED per editor (entityType "user"), so the
  // fingerprint gives exactly ONE open row per editor no matter how many jobs
  // they release — the alert is per editor per window, never per release.
  // WARN, not ERROR: a high release rate is a person to talk to, not an outage.
  // ⚠️ DELIBERATELY ABSENT FROM lib/alerts/auto-resolve.ts. Quiet does NOT mean
  // cleared here — an editor who releases nothing for a week still HAS the
  // 30-day rate that fired the alert. It is resolved instead by
  // `reconcileEditorReleaseAlerts`, which re-runs the SAME rolling-window query
  // that opened it and closes the row only when the editor is genuinely back
  // under threshold.
  EDITOR_RELEASE_RATE_HIGH: "EDITOR_RELEASE_RATE_HIGH",
  // An editor flagged a creator's revision request as unreasonable. Owner,
  // 2026-08-15: revisions stay unlimited and free and the editor's protection is
  // an escalation for him to arbitrate. The alert notifies; the admin Editors
  // tab Escalations segment is the decision queue. Entity-scoped per EDIT
  // REQUEST (not per editor): each disputed job is its own decision. ERROR so
  // the health digest mails it (WARN never leaves the inbox).
  EDITOR_REVISION_ESCALATED: "EDITOR_REVISION_ESCALATED",
  // E-3 (Discord silent failures, 2026-08-15): the private-channel
  // provisioning sweep either threw or stopped early for a REAL reason (the
  // guild member listing failed, a role/channel write hit 401/403 — a
  // revoked or misconfigured bot token). Deliberately NOT fired for a
  // `stoppedReason` of "not configured" (an intentionally unconfigured
  // deployment) or "waiting out a Discord rate limit" (the ORIGINAL rate
  // limit already alerted when it first hit; every later tick honoring the
  // same persisted deadline is not a new failure) — see
  // worker/discord-member-provision.ts#isBenignStop. ERROR: unlike a single
  // rate-limited tick, this means the sweep is not doing its job at all.
  DISCORD_MEMBER_PROVISION_SWEEP_FAILED: "DISCORD_MEMBER_PROVISION_SWEEP_FAILED",
  // Partner analytics scrape (worker/partner-analytics-refresh.ts).
  // CONFIG: 401/403 on OUR token — operator-fixable, never a creator grant.
  PARTNER_ANALYTICS_CONFIG_FAILED: "PARTNER_ANALYTICS_CONFIG_FAILED",
  // 5xx / timeout — write nothing, leave stale, never write 0.
  PARTNER_ANALYTICS_TRANSIENT_FAILED: "PARTNER_ANALYTICS_TRANSIENT_FAILED",
  // Handle unknown after consecutive misses. Message MUST name the creator
  // (not just the handle) — this is the async backstop for a wrong-handle bind.
  PARTNER_ANALYTICS_HANDLE_UNKNOWN: "PARTNER_ANALYTICS_HANDLE_UNKNOWN",
  // A scheduled Discord health tick found one or more DEFINITIVE fails
  // (or the sweep threw). Unknown/unconfigured is not this code.
  DISCORD_HEALTH_CHECK_FAILED: "DISCORD_HEALTH_CHECK_FAILED",
  // ⛔ THE MONEY GATE IS OFF, AND UNTIL 2026-08-29 THAT WAS SILENT.
  // The owner's rule (2026-08-14) is that an editor is paid only if they are in
  // the Ripple Discord. With the membership env unset the gate cannot ask, so
  // NO editor can be paid — an OPERATOR fault, and the loudest thing about it
  // used to be nothing at all: the old code answered "not_required" and waived
  // the rule for everyone instead. ERROR, not CRITICAL: nobody's money is lost
  // or misdirected, it is queued behind a config change. Fired from an editor
  // page load, so the fingerprint (source+code, no entity) is what keeps a
  // per-request condition to ONE open row with an occurrence count.
  EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED: "EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED",
  // A HELD Boosted post went out at Swello before anyone approved it (its
  // approval-deadline cancel met Swello's lock, or never ran). Nothing can
  // take it back; staff must know. ERROR so the health digest mails admin.
  // Entity-scoped per post.
  BOOSTED_UNAPPROVED_POST_WENT_OUT: "BOOSTED_UNAPPROVED_POST_WENT_OUT",
  // A brand DENIED a held Boosted post, and one of its accounts went out
  // anyway: the cancellation reached the posting partner too late (its DELETE
  // timed out, then the post was already published). Nothing in Ripple can
  // take it down, so a person must. ERROR so the health digest mails admins;
  // entity-scoped per post.
  BOOSTED_DENIED_POST_WENT_OUT: "BOOSTED_DENIED_POST_WENT_OUT",
  // The posting partner REFUSED a Boosted DELETE outright (a 4xx that is not
  // busy, locked or not_found, e.g. 401/403/400). It is not re-sent every
  // tick (the same request is refused again), so the post may still go out:
  // a person checks it at the partner. ERROR; entity-scoped per post.
  BOOSTED_CANCEL_REFUSED: "BOOSTED_CANCEL_REFUSED",
  // A Boosted send whose answer was lost is still unresolved after its posting
  // slot: the partner feed neither shows it nor rules it out (an unreadable
  // row that could be it). No refund, no notice and no resend happen by
  // themselves, so a person checks it at the partner. ERROR; entity-scoped per
  // operation.
  BOOSTED_SEND_UNRESOLVED: "BOOSTED_SEND_UNRESOLVED",
  // A Boosted DELETE the posting partner kept answering with something that is
  // not a cancellation outcome (a 409, or rows that are not this post). After a
  // few tries it is no longer re-sent, so the post may still go out: a person
  // checks it at the partner. ERROR; entity-scoped per operation.
  BOOSTED_CANCEL_UNRESOLVED: "BOOSTED_CANCEL_UNRESOLVED",
} as const;

export type AlertCode = (typeof ALERT_CODES)[keyof typeof ALERT_CODES];

/** Severity for the alert. */
export type AlertSeverity = "INFO" | "WARN" | "ERROR" | "CRITICAL";

export const SEVERITY_ORDER: Record<AlertSeverity, number> = {
  INFO: 0,
  WARN: 1,
  ERROR: 2,
  CRITICAL: 3,
};

/** Compare two severities — returns the higher one. */
export function maxSeverity(a: AlertSeverity, b: AlertSeverity): AlertSeverity {
  return SEVERITY_ORDER[a] >= SEVERITY_ORDER[b] ? a : b;
}
