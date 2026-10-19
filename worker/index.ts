import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
import { warmupReminderAccounts, warmupReminderSelect } from "@/lib/posts/warmup-reminder-eligibility";
import { TRIAL_END_REMINDER_WHERE, trialEndReminderDaysLeft } from "@/lib/plan/trial-end-reminder";
/**
 * BullMQ worker — runs as a separate Node process alongside Next.js.
 * Start with: npm run worker
 *
 * Responsibilities:
 *  - Process "publish-post" jobs
 *  - Publish to each target account (Instagram / TikTok)
 *  - Update PostTarget and ScheduledPost statuses in DB
 *  - Run the daily token-refresh cron
 */
import "dotenv/config";
import { Worker, Job } from "bullmq";
import { runSwelloIntentRecovery } from "./swello-intent-recovery";
import { createSwelloStatusObserver } from "./swello-status-sync";
import { startAccountRefreshRetryWorker } from "./account-refresh-retry";
import { installRetryShutdown } from "./retry-shutdown";
import { prisma } from "@/lib/prisma";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { createSignedDownloadUrl, uploadBuffer, getPublicUrl, deleteStorageObject, ensureVideoStoragePathInBucket, storagePathHasFileExtension } from "@/lib/storage";
import { buildDriveImportStoragePath } from "@/lib/drive/import-storage-path";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { publishForAccount, syncPostsForAccount } from "@/lib/providers";
import { type IgTrialReelType } from "@/lib/providers/types";
import { resolveNonAdminProvider } from "@/lib/providers/registry";
import {
  PfmPublishPendingError,
  isTikTokRateCapError,
  findExistingPfmPostByExternalId,
} from "@/lib/providers/post-for-me";
import { shouldLeavePublishing } from "@/lib/posts/publish-error";
import {
  buildFinalCaption,
  buildYouTubePublishDescription,
  buildYouTubePublishTitle,
} from "@/lib/posts/final-caption";
import { retryPublishTarget } from "@/lib/posts/retry-publish";
import { isBatchEligible } from "@/lib/posting/batch-eligibility";
import { publishBatchForPost } from "@/lib/posting/batch-publish";
import { resolveVideoCover } from "@/lib/posts/cover";
import { coverForPublish } from "./cover-render";
import {
  findStuckPublishingTargetsWithProviderId,
  recoverStuckPublishingTarget,
  recoverStuckPublishingTargetsWithoutProviderId,
  recoverScheduledTargetsUnderSettledParent,
} from "@/lib/posting/publish-recovery";
// Review-link auto-mint. A PURE lib module (prisma + sibling review-link files
// only) — the same shape as `lib/drive/slot-fill.ts`, which this worker already
// imports. The worker imports lib; lib never imports worker.
import { syncReviewLinkForPostSafe } from "@/lib/review-link/auto-mint";

/**
 * Batched cross-post (PR2). ON by default: a batch-eligible post (all
 * POST_FOR_ME, each platform at most once) publishes all its targets in ONE PFM
 * social_accounts[] call instead of N — eliminating the per-post burst against
 * the 5/sec key. Anything not batch-eligible still uses the per-target path.
 *
 * Emergency kill-switch: set PUBLISH_BATCH_DISABLED=true on the worker to fall
 * back to the per-target path everywhere without a redeploy.
 */
const PUBLISH_BATCH_ENABLED = process.env.PUBLISH_BATCH_DISABLED !== "true";

/**
 * Minimum spacing between consecutive Post for Me publish calls within one
 * job. PFM's shared per-project key allows 5 req/sec; firing a post's 3 targets
 * back-to-back (plus other concurrent jobs) is what tripped the 429 storm. A
 * ~1.2s gap keeps a single job comfortably under the ceiling; combined with the
 * lowered worker concurrency it removes the thundering herd. Env-overridable.
 */
const PUBLISH_TARGET_SPACING_MS = (() => {
  const raw = Number(process.env.PUBLISH_TARGET_SPACING_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 1_200;
})();
import {
  getNextScheduleTime,
  parseCustomTimes,
  startOfDayInstant,
  slotKey,
} from "@/lib/drive/schedule-time";
import {
  driveImportSkipAlertMessage,
  driveWatchFolderLabel,
  resolveDriveImportFolderId,
} from "@/lib/drive/va-working-hours";
import {
  evaluateDriveWatchPlan,
  driveWatchPlanSkipMessage,
} from "@/lib/drive/plan-gate";
import { MANAGED_FULFILMENT_SELECT } from "@/lib/va/managed-creator";
import {
  claimMatchingOpenSlot,
  resolveFillHashtags,
  resolveFillSchedule,
  rollbackSlotClaimArgs,
  type SlotCandidate,
  type SlotFillStore,
} from "@/lib/drive/slot-fill";
import {
  resolveDriveAutoCaption,
  resolveDriveIngestCaption,
  stripDriveFilenameExtension,
} from "@/lib/drive/auto-caption";
import { isDriveFileDedupeViolation } from "@/lib/drive/ready-import";
import { cleanupUncommittedDriveVideo } from "@/lib/drive/credit-refusal-cleanup";
import {
  buildDriveTargetSeeds,
  type DriveTargetSeed,
} from "@/lib/drive/target-seeds";
import { lockDriveImportSettingsInTx, DriveSwelloSettingsRefusal } from "@/lib/swello/drive-settings";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
import { recoverDriveTargetlessShells } from "@/lib/drive/recover-targetless-shells";
import {
  recoverPendingSheetHandoffs,
  retractArchivedCampaignHandoffs,
} from "@/lib/sheets/handoff-recovery";
import { syncStaffPublishedHandoffs } from "@/lib/sheets/handoff-writeback";
import { shouldSkipPollForNoPublishableTargets } from "@/lib/drive/publishability-gate";
import { isVideoFile } from "@/lib/drive/video-file";
import {
  getValidDriveAccessToken,
  ensureDriveTokenFresh,
  isDriveTokenAuthError,
  describeDriveTokenAuthFailure,
} from "@/lib/drive/access-token";
import {
  oauthConfigGaps,
  formatOAuthConfigGap,
} from "@/lib/worker/oauth-config-check";
import {
  ensureInstagramCompatible,
  assertDecodableVideo,
  VideoDecodeError,
} from "@/lib/posting/transcode-for-instagram";
import { assertCompleteVideoDownload } from "@/lib/posting/video-download-integrity";
import { type TikTokPrivacyLevel } from "@/lib/posting/tiktok";
import { refreshExpiringTokens, refreshAccountToken } from "@/lib/token-refresh";
// notifyPostPublished / notifyPostFailed / sendPostSuccessEmail are no longer
// imported here: the post-publish email + in-app notification moved to
// lib/posts/publish-outcome-effects.ts so the recovery recompute can send the
// SAME ones (bug C8). `sendFailureEmail` stays — the corrupt-source bail-out
// below fails a post without ever reaching the status ladder.
import { createNotification, notifyWarmupReminder } from "@/lib/notification-service";
import {
  sendFailureEmail,
  sendWarmupReminderEmail,
  sendTokenExpiryEmail,
  sendTrialEndingEmail,
} from "@/lib/notifications";
import type {
  PublishJobData,
  MatchJobData,
  PostReminderJobData,
} from "@/lib/queue";
import {
  postQueue,
  emailOutboxQueue,
  scrapeQueue,
  transcribeQueue,
  videoMirrorQueue,
  matchQueue,
  filmstripQueue,
  coverStillQueue,
  lessonTranscodeQueue,
  driveWatchQueue,
  popularCreatorMetricRefreshQueue,
  stripeConnectPayoutQueue,
  wiseBatchPayoutQueue,
  type StripeConnectPayoutJobData,
  type DiscordTrendDropJobData,
} from "@/lib/queue";
// Shared scheduling layer. Prisma-only by construction (enforced by
// lib/scheduling/__tests__/import-boundary.test.ts), so importing it here does
// NOT widen the worker/Next.js boundary violation.
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { getBoostedLimits } from "@/lib/swello/capabilities";
import { moveBoostedSlotInTx } from "@/lib/swello/boosted-slot-guard";
import { isScheduleCreditsRefusedError } from "@/lib/scheduling/hooks";
import { runDiscordHealthSweep } from "./discord-health";
import {
  runTrendingDropSweep,
  runTrendingDropResumeSweep,
  processTrendDropJob,
} from "./trending-drops";
import { sweepStalePoolTasks } from "@/lib/editor/stale-nudge";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";
import { reconcileEditorReleaseAlerts } from "@/lib/alerts/editor-releases";
import { sweepOrphanEditRequestIngredients } from "@/lib/editor/ingredient-storage";
// ⛔ The auto-edit publish gates (owner 2026-08-04). See the hold in the
// publish processor and lib/posts/edit-gates.ts for the full argument.
import {
  evaluateEditGates,
  editGateRequestsForPost,
  EDIT_GATE_EXPLANATION,
  EDIT_GATE_LABEL,
  EDIT_GATE_REQUEST_SELECT,
  EDIT_GATE_RESCHEDULE_EXPLANATION,
} from "@/lib/posts/edit-gates";
import {
  notifyCreatorPostHeldByEditGate,
  notifyCreatorPostNeedsReschedule,
} from "@/lib/editor/notifications";
import { capRetryPendingMessage } from "@/lib/posts/cap-retry";
import { loadEffectivePlan } from "@/lib/credits/effective-plan";
import { runCreditCycle } from "@/lib/credits/cycle-driver";
import { BOOST_SUSPENDED_NOTIFICATION_TYPE, runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";
import { loadBoostedDealCoverage } from "@/lib/plan/boosted-coverage";
import { enqueueScheduledPublish } from "@/lib/scheduling/enqueue";
import { logDrivePublishOutcome } from "./drive-publish-outcome";
import type { WiseBatchJobData } from "@/lib/payout/wise-batch-queue";
import { runWiseBatchPayout } from "@/lib/payout/wise-batch";
import {
  runWiseTrackPayoutsSweeps,
  runWiseStrandRecoverySweeps,
} from "@/lib/payout/wise-reconcile";
import {
  recoverOverdueScheduledPosts,
  reEnqueueScheduledPublish,
  EARLY_REENQUEUE_BUFFER_MS,
} from "@/lib/posts/recover-scheduled";
import { scheduleCapRetryIfEligible } from "@/lib/posts/cap-retry";
import { deferYouTubeQuotaTarget } from "@/lib/posts/youtube-quota-defer";
import { youtubeDirectPublishAllowed } from "@/lib/providers/youtube-rollout";
import { isYouTubeUploadQuotaError } from "@/lib/posts/failure-summary";
import { trialLapsedHoldReason } from "@/lib/posts/trial-hold";
import {
  editorHoldReason,
  hasOpenPaidEditRequest,
  EDIT_HOLD_REQUEST_SELECT,
  EDITOR_HOLD_OPEN_REQUEST_REASON,
  NO_OPEN_PAID_EDIT_REQUEST_WHERE,
} from "@/lib/posts/editor-hold";
import {
  isTransientPublishError,
  scheduleTransientRetryIfEligible,
  notifyTransientRetryExhausted,
} from "@/lib/posts/transient-retry";
import {
  stampNeedsReauthIfHardFailure,
  clearNeedsReauth,
} from "@/lib/posts/needs-reauth";
import {
  buildTokenExpiryWhereClause,
  groupExpiringAccountsByEmail,
} from "@/lib/posts/token-expiry-scan";
import {
  summarizePublishOutcome,
  derivePublishStatus,
} from "@/lib/posts/publish-summary";
import { runPublishOutcomeEffects } from "@/lib/posts/publish-outcome-effects";
import { writeSettledPostStatus } from "@/lib/planner/publish-creative-phase";
import { recoverCapDeferredTargets } from "@/lib/posts/cap-retry-sweep";
import { recomputeScheduledPostStatusAfterRecovery } from "@/lib/posts/recompute-status";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
// Shared Redis connection (architecture P2-1). getWorkerConnection() sets
// `maxRetriesPerRequest: null`, which BullMQ Workers require — it was missing
// from this file's old local copy.
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { publishPostEvent } from "@/lib/redis-pubsub";
import { canUploadVideo } from "@/lib/plan";
import { precondition } from "@/lib/guards";
import { verifyTargetCampaignIntact } from "@/lib/publish-guard";
import { isPostingPaused } from "@/lib/posting/maintenance";
import { postNeedsApproval } from "@/lib/approval/gate";
// Read-only: the campaign fulfilment enum the Drive new-row create stamps its
// rail default from. Same constant `lib/scheduling/destination.ts` routes on.
import { CAMPAIGN_FULFILMENT, boostedDealUncoveredMessage, type BoostedUncoveredReason } from "@/lib/plan/boosted-campaigns";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { generateHashes } from "@/lib/matching/hash";
import { matchByHash } from "@/lib/matching/match";
import { matchByCaption } from "@/lib/matching/caption-match";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
// Sync now flows through syncPostsForAccount (provider-routed). The
// platform-specific helpers (YouTube/IG/TikTok) are reached via the
// providers — no direct import needed in the worker.
import {
  reconcileAllBrandInspirations,
  reconcileAllGroupInspirations,
} from "@/lib/brand-inspiration";
import { monitoredCron as cron, markCronsDisabled } from "@/lib/worker/monitored-cron";
// Redis distributed lock for node-cron jobs (architecture P0-2). Without this,
// every worker replica runs the same cron tick concurrently. `withCronLock`
// ensures exactly one replica runs each tick across the whole deployment.
import { withCronLock } from "@/lib/cron-lock";
import { runSwelloAccountSync } from "@/lib/swello/account-sync";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { writeHeartbeat, writeWorkerStarted, shouldWriteIdleHeartbeat } from "@/lib/worker-heartbeat";
import { heartbeatMonitorService, runHeartbeatMonitor } from "@/lib/alerts/heartbeat-monitor";
import type { ServiceName } from "@/lib/worker-heartbeat";
import { parseWorkerRoles, ALL_ROLES, type WorkerRole } from "@/lib/worker/roles";
import {
  runAutoRefreshViewsTick,
  runInspirationRotationTick,
} from "./refresh-orchestrator-tick";
import { evaluateAllCreatorTrends } from "./creator-trend-alerts";
import { evaluateAllEditorTrends } from "./editor-trend-alerts";
import { evaluateAllCampaignTrends } from "./campaign-pace-alerts";
import { runCreatorPerformanceEmails } from "./creator-performance-emails";
import { runPostMilestoneEmails } from "./post-milestone-emails";
import { runEditorJobNotify } from "./editor-job-notify";
import { runRoadmapReminderEmails } from "./roadmap-reminder-emails";
import { runCreatorTodoReminders } from "./creator-todo-reminders";
import { runWeeklyGoalReminders } from "./weekly-goal-reminders";
import { runCreatorReminderEmails } from "./creator-reminder-emails";
import { runDailyDiscordDigest } from "./daily-discord-digest";
import { runDiscordMemberProvisioningSweep } from "./discord-member-provision";
import { runBackfillMirrorThumbnails } from "@/scripts/backfill-mirror-thumbnails";

import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { noteAlertRecovery } from "@/lib/alerts/recovery";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { findRetiredGroqModels } from "@/lib/groq-models";
import { runAlertCleanup } from "@/lib/alerts/cleanup";
import { utcDateKey } from "@/lib/date-utc";
import { runHealthAlertDigest } from "@/lib/health/digest";
import { runCapacityCheck } from "@/lib/capacity/run";
import { runResourceCapacity } from "./resource-capacity";
import { sweepEditGateHeldPosts } from "@/lib/posts/edit-gate-sweep";
import { runPartnerAnalyticsRefresh } from "./partner-analytics-refresh";
import { runBoostedYouTubeRefresh } from "./boosted-youtube-refresh";
import { runBoostedInstagramRefresh } from "./boosted-instagram-refresh";
import { runBoostedTikTokRefresh } from "./boosted-tiktok-refresh";
import { runBoostedFacebookRefresh } from "./boosted-facebook-refresh";
import {
  runStripeConnectFundJob,
  runStripeConnectFundingReconciliation,
  runStripeConnectPayoutTracking,
  runStripeConnectTransferJob,
  runStripeConnectStrandRecoveryJob,
} from "@/lib/stripe/connect-payouts-worker";
// ─── WORKER_ROLES gate (health phase 2) ─────────────────────────────────────
// Parse the plural WORKER_ROLES env ONCE, before ANY worker/cron registration.
// Unset/empty/whitespace => ALL roles => byte-identical to today's registration
// set (backward-compat HARD RAIL). An UNKNOWN token fails loud: log + exit(1)
// BEFORE registering anything, so a typo can never silently disable a whole
// group (Railway restartPolicyType=ON_FAILURE surfaces the crash-loop). The
// pure parse/maps live in lib/worker/roles.ts (unit-tested; index.ts can't be
// imported in a test because of its import-time cron/BullMQ/Redis side-effects).
const roles: Set<WorkerRole> = (() => {
  try {
    return parseWorkerRoles(process.env.WORKER_ROLES);
  } catch (err) {
    console.error(
      "[worker] FATAL: invalid WORKER_ROLES —",
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  }
})();

// Only the scrape replica consumes delayed retries. Successes never enter it.
if (roles.has("scrape")) {
  const retryWorker = startAccountRefreshRetryWorker();
  installRetryShutdown({ close: () => retryWorker.shutdown() });
}
const swelloStatusObserver = roles.has("housekeeping") ? createSwelloStatusObserver() : null;
if (swelloStatusObserver) installRetryShutdown({ close: () => swelloStatusObserver.shutdown() });

const rolesFromEnv =
  process.env.WORKER_ROLES !== undefined &&
  process.env.WORKER_ROLES.trim().length > 0;
console.log(
  `[worker] WORKER_ROLES active: ${[...roles].join(",")} (${rolesFromEnv ? "from env" : "DEFAULT=ALL"})`,
);
for (const role of ALL_ROLES) {
  if (!roles.has(role)) {
    console.log(`[worker] role '${role}' inactive — skipping its workers/crons`);
  }
}

// ─── OAuth client-credential startup check ─────────────────────────────────
// GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET and TIKTOK_CLIENT_KEY /
// TIKTOK_CLIENT_SECRET are process-global credentials read on EVERY token
// refresh — Drive's (lib/drive/access-token.ts) and every social account's
// (lib/token-refresh.ts). Both modules run the same absent/blank preflight at
// request time (DriveTokenAuthError / TokenRefreshAuthError, CONFIG-class —
// those are the authoritative, always-correct guards); this just surfaces the
// SAME misconfiguration earlier, in Railway's boot log, on a service that
// might run for hours before any token happens to expire.
//
// The role→subsystem mapping lives in lib/worker/oauth-config-check.ts so it
// is unit-testable and so this stays a two-line call site. IMPORTANT: the
// first version of this check named only Drive ("the drive-watch poll and/or
// the drive-token-refresh cron"), which told an operator the YouTube refreshes
// these SAME vars gate were unaffected. That is exactly the kind of confident
// wrong statement that leaves an integration rotting — the message now
// enumerates every subsystem the ACTIVE roles actually lose.
//
// Deliberately NON-FATAL (no process.exit): unlike an invalid WORKER_ROLES
// token, a missing OAuth credential is one integration's config, not a
// repo-wide typo — crashing the whole worker (and with it publish/enrich/every
// unrelated housekeeping task) would itself be a worse outage than the partial
// one this exists to make loud instead of silent.
for (const gap of oauthConfigGaps(roles)) {
  console.error(formatOAuthConfigGap(gap, roles));
}

// Side-effect module registrations — formerly static `import "./x"` (which ran
// unconditionally at module-load). Now role-gated SYNCHRONOUS require() calls,
// kept in their ORIGINAL order so that when all roles are active the
// registration sequence is byte-identical to before. require() runs each
// module's side-effects synchronously in place; tsx/esbuild emit CJS output
// here (no package.json "type":"module") so top-level `await import()` is
// unavailable and a fire-and-forget dynamic `import()` would defer registration
// into a later microtask — require preserves ordering exactly.
//
// enrich modules:
if (roles.has("enrich")) require("./example-video");             // fetch-example-video worker
// Inspiration Creators v2: continuous trend ingestion + enrichment workers
// (each registers its own repeatable scheduler job) + the async Ask RAG worker.
if (roles.has("enrich")) require("./trend-ingest");
if (roles.has("enrich")) require("./trend-enrich");
if (roles.has("enrich")) require("./popular-creator-enrich");    // Phase 2.3 enrich
if (roles.has("enrich")) require("./popular-creator-daily-sync"); // daily incremental sync
if (roles.has("enrich")) require("./popular-creator-metric-refresh"); // tiered metric refresh (post-mortem #4)
if (roles.has("enrich")) require("./format-discover");           // Phase 3 format clustering
// scrape modules (scrape-creator + transcribe-video) — without this NO process
// on the railway.toml start command runs the scrape worker.
if (roles.has("scrape")) require("./scrape");
// Lazy play-triggered video mirror — an Instagram CDN byte fetch, so it belongs
// with the other platform-network work rather than on Vercel.
if (roles.has("scrape")) require("./video-mirror");
// enrich (kept in original file order):
if (roles.has("enrich")) require("./inspiration-ask");
// housekeeping modules:
if (roles.has("housekeeping")) require("./media-url-backfill");  // post-mortem #2 re-scrape
if (roles.has("housekeeping")) require("./email-outbox");        // post-mortem #12 outbox drain
// Course-lesson video transcode. Housekeeping (NOT scrape) on purpose: nothing
// is waiting on it — the lesson plays from its original the whole time — and
// the scrape service's mirror pool is user-facing, so x264 must not share its
// CPU. See worker/lesson-transcode.ts.
if (roles.has("housekeeping")) require("./lesson-transcode");
// Cover-picker filmstrip. Housekeeping because ffmpeg already lives on this
// service, but unlike the two above a creator IS waiting on it — see
// worker/filmstrip.ts for why that changes its concurrency and not its role.
if (roles.has("housekeeping")) require("./filmstrip");
// Boosted-handoff cover still. Same role and same reasoning as the filmstrip
// above (ffmpeg already lives here, and a human is waiting on the answer); see
// worker/cover-still.ts. A boosted post never reaches the publish worker, so
// this is the only place its cover can become an image.
if (roles.has("housekeeping")) require("./cover-still");

// ─── Process-level safety net (pre-launch hardening) ─────────────────────────
// The crons below are scheduled as fire-and-forget `void safeWithCronLock(...)`.
// Before this, a single rejected cron promise (e.g. a transient Redis blip)
// became an unhandledRejection that crashed the ENTIRE worker — taking
// publishing, billing reconciliation, token refresh and email drain down at
// once. These handlers keep the worker alive through transient async failures
// (log + alert instead of crash), and restart cleanly on a truly unknown
// synchronous uncaught exception.
process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error("[worker] UNHANDLED REJECTION:", err);
  // Do NOT exit — one rejected cron/job promise must not take down every other
  // cron. Surface it via an alert for investigation.
  void recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.WORKER_PROCESS,
    code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    message: `Unhandled promise rejection: ${err.message}`,
    error: err,
  }).catch(() => {});
});

process.on("uncaughtException", (err) => {
  console.error("[worker] UNCAUGHT EXCEPTION — exiting for clean restart:", err);
  // Process state is unknown after an uncaught synchronous exception; alert,
  // give it a moment to flush, then exit non-zero so the orchestrator restarts.
  void recordAlert({
    severity: "CRITICAL",
    source: ALERT_SOURCES.WORKER_PROCESS,
    code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    message: `Uncaught exception: ${err.message}`,
    error: err,
  })
    .catch(() => {})
    .finally(() => {
      setTimeout(() => process.exit(1), 1000).unref();
    });
});

/**
 * Wrapper around withCronLock that NEVER rejects — logs + alerts on failure so
 * a fire-and-forget `void safeWithCronLock(...)` cron tick can't produce an
 * unhandledRejection. Same signature as withCronLock; used for every cron tick.
 */
function safeWithCronLock(
  name: string,
  ttlMs: number,
  fn: () => Promise<unknown>,
): Promise<unknown> {
  return withCronLock(name, ttlMs, fn)
    .then((outcome) => {
      // The CLOSE half (lib/alerts/recovery.ts). Every cron in this file files
      // its failures under WORKER_PROCESS/WORKER_UNHANDLED_ERROR, so a tick
      // that actually RAN and returned is evidence for that one row. `ran:
      // false` (lock held elsewhere / Redis fail-closed) is NOT evidence and
      // is deliberately skipped. The uncaughtException handler above escalates
      // the same fingerprint to CRITICAL, which noteAlertRecovery refuses to
      // close — a healthy cron must not retire a crashed process.
      if (outcome.ran) {
        void noteAlertRecovery({
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        });
      }
      return outcome as unknown;
    })
    .catch((err) => {
      console.error(`[cron:${name}] failed:`, err);
      return recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WORKER_PROCESS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Cron "${name}" failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    });
}

/** Bytes as a short human string for a heartbeat `message` line. */
function formatFreedBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

/** Helper to record a service heartbeat after a cron/job run. */
async function heartbeat(
  service: ServiceName,
  status: "ok" | "error",
  message: string,
  durationMs?: number,
  nextRunAt?: string,
) {
  try {
    await writeHeartbeat({
      service,
      status,
      lastRunAt: new Date().toISOString(),
      lastDurationMs: durationMs,
      message,
      nextRunAt,
    });
  } catch {
    // Never let heartbeat failures affect the worker
  }
}


// ─── Publish worker ──────────────────────────────────────────────────────────

// Publish-worker gate. The publish-post queue is load-balanced across every
// replica that calls `new Worker("publish-post")`. Before this gate, the same
// `worker/index.ts` ran on multiple Railway services (Scheduler-Poster,
// Inspiration-Scraper, prepost-warmup) — only Scheduler-Poster had
// POST_FOR_ME_API_KEY as a sealed Railway var, so whenever the queue routed a
// publish job to one of the other replicas it failed with "POST_FOR_ME_API_KEY
// is missing" and the user had to manually retry (which ran in Vercel where
// the key WAS set, so retry succeeded). That retry-roulette is the root cause
// of Bug 1.
//
// The fix: only register the publish-post Worker on replicas that actually
// have the key. Keyless replicas skip Worker registration entirely, so the
// queue routes around them. No Railway env var changes needed — each replica
// reads its own runtime env. Inspiration / engagement / drive-watch / crons
// keep running on all replicas as before.
const PUBLISH_WORKER_DISABLED =
  resolveNonAdminProvider() === "POST_FOR_ME" &&
  !process.env.POST_FOR_ME_API_KEY;

// WORKER_ROLES gate wraps OUTSIDE the existing keyless-replica gate: the
// publish-post Worker + its recovery/retry crons register only when BOTH the
// publish role is active on this service AND this replica has the provider key.
const publishActive = roles.has("publish") && !PUBLISH_WORKER_DISABLED;
if (roles.has("publish") && PUBLISH_WORKER_DISABLED) {
  markCronsDisabled(["publish-stuck-recovery", "scheduled-overdue-recovery", "tiktok-cap-retry"]);
}

if (!roles.has("publish")) {
  // publish role inactive on this service — the WORKER_ROLES announcement above
  // already logged the skip; do not emit the key-status line.
} else if (PUBLISH_WORKER_DISABLED) {
  console.warn(
    "[worker] POST_FOR_ME_API_KEY missing on this replica — NOT registering publish-post Worker. Other workers (inspiration, engagement, drive-watch, crons) continue normally; publish jobs will route to a replica that has the key.",
  );
} else {
  console.log("[worker] publish-post Worker registered on this replica.");
}

const worker = !publishActive ? null : new Worker<PublishJobData>(
  "publish-post",
  withWorkerAlerts<PublishJobData, void>(
    {
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      buildContext: (job) => ({ scheduledPostId: job.data.scheduledPostId }),
      mapError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/token.*refresh|refresh.*token/i.test(msg)) {
          return { code: ALERT_CODES.PUBLISH_TOKEN_REFRESH_FAILED };
        }
        return;
      },
    },
    async (job: Job<PublishJobData>) => {
    const { scheduledPostId } = job.data;

    // ── POSTING MAINTENANCE MODE (lib/posting/maintenance.ts) ──────────────
    // FIRST statement in the processor, deliberately. Every publish this
    // system performs — scheduled posts, Drive auto-import, batch planning,
    // VA/agent flows, single-target retries — is delivered here as a
    // `publish-post` job, so this one guard is the complete hard stop. The
    // banner would be a lie without it: the worker runs on Railway on its own
    // cron and does not consult the web process.
    //
    // We RETURN (job completes) rather than throw: a throw burns the 3
    // BullMQ attempts and then trips withWorkerAlerts, and neither helps.
    // Returning here happens BEFORE the atomic SCHEDULED → PUBLISHING claim
    // further down, so the row is NOT touched: it stays SCHEDULED, never
    // PUBLISHING, never FAILED, never CANCELLED. `recoverOverdueScheduledPosts`
    // re-enqueues every overdue SCHEDULED row with a fresh job id once the
    // switch is off, so nothing needs manual rescheduling.
    if (isPostingPaused()) {
      console.warn(
        `[worker] POSTING_PAUSED — skipping publish for post ${scheduledPostId}. Row left SCHEDULED and re-enqueueable; nothing marked FAILED.`,
      );
      return;
    }

    // Stored ownership wins even for an old queued retry and with rollout disabled.
    const transportOwner = await prisma.scheduledPost.findUnique({
      where: { id: scheduledPostId }, select: { publishTransport: true },
    });
    if (!transportOwner || !isLegacyPublishTransport(transportOwner)) return;

    // SINGLE-TARGET RETRY job ("Post again" / email retry link). Runs the exact
    // same guarded engine as before, but here in the worker (no Vercel 300s cap)
    // instead of inline in the HTTP request — which was timing out and stranding
    // targets in PUBLISHING. retryPublishTarget does its OWN atomic
    // FAILED→PUBLISHING claim, so a double-enqueue / double-click can't
    // double-post (the loser's claim returns count 0). A handled failure is
    // recorded inside it (target left FAILED + logged); we complete the job
    // rather than throw, so BullMQ never silently re-runs a publish.
    if (job.data.retryTargetId) {
      const targetId = job.data.retryTargetId;
      const result = await retryPublishTarget({
        postId: scheduledPostId,
        targetId,
      });
      if (!result.ok) {
        // Both retry routes (retry-target, retry-link) only enqueue and
        // return 202 immediately — this IS the only place a failed retry's
        // reason gets recorded anywhere the creator (or we) can see it.
        // Without this, a refusal here (e.g. the needsReauthAt terminal
        // precheck) was ONLY a Railway stdout line: a creator clicked Retry,
        // got a 202, and nothing observable happened. Best-effort — a
        // logging hiccup must not turn this into a retried/thrown job.
        console.log(
          `[worker] retry-target ${targetId} on post ${scheduledPostId} did not publish: ${result.error} (status ${result.status})`,
        );
        // F19 (2026-07-30 cross-review, codex GPT-5.6): a 409 from
        // retryPublishTarget is an EXPECTED concurrency/idempotency outcome,
        // not an error. Every 409 it can return is benign:
        //   - target is not FAILED (already PUBLISHING/PUBLISHED — a second
        //     rapid retry losing to the first, which published fine)
        //   - claim-lost (the atomic FAILED→PUBLISHING claim went to someone
        //     else — precisely the guard working)
        //   - the provider is still processing the previous attempt
        //   - PFM accepted it and reconciliation will settle it
        //   - campaign-gone, which retryPublishTarget ALREADY logs as WARN
        // Recording those as `level: ERROR` wrote "Retry failed" into the
        // creator-visible post timeline for a target that published
        // successfully, and fed any latch/banner logic keyed off ERROR logs.
        // Real failures (4xx config problems, 429 caps, 5xx) stay ERROR.
        const benignConflict = result.status === 409;
        await prisma.postLog
          .create({
            data: {
              scheduledPostId,
              level: benignConflict ? "INFO" : "ERROR",
              message: benignConflict
                ? `Retry skipped for target ${targetId}: ${result.error} (status ${result.status})`
                : `Retry failed for target ${targetId}: ${result.error} (status ${result.status})`,
            },
          })
          .catch((e) => {
            console.error(
              `[worker] failed to write retry-failure PostLog for ${scheduledPostId}/${targetId}:`,
              e instanceof Error ? e.message : e,
            );
          });
      }
      return;
    }

    // 1. Load the scheduled post with its targets and video
    const post = await prisma.scheduledPost.findUnique({
      where: { id: scheduledPostId },
      include: {
        video: true,
        targets: { include: { connectedAccount: true } },
        // Campaign default hashtags — the publish-time safety net so a post
        // whose own `hashtags` is null (created via a path that didn't stamp
        // the default) still publishes the campaign's hashtags. See
        // buildFinalCaption. campaign may be null for uncategorised posts.
        campaign: { select: { defaultHashtags: true } },
        // adminRole is needed to enforce provider eligibility at publish
        // time — a demoted reviewer must not keep publishing through a
        // direct (unapproved) Meta/TikTok/YouTube app (cross-feature P0-3).
        //
        // name + emailOn* are needed by the post-publish email step below
        // (success / failure email + "Hi {firstName}," greeting + per-user
        // opt-outs that gate the send).
        user: {
          select: {
            email: true,
            adminRole: true,
            plan: true,
            creatorTrialAcceptedAt: true, creatorTrialCompletedAt: true,
            trialEndsAt: true,
            stripeSubscriptionId: true,
            trialDecisionMade: true,
            name: true,
            emailOnPostSuccess: true,
            emailOnPostFailure: true,
          },
        },
        // ⛔ THE AUTO-EDIT PUBLISH GATES (owner 2026-08-04). Two columns per
        // linked editing request, projected through the gate module's own
        // select so the worker and every other reader evaluate the SAME facts.
        // Empty for every post that never raised an editing request — which is
        // every post in production today — so this join costs an index lookup
        // on EditRequest.scheduledPostId and changes nothing for them.
        plannedEditRequests: { select: EDIT_GATE_REQUEST_SELECT },
        batchEditRequest: { select: { ...EDIT_HOLD_REQUEST_SELECT, ...EDIT_GATE_REQUEST_SELECT } },
      },
    });

    if (!post) {
      console.log(`[worker] Post ${scheduledPostId} not found (deleted?) — skipping`);
      return;
    }

    // ⛔ Ripple V2 (owner spec Q4) — HANDED OFF TO STAFF, NEVER AUTO-PUBLISH.
    // A PRO/MAX post routed to the Google Sheet is published by a human. The
    // handoff path never mints a publishJobId, so the `!post.publishJobId`
    // refusal below already covers the normal case; this is the explicit,
    // greppable second lock, placed FIRST because it is the one whose failure
    // mode is a post going out to the platforms that a human is also about to
    // post. Cheap (the column is already loaded by the `include` above) and
    // unreachable for every LITE/FREE/ADMIN row, whose `publishHandoff` is NULL.
    if (post.publishHandoff) {
      console.log(
        `[worker] Post ${scheduledPostId} was handed off to the staff Sheet ` +
          `(${post.publishHandoff}) — refusing to publish; a human owns this post`,
      );
      return;
    }


    // Stale job check:
    // Every code path that enqueues a publish-post job MUST set
    // `post.publishJobId = job.id` in the same flow (see: app/api/posts/route.ts,
    // app/api/posts/[id]/route.ts PATCH, and the drive-watch block further
    // down in this file). If we're
    // processing a job but the post has
    // a null publishJobId, something is wrong (legacy row pre-migration,
    // partial write, or a direct queue insert) — refuse to publish. The
    // conservative default prevents double-posts.
    if (!post.publishJobId) {
      console.error(
        `[worker] Post ${scheduledPostId} has null publishJobId — refusing to publish (legacy row or partial write)`,
      );
      return;
    }
    if (job.id && post.publishJobId !== job.id) {
      console.log(
        `[worker] Stale job ${job.id} for post ${scheduledPostId} — newer job ${post.publishJobId} exists, aborting`,
      );
      return;
    }

    // Idempotent early-return for already-finalized posts.
    //
    // publishJobId is NEVER cleared on the success/finalize path, so after a
    // clean publish `post.publishJobId` still equals this `job.id`. If BullMQ
    // re-delivers the job (stalled-job false positive, attempts retry, or a
    // recently-completed job still in Redis), we re-enter the processor for a
    // post that is already PUBLISHED / PARTIALLY_PUBLISHED / FAILED. Throwing
    // the precondition below would record a spurious ERROR alert and burn all
    // retry attempts on work that is already done. Since the stale-job guard
    // above already confirmed this is OUR job (publishJobId === job.id), a
    // terminal status here means "this job already finished" — log and return
    // cleanly. Republishing would risk a double-post; doing nothing is correct.
    if (
      post.status === 'PUBLISHED' ||
      post.status === 'PARTIALLY_PUBLISHED' ||
      post.status === 'FAILED'
    ) {
      console.log(
        `[worker] Post ${scheduledPostId} already finalized (${post.status}) for job ${job.id} — idempotent skip (stalled re-delivery or retry)`,
      );
      return;
    }

    // PENDING_APPROVAL is included in the allowed set so a stray publish job
    // for a held post (e.g. a creator re-submitted SCHEDULED → PENDING_APPROVAL
    // while a stale job was still queued) does NOT trip the precondition and
    // record a spurious ERROR alert — we just skip it below. The worker NEVER
    // auto-publishes a held post; the brand approve path is the only thing that
    // moves it to SCHEDULED + enqueues a real job.
    precondition(post.status === 'SCHEDULED' || post.status === 'PUBLISHING' || post.status === 'CANCELLED' || post.status === 'REJECTED' || post.status === 'PENDING_APPROVAL',
      `Post ${scheduledPostId} has unexpected status: ${post.status}`);
    precondition(post.targets && post.targets.length > 0,
      `Post ${scheduledPostId} must have at least one target`);

    if (post.status === "PENDING_APPROVAL") {
      console.log(`[worker] Post ${scheduledPostId} is pending brand approval — holding (not publishing)`);
      return;
    }
    if (post.status === "CANCELLED") {
      console.log(`[worker] Post ${scheduledPostId} was cancelled — skipping`);
      return;
    }
    if (post.status === "REJECTED") {
      console.log(`[worker] Post ${scheduledPostId} was rejected — skipping`);
      return;
    }

   const editGate = evaluateEditGates(post, editGateRequestsForPost(post));
    if (editGate.applies && !editGate.mayPublish) {
      const why = editGate.blocking
        ? `${EDIT_GATE_LABEL[editGate.blocking]} (${editGate.blocking})`
        : "every gate is clear but the scheduled time has passed";
      console.log(
        `[worker] Post ${scheduledPostId} is held by the auto-edit gates — ${why}; not publishing`,
      );
      await prisma.postLog
        .create({
          data: {
            scheduledPostId,
            level: "WARN",
            message: editGate.blocking
              ? `Held: not published. ${EDIT_GATE_EXPLANATION[editGate.blocking]}`
              : `Held: not published. ${EDIT_GATE_RESCHEDULE_EXPLANATION}`,
          },
        })
        .catch((e) => {
          console.error(
            `[worker] failed to write edit-gate hold PostLog for ${scheduledPostId}:`,
            e instanceof Error ? e.message : e,
          );
        });
      // Best-effort, and deliberately AFTER the refusal is already decided: a
      // notification that fails must never be able to turn a hold into a
      // publish. The sweep re-announces on its own tick if this write is lost.
      if (editGate.blocking) {
        await notifyCreatorPostHeldByEditGate(
          scheduledPostId,
          post.userId,
          editGate.blocking,
        ).catch(() => false);
      } else {
        await notifyCreatorPostNeedsReschedule(
          scheduledPostId,
          post.userId,
        ).catch(() => false);
      }
      return;
    }


    // ⛳ THE TRIAL BOUNDARY — PAUSE, DO NOT PUBLISH (owner, 2026-09-06):
    // *"for the trial ending the posts that are leftover when the trial ends
    // shuoldnt go up and should be paused"*. See lib/posts/trial-hold.ts.
    //
    // ⛔ IT SITS ABOVE THE EDITOR HOLD, AND THE ORDER IS LOAD-BEARING. Both can
    // be true of one row, and the editor sentences promise "it will publish
    // once the edited video is back" — which is FALSE for a creator whose trial
    // ran out. The more fundamental refusal has to be the one the creator is
    // told about, or the product sends them to chase the wrong thing.
    //
    // Costs NOTHING: `post.user` is already loaded by the `include` above for
    // the post-publish email, and it already carries the exact four columns
    // `unpaidTrialOverAt` reads. No extra query, no extra round trip.
    //
    // Like every hold on this path we RETURN before the atomic
    // SCHEDULED → PUBLISHING claim, so the row is not touched: still SCHEDULED,
    // still holding its scheduledAt, its targets and its publishJobId. It
    // publishes by itself the moment the creator subscribes — see that module's
    // "HOW IT RESUMES" section.
    const trialHold = trialLapsedHoldReason(post, new Date());
    if (trialHold) {
      // Best-effort, matching the two holds below: a PostLog write that throws
      // must never turn a HOLD into a PUBLISH.
      await prisma.postLog
        .create({
          data: { scheduledPostId, level: "WARN", message: trialHold },
        })
        .catch((e) => {
          console.error(
            `[worker] failed to write trial-hold PostLog for ${scheduledPostId}:`,
            e instanceof Error ? e.message : e,
          );
        });
      console.log(
        `[worker] Post ${scheduledPostId} paused: the owner's free trial ended and no plan was chosen — not publishing. Row left SCHEDULED and resumable.`,
      );
      return;
    }

    // EDITOR HOLD (regressions from #1349 and #1351 — see lib/posts/editor-hold.ts).
    // TWO reasons, one predicate: the row is still out at the editor, OR the
    // editor delivered a cut the creator has not chosen yet. In both cases
    // `videoId` is the creator's RAW clips, so publishing here posts unedited
    // footage to real accounts while the finished cut sits in `editedVideoId`.
    // Hold instead: the row stays SCHEDULED, and the overdue-SCHEDULED
    // recovery cron re-enqueues it, so it publishes on its own once the hold
    // clears. This is the chokepoint EVERY enqueue path (compose, reschedule,
    // approve, ultra dispatch, recovery cron) funnels through — the route-level
    // check is defence in depth, not the fix.
    const editorHold = editorHoldReason(post);
    if (editorHold) {
      // Best-effort, matching the edit-gate hold twenty lines up: a PostLog
      // write that throws must never turn a HOLD into a PUBLISH.
      await prisma.postLog
        .create({
          data: {
            scheduledPostId,
            level: "WARN",
            message: editorHold,
          },
        })
        .catch((e) => {
          console.error(
            `[worker] failed to write editor-hold PostLog for ${scheduledPostId}:`,
            e instanceof Error ? e.message : e,
          );
        });
      console.log(
        `[worker] Post ${scheduledPostId} is held by the editor round trip (creativePhase=${post.creativePhase}, editedVideoId=${post.editedVideoId ?? "null"}) — not publishing`,
      );
      return;
    }

    // Timing guard: the worker is the single authority on WHEN a post
    // publishes. A mistimed BullMQ job — a stale delayed job left behind by a
    // DB-only re-slot, or clock skew — could fire well before scheduledAt and
    // publish early (the wrong-time class of bug). If a still-SCHEDULED post is
    // meaningfully in the future, re-enqueue it for the correct time and stop,
    // rather than publishing now. reEnqueueScheduledPublish swaps publishJobId,
    // so THIS job becomes stale (its claim below would no-op) and no duplicate
    // is possible. PUBLISHING posts are already mid-flight — never re-enqueued.
    if (
      post.status === "SCHEDULED" &&
      post.scheduledAt.getTime() > Date.now() + EARLY_REENQUEUE_BUFFER_MS
    ) {
      const claimed = await reEnqueueScheduledPublish({
        postId: scheduledPostId,
        expectedPublishJobId: post.publishJobId,
        scheduledAt: post.scheduledAt,
        now: Date.now(),
        reason: "publish job fired before scheduledAt",
      });
      console.log(
        `[worker] Post ${scheduledPostId} fired early (scheduledAt ${post.scheduledAt.toISOString()}) — ` +
          (claimed
            ? "re-enqueued for the correct time"
            : "another job already owns it; aborting"),
      );
      return;
    }

    const log = async (level: "INFO" | "WARN" | "ERROR", message: string) => {
      console.log(`[worker] [${level}] ${message}`);
      await prisma.postLog.create({
        data: { scheduledPostId, level, message },
      });
    };

    await log("INFO", `Publishing started — ${post.targets.length} target(s)`);

    // Auto-warmup bot removed (owner decision 2026-07-12: VAs do warmups, not a
    // bot). The publish worker no longer enqueues pre-post warmup sessions or
    // blocks on them.

    // Atomic claim (architecture P0-1 / scenarios P0-1): flip the post to
    // PUBLISHING only from a not-yet-finished state, gated on publishJobId.
    // If `count === 0` another worker/retry already claimed (or finished)
    // this post — bail rather than racing a second set of provider calls.
    //
    // ⚠️ THIS IS NOT THE FLEET-WIDE SINGLE-PUBLISH GUARANTEE, AND THE MAP THAT
    // SAID SO WAS WRONG (corrected 2026-09-06 by
    // __tests__/qa/workers-crons/c3-double-delivery-claims.db.test.ts, which
    // drives both statements concurrently against a real database).
    //
    // `PUBLISHING` is INSIDE this WHERE deliberately, so a stalled-checker
    // re-delivery can re-enter and finish a half-done post (C5). The cost of
    // that — and it is the right trade — is that two deliveries of the SAME
    // job id carry the same `publishJobId`, so BOTH `updateMany`s match and
    // BOTH return `count: 1`. Measured, not reasoned: `1 + 1`.
    //
    // What actually stops the second set of provider calls is the PER-TARGET
    // claim further down (`status: { in: ["SCHEDULED", "FAILED"] }`), which
    // EXCLUDES a target another processor already moved to PUBLISHING or
    // PUBLISHED. That statement is the guarantee; this one is a cheap early
    // bail for the ordinary "someone else finished it" case. Do not widen the
    // per-target set to include PUBLISHING without replacing the guarantee.
    const claim = await prisma.scheduledPost.updateMany({
      where: {
        id: scheduledPostId,
        publishJobId: post.publishJobId,
        publishTransport: null,
        status: { in: ["SCHEDULED", "PUBLISHING"] },
        // ⛔ THE HOLD, RE-ASSERTED BY POSTGRES IN THE STATEMENT THAT CLAIMS THE
        // ROW. `editorHoldReason` above read a snapshot taken ~one round trip
        // earlier (there is an `await log(...)` between them). A creator who
        // presses "Send to Ripple editors" inside that window has ALREADY been
        // charged 4 credits; without this the raw clips go out anyway. Compiles
        // to a NOT EXISTS over the indexed `EditRequest.scheduledPostId`.
        ...NO_OPEN_PAID_EDIT_REQUEST_WHERE,
      },
      data: { status: "PUBLISHING" },
    });
    if (claim.count === 0) {
      // ⛳ WHICH PREDICATE REFUSED? The message below is CREATOR-VISIBLE, and it
      // became false the moment `NO_OPEN_PAID_EDIT_REQUEST_WHERE` joined this
      // WHERE: on that cause nothing else "owns" the row — the creator's own
      // 4-credit job does — and the tick wrote no hold PostLog at all, so the
      // one path the CAS exists to cover was the one path that told the creator
      // nothing true. Re-read the relation (only on this rare zero-claim path,
      // and it is the indexed `EditRequest.scheduledPostId` lookup the claim
      // already does) and write the SAME sentence every other hold surface
      // uses. The sweep announces it on its own tick; this is the PostLog half.
      const raced = await prisma.scheduledPost
        .findUnique({
          where: { id: scheduledPostId },
          select: {
            plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
            batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
          },
        })
        .catch(() => null);
      if (raced && hasOpenPaidEditRequest(raced)) {
        await log("WARN", EDITOR_HOLD_OPEN_REQUEST_REASON);
        return;
      }
      await log(
        "WARN",
        "Could not claim post for publishing — another worker or a newer job already owns it. Aborting.",
      );
      return;
    }
    publishPostEvent(scheduledPostId, { status: "PUBLISHING" });

    // 2. Verify video still exists before publishing. The publish path is
    //    only entered via POST /api/posts (which validates a non-null
    //    videoId) + a BullMQ job enqueue, so reaching here without a
    //    videoId is a structural bug — handle it as a clean FAILED rather
    //    than letting `findUnique({ id: null })` throw at runtime. Also
    //    makes the type checker happy now that `videoId` is nullable.
    const videoCheck = post.videoId
      ? await prisma.video.findUnique({
          where: { id: post.videoId },
          select: { storagePath: true, mimeType: true },
        })
      : null;
    if (!videoCheck) {
      await log(
        "ERROR",
        post.videoId
          ? "Video file not found — it may have been deleted. Aborting publish."
          : "Post has no video attached — cannot publish. Aborting.",
      );
      await prisma.scheduledPost.update({
        where: { id: scheduledPostId },
        data: { status: "FAILED" },
      });
      publishPostEvent(scheduledPostId, { status: "FAILED" });
      // No targets reached publish — opt-out gated. Targets list is empty
      // here (the pre-publish branch hasn't touched per-target rows yet) so
      // the email falls back to the no-breakdown copy.
      //
      // Post-mortem #12: this promise resolves on outbox enqueue, NOT on
      // actual provider delivery. The email-outbox worker drains every
      // 60 s. The messageKey (`post-failure:<scheduledPostId>`) collapses
      // a publish-worker retry into a single send.
      if (post.user.email && post.user.emailOnPostFailure) {
        const firstName = post.user.name?.split(" ")[0] ?? null;
        await sendFailureEmail(post.user.email, scheduledPostId, [], {
          firstName,
        }).catch(() => {});
      }
      return;
    }

    // If any target is Instagram, run the source video through the
    // IG-compliance transcoder. This is a no-op for already-compliant MP4s,
    // a stream-copy remux for .MOV / fast-start-less MP4 (zero quality
    // loss), or a CRF-17 re-encode for unsupported codecs (visually
    // lossless). Cached as <path>.compat.mp4 so re-publishing skips it.
    const hasInstagramTarget = post.targets.some(
      (t) => t.connectedAccount.platform === "INSTAGRAM",
    );
    // Pre-publish gate: a corrupt/incomplete source video (e.g. a truncated
    // Drive import with no moov atom) must FAIL the post with a clear reason —
    // never be shipped as a broken asset that the platforms silently reject
    // (Instagram stalls until our poll times out; TikTok rejects outright).
    const failCorruptVideo = async (detail: string) => {
      await log(
        "ERROR",
        `Source video is corrupt or incomplete — please re-upload or re-import it. (${detail})`,
      );
      await prisma.scheduledPost.update({
        where: { id: scheduledPostId },
        data: { status: "FAILED" },
      });
      publishPostEvent(scheduledPostId, { status: "FAILED" });
      if (post.user.email && post.user.emailOnPostFailure) {
        const firstName = post.user.name?.split(" ")[0] ?? null;
        await sendFailureEmail(post.user.email, scheduledPostId, [], {
          firstName,
        }).catch(() => {});
      }
    };

    let publishStoragePath = videoCheck.storagePath;
    if (post.videoId && !storagePathHasFileExtension(publishStoragePath)) {
      try {
        const fixedPath = await ensureVideoStoragePathInBucket(
          publishStoragePath,
          videoCheck.mimeType,
        );
        if (fixedPath !== publishStoragePath) {
          await prisma.video.update({
            where: { id: post.videoId },
            data: { storagePath: fixedPath },
          });
          await deleteStorageObject(publishStoragePath).catch((e) =>
            console.warn(
              `[publish] Could not delete old storage key ${publishStoragePath} after extension fix:`,
              e instanceof Error ? e.message : e,
            ),
          );
          publishStoragePath = fixedPath;
          await log("INFO", `Added missing video file extension (${fixedPath})`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await log("WARN", `Could not add video file extension (${msg}) — proceeding with original key`);
      }
    }
    // NB: both branches below MUST use `publishStoragePath`, never
    // `videoCheck.storagePath` (bug C13). The extension-fix block above copies
    // the object to a new key, points Video.storagePath at it, and DELETES the
    // original — so `videoCheck.storagePath` is a key that no longer exists the
    // moment that block fires. `extensionForVideoMime` falls back to `.mp4`
    // even for an unknown/null mime, so the block reassigns whenever the key
    // has no extension at all. Passing the dead key made the download 404;
    // that throw is not a VideoDecodeError, so it landed in the generic catch
    // and logged "Transcoding failed … — proceeding with original" while
    // silently skipping the Instagram remux (and, on the non-IG branch, the
    // corruption pre-check entirely).
    if (hasInstagramTarget) {
      try {
        const result = await ensureInstagramCompatible(publishStoragePath);
        publishStoragePath = result.storagePath;
        if (result.action !== "skipped") {
          await log(
            "INFO",
            `Video ${result.action} for Instagram compliance (${result.storagePath})`,
          );
        }
      } catch (err) {
        if (err instanceof VideoDecodeError) {
          // Undecodable source — fail now, do NOT publish a broken file.
          await failCorruptVideo(err.message);
          return;
        }
        // A transcode-tool hiccup on a decodable source — fall back to the
        // original; a valid source file can still be accepted by the platforms.
        const msg = err instanceof Error ? err.message : String(err);
        await log("ERROR", `Transcoding failed: ${msg} — proceeding with original`);
      }
    } else {
      // No Instagram transcode to implicitly probe the file, so validate it
      // ourselves — otherwise a corrupt source sails straight to TikTok/YouTube.
      try {
        await assertDecodableVideo(publishStoragePath);
      } catch (err) {
        if (err instanceof VideoDecodeError) {
          await failCorruptVideo(err.message);
          return;
        }
        // Probe infra error (download/ffprobe), NOT a corruption verdict — don't
        // block a valid post on a transient issue; proceed as before.
        const msg = err instanceof Error ? err.message : String(err);
        await log("WARN", `Could not pre-validate video (${msg}) — proceeding`);
      }
    }

    // Get the public S3 URL for publishing.
    // S3 URLs are directly accessible by Meta/TikTok bots — no re-upload needed.
    const videoUrl = getPublicUrl(publishStoragePath);
    await log("INFO", `Video URL ready: ${videoUrl.substring(0, 150)}`);

    // Creator-chosen cover, if any. `undefined` means we send no cover fields
    // at all and the platform picks its own frame — the pre-feature default.
    //
    // `coverForPublish` then applies the creator's ZOOM. A cropped frame has
    // to become a real image because a `thumbnail_timestamp_ms` cannot carry a
    // crop, and only this process can decode a video. Without a crop it hands
    // `resolveVideoCover`'s answer straight back, so every cover saved before
    // 2026-09-01 publishes byte-identically. A render failure degrades to the
    // uncropped frame rather than failing the post — see lib/posts/cover-render.ts.
    const cover = await coverForPublish(
      resolveVideoCover(post.video),
      post.video,
      (message) => void log("WARN", message),
    );

    // Build final caption = description + hashtags, with a campaign-default
    // fallback when the post's own hashtags are empty (buildFinalCaption) — so
    // hashtags publish on EVERY platform regardless of how the row was created.
    const finalCaption = buildFinalCaption(
      post.description,
      post.hashtags,
      post.campaign?.defaultHashtags,
    );

    // Count targets that are PUBLISHED at the end of this run — including ones
    // already published by a prior attempt (the `continue` below). Only used to
    // gate the auto-link match job below (`publishedCount >= 2`); the final post
    // status + summary are derived from a fresh DB groupBy, not local counters.
    let publishedCount = 0;
    // Count of actual PFM publish attempts so far in THIS job — drives the
    // inter-target spacing below (only delay BETWEEN real publishes, never
    // before skipped/already-published targets).
    let pfmPublishAttempts = 0;

    // Batched cross-post (flag-gated). When every not-yet-published target is
    // POST_FOR_ME and each platform appears at most once, publish them all in
    // ONE PFM social_accounts[] call (1 request against the 5/sec key instead
    // of N). Anything else falls through to the proven per-target loop below.
    const useBatch =
      PUBLISH_BATCH_ENABLED &&
      isBatchEligible(
        post.targets
          .filter((t) => t.status !== "PUBLISHED")
          .map((t) => ({
            provider: t.connectedAccount.provider,
            platform: t.connectedAccount.platform,
          })),
      );
    if (useBatch) {
      const batchResult = await publishBatchForPost({
        post: {
          id: post.id,
          userId: post.userId,
          campaignId: post.campaignId,
          user: { adminRole: post.user.adminRole },
        },
        targets: post.targets.filter((t) => t.status !== "PUBLISHED"),
        videoUrl,
        // The PlatformPost's `mediaUrl` — the SAME expression the per-target
        // loop below hands `trackPublishedPost`, so a batched post and a
        // single-target post store the same media reference.
        thumbnailUrl: post.video?.thumbnailPath
          ? getPublicUrl(post.video.thumbnailPath)
          : null,
        cover,
        finalCaption,
        postDescription: post.description,
        postHashtags: post.hashtags,
        campaignDefaultHashtags: post.campaign?.defaultHashtags ?? null,
        log,
      });
      publishedCount = batchResult.publishedCount;
    }

    // 3. Publish to each target account (per-target path; skipped when batched)
    for (let i = 0; i < post.targets.length && !useBatch; i++) {
      const target = post.targets[i];
      if (target.status === "PUBLISHED") {
        publishedCount++;
        continue; // already done (retry scenario)
      }

      const account = target.connectedAccount;

      // Skip disconnected accounts
      if (account.disconnectedAt) {
        await log("WARN", `Account @${account.username} disconnected — skipping target`);
        await prisma.postTarget.update({
          where: { id: target.id },
          data: { status: "CANCELLED" },
        });
        continue;
      }

      // Auto-refresh expired tokens before publishing
      let currentToken = account.accessToken;
      if (account.tokenExpiresAt && new Date(account.tokenExpiresAt) < new Date()) {
        await log("WARN", `Token expired for @${account.username} — attempting refresh...`);
        try {
          await refreshAccountToken(account);
          // Re-fetch the updated token
          const refreshed = await prisma.connectedAccount.findUnique({
            where: { id: account.id },
            select: { accessToken: true },
          });
          if (refreshed) currentToken = refreshed.accessToken;
          await log("INFO", `Token refreshed for @${account.username}`);
        } catch (refreshErr) {
          const msg = refreshErr instanceof Error ? refreshErr.message : "Unknown error";
          await log("ERROR", `Token refresh failed for @${account.username}: ${msg} — reconnect your account`);
          await prisma.postTarget.update({
            where: { id: target.id },
            data: { status: "FAILED" },
          });
          continue;
        }
      }

      // Provider implementations decrypt `account.accessToken` themselves —
      // hand them an account object carrying the freshly-refreshed token so
      // a just-refreshed token isn't lost.
      const accountForPublish =
        currentToken === account.accessToken
          ? account
          : { ...account, accessToken: currentToken };
      const label = `${account.platform} @${account.username}`;

      // Atomic per-target claim + campaign-delete TOCTOU guard (architecture
      // P0-1 / scenarios P0-1), run as ONE interactive transaction so it
      // serializes against dissolveCampaign().
      //
      //  1. Move SCHEDULED|FAILED → PUBLISHING in one statement. A target
      //     already PUBLISHING was claimed by a prior attempt that may have
      //     posted upstream before crashing — re-posting it would create a
      //     duplicate live video, so we skip it. PUBLISHED is filtered earlier.
      //  2. Write-touch the ConnectedAccount row. dissolveCampaign() also
      //     writes that row (connectedAccount.updateMany: campaignId → null),
      //     so Postgres row-write locking serializes the two transactions:
      //     they cannot interleave. If this claim commits first, dissolve's
      //     in-transaction in-flight check sees the PUBLISHING target and
      //     aborts; if dissolve commits first, our write-touch blocks until
      //     it does, then the integrity re-read below sees the campaign gone.
      //  3. With the lock held, re-verify the campaign + account. If the
      //     campaign was deleted, revert the target → CANCELLED and skip —
      //     never publish to an account detached from a deleted campaign.
      type TargetClaim =
        | { kind: "ok" }
        | { kind: "claim-lost" }
        | { kind: "campaign-gone"; reason: string };

      const claimOutcome: TargetClaim = await prisma.$transaction(
        async (tx) => {
          const claim = await tx.postTarget.updateMany({
            where: { id: target.id, status: { in: ["SCHEDULED", "FAILED"] }, scheduledPost: { publishTransport: null } },
            // A direct publish never records a providerPostId, so one still
            // on the row is a SETTLED Post for Me attempt from before the
            // account moved to YOUTUBE_DIRECT. Left there, the PFM recovery
            // cron (which scans PUBLISHING + providerPostId) would ask Post
            // for Me about the OLD attempt mid-upload and flip this one FAILED.
            data: account.provider === "YOUTUBE_DIRECT"
              ? { status: "PUBLISHING", providerPostId: null }
              : { status: "PUBLISHING" },
          });
          if (claim.count === 0) return { kind: "claim-lost" };

          // Row-lock the account so this transaction serializes against
          // dissolveCampaign()'s connectedAccount.updateMany.
          await tx.connectedAccount.update({
            where: { id: account.id },
            data: { updatedAt: new Date() },
          });

          const check = await verifyTargetCampaignIntact(
            post.campaignId,
            account.id,
            tx,
          );
          if (!check.intact) {
            await tx.postTarget.update({
              where: { id: target.id },
              data: { status: "CANCELLED" },
            });
            return {
              kind: "campaign-gone",
              reason: check.reason ?? "campaign deleted",
            };
          }
          return { kind: "ok" };
        },
      );

      if (claimOutcome.kind === "claim-lost") {
        await log(
          "WARN",
          `[${i + 1}/${post.targets.length}] ${label} is already in-flight (PUBLISHING) — skipping to avoid a duplicate post. Verify on-platform and use retry-target if it did not publish.`,
        );
        continue;
      }
      if (claimOutcome.kind === "campaign-gone") {
        await log(
          "WARN",
          `[${i + 1}/${post.targets.length}] ${label}: campaign deleted mid-flight (${claimOutcome.reason}) — cancelling this target, not publishing`,
        );
        continue;
      }

      // Provider-eligibility guard (cross-feature P0-3). DIRECT providers
      // (META_DIRECT / TIKTOK_DIRECT / YOUTUBE_DIRECT) publish through our
      // OWN platform apps — only approved for reviewer accounts during App
      // Review. If a user connected accounts as a REVIEWER and was later
      // demoted to USER, those rows still carry a direct provider. Refuse
      // to publish through them rather than risk getting the apps flagged.
      //
      // YOUTUBE_DIRECT is the exception while YOUTUBE_DIRECT_ROLLOUT is on:
      // that is Ripple's own Google project, opened to every creator on
      // purpose (lib/providers/youtube-rollout.ts). Off, the rule is unchanged.
      const DIRECT_PROVIDERS = ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"];
      if (
        DIRECT_PROVIDERS.includes(account.provider) &&
        post.user.adminRole !== "REVIEWER" &&
        !(
          account.provider === "YOUTUBE_DIRECT" &&
          youtubeDirectPublishAllowed(post.user.adminRole)
        )
      ) {
        await prisma.postTarget.update({
          where: { id: target.id },
          data: { status: "FAILED" },
        });
        await log(
          "ERROR",
          `[${i + 1}/${post.targets.length}] ${label}: this account is on a direct provider but is no longer reviewer-eligible — please disconnect and reconnect it to re-route through Post for Me.`,
        );
        continue;
      }

      // Space consecutive PFM publish calls to stay under the 5 req/sec
      // per-project key limit — the 3-targets-fired-back-to-back burst is what
      // tripped the 429 storm. Only PFM targets draw on that shared key, so
      // direct-provider publishes don't count toward (or consume) the spacing.
      const isPfmTarget = account.provider === "POST_FOR_ME";
      if (isPfmTarget) {
        if (pfmPublishAttempts > 0 && PUBLISH_TARGET_SPACING_MS > 0) {
          await new Promise((r) => setTimeout(r, PUBLISH_TARGET_SPACING_MS));
        }
        pfmPublishAttempts++;
      }

      await log("INFO", `[${i + 1}/${post.targets.length}] Publishing to ${label}...`);

      let savedProviderPostId: string | undefined;
      try {
        let platformPostId: string;

        // All platforms flow through the provider abstraction so the
        // routing (direct vs POST_FOR_ME) is decided by account.provider.
        // TikTok + YouTube require per-post user-selected settings (no app
        // defaults — TikTok CSG Points 2-3, YouTube COPPA); stored on the
        // PostTarget at creation time.
        if (account.platform === "TIKTOK" && !target.tiktokPrivacyLevel) {
          throw new Error(
            "TikTok target missing required privacy_level: post was created before the compliant flow shipped, please reschedule.",
          );
        }
        // YouTube needs privacy + an explicit COPPA made-for-kids choice.
        // The posts API writes all four youtube* fields together, so a row
        // missing either is a legacy/malformed row — fail loudly rather
        // than silently default made-for-kids to false (a compliance gap).
        if (
          account.platform === "YOUTUBE" &&
          (!target.youtubePrivacy || target.youtubeMadeForKids === null)
        ) {
          throw new Error(
            "YouTube target missing required settings (visibility + made-for-kids): post was created before the YouTube flow shipped, please reschedule.",
          );
        }
        const result = await publishForAccount(accountForPublish, {
          videoUrl,
          cover,
          caption:
            account.platform === "YOUTUBE"
              ? buildYouTubePublishDescription(post.description)
              : finalCaption,
          idempotencyKey: target.id,
          onProviderPostCreated: async (providerPostId) => {
            // Record the id LOCALLY first. PFM has now accepted the post, so
            // even if the DB write below fails, the catch path must leave the
            // target PUBLISHING (not FAILED) for the recovery cron / external_id
            // adoption — never risk a duplicate by re-posting.
            savedProviderPostId = providerPostId;
            await prisma.postTarget.update({
              where: { id: target.id },
              data: { providerPostId },
            });
          },
          // Instagram Trial Reels: thread the per-target trial flag through
          // to the provider. Unlike TikTok/YouTube there is NO legacy-row
          // guard — the flag is optional and a null column is the valid
          // "normal reel" default (all pre-feature rows publish unchanged).
          // Only the POST_FOR_ME provider acts on it; META_DIRECT ignores
          // it (v1, documented in lib/providers/meta-direct.ts).
          instagram:
            account.platform === "INSTAGRAM" &&
            target.igTrialReelType &&
            !post.premiumRail
              ? {
                  trialReelType: target.igTrialReelType as IgTrialReelType,
                }
              : undefined,
          tiktok:
            account.platform === "TIKTOK"
              ? {
                  privacyLevel: target.tiktokPrivacyLevel as TikTokPrivacyLevel,
                  allowComment: target.tiktokAllowComment,
                  allowDuet: target.tiktokAllowDuet,
                  allowStitch: target.tiktokAllowStitch,
                  isBrandOrganic: target.tiktokIsBrandOrganic,
                  isBrandedContent: target.tiktokIsBrandedContent,
                }
              : undefined,
          youtube:
            account.platform === "YOUTUBE"
              ? {
                  title: buildYouTubePublishTitle(
                    target.youtubeTitle,
                    post.description,
                    post.hashtags,
                    post.campaign?.defaultHashtags,
                  ),
                  privacyStatus:
                    (target.youtubePrivacy as
                      | "public"
                      | "unlisted"
                      | "private") ?? "public",
                  // Default to "24" (Entertainment) for legacy targets
                  // without an explicit category — matches the planner
                  // default (DEFAULT_YOUTUBE_CATEGORY_ID). See
                  // lib/youtube/categories.ts for the full id-to-name map.
                  categoryId: target.youtubeCategoryId ?? "24",
                  // Guaranteed non-null by the guard above (legacy/malformed
                  // rows already threw). The `?? false` only satisfies the
                  // boolean | null type — it is never reached at runtime.
                  madeForKids: target.youtubeMadeForKids ?? false,
                }
              : undefined,
        });
        platformPostId = result.platformPostId;

        const publishedAt = new Date();
        await prisma.postTarget.update({
          where: { id: target.id },
          data: {
            status: "PUBLISHED",
            platformPostId,
            providerPostId: result.providerPostId,
            publishedAt,
          },
        });

        // A successful publish is live proof the credential is healthy —
        // clear any prior needsReauthAt flag (health-sweep #40). Best-effort:
        // this must never fail an already-live publish.
        await clearNeedsReauth(account.id).catch((e) => {
          console.error(
            `[publish] failed to clear needsReauthAt for account ${account.id}:`,
            e instanceof Error ? e.message : e,
          );
        });

        // Register the just-published post as a PlatformPost immediately so
        // it is tracked (views / earnings / matching) identically to a
        // scraped post from the moment it goes live — instead of only
        // converging when the next feed sync runs. Dedupe is on
        // (connectedAccountId, platformPostId): the later feed sync finds
        // this row and updates it rather than double-counting. Best-effort —
        // a tracking failure must not fail an already-live publish.
        try {
          await trackPublishedPost({
            postTargetId: target.id,
            connectedAccountId: account.id,
            platform: account.platform,
            platformPostId,
            caption: finalCaption,
            // post.video is guaranteed non-null here — the videoCheck
            // early-return above bails on null/missing video. Optional
            // chain is purely a type-narrowing concession to the new
            // nullable `videoId` schema.
            mediaUrl: post.video?.thumbnailPath
              ? getPublicUrl(post.video.thumbnailPath)
              : null,
            postedAt: publishedAt,
          });
        } catch (trackErr) {
          await log(
            "WARN",
            `[${i + 1}/${post.targets.length}] Published OK but failed to register PlatformPost for ${label}: ${trackErr instanceof Error ? trackErr.message : String(trackErr)} — feed sync will backfill it.`,
          );
        }

        publishedCount++;
        await log("INFO", `[${i + 1}/${post.targets.length}] Published to ${label} — post ID: ${platformPostId}`);
      } catch (err: unknown) {
        // Once PFM has accepted the POST (we hold a providerPostId), an
        // AMBIGUOUS error — poll-window timeout OR a transient 429/5xx/network
        // blip during polling — must NOT mark the target FAILED: that's the
        // "live on platform but shown FAILED" bug, and a later manual retry
        // could double-post. Leave it PUBLISHING; recoverStuckPublishingTargets()
        // asks PFM the authoritative outcome and settles it.
        if (shouldLeavePublishing(err, Boolean(savedProviderPostId))) {
          await log(
            "WARN",
            `[publish] left PUBLISHING for reconciliation cron (PFM accepted the post; ${
              err instanceof PfmPublishPendingError
                ? "poll window elapsed"
                : "transient error during poll"
            }) | providerPostId=${savedProviderPostId}`,
          );
          continue;
        }

        const message = err instanceof Error ? err.message : "Unknown error";
        const isAxiosLike = (e: unknown): e is { response?: { data?: unknown; status?: number } } =>
          typeof e === "object" && e !== null && "response" in e;
        const apiResponse = isAxiosLike(err) && err.response?.data
          ? JSON.stringify(err.response.data)
          : "No response body";
        const httpStatus = isAxiosLike(err) ? err.response?.status ?? "unknown" : "unknown";

        const transient = isTransientPublishError(err);

        // AMBIGUOUS-CREATE GUARD (transient errors only): a 5xx / 429 / network
        // blip on the non-idempotent PFM create is never re-POSTed inline, but
        // PFM may STILL have created the post while the HTTP response was lost —
        // onProviderPostCreated never fired, so savedProviderPostId is unset and
        // shouldLeavePublishing() above (which keys off it) let us fall through.
        // Before stranding the target FAILED and scheduling a retry that would
        // DOUBLE-POST the live video, look the post up by this target's single-
        // publish external_id (`post-target-<id>`). If PFM holds an orphan,
        // ADOPT it and leave the target PUBLISHING for recoverStuckPublishing-
        // Targets() to settle against PFM — mirrors the batch path's post-batch
        // adoption. Best-effort: a lookup hiccup falls through to FAILED.
        // Post for Me targets only: a direct publish never creates a PFM post,
        // and a target converted from Post for Me can still have an OLD,
        // settled one under this external_id, which would be "adopted" here
        // and strand a direct quota failure in PUBLISHING.
        if (transient && !savedProviderPostId && isPfmTarget) {
          const orphan = await findExistingPfmPostByExternalId(
            `post-target-${target.id}`,
          ).catch((e) => {
            console.error(
              `[publish] orphan-adoption lookup failed for target ${target.id}:`,
              e instanceof Error ? e.message : e,
            );
            return null;
          });
          if (orphan) {
            await prisma.postTarget.update({
              where: { id: target.id },
              data: { providerPostId: orphan },
            });
            await log(
              "WARN",
              `[${i + 1}/${post.targets.length}] ${label}: the provider errored (${message}) but a post exists upstream (external_id post-target-${target.id}) — left PUBLISHING for the reconciliation cron instead of retrying (would double-post) | providerPostId=${orphan}`,
            );
            continue;
          }
        }

        await prisma.postTarget.update({
          where: { id: target.id },
          data: { status: "FAILED" },
        });

        await log("ERROR", `[${i + 1}/${post.targets.length}] Failed ${label}: ${message} | HTTP ${httpStatus} | API: ${apiResponse}`);

        // Hard provider-credential failure (dead refresh token, invalidated/
        // revoked session)? Flag the account for reconnect (health-sweep #40)
        // — first detection wins, never re-stamped by a later failure of the
        // same still-broken account. Best-effort: must not abort the publish
        // loop.
        await stampNeedsReauthIfHardFailure(
          account.id,
          `${message} ${apiResponse}`,
        ).catch((e) => {
          console.error(
            `[publish] failed to stamp needsReauthAt for account ${account.id}:`,
            e instanceof Error ? e.message : e,
          );
        });

        // TikTok's 24h active-creator cap is transient — schedule an automatic
        // re-publish for after the window resets instead of stranding the
        // target FAILED for a manual retry. The cap code lives in the PFM error
        // body (apiResponse), so match on the full message. Best-effort: a
        // scheduling hiccup must not abort the publish loop.
        if (isTikTokRateCapError(`${message} ${apiResponse}`)) {
          const sched = await scheduleCapRetryIfEligible(target.id).catch(
            (e) => {
              console.error(
                `[publish] failed to schedule TikTok cap auto-retry for target ${target.id}:`,
                e instanceof Error ? e.message : e,
              );
              return null;
            },
          );
          // Follow the raw provider error with a plain-English line in the
          // Activity Log so the creator understands the FAILED TikTok target is
          // a transient platform limit that auto-recovers — not a broken post.
          if (sched?.scheduled && sched.nextAt) {
            await log("INFO", capRetryPendingMessage(label, sched.nextAt));
          }
        } else if (isYouTubeUploadQuotaError(`${message} ${apiResponse}`)) {
          // YouTube's daily upload quota: defer to just after the midnight-
          // Pacific reset instead of failing for good (youtube-quota-defer.ts).
          await deferYouTubeQuotaTarget(target.id, label, log);
        } else if (transient) {
          // TRANSIENT provider failure (5xx / network) with no post upstream
          // (the shouldLeavePublishing branch and the orphan-adoption guard
          // above already handled every accepted-upstream case): schedule a
          // bounded automatic retry via the cap-retry sweep instead of
          // stranding the target FAILED until a human clicks Retry. Permanent
          // errors (non-429 4xx, non-axios) never reach this branch.
          // Best-effort — a scheduling hiccup must not abort the publish loop.
          const sched = await scheduleTransientRetryIfEligible(target.id).catch(
            (e) => {
              console.error(
                `[publish] failed to schedule transient auto-retry for target ${target.id}:`,
                e instanceof Error ? e.message : e,
              );
              return null;
            },
          );
          if (sched?.scheduled && sched.nextAt) {
            const mins = Math.max(
              1,
              Math.round((sched.nextAt.getTime() - Date.now()) / 60_000),
            );
            await log(
              "INFO",
              `That looked like a temporary provider outage for ${label} — we'll retry automatically in ~${mins} min. No action needed.`,
            );
          } else if (sched?.exhausted) {
            // Budget spent and the provider is still failing — tell the creator
            // once via the shared give-up handler and leave it FAILED for a
            // manual retry.
            await notifyTransientRetryExhausted({
              userId: post.userId,
              postId: scheduledPostId,
              targetId: target.id,
              label,
            });
          }
        }
      }
    }

    // 4. Update overall post status (scenarios P1-2). The ladder itself lives
    // in lib/posts/publish-summary.ts's `derivePublishStatus` so this path and
    // `recomputeScheduledPostStatusAfterRecovery` below can never disagree —
    // read that function's docblock for the ordering rule and why the
    // in-flight check comes FIRST (bug C8: the PUBLISHING arm, whose whole job
    // is to suppress the premature failure email, was unreachable the moment
    // any single target went live, so a 3-target PFM batch that published 2 and
    // deferred the 3rd emailed the creator "your post had an issue").
    //
    // Derived from a fresh DB count of the persisted PostTarget rows — NOT the
    // per-run local counters — so a target cancelled by a prior partial run
    // (or any other path) is reflected correctly and a run that touched no
    // targets can never be mislabelled PUBLISHED. `total` comes from the same
    // groupBy for the same reason (see derivePublishStatus).
    const targetStatusCounts = await prisma.postTarget.groupBy({
      by: ["status"],
      where: { scheduledPostId },
      _count: { _all: true },
    });
    const countOf = (s: string): number =>
      targetStatusCounts.find((g) => g.status === s)?._count._all ?? 0;
    const totalTargets = targetStatusCounts.reduce(
      (acc, g) => acc + g._count._all,
      0,
    );
    const publishedTargets = countOf("PUBLISHED");
    const failedTargets = countOf("FAILED");
    const cancelledTargets = countOf("CANCELLED");
    // Targets still PUBLISHING/SCHEDULED never confirmed an outcome — the post
    // has NOT finished, whatever its live siblings did.
    const unresolvedTargets = countOf("PUBLISHING") + countOf("SCHEDULED");

    const finalStatus = derivePublishStatus({
      total: totalTargets,
      published: publishedTargets,
      failed: failedTargets,
      cancelled: cancelledTargets,
      stillProcessing: unresolvedTargets,
    });
    // Sync creative phase to publish outcome: full → POSTED, partial → ERROR,
    // ONLY on the status transition. Not a lock — creativePhase stays
    // user-editable afterward and a re-settle never moves it back.
    const settledPhase = await writeSettledPostStatus(prisma, scheduledPostId, finalStatus);
    publishPostEvent(scheduledPostId, {
      status: finalStatus,
      ...(settledPhase ? { creativePhase: settledPhase } : {}),
    });

    // Truthful summary — derived from the DB-settled target counts + finalStatus
    // via the pure helper, NOT the local `anyFailed` flag. A PFM target deferred
    // to the reconciliation cron stays PUBLISHING (the `PfmPublishPendingError`
    // path `continue`s before tripping `anyFailed`), so an `anyFailed`-keyed
    // message would falsely report "all published" for a post that hadn't
    // actually finished. `unresolvedTargets` (PUBLISHING/SCHEDULED) surfaces as
    // "still processing".
    const summary = summarizePublishOutcome(finalStatus, {
      total: totalTargets,
      published: publishedTargets,
      failed: failedTargets,
      cancelled: cancelledTargets,
      stillProcessing: unresolvedTargets,
    });
    await log(summary.level, summary.message);

    // 5. Post-settlement effects: cross-platform auto-link + the post-publish
    //    email/in-app notification, gated on the user's per-channel opt-outs.
    //    Both now live in lib/posts/publish-outcome-effects.ts because THIS is
    //    no longer necessarily the tick that settles the post: with the
    //    in-flight check hoisted to the top of `derivePublishStatus` (bug C8),
    //    a post whose last target is deferred to the reconciliation cron ends
    //    this job at PUBLISHING and settles later inside
    //    `recomputeScheduledPostStatusAfterRecovery`, which calls the SAME
    //    helper. A PUBLISHING finalStatus is a deliberate no-op there — no
    //    link, no email — which is exactly the premature "your post failed"
    //    email this fixes. The helper is idempotent (outbox messageKey +
    //    Notification.dedupeKey) and never throws.
    await runPublishOutcomeEffects(scheduledPostId, finalStatus);

    // Post-post auto-warmup bot removed (owner decision 2026-07-12: VAs do
    // warmups).
  },
  ),
  // stalledInterval bumped from 5min → 10min (effective stalled threshold is
  // stalledInterval × maxStalledCount = 20min). PFM polling runs up to 5min
  // per target and targets publish serially, so a 3-target post can
  // legitimately occupy a worker for ~15min. The previous 10min effective
  // window was tripping BullMQ's stalled detector mid-publish and re-queueing
  // the job — the user saw "1/2 published" / "skipping to avoid duplicate" on
  // every slow post even though the post WAS live on the platform. The
  // recovery cron below also settles any target that still ends up stuck.
  // concurrency 2 (was 5): PFM's shared per-project key allows only 5 req/sec.
  // 5 parallel jobs × 3 targets each was the thundering herd behind the 429
  // storm. 2 jobs × spaced targets (PUBLISH_TARGET_SPACING_MS) + Retry-After
  // backoff keeps us under the ceiling. Env-overridable for ops tuning.
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: Number(process.env.PUBLISH_WORKER_CONCURRENCY) || 2,
    stalledInterval: 10 * 60 * 1000,
    maxStalledCount: 2,
  }
);

if (worker) {
  attachWorkerEventAlerts(worker, ALERT_SOURCES.PUBLISH_POST);

  worker.on("completed", (job) => {
    console.log(`[worker] Job ${job.id} completed`);
    heartbeat("posting-bot", "ok", `Published post ${job.id}`);
  });

  worker.on("failed", (job, err) => {
    console.error(
      `[worker] Job ${job?.id} failed (attempt ${job?.attemptsMade}):`,
      err.message
    );
    heartbeat("posting-bot", "error", `Job ${job?.id} failed: ${err.message}`);
  });
}

// ─── Stuck-PUBLISHING recovery cron ──────────────────────────────────────────
//
// When BullMQ re-queues a publish job mid-flight (the original PFM POST
// succeeded but polling for the platform-post-id was still running when
// BullMQ thought the worker stalled), the original polling result is lost
// and the target sits PUBLISHING forever in our DB — even though the post
// is live on the platform. The user sees "1/2 published" instead of a
// clean PUBLISHED state.
//
// Since PR #81 saves the PFM `social_post_id` (providerPostId) BEFORE the
// blocking poll, we can resolve any stuck target by asking PFM directly.
// This cron runs every 60s on the publish replica only (PUBLISH_WORKER
// gate above), polls every PUBLISHING target older than 3min that has a
// providerPostId, and settles it to PUBLISHED / FAILED based on PFM's
// answer. PFM "still pending" → leave alone, try again next tick.
// recoverStuckPublishingTarget moved to lib/posting/publish-recovery.ts (see
// that module's docblock) so its PFM-settlement + needsReauthAt stamp/clear
// logic is unit-testable without importing this file's module-level BullMQ
// Worker/cron side effects. Imported above.

// recomputeScheduledPostStatusAfterRecovery MOVED to
// lib/posts/recompute-status.ts (imported above) — the body that used to sit
// here is now that module's, verbatim: same `derivePublishStatus` ladder (bug
// C8), same event payload, same trailing `runPublishOutcomeEffects` call (C8's
// second half), all of which stay ON by default so this file's single call site
// below behaves exactly as the inline copy did.
//
// It moved because being private to worker/index.ts meant the ONLY way a
// ScheduledPost could ever be re-settled against its CURRENT targets was this
// cron — and a cron that only settles targets FROM PUBLISHING cannot see the
// other way a target set changes: deleting a ConnectedAccount cascade-deletes
// its PostTargets (`PostTarget.connectedAccount onDelete: Cascade`), leaving
// the parent's status describing rows that no longer exist. Production
// 2026-08-02: 156 posts pinned at PARTIALLY_PUBLISHED with every SURVIVING
// target PUBLISHED. `DELETE /api/accounts/[id]` and the dedupe merge now call
// the same function at the moment the targets disappear, on their own `tx`.
//
// The wiring assertions that used to read this function's body live in
// __tests__/worker/publish-limbo-guards.test.ts, which now reads BOTH files.

// recoverStuckPublishingTargetsWithoutProviderId moved to
// lib/posting/publish-recovery.ts alongside recoverStuckPublishingTarget —
// same testability rationale. Imported above.

async function recoverStuckPublishingTargets(): Promise<void> {
  // Only resolve rows that have been quiet for >STUCK_TARGET_QUIET_MS —
  // anything fresher is likely an actively-polling worker. The scan itself
  // lives in lib/posting/publish-recovery.ts so its WHERE clause is testable;
  // read STUCK_TARGET_QUIET_MS's docblock there for why the old
  // `scheduledPost: { updatedAt: { lt: cutoff, gt: now-24h } }` filter made
  // this sweep unable to see 100% of the rows it exists to recover (bug C2).
  const stuck = await findStuckPublishingTargetsWithProviderId();

  // NB: do NOT early-return when this set is empty — the null-providerPostId
  // recovery below runs independently and must still execute.
  const touchedPosts = new Set<string>();
  if (stuck.length > 0) {
    console.log(`[publish-recovery] scanning ${stuck.length} stuck PUBLISHING target(s)`);
    for (const t of stuck) {
      if (!t.providerPostId) continue;
      const outcome = await recoverStuckPublishingTarget({
        id: t.id,
        providerPostId: t.providerPostId,
        providerAccountId: t.connectedAccount.providerAccountId,
        connectedAccountId: t.connectedAccount.id,
        scheduledPostId: t.scheduledPostId,
        platform: t.connectedAccount.platform,
        username: t.connectedAccount.username ?? "(unknown)",
        publishingSince: t.updatedAt,
      });
      if (outcome === "published" || outcome === "failed") {
        touchedPosts.add(t.scheduledPostId);
      }
    }
  }

  // Separately recover targets stuck PUBLISHING with NO providerPostId — these
  // can't be resolved via PFM (no id) and would otherwise sit PUBLISHING
  // forever. Revert them to FAILED so the user can retry. Merge the touched
  // posts so their parent status is recomputed below.
  const nullProviderTouched = await recoverStuckPublishingTargetsWithoutProviderId();
  for (const postId of nullProviderTouched) {
    touchedPosts.add(postId);
  }

  // And the third limbo state (bug C7): targets left at SCHEDULED under a post
  // that has already settled. No other sweep looks for these — both sweeps
  // above filter status='PUBLISHING', and recoverOverdueScheduledPosts requires
  // the PARENT to be SCHEDULED — so they sat untouched for 27 days in
  // production with nothing surfaced to the creator.
  const strandedScheduledTouched =
    await recoverScheduledTargetsUnderSettledParent();
  for (const postId of strandedScheduledTouched) {
    touchedPosts.add(postId);
  }

  for (const postId of touchedPosts) {
    await recomputeScheduledPostStatusAfterRecovery(postId).catch((e) =>
      console.error(
        `[publish-recovery] Failed to recompute status for post ${postId}:`,
        e instanceof Error ? e.message : e,
      ),
    );
  }
}

if (publishActive) {
  // Run once at boot to settle any rows already stuck from before this deploy.
  void recoverStuckPublishingTargets().catch((e) =>
    console.error("[publish-recovery] boot sweep failed:", e instanceof Error ? e.message : e),
  );
  // Then every 60s on a single replica.
  cron.schedule("* * * * *", () => {
    void safeWithCronLock("publish-stuck-recovery", 5 * 60 * 1000, async () => {
      await recoverStuckPublishingTargets();
    });
  }, { name: "publish-stuck-recovery" });
  console.log("[publish-recovery] stuck-PUBLISHING recovery cron registered (every 60s)");
}

// ─── Overdue-SCHEDULED recovery cron ─────────────────────────────────────────
//
// The publish pipeline has no scan-for-due-posts loop — a SCHEDULED post fires
// only when its per-post BullMQ delayed job is delivered. If that job is
// missing, stale, or mistimed (a DB-only re-slot of scheduledAt, a Redis
// hiccup during the original enqueue, an eviction, or a worker that was down
// across the fire time), the row sits SCHEDULED forever and never publishes.
// This sweep is the safety net: it re-enqueues any overdue SCHEDULED post.
// reEnqueueScheduledPublish CAS-swaps publishJobId, so any stale/in-flight job
// for the same post no-ops its claim — re-enqueuing can't double-post. Runs on
// the publish replica only (same gate as the stuck-PUBLISHING cron).
// health-sweep finding 4 (idle-heartbeat false CRITICAL): the posting-bot
// heartbeat was previously written ONLY from the BullMQ `completed`/`failed`
// handlers above — activity-only. A naturally quiet publish queue (e.g.
// 04:00–10:00Z with zero due posts) then let the heartbeat go stale past its
// 6h threshold, firing a false CRITICAL "heartbeat stale — worker may be
// down" plus a derived ANOMALY_OUTAGE, even though the process was healthy
// and simply had nothing to publish. Fix: also write an "alive" heartbeat
// from this cron's MAIN LOOP tick below (runs every 60s regardless of
// whether any post is due — that's the "idle tick" this needs), throttled via
// `shouldWriteIdleHeartbeat` (lib/worker-heartbeat.ts) so staleness now means
// the PROCESS is gone, not that the queue was quiet. The per-job
// completed/failed heartbeat writes above are UNCHANGED and still fire on
// every publish.
let lastIdleHeartbeatWriteAt = 0;

/**
 * F18: the ONE cron-lock name every call site of the DESTRUCTIVE Drive
 * target-less sweep must hold — the boot sweep and the 60s recurring tick
 * alike. `recoverDriveTargetlessShells` can delete a user's S3 object + Video
 * (whose delete cascades through the ScheduledPost), so it has to be
 * single-flight across the whole fleet. Two different lock names — which is
 * what shipped before — exclude nothing.
 */
const DESTRUCTIVE_SWEEP_LOCK = "drive-targetless-recovery";
const DESTRUCTIVE_SWEEP_LOCK_TTL_MS = 5 * 60 * 1000;

if (publishActive) {
  // Boot sweep — heals rows already overdue from before this deploy (e.g. the
  // Drive rows re-slotted directly in the DB after #338).
  void recoverOverdueScheduledPosts().catch((e) =>
    console.error(
      "[scheduled-recovery] boot sweep failed:",
      e instanceof Error ? e.message : e,
    ),
  );
  cron.schedule("* * * * *", () => {
    void safeWithCronLock("scheduled-overdue-recovery", 5 * 60 * 1000, async () => {
      await recoverOverdueScheduledPosts();
      // ⛳ THE OTHER HALF OF THE AUTO-EDIT HOLD, AND IT RUNS HERE FOR A REASON.
      // `recoverOverdueScheduledPosts` above now REFUSES to re-enqueue an
      // edit-gated post (NOT_EDIT_GATED_WHERE). That refusal is silent by
      // itself, and a post that silently does not publish is indistinguishable
      // from a post that vanished — the exact failure the owner named. This
      // sweep reads the SAME set the refusal excludes and tells the creator
      // which step is blocking, or that the gates cleared and the post now
      // needs a new time. It NEVER writes a post row, never enqueues, and never
      // publishes; the worst it can do is fail to send a notification, which is
      // why it is `.catch`-ed rather than allowed to abort the tick.
      await sweepEditGateHeldPosts().catch((e) =>
        console.error(
          "[edit-gate-sweep] sweep failed:",
          e instanceof Error ? e.message : e,
        ),
      );
      // ⛔ Ripple V2 (spec Q4/Q10, owner decision D6): the ONE owner of a
      // `SHEET_PENDING` row. That state is excluded from the sweep above by
      // `NOT_HANDED_OFF_WHERE` and blocked at this worker's publish claim, so
      // nothing else in the system will ever look at it — a post whose Sheet
      // write failed was in NO queue at all. This retries the append
      // IDEMPOTENTLY (it reads the sheet's identity columns first, so a lost
      // response can never become a second row a human posts twice) and alerts
      // on whatever it cannot place, which is the internal-alerting half of the
      // trade spec Q10 made when it decided the customer is never told.
      //
      // Inside the SAME `scheduled-overdue-recovery` cron lock as the sweep
      // above, so it is fleet-wide single-flight: two replicas appending the
      // same pending row concurrently is exactly the duplicate the identity read
      // exists to prevent, and the read cannot see a peer's in-flight append.
      //
      // Makes ZERO Google calls when nothing is pending — which is every tick in
      // every environment until the four handoff variables are set AND a handoff
      // has actually failed. Isolated so a Sheets outage can never stop the
      // Drive sweep below from running.
      await recoverPendingSheetHandoffs().catch((e) =>
        console.error(
          "[sheet-handoff-recovery] sweep failed:",
          e instanceof Error ? e.message : e,
        ),
      );
      // ⛳ THE EXIT THE ARCHIVE PATH COULD NOT TAKE ITSELF (owner 2026-09-06:
      // "it should notify the partner if the boosted campaign was archived").
      // Archiving a UGC deal writes `archivedAt` and stops new posts, but every
      // row already handed off stayed LIVE in front of a partner who then kept
      // posting for a torn-down deal. `lib/campaign-archive.ts` deliberately
      // does NOT call Google — a round-trip inside a user's archive request
      // would leave the deal archived with live rows and nothing to re-drive
      // them if it died between the two. This sweep re-derives its work from
      // `Campaign.archivedAt` every tick instead, so that crash window closes by
      // construction and a retry is a no-op (the retraction is idempotent).
      //
      // Runs INSIDE the same `scheduled-overdue-recovery` lock as its two
      // siblings, and it must: it deletes rows the sweep above may be appending
      // and the write-back below may be reading. Ordered AFTER the placement
      // sweep so a row placed this tick for an archived deal is taken straight
      // back out (that sweep also now excludes archived campaigns, which is the
      // real fix — this ordering is the belt to its braces).
      //
      // Makes ZERO Google calls when no archived deal has a handed-off post.
      // Isolated so a Sheets outage cannot stop the write-back or Drive sweeps.
      await retractArchivedCampaignHandoffs().catch((e) =>
        console.error(
          "[sheet-archived-retraction] sweep failed:",
          e instanceof Error ? e.message : e,
        ),
      );
      // ⛔ THE RETURN LEG OF THE SAME HANDOFF, and the half that was missing.
      // The sweep above gets a post INTO the Sheet. Nothing read back out of
      // it, so `SHEET_WRITTEN` — "the row is in front of staff" — was the LAST
      // state a handed-off post ever reached: the moment a human published it,
      // the ScheduledPost stayed SCHEDULED, every PostTarget stayed SCHEDULED
      // with a NULL publishedAt, no PlatformPost was ever minted, and the post
      // earned nothing and showed no views. This reads the staff-filled
      // "Posted at (UTC)" column and settles the row through the SAME helpers
      // the ordinary publish path uses.
      //
      // Runs INSIDE the same `scheduled-overdue-recovery` lock, and it needs
      // that lock for the same reason its sibling does: it is the only thing
      // that turns a spreadsheet cell into PUBLISHED targets + an earnings
      // record, and two replicas doing that concurrently is the double-count
      // its per-target CAS exists to prevent (the lock is the cheaper first
      // line; the CAS is the one that must hold when the lock does not).
      //
      // Makes ZERO Google calls when nothing is SHEET_WRITTEN. Isolated so a
      // malformed staff cell — or a Sheets outage — can never stop the Drive
      // sweep below from running.
      await syncStaffPublishedHandoffs().catch((e) =>
        console.error(
          "[sheet-handoff-writeback] sweep failed:",
          e instanceof Error ? e.message : e,
        ),
      );
      // #42: heal Drive-imported shells that landed with a Video but zero
      // PostTargets (crash between create and createMany before the
      // transactional wrap). Restores targets from the watch folder, or
      // clears the driveFileId marker so the next poll re-imports.
      //
      // F18 (2026-07-30 cross-review, codex GPT-5.6): this MUST hold
      // DESTRUCTIVE_SWEEP_LOCK — the same lock as the boot sweep below — not
      // just the enclosing "scheduled-overdue-recovery" lock. Two DIFFERENT
      // lock names exclude nothing: during a multi-replica deploy near a
      // minute boundary, replica A could win the boot lock while replica B
      // won the recurring lock, and both would scan and delete the SAME
      // shell's S3 object + Video. One shared lock is what makes this sweep
      // fleet-wide single-flight. (lib/drive/recover-targetless-shells.ts's
      // F16 claim transaction is the second, independent layer: even under a
      // lock failure it revalidates under a row lock before deleting, and a
      // Video a peer already deleted is benign rather than an alert.)
      await safeWithCronLock(DESTRUCTIVE_SWEEP_LOCK, DESTRUCTIVE_SWEEP_LOCK_TTL_MS, () =>
        recoverDriveTargetlessShells(),
      ).catch((e) =>
        console.error(
          "[drive-targetless-recovery] sweep failed:",
          e instanceof Error ? e.message : e,
        ),
      );
      // Idle-alive heartbeat — see the block comment above. Only the replica
      // that wins the cron-lock writes it, mirroring how every other
      // heartbeat in this file is a single fleet-wide signal, not per-replica.
      const nowMs = Date.now();
      if (shouldWriteIdleHeartbeat(lastIdleHeartbeatWriteAt, nowMs)) {
        lastIdleHeartbeatWriteAt = nowMs;
        await heartbeat(
          "posting-bot",
          "ok",
          "Worker alive (idle main-loop tick — no publish activity required)",
        );
      }
    });
  }, { name: "scheduled-overdue-recovery" });
  console.log("[scheduled-recovery] overdue-SCHEDULED recovery cron registered (every 60s)");

  // F15 hardening (2026-07-29): this boot call used to run UNLOCKED, unlike
  // the 60s recurring tick above. recoverDriveTargetlessShells can delete a
  // user's S3 object + Video, so a multi-replica boot (every replica runs this
  // module top-level on startup) could run the destructive sweep concurrently
  // across replicas — the same row picked up by two racing deletes. Still
  // gated by the enclosing `if (publishActive)`.
  //
  // F18 (2026-07-30): the lock name is now SHARED with the recurring tick
  // above via DESTRUCTIVE_SWEEP_LOCK. F15's original "dedicated lock name so
  // the fix stays scoped" was the bug: `drive-targetless-recovery-boot` and
  // the recurring tick's `scheduled-overdue-recovery` are different Redis
  // keys, so a boot sweep and a recurring sweep on two replicas excluded
  // NOTHING and could both delete the same shell.
  void safeWithCronLock(DESTRUCTIVE_SWEEP_LOCK, DESTRUCTIVE_SWEEP_LOCK_TTL_MS, () =>
    recoverDriveTargetlessShells(),
  ).catch((e) =>
    console.error(
      "[drive-targetless-recovery] boot sweep failed:",
      e instanceof Error ? e.message : e,
    ),
  );
}

// ─── Auto-retry sweep cron (TikTok cap + transient provider errors) ─────────
//
// Replays FAILED targets whose scheduled auto-retry is now due (their
// `autoRetryAt` has passed) — both TikTok 24h active-creator cap deferrals
// (lib/posts/cap-retry.ts, ~24h out) and transient 5xx/network publish
// failures (lib/posts/transient-retry.ts, ~10m/20m/40m out). Each replay runs
// through the same retryPublishTarget engine as the manual "Post again"
// button, whose atomic FAILED→PUBLISHING claim makes a duplicate post
// impossible. A 5-minute cadence is plenty for both schedules; runs on the
// publish replica only (same gate as the recovery crons).
if (publishActive) {
  // Boot sweep — replay any targets that came due while this worker was down.
  void recoverCapDeferredTargets().catch((e) =>
    console.error(
      "[cap-retry] boot sweep failed:",
      e instanceof Error ? e.message : e,
    ),
  );
  cron.schedule("*/5 * * * *", () => {
    void safeWithCronLock("tiktok-cap-retry", 5 * 60 * 1000, async () => {
      await recoverCapDeferredTargets();
    });
  }, { name: "tiktok-cap-retry" });
  console.log("[cap-retry] TikTok cap auto-retry cron registered (every 5m)");
}

// ─── TOMBSTONE (2026-08-08): the VA warmup MISSED sweep cron lived here ──────
//
// `* * * * *` under the `warmup` role, cron-locked as "va-warmup-missed-sweep".
// One atomic `updateMany` flipped a per-post `VaWarmupTask` from PENDING to
// MISSED once its PRE/POST window closed unclaimed, so a silently-skipped warmup
// became a surfaced datapoint on the runsheet. Deleted with the in-app warmup
// product — there is no VaWarmupTask table any more.

// ─── Dead-thumbnail confirmation backfill (2026-07-24) ──────────────────────
//
// Runs `scripts/backfill-mirror-thumbnails.ts`'s callable core on a
// schedule. Before this cron existed, that script had NO trigger anywhere in
// the repo except a manual/externally-scheduled run — so
// lib/inspiration/thumbnail-dead-state.ts's confirmation count never
// advanced (nothing else calls recordRecoveryAttempt) and no row was ever
// marked dead, no matter how many rows were genuinely gone.
//
// Cadence (every 6h) is deliberately INDEPENDENT of the safety property that
// makes a dead-mark trustworthy: THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS (20h,
// lib/inspiration/thumbnail-dead-state.ts) is what actually enforces "3
// SEPARATE occasions" before a row can be marked dead, at the decision-logic
// level — not this schedule. That split means neither a faster cadence here
// nor a manually re-run backfill script can ever confirm a transient outage
// as permanent death; 6h just controls how promptly a recoverable tile gets
// repaired.
//
// Role: housekeeping — this is corpus-wide bookkeeping (same family as
// stripe-connect-payouts / wise-batch-payouts / media-url-backfill /
// email-outbox, its ROLE_QUEUES role-mates), not user-facing scrape/enrich
// work. Concretely, Scheduler-Poster (WORKER_ROLES=publish,housekeeping,
// warmup) is the service that runs this in production today —
// Inspiration-Scraper (WORKER_ROLES=scrape,enrich) does NOT have
// housekeeping active, so it correctly never registers this cron. See
// lib/worker/roles.ts's coverage invariant.
//
// Budget: mirroring an already-valid stored URL to durable storage is a
// plain HTTP GET (zero RapidAPI spend, the overwhelming majority of rows);
// only a row whose direct fetch fails falls through to the budget-gated
// ("bulk" tier, negative-cached) heal rung in
// lib/inspiration/heal-thumbnail.ts — the EXISTING budget/deferral
// convention, unchanged by this cron. THUMBNAIL_DEAD_CONFIRMATION_LIMIT_PER_MODEL
// bounds rows scanned per model per tick so one run stays comfortably inside
// the cron-lock TTL below even in the worst case (every scanned row needs a
// heal attempt).
const THUMBNAIL_DEAD_CONFIRMATION_LIMIT_PER_MODEL = (() => {
  const raw = Number(process.env.THUMBNAIL_DEAD_CONFIRMATION_LIMIT_PER_MODEL);
  return Number.isFinite(raw) && raw > 0 ? raw : 300;
})();

if (roles.has("housekeeping")) cron.schedule("0 */6 * * *", () => {
  void safeWithCronLock("thumbnail-dead-confirmation", 15 * 60 * 1000, async () => {
    const summary = await runBackfillMirrorThumbnails({
      limit: THUMBNAIL_DEAD_CONFIRMATION_LIMIT_PER_MODEL,
    });
    console.log(
      `[cron] thumbnail-dead-confirmation: ${summary.totalRepaired} thumbnail(s) durable, ` +
        `${summary.totalNeedsRescrape} row(s) still need a fresh scrape`,
    );
    // Corruption detector (see Stats.malformedUrl in the backfill core). The
    // core already console.errors its own detail line; this re-states it at
    // the cron boundary so the alert is visible in the `[cron]` log stream a
    // human actually watches, not only in the script's verbose output.
    if (summary.totalMalformedUrl > 0) {
      console.error(
        `[cron] thumbnail-dead-confirmation: ${summary.totalMalformedUrl} row(s) store a ` +
          `MALFORMED thumbnail url — a write-path bug (check MEDIA_CDN_URL on the ` +
          `producer services). See the [backfill-mirror-thumbnails] MALFORMED-URL ALERT above.`,
      );
    }
  });
}, { name: "thumbnail-dead-confirmation" });
if (roles.has("housekeeping")) console.log("[thumbnail-dead-confirmation] cron registered (every 6h)");

// ─── Engagement worker ───────────────────────────────────────────────────────
// REMOVED (Tier B warmup-strip, owner decision 2026-07-12: VAs do warmups, not
// a bot). This Worker consumed the "engagement-session" BullMQ queue and ran
// the browser-bot engine (lib/engagement/instagram-bot.ts / tiktok-bot.ts,
// both deleted). Its only producer (POST /api/accounts/[id]/engagement) was
// also deleted — it 403'd unconditionally under WARMUP_FEATURE_ENABLED=false
// and had no live UI caller. `engagementQueue` itself stays exported from
// lib/queue.ts: app/api/posts/[id]/route.ts still does a defensive
// `engagementQueue.getJob(...)` lookup on post cancel/reschedule.

// ─── Video matching worker ──────────────────────────────────────────────────

const matchWorker = roles.has("publish") ? new Worker<MatchJobData>(
  "match-videos",
  withWorkerAlerts<MatchJobData, void>(
    {
      source: ALERT_SOURCES.MATCH_VIDEOS,
      buildContext: (job) => ({
        userId: job.data.userId,
        force: job.data.force,
      }),
    },
    async (job: Job<MatchJobData>) => {
    const { userId, force } = job.data;
    console.log(`[match-worker] Starting match job for user ${userId}`);

    // Deterministic Ripple grouping FIRST: link all platform posts that share
    // a ScheduledPost (we know they're the same video) before the fuzzy
    // matchers run. Combined with the matchers' scheduledPostTargetId:null
    // scope, this guarantees Ripple-published legs are grouped by the
    // authoritative signal and never mis-grouped/split by hash/caption.
    const linkResult = await linkFromScheduledPosts(userId);
    console.log(
      `[match-worker] Scheduled post groups: ${linkResult.groupsCreated}, links: ${linkResult.linksCreated}`
    );

    const hashResult = await generateHashes(userId, { force });
    console.log(`[match-worker] Hashed: ${hashResult.hashed}, failed: ${hashResult.failed}`);

    const matchResult = await matchByHash(userId);
    console.log(
      `[match-worker] Groups: ${matchResult.groupsCreated}, links: ${matchResult.linksCreated}, merges: ${matchResult.groupsMerged}`
    );

    // Caption-based matcher catches pairs the hash matcher misses —
    // IG and TikTok routinely serve different thumbnails for the same
    // video (different crops, cover frames, watermarks), so dHash
    // alone leaves most cross-platform pairs unlinked. matchByCaption
    // requires (within 20 min) AND (40% caption Jaccard OR hash match);
    // it only links posts that aren't already in a UnifiedVideo, so
    // running after matchByHash is safe — no double-grouping.
    const captionResult = await matchByCaption(userId);
    console.log(
      `[match-worker] Caption-match groups: ${captionResult.groupsCreated}, links: ${captionResult.linksCreated}`
    );
  },
  ),
  { connection: getRedisConnection(), prefix: getQueuePrefix(), concurrency: 3, stalledInterval: 5 * 60 * 1000, maxStalledCount: 2 }
) : null;

if (matchWorker) attachWorkerEventAlerts(matchWorker, ALERT_SOURCES.MATCH_VIDEOS);

matchWorker?.on("completed", (job) => {
  console.log(`[match-worker] Job ${job.id} completed`);
});

matchWorker?.on("failed", (job, err) => {
  console.error(`[match-worker] Job ${job?.id} failed:`, err.message);
});

// ─── Stripe Connect payout worker ───────────────────────────────────────────

const stripeConnectPayoutWorker = roles.has("housekeeping") ? new Worker<StripeConnectPayoutJobData>(
  "stripe-connect-payouts",
  withWorkerAlerts<StripeConnectPayoutJobData, void>(
    {
      source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
      buildContext: (job) => ({
        kind: job.data.kind,
        payCycleId: "payCycleId" in job.data ? job.data.payCycleId : undefined,
        payCycleFundingId:
          "payCycleFundingId" in job.data ? job.data.payCycleFundingId : undefined,
      }),
    },
    async (job: Job<StripeConnectPayoutJobData>) => {
      switch (job.data.kind) {
        case "fund":
          await runStripeConnectFundJob({
            payCycleId: job.data.payCycleId,
            payCycleFundingId: job.data.payCycleFundingId,
          });
          break;
        case "reconcile-funding":
          await runStripeConnectFundingReconciliation();
          break;
        case "strand-recovery":
          await runStripeConnectStrandRecoveryJob();
          break;
        case "transfer":
          await runStripeConnectTransferJob();
          break;
        case "track-payouts":
          await runStripeConnectPayoutTracking();
          break;
      }
    },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 3,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
) : null;

if (stripeConnectPayoutWorker) attachWorkerEventAlerts(
  stripeConnectPayoutWorker,
  ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
);

stripeConnectPayoutWorker?.on("completed", (job) => {
  console.log(`[stripe-connect-payouts] Job ${job.id} completed (${job.data.kind})`);
  heartbeat(
    "stripe-connect-payouts",
    "ok",
    `Completed ${job.data.kind}`,
  );
});

stripeConnectPayoutWorker?.on("failed", (job, err) => {
  console.error(
    `[stripe-connect-payouts] Job ${job?.id} failed (${job?.data.kind}):`,
    err.message,
  );
  heartbeat(
    "stripe-connect-payouts",
    "error",
    `Job ${job?.id} failed: ${err.message}`,
  );
});

// ─── Wise batch-payout worker ───────────────────────────────────────────────
// Pays a WISE-routed cycle's creators from the brand's own Wise balance at close
// (kind "batch"), plus hourly reconcile ticks (track-payouts, strand-recovery).
// Same housekeeping role + alert wrapper shape as the Connect payout worker.

const wiseBatchPayoutWorker = roles.has("housekeeping") ? new Worker<WiseBatchJobData>(
  "wise-batch-payouts",
  withWorkerAlerts<WiseBatchJobData, void>(
    {
      source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
      buildContext: (job) => ({
        kind: job.data.kind,
        payCycleId:
          "payCycleId" in job.data ? job.data.payCycleId : undefined,
      }),
    },
    async (job: Job<WiseBatchJobData>) => {
      switch (job.data.kind) {
        case "batch":
          await runWiseBatchPayout({ payCycleId: job.data.payCycleId });
          break;
        // Phase F cursor sweeps (lib/payout/wise-reconcile.ts), wired onto the same
        // hourly ticks the cron enqueues.
        //
        // These were previously an explicit `break;` no-op whose comment said the
        // cursor replacements were "not yet implemented" and that skipping them was
        // fail-safe because "the hardened webhook still drives payment state". Both
        // claims were wrong: the sweeps HAD been implemented (and tested), and a Wise
        // transfer that was created but never FUNDED emits NO webhook at all — so the
        // rows the manual + batch lanes deliberately leave SENT for reconciliation had
        // nothing whatsoever reconciling them.
        //
        // track-payouts: confirm/fail SENT rows against the real Wise state, alert on
        // poll failures and on rows stuck non-terminal past 6h (the created-but-unfunded
        // case, which needs MANUAL reconciliation — the sweep never guesses money state).
        // strand-recovery: alert-only observers for never-dispatched and null-id rows.
        case "track-payouts":
          await runWiseTrackPayoutsSweeps();
          break;
        case "strand-recovery":
          await runWiseStrandRecoverySweeps();
          break;
      }
    },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    // Codex F4/F5(a) + G3(F3): PER-PROCESS serialization (was 3). This bounds the
    // all-or-nothing balance pre-flight to one batch AT A TIME WITHIN THIS worker
    // PROCESS — it is NOT a global/cross-process guarantee: up to 3 full-worker
    // Railway services run the "housekeeping" role by default, so two batches for
    // the same brand CAN still run concurrently across processes. Cross-process
    // safety therefore does NOT rest on this concurrency:1; it rests on (a) the
    // guarded PENDING/APPROVED→SENT row claims (exactly one claimer settles each
    // row) and (b) Wise's own atomic insufficient-funds rejection at fund time (now
    // parsed as a definitive REJECTED — see fundTransfer), which fails an
    // over-drawing transfer rather than silently half-paying. Batches are rare (one
    // per WISE cycle close), so serializing within a process is still a cheap win.
    concurrency: 1,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
) : null;

if (wiseBatchPayoutWorker) attachWorkerEventAlerts(
  wiseBatchPayoutWorker,
  ALERT_SOURCES.WISE_BATCH_PAYOUTS,
);

wiseBatchPayoutWorker?.on("completed", (job) => {
  console.log(`[wise-batch-payouts] Job ${job.id} completed (${job.data.kind})`);
  heartbeat("wise-batch-payouts", "ok", `Completed ${job.data.kind}`);
});

wiseBatchPayoutWorker?.on("failed", (job, err) => {
  console.error(
    `[wise-batch-payouts] Job ${job?.id} failed (${job?.data.kind}):`,
    err.message,
  );
  heartbeat(
    "wise-batch-payouts",
    "error",
    `Job ${job?.id} failed: ${err.message}`,
  );
});

// ─── Discord trending-drops worker ──────────────────────────────────────────
// Consumes the "discord-trend-drop" queue (lib/queue.ts) — both job kinds:
// "deliver" (drive ONE DiscordTrendDelivery row through the state machine) and
// "manual-trigger" (the work behind one `/trending` invocation, including the
// interaction follow-up PATCH).
//
// ⚠️ Until 2026-08-28 this registration did not exist. The queue and both of
// its producers shipped (the 15:00 sweep, the */5 resume sweep, `/trending`,
// and the admin/brand "Retry now" routes), `processTrendDropJob` shipped and
// was unit-tested — but NOTHING consumed the queue. The daily sweep still
// stamped `lastDropDay` (consuming the day) and claimed rows, so every drop
// was silently swallowed and every `/trending` deferral expired unanswered.
//
// `concurrency: 1` is load-bearing, not a tuning choice: it is the feature's
// ENTIRE cross-guild Discord rate-limit bound (plan §6.2 — "no Redis token
// bucket and no X-RateLimit-Bucket bookkeeping"), which holds only because
// both triggers funnel through this one queue. Housekeeping role, matching
// ROLE_QUEUES in lib/worker/roles.ts.
const discordTrendDropWorker = roles.has("housekeeping") ? new Worker<DiscordTrendDropJobData>(
  "discord-trend-drop",
  withWorkerAlerts<DiscordTrendDropJobData, void>(
    {
      source: ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
      buildContext: (job) => ({
        kind: job.data.kind,
        deliveryId: job.data.kind === "deliver" ? job.data.deliveryId : undefined,
        feedConfigId:
          job.data.kind === "manual-trigger" ? job.data.feedConfigId : undefined,
      }),
    },
    async (job: Job<DiscordTrendDropJobData>) => {
      await processTrendDropJob(job.data);
    },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 1,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
) : null;

if (discordTrendDropWorker) attachWorkerEventAlerts(
  discordTrendDropWorker,
  ALERT_SOURCES.CRON_DISCORD_TREND_DROP,
);

discordTrendDropWorker?.on("failed", (job, err) => {
  console.error(
    `[discord-trend-drop] Job ${job?.id} failed (${job?.data.kind}):`,
    err.message,
  );
});

// ─── Token refresh cron — runs daily at 02:00 ─────────────────────────────

if (roles.has("housekeeping")) cron.schedule("0 2 * * *", () => {
  // 15 min TTL — refreshes every expiring token across all accounts; comfortably
  // covers the worst-case run while still auto-expiring on a crashed replica.
  void safeWithCronLock("token-refresh", 15 * 60 * 1000, async () => {
    console.log("[cron] Running token refresh...");
    const start = Date.now();
    try {
      await refreshExpiringTokens();
      await heartbeat("token-refresh", "ok", "Token refresh completed", Date.now() - start);
    } catch (e) {
      console.error("[cron] Token refresh error:", e);
      await heartbeat("token-refresh", "error", e instanceof Error ? e.message : "Unknown error", Date.now() - start);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_TOKEN_REFRESH,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: e instanceof Error ? e.message : String(e),
        error: e,
      });
    }
  });
}, { name: "token-refresh" });

// ─── Brand inspiration reconciler — runs daily at 04:00 ─────────────────
// Catches drift from missed lifecycle events (disconnects, brand-member
// removals, mid-flight OAuth failures) and restores consistency.

if (roles.has("enrich")) cron.schedule("0 4 * * *", () => {
  // 15 min TTL — scans every brand's inspiration sources; daily job with ample
  // headroom over its worst-case runtime.
  void safeWithCronLock("inspiration-reconciler", 15 * 60 * 1000, async () => {
    console.log("[cron] Reconciling brand inspiration sources...");
    const start = Date.now();
    try {
      const [brandResult, groupResult] = await Promise.all([
        reconcileAllBrandInspirations(),
        reconcileAllGroupInspirations(),
      ]);
      await heartbeat(
        "inspiration-reconciler",
        "ok",
        `Scanned ${brandResult.brandsScanned} brands (+${brandResult.sourcesAdded}/-${brandResult.sourcesRemoved}); ${groupResult.groupsScanned} groups (${groupResult.syncsRun} syncs)`,
        Date.now() - start,
      );
    } catch (e) {
      console.error("[cron] Inspiration reconciler error:", e);
      await heartbeat(
        "inspiration-reconciler",
        "error",
        e instanceof Error ? e.message : "unknown",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_BRAND_INSPIRATION_RECONCILER,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: e instanceof Error ? e.message : String(e),
        error: e,
      });
    }
  });
}, { name: "inspiration-reconciler" });

// ─── Token expiry email alerts — runs daily at 09:00 ─────────────────────

if (roles.has("housekeeping")) cron.schedule("0 9 * * *", () => {
  // 10 min TTL — one email per user with expiring tokens; bounded by email
  // provider throughput.
  void safeWithCronLock("token-expiry-alerts", 10 * 60 * 1000, async () => {
    console.log("[cron] Checking for expiring tokens to send alerts...");
    try {
      const now = new Date();
      const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

      // Find accounts with tokens expiring within 7 days (or already expired).
      //   - Skip soft-disconnected accounts (disconnectedAt set): the user has
      //     already removed them; a reconnect nudge would be noise. Mirrors the
      //     token-refresh cron's `disconnectedAt: null` filter (lib/token-refresh.ts:152).
      //   - POST_FOR_ME accounts: their tokens are managed by the Post for Me
      //     aggregator (routine refresh needs no user action), BUT a hard
      //     provider-credential failure PFM's refresh can't recover from
      //     (dead refresh token, revoked permission, invalidated session) DOES
      //     need a reconnect — those accounts are stamped
      //     ConnectedAccount.needsReauthAt by the worker publish path
      //     (lib/posts/needs-reauth.ts, health-sweep #40) and included here
      //     instead of blanket-excluded (see buildTokenExpiryWhereClause).
      const expiringAccounts = await prisma.connectedAccount.findMany({
        where: buildTokenExpiryWhereClause(sevenDaysFromNow),
        include: {
          user: { select: { email: true } },
        },
      });

      if (expiringAccounts.length === 0) return;

      // Group by user email
      const byUser = groupExpiringAccountsByEmail(expiringAccounts, now);

      // Send one email per user
      for (const [email, accounts] of byUser) {
        await sendTokenExpiryEmail(email, accounts).catch((e) =>
          console.error(`[cron] Failed to send token expiry email to ${email}:`, e)
        );
        console.log(`[cron] Sent token expiry alert to ${email} for ${accounts.length} account(s)`);
      }
    } catch (err) {
      console.error("[cron] Token expiry alert error:", err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_TOKEN_EXPIRY_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "token-expiry-alerts" });

// ─── Trial-budget notification cron — runs daily at 09:30 ───────────────────
//
// Trial end never charges or mutates the stored plan. Fresh signup accounts
// stay FREE and gain MAX entitlement only during their accepted seven-day trial.
// Native stored-MAX trials keep their original deadline. Completed choices and
// billed subscriptions are excluded. The last-day/ended message keys remain
// idempotent across cron retries; remaining credits do not extend the deadline.
if (roles.has("housekeeping")) cron.schedule("30 9 * * *", () => {
  // 10 min TTL — one email per affected user; bounded by email throughput.
  void safeWithCronLock("trial-end-alerts", 10 * 60 * 1000, async () => {
    console.log("[cron] Checking trial end dates...");
    try {
      const users = await prisma.user.findMany({
        where: TRIAL_END_REMINDER_WHERE,
        select: {
          email: true,
          creatorTrialAcceptedAt: true, creatorTrialCompletedAt: true, trialDecisionMade: true, trialEndsAt: true,
        },
      });

      const now = new Date();
      let sent = 0;
      for (const user of users) {
        if (!user.email || !user.trialEndsAt) continue;
        const left = trialEndReminderDaysLeft(user, now);
        if (left === null) continue;

        await sendTrialEndingEmail(user.email, left).catch((e) =>
          console.error(`[cron] Failed to send trial-ending email to ${user.email}:`, e)
        );
        sent++;
        console.log(`[cron] Sent trial-ending email to ${user.email} (${left} day(s) left)`);
      }

      if (sent === 0) console.log("[cron] No trials near their end date");
    } catch (err) {
      console.error("[cron] Trial-budget alert error:", err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_TRIAL_END_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "trial-end-alerts" });

/**
 * One reminder sweep failed inside the shared 14:00 tick. Records it and
 * RETURNS, so the sibling sweeps in that tick still run — see the tick below.
 * Fire-and-forget on the alert: an alerting failure must not become the thing
 * that aborts the sweep after it.
 */
function reportReminderSweepFailure(sweep: string, err: unknown): void {
  console.error(`[cron] ${sweep} failed (siblings in this tick still run):`, err);
  void recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.WORKER_PROCESS,
    code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    message:
      `Daily reminder sweep "${sweep}" threw; its nudges were NOT sent today and its ` +
      `per-day dedupe buckets have moved on, so the next tick will not resend them.`,
    error: err,
  }).catch(() => {});
}

// ─── Community roadmap reminders — daily at 14:00 UTC (~morning US) ───────────
// Member due-day + overdue nudges (client) and manager overdue/inactive alerts
// (time-based states). Idempotent twice over (per-progress / inactive bookkeeping
// + outbox messageKey), so a retry or a tighter cadence never double-sends.
// safeWithCronLock catches/logs errors.

//
// ⛳ FOUR SWEEPS, FOUR ERROR BOUNDARIES. They used to be four bare `await`s
// under `safeWithCronLock`'s single TICK-level try/catch, so ONE of them
// rejecting — a malformed roadmap row, a pool timeout, a transient Prisma
// error — cost the other three a WHOLE DAY: the lock released, the tick logged
// as failed, and the next attempt 24 hours later, by which time each sweep's
// own dedupe bucket (`creatortodo-*:{todoId}:{dueDay}`,
// `weeklygoal-due:{goalId}:{dueDay}`) had moved on, so the missed nudges were
// not merely late, they were skipped. Nothing on the three innocent surfaces
// said anything. This is the same isolation the daily digest was split into
// its own lock for, and the same per-member isolation runDailyDiscordDigest
// applies internally.
if (roles.has("housekeeping")) cron.schedule("0 14 * * *", () => {
  void safeWithCronLock("roadmap-reminder-emails", 10 * 60 * 1000, async () => {
    const summary = await runRoadmapReminderEmails().catch((e) => {
      reportReminderSweepFailure("roadmap-reminder-emails", e);
      return null;
    });
    console.log(
      `[cron] roadmap reminders: ${summary?.memberEmails ?? "—"} member email(s), ${summary?.managerEmails ?? "—"} manager email(s)`,
    );
    // Personal per-creator to-do reminders run in the same tick (same lock).
    const todoSummary = await runCreatorTodoReminders().catch((e) => {
      reportReminderSweepFailure("creator-todo-reminders", e);
      return null;
    });
    console.log(
      `[cron] creator-todo reminders: ${todoSummary?.memberEmails ?? "—"} member email(s), ${todoSummary?.managerEmails ?? "—"} manager email(s)`,
    );
    const weeklyGoalSummary = await runWeeklyGoalReminders().catch((e) => {
      reportReminderSweepFailure("weekly-goal-reminders", e);
      return null;
    });
    console.log(
      `[cron] weekly-goal reminders: ${weeklyGoalSummary?.memberEmails ?? "—"} member email(s)`,
    );
    const creatorReminderSummary = await runCreatorReminderEmails().catch((e) => {
      reportReminderSweepFailure("creator-reminder-emails", e);
      return null;
    });
    console.log(
      `[cron] creator-reminder team emails: ${creatorReminderSummary?.teamEmails ?? "—"} email(s) across ${creatorReminderSummary?.reminders ?? "—"} reminder(s)`,
    );
  });
}, { name: "roadmap-reminder-emails" });

// ─── Daily per-creator Discord digest — daily at 08:00 UTC (~morning US) ─────
// Sends each opted-in community/brand member their private-channel rundown
// (views / videos / to-dos / roadmap). Its own lock so a digest failure never
// aborts the 14:00 reminder tick. Idempotent (per-member dueDay marker + a
// per-(creator,day) view snapshot), so a retry never double-sends.

if (roles.has("housekeeping")) cron.schedule("0 8 * * *", () => {
  void safeWithCronLock("daily-discord-digest", 10 * 60 * 1000, async () => {
    const summary = await runDailyDiscordDigest();
    console.log(
      `[cron] discord digest: ${summary.sent} sent, ${summary.skipped} skipped, ${summary.errors} error(s)`,
    );
  });
}, { name: "daily-discord-digest" });

// ─── Discord member provisioning — every 10 minutes ─────────────────────────
// Creates the private support + editing channel pair for anyone in the Ripple
// guild who does not have one yet, reconciles the creator/editor role, repairs
// drifted channel permission overwrites, and stamps anyone who has left.
//
// This is a RECONCILER, not an event handler: Discord has no outbound webhook
// for a member join, and the only push path (the GUILD_MEMBER_ADD gateway
// event) needs a persistent WebSocket that cannot live on Vercel, would need a
// new dependency here, would be duplicated across worker replicas, and loses
// events across a deploy. A sweep is idempotent by construction, self-heals
// after downtime and detects departures for free — at the cost of up to one
// tick of latency. Full reasoning in worker/discord-member-provision.ts.
//
// Fail-closed: with DISCORD_COMMUNITY_GUILD_ID / DISCORD_COMMUNITY_STAFF_ROLE_IDS
// unset (their state in EVERY environment today) this is a no-op that touches
// neither Discord nor the database — and in a PROD-LIKE runtime it also files
// an ops alert, so a half-deployed feature cannot stay quiet.
if (roles.has("housekeeping")) cron.schedule("*/10 * * * *", () => {
  void safeWithCronLock("discord-member-provision", 9 * 60 * 1000, async () => {
    const summary = await runDiscordMemberProvisioningSweep();
    // Quiet by default: an unconfigured deployment must not print a line every
    // ten minutes forever, and a tick with nothing to do is not news. A tick
    // that stopped early is ALERTED, not merely logged — see the sweep.
    const removed = summary.membersRemoved ?? 0;
    const unlinkedRemoved = summary.unlinkedRemoved ?? 0;
    if (summary.provisioned > 0 || summary.failed > 0 || summary.departed > 0 || removed > 0 || unlinkedRemoved > 0) {
      console.log(
        `[cron] discord provisioning: ${summary.provisioned} provisioned, ` +
          `${summary.alreadyProvisioned} already, ${summary.failed} failed, ` +
          `${summary.departed} departed, ${removed} removed (free tier), ` +
          `${unlinkedRemoved} removed (unlinked) (${summary.seen} member(s) seen)` +
          (summary.stoppedReason ? `. stopped: ${summary.stoppedReason}` : ""),
      );
    }
  });
}, { name: "discord-member-provision" });

// ─── TOMBSTONE (2026-08-26): the VA daily warmup-queue cron lived here ───────
// `15 8 * * *` under the `warmup` role, cron-locked as "va-warmup-queue". It
// called `generateDailyWarmupTasks` to mint one `WarmupTask` per (assigned
// creator's IG/TikTok account, UTC day) — the HUMAN-in-the-loop daily warmup
// checklist worked off `/va/warmup`. It went with the in-app warmup product;
// there is no WarmupTask table any more. Warming is the partner's phone farm
// now: off-platform, no rows here. See lib/posts/warmup-gate.ts.
//
// ⚠️ WHAT WAS ACTUALLY SITTING HERE, and why this note is longer than a
// tombstone needs to be: the v2/catchup merge did not leave this slot empty —
// it pasted a VERBATIM SECOND COPY of the `discord-member-provision` cron
// under the warmup header above. Two identical `*/10 * * * *` schedules were
// being registered, both calling `runDiscordMemberProvisioningSweep`. They
// contend on the same `safeWithCronLock("discord-member-provision")` so the
// sweep did not actually double-run, but the duplicate is why the cron count
// in worker/__tests__/cron-nesting.test.ts drifted. The canonical copy is the
// one ~30 lines above this comment; only the duplicate was removed.

// ─── Alert cleanup cron — runs daily at 03:30 UTC ────────────────────────
// Prunes old SystemAlert rows according to per-severity TTL + the soft total-
// row cap. Keeps the alerts table bounded without operator intervention.

if (roles.has("housekeeping")) cron.schedule("30 3 * * *", () => {
  // 10 min TTL — daily run; never overruns into the next day.
  void safeWithCronLock("alert-cleanup", 10 * 60 * 1000, async () => {
    console.log("[cron] Running alert cleanup...");
    const start = Date.now();
    try {
      const result = await runAlertCleanup();
      await heartbeat(
        "alert-cleanup",
        "ok",
        `Auto-resolved ${result.autoResolvedStale} stale; deleted ${result.deletedByTtl} by TTL, ${result.deletedByCap} by cap; ${result.remaining} remaining`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Alert cleanup error:", err);
      await heartbeat(
        "alert-cleanup",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_ALERT_CLEANUP,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "alert-cleanup" });

// ─── Stripe reconciliation cron — runs daily at 05:00 UTC (post-mortem #11) ─
// Daily sweep that compares local `User.plan` against each Stripe subscription
// status. Files alerts for divergence (e.g. local PRO but Stripe says canceled).
// Does NOT auto-heal — divergences land in the admin UI for triage.

if (roles.has("housekeeping")) cron.schedule("0 5 * * *", () => {
  // 15 min TTL — full sweep over every paying user; well under the daily cadence.
  void safeWithCronLock("stripe-reconciliation", 15 * 60 * 1000, async () => {
    // Reconcile needs a Stripe client. Worker services that don't carry
    // STRIPE_SECRET_KEY (the primary plan sync runs via webhooks on the web
    // app) should skip quietly instead of firing a daily ERROR alert.
    if (!process.env.STRIPE_SECRET_KEY) {
      console.warn(
        "[cron] Stripe reconciliation skipped — STRIPE_SECRET_KEY not set in this worker env.",
      );
      await heartbeat(
        "stripe-reconciliation",
        "ok",
        "Skipped — STRIPE_SECRET_KEY not set in this worker",
        0,
      );
      return;
    }
    console.log("[cron] Running Stripe reconciliation...");
    const start = Date.now();
    try {
      const { runStripeReconciliation } = await import("@/lib/stripe/reconcile");
      const r = await runStripeReconciliation();
      await heartbeat(
        "stripe-reconciliation",
        "ok",
        `Scanned ${r.scanned}, ${r.divergent} divergent`,
        Date.now() - start,
      );
      if (r.divergent > 0) {
        console.warn(
          `[cron] Stripe reconciliation found ${r.divergent} divergent user(s):`,
          r.diverged,
        );
      }
    } catch (err) {
      console.error("[cron] Stripe reconciliation error:", err);
      await heartbeat(
        "stripe-reconciliation",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_STRIPE_RECONCILIATION,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "stripe-reconciliation" });

// ─── HYPER CREDITS: the monthly cycle roll-over — daily at 03:00 UTC (V2) ───
//
// THE ENGINE'S ONLY CALLER. `lib/credits/cycle.ts` grants; before this cron it
// had no caller at all, so every credit-metered creator would have sat at a 0
// balance while the CHARGE path (wired last wave) refused their first schedule
// with INSUFFICIENT_CREDITS. `lib/credits/account.ts:5-7` states the invariant:
// "Nothing here ever gives a user credits — that is `grantCycleCredits` and only
// `grantCycleCredits`."
//
// ⚠️ THIS RUN GRANTS AND EXPIRES NOTHING. Credits ROLL OVER as of 2026-07-31,
// reversing owner spec Q2 ("unused expire") — the balance accumulates across
// periods, purchased TOPUP credits included. `expireCycleCredits` still exists
// as an operator/support capability and MUST NOT be given a scheduled caller;
// see lib/credits/cycle-driver.ts's header.
//
// ⚠️ DAILY, NOT MONTHLY, AND THAT IS THE DESIGN. Each user's cycleKey comes from
// THEIR billing period (lib/credits/billing-cycle.ts), not from the clock, so on
// the ~29 days that are not a given user's anniversary the grant is a duplicate
// ack that writes nothing, and on the one day that is, the cycle rolls over. A
// missed tick therefore self-heals on the next one instead of skipping a user's
// whole month — which a "0 3 1 * *" monthly cron structurally cannot do, and
// which also mis-buckets every creator whose anchor is not the 1st.
//
// ⚠️ THIS MOVES MONEY, so the same safety properties the escrow sweep below
// documents apply here:
//   - idempotency is STRUCTURAL (CreditCycleEvent's UNIQUE (account, cycleKey,
//     kind)), so a redelivered or hand-re-run tick cannot double-grant even
//     though it invents no key of its own;
//   - the run is BOUNDED — cursor-paged, capped concurrency, hard user ceiling
//     (see the exported constants in lib/credits/cycle-driver.ts);
//   - each user is its own transaction and fail-softs, so one poisoned account
//     cannot cost every later user their month.
//
// Prisma-only lib logic (lib/credits imports no next/*, enforced by
// lib/credits/__tests__/boundary.test.ts), so it is safe in this process.
if (roles.has("housekeeping")) cron.schedule("0 3 * * *", () => {
  void safeWithCronLock("credit-cycle-rollover", 30 * 60 * 1000, async () => {
    console.log("[cron] Running Hyper Credits cycle roll-over...");
    const start = Date.now();
    let s: Awaited<ReturnType<typeof runCreditCycle>>;
    try {
      s = await runCreditCycle();
    } catch (err) {
      // The driver fail-softs per user, so reaching here means the RUN itself
      // died — the state that has to be distinguishable from a quiet night.
      await heartbeat(
        "credit-cycle-rollover",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      throw err;
    }
    await heartbeat(
      "credit-cycle-rollover",
      s.failed > 0 || s.truncated ? "error" : "ok",
      `${s.scanned} scanned, ${s.granted} granted, ${s.failed} failed` +
        `${s.truncated ? ", TRUNCATED" : ""}`,
      Date.now() - start,
    );
    // Digest line even when nothing changed (proof-of-run) — mirrors every
    // other daily money cron in this file.
    console.log(
      `[cron] credit-cycle-rollover: ${s.scanned} scanned, ` +
        `${s.granted} granted (+${s.grantedCredits} credits), ${s.grantDuplicates} already-granted, ` +
        `${s.notMetered} not-metered, ${s.failed} failed` +
        `${s.truncated ? ", TRUNCATED at the user ceiling" : ""} in ${s.durationMs}ms`,
    );

    // A non-zero `failed` means real creators did not get their allotment. The
    // driver deliberately swallows each one to protect the rest of the run, so
    // this alert is the ONLY signal that it happened.
    if (s.failed > 0 || s.truncated) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WORKER_PROCESS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message:
          `Hyper Credits cycle roll-over completed with ${s.failed} failed user(s)` +
          `${s.truncated ? ` and was TRUNCATED at the ${s.scanned}-user ceiling` : ""}. ` +
          `Those creators have NOT received this cycle's allotment; the next daily tick retries them.`,
        context: { ...s },
      });
    }
    // ⛳ THE HEARTBEAT IS WRITTEN ABOVE, BEFORE THE ALERT (2026-09-06). This
    // note used to say there was none, because `ServiceName` is a closed union
    // in a file that unit did not own. The consequence: a role that never
    // BOOTED and a run that found nothing to do looked identical, and on ~29
    // days out of 30 "nothing to do" is the correct, expected outcome here —
    // the key is each creator's billing anniversary, not the clock. So the one
    // state that must be loud was hidden behind the one state that is normal.
    // The digest line is a log, not a signal; the ERROR alert only fires when
    // the run HAPPENED and went wrong, which is precisely not this case.
    //
    // It is stamped BEFORE `recordAlert` on purpose: a failing alert write must
    // not also cost the run its proof-of-life.
  });
}, { name: "credit-cycle-rollover" });

// ─── BOOSTED CAMPAIGNS: the recurring 50-credit charge — daily at 03:20 UTC ──
//
// THE REPO'S FIRST RECURRING PER-RESOURCE CHARGE. Every other credit debit is a
// one-shot event (a premium post, an edit); a boosted campaign falls due EVERY
// MONTH for as long as it exists, because the partner bills the owner $25/month
// for as long as it exists. Until this cron, `Campaign.fulfilment` had a price,
// an entitlement table and an admin cost roll-up and nothing that charged it —
// lib/plan/boosted-campaigns.ts said so in its own header.
//
// ⚠️ DAILY, NOT MONTHLY, for the same reason the grant above is: the key is the
// creator's BILLING PERIOD (lib/credits/billing-cycle.ts), not the clock, so on
// the ~29 days that are not a given creator's anniversary every charge key is
// already spent and the run writes NOTHING. On the one day that is, the period
// renews. A missed tick self-heals on the next one instead of skipping a month
// — which for a CHARGE means a month of partner cost nobody paid for.
//
// ⚠️ 03:20, AFTER THE 03:00 GRANT — BUT THE ORDER IS NOT LOAD-BEARING, AND
// THAT IS DELIBERATE. The driver refuses to bill a creator for a period whose
// GRANT has not landed yet (the GRANT-FIRST INVARIANT; see the module header)
// and defers them to the next tick instead. Without it, a bill that ran before
// the grant would find nearly every renewing creator short and SUSPEND the
// entire boosted population on their renewal morning. The 20-minute gap is
// belt; the invariant is braces, and it also covers the case a schedule tweak
// never could — a grant that FAILED and is retrying.
//
// ⚠️ THIS MOVES MONEY:
//   - idempotency is STRUCTURAL — `CreditLedgerEntry.idempotencyKey` is UNIQUE
//     and `boostedCampaignChargeKey(campaignId, cycleKey)` derives it, so a
//     redelivered / overlapping / hand-re-run tick charges nothing twice;
//   - the run is BOUNDED — cursor-paged, capped concurrency, hard user ceiling;
//   - each creator is isolated and fail-softs, so one poisoned account cannot
//     cost every later creator's campaigns their renewal.
//
// ⚠️ `available: false` IS NOT AN INCIDENT. `Campaign.fulfilment` and
// `Campaign.boostedAt` are both WRITTEN and deliberately UNAPPLIED migrations,
// so on any database where an operator has not deployed them the sweep reports
// itself unavailable and does nothing. That is logged at INFO, not alerted —
// otherwise this would page every night until the deploy.
if (roles.has("housekeeping")) cron.schedule("20 3 * * *", () => {
  void safeWithCronLock("boosted-campaign-charges", 30 * 60 * 1000, async () => {
    console.log("[cron] Running boosted-campaign recurring charges...");
    const start = Date.now();
    let s: Awaited<ReturnType<typeof runBoostedCampaignCharges>>;
    try {
      s = await runBoostedCampaignCharges();
    } catch (err) {
      await heartbeat(
        "boosted-campaign-charges",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      throw err;
    }

    if (!s.available) {
      console.log(
        "[cron] boosted-campaign-charges: SKIPPED — Campaign.fulfilment / " +
          "Campaign.boostedAt are not deployed on this database yet.",
      );
      // ⛳ THE SKIP STILL STAMPS, AND STAMPS "ok". Same rule the
      // payday-view-refresh feature-flag skip follows: an unapplied migration
      // is a deliberate, documented state (see the `available: false` note
      // above — it is logged at INFO precisely so it does not page), and it is
      // the cron REPORTING that state, which is proof it ran. Returning
      // without a stamp would make the one database where the migration is
      // pending indistinguishable from a dead housekeeping role.
      await heartbeat(
        "boosted-campaign-charges",
        "ok",
        "Skipped — Campaign.fulfilment / Campaign.boostedAt not deployed",
        Date.now() - start,
      );
      return;
    }

    // Proof-of-run for the ordinary night, which is nearly every night: the
    // charge key is the creator's billing anniversary, so on ~29 days in 30
    // this run correctly writes NOTHING. Without a stamp that is exactly what
    // a housekeeping role that never booted also looks like.
    await heartbeat(
      "boosted-campaign-charges",
      s.failed > 0 || s.truncated ? "error" : "ok",
      `${s.scanned} scanned, ${s.charged} charged, ${s.suspended} paused, ` +
        `${s.deferred} deferred, ${s.failed} failed` +
        `${s.truncated ? ", TRUNCATED" : ""}`,
      Date.now() - start,
    );

    // Digest line even when nothing changed (proof-of-run) — mirrors every
    // other daily money cron in this file.
    console.log(
      `[cron] boosted-campaign-charges: ${s.scanned} creators scanned, ` +
        `${s.charged} charged (-${s.chargedCredits} credits), ${s.alreadyCharged} already-charged, ` +
        `${s.included} inside inclusion, ${s.suspended} paused (short balance), ` +
        `${s.suspendedIneligible} paused (plan no longer covers it), ${s.overCeiling} past the plan ceiling, ${s.blocked} blocked, ` +
        `${s.deferred} deferred (grant not landed), ${s.failed} failed, ` +
        `${s.notifyFailed} pause notification(s) failed` +
        `${s.truncated ? ", TRUNCATED at the user ceiling" : ""} in ${s.durationMs}ms`,
    );

    // A SUSPENSION is a customer-visible event the owner should know happened
    // (each one is $25/month of partner cost switched off and a creator told
    // their boost stopped), and a `failed` creator is a campaign that may be
    // running UNBILLED. Both deserve the same ERROR the grant driver raises —
    // the driver deliberately swallows each per-creator error to protect the
    // rest of the run, so this alert is the only signal it happened.
    // `notifyFailed` is its OWN trigger: the un-boost still committed (the
    // campaign IS off the partner rail) but `createNotification` threw, so a
    // creator may never learn why their boost stopped — previously
    // console.error-only inside suspendBoost (lib/plan/boosted-campaign-billing.ts),
    // invisible to ops. See audit "can follow" §3.
    // ⛳ `deferred` IS A TRIGGER TOO. The grant-first gate defers a creator
    // whose period grant has not landed, which is normal ONCE — and permanent
    // when the 03:00 grant cron itself is not running. A campaign deferred
    // every night keeps running on the partner rail at the owner's cost and is
    // NEVER CHARGED, and the only trace was a console digest line.
    // (This used to add "that cron writes no heartbeat, so its absence is
    // silent". As of 2026-09-06 it does write one — `credit-cycle-rollover` —
    // so a stale heartbeat now names the cause directly and this alert is the
    // second signal rather than the only one.)
    if (
      s.failed > 0 ||
      s.truncated ||
      s.suspended > 0 ||
      s.suspendedIneligible > 0 ||
      s.blocked > 0 ||
      s.notifyFailed > 0 ||
      s.deferred > 0
    ) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WORKER_PROCESS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message:
          `Boosted-campaign charges: Boosted posting paused on ${s.suspended} deal(s) for a short balance ` +
          `and ${s.suspendedIneligible} for a plan that no longer covers it (each stays boosted at the partner's $25/month), ${s.blocked} blocked by the kill switch ` +
          `or a frozen account, ${s.failed} creator(s) failed` +
          `${s.truncated ? ` and the run was TRUNCATED at the ${s.scanned}-creator ceiling` : ""}. ` +
          (s.notifyFailed > 0
            ? `${s.notifyFailed} creator(s) could NOT be told Boosted posting is paused — ` +
              `they need a manual follow-up. `
            : `Every affected creator was notified. `) +
          `A FAILED creator may be running a boosted campaign UNBILLED until the next daily ` +
          `tick retries them.` +
          (s.deferred > 0
            ? ` ${s.deferred} creator(s) were DEFERRED because this period's credit grant has not ` +
              `landed — their boosted campaigns are running UNBILLED. One night is normal; the same ` +
              `deferral every night means the 03:00 credit-cycle-rollover is not running.`
            : ""),
        context: { ...s },
      });
    }
  });
}, { name: "boosted-campaign-charges" });

// ─── Escrow reconciliation — runs daily at 03:00 UTC (U7) ─────────────────
// Read-only: internal ledger-vs-cache invariant sweep, Ripple-treasury-vs-
// ledger drift check (Stripe + Wise platform balances), and stale-OPEN-
// reservation hygiene. ALERTS only — never mutates EscrowAccount /
// EscrowLedgerEntry / EscrowReservation. See worker/escrow-reconcile.ts for
// the full design + documented deviations (PayPal has no balance-read
// primitive; the treasury tolerance is a placeholder until U2/U4 exist).
if (roles.has("housekeeping")) cron.schedule("0 3 * * *", () => {
  void safeWithCronLock("escrow-reconcile", 15 * 60 * 1000, async () => {
    // Mirrors the stripe-reconciliation guard above: not every worker
    // replica carries STRIPE_SECRET_KEY. Skip quietly (not an ERROR) rather
    // than firing a daily alert from a replica that was never meant to hold
    // this secret.
    if (!process.env.STRIPE_SECRET_KEY) {
      console.warn(
        "[cron] Escrow reconciliation skipped — STRIPE_SECRET_KEY not set in this worker env.",
      );
      await heartbeat(
        "escrow-reconcile",
        "ok",
        "Skipped — STRIPE_SECRET_KEY not set in this worker",
        0,
      );
      return;
    }
    console.log("[cron] Running escrow reconciliation...");
    const start = Date.now();
    try {
      const { runEscrowReconciliation } = await import("@/worker/escrow-reconcile");
      const r = await runEscrowReconciliation();
      // Digest line even when green (proof-of-run) — mirrors every other
      // daily reconciliation cron in this file.
      console.log(
        `[cron] escrow reconciliation: ${r.accountsChecked} account(s) checked, ` +
          `${r.invariantViolations} invariant violation(s), ${r.pendingMismatches} pendingCents mismatch(es), ` +
          `treasury ${r.treasurySkipped ? "SKIPPED" : r.treasuryOk ? "OK" : "DRIFT"}` +
          `${r.treasuryDriftCents !== null ? ` (drift ${r.treasuryDriftCents}c)` : ""}, ` +
          `${r.staleReservations} stale reservation(s)`,
      );
      const allClean =
        r.invariantViolations === 0 &&
        r.pendingMismatches === 0 &&
        r.invariantCheckErrors === 0 &&
        r.treasuryOk &&
        !r.treasurySkipped &&
        r.staleReservations === 0;
      await heartbeat(
        "escrow-reconcile",
        "ok",
        allClean
          ? `Clean — ${r.accountsChecked} account(s), treasury OK`
          : `${r.invariantViolations} violation(s), treasury ${r.treasurySkipped ? "skipped" : r.treasuryOk ? "ok" : "DRIFT"}, ${r.staleReservations} stale reservation(s)`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Escrow reconciliation error:", err);
      await heartbeat(
        "escrow-reconcile",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "escrow-reconcile" });

// ─── Escrow deposit release — hourly, minute 15 (scope addition, U7 round 2) ─
// U2's releaseDueEscrowDeposits() (lib/escrow/deposits.ts) moves ACH deposits
// from SETTLED_HELD to available once their fraud-return holdUntil elapses,
// but U2 owns no worker/cron path — U7 owns worker cron registration, so this
// tick lives here. Separate registration from the daily 03:00 reconciliation
// cron above (different cadence, different failure domain — a deposit-release
// hiccup must not affect the invariant/treasury sweep's own lock or vice
// versa). See worker/escrow-reconcile.ts `runEscrowDepositReleaseTick` for the
// isolation contract (tick-level, not per-deposit — flagged as a cross-unit
// concern for U2 in the PR notes).
if (roles.has("housekeeping")) cron.schedule("15 * * * *", () => {
  void safeWithCronLock("escrow-deposit-release", 10 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const { runEscrowDepositReleaseTick } = await import("@/worker/escrow-reconcile");
      const r = await runEscrowDepositReleaseTick();
      console.log(
        `[cron] escrow deposit release: ${r.released} deposit(s) released${r.failed ? " (tick FAILED — see alert)" : ""}`,
      );
      await heartbeat(
        "escrow-deposit-release",
        r.failed ? "error" : "ok",
        r.failed ? "Release tick failed — see ESCROW_DEPOSIT_RELEASE_FAILED alert" : `Released ${r.released} deposit(s)`,
        Date.now() - start,
      );
    } catch (err) {
      // runEscrowDepositReleaseTick already catches + alerts internally; this
      // outer catch only guards against a failure in the import/dispatch
      // itself (should be unreachable in practice, kept for defense in depth
      // matching every other cron in this file).
      console.error("[cron] Escrow deposit release dispatch error:", err);
      await heartbeat(
        "escrow-deposit-release",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_ESCROW_RECONCILE,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "escrow-deposit-release" });

// ─── Escrow disbursement tick — every 5 min (U4, registration owned by U7) ──
// U4 (lib/escrow/disburse.ts, worker/escrow-disburse.ts) implements the
// disbursement router itself but left worker registration to this file, per
// the coordinator — same cadence class as the existing Connect/Wise payout
// ticks below. Finds every OPEN EscrowReservation and runs the router
// against its cycle; self-alerts per-cycle failures internally (see
// worker/escrow-disburse.ts), so this registration only needs the standard
// heartbeat/roles plumbing + an outer defense-in-depth catch.
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock("escrow-disburse", 4 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const { runEscrowDisburseTick } = await import("@/worker/escrow-disburse");
      const r = await runEscrowDisburseTick();
      // ⛳ AN ENGAGED EMERGENCY STOP MUST LOOK LIKE ONE. This block read
      // `haltedByCoherenceCheck` only, so the escrow payout KILL SWITCH — which
      // returns `scanned: 0, processed: 0` — wrote heartbeat `ok` /
      // "Scanned 0, processed 0": byte-identical to a quiet night with nothing
      // to pay. The coherence halt was already visible; the kill switch, the
      // deliberate operator action that stops ALL creator payouts, was not.
      const halted = r.haltedByCoherenceCheck || r.haltedByKillSwitch;
      const haltReason = r.haltedByCoherenceCheck
        ? "Halted — platform credential mode mismatch"
        : "HALTED — the escrow payout kill switch is ENGAGED; no cycle was scanned";
      console.log(
        `[cron] escrow disburse: ${r.scanned} scanned, ${r.processed} processed` +
          `${r.deferred ? `, ${r.deferred} deferred to a later tick (fair-share window)` : ""}` +
          `${r.haltedByCoherenceCheck ? " (HALTED — platform credential mode mismatch, see alert)" : ""}` +
          `${r.haltedByKillSwitch ? " (HALTED — payout kill switch ENGAGED)" : ""}`,
      );
      await heartbeat(
        "escrow-disburse",
        halted ? "error" : "ok",
        halted
          ? haltReason
          : `Scanned ${r.scanned}, processed ${r.processed}`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Escrow disburse tick error:", err);
      await heartbeat(
        "escrow-disburse",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "escrow-disburse" });

// ─── Escrow Wise ambiguous-payout reconcile — every 30 min (U4, registration
// owned by U7) ────────────────────────────────────────────────────────────
// U4's AMBIGUOUS-outcome backstop for escrow Wise legs (lib/escrow/wise-
// reconcile.ts, worker/escrow-wise-reconcile.ts) — mirrors the legacy Wise
// batch's hourly track backstop being a separate tick from the batch send
// job. Already catches + alerts internally (worker/escrow-wise-reconcile.ts
// never throws), so the outer catch here is defense-in-depth only.
if (roles.has("housekeeping")) cron.schedule("*/30 * * * *", () => {
  void safeWithCronLock("escrow-wise-reconcile", 15 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const { runEscrowWiseReconcileTick } = await import("@/worker/escrow-wise-reconcile");
      const r = await runEscrowWiseReconcileTick();
      console.log(
        `[cron] escrow Wise reconcile: ${r.scanned} scanned, ${r.confirmed} confirmed, ` +
          `${r.failed} failed, ${r.stillPending} still pending` +
          `${r.skippedNotConfigured ? " (skipped — platform Wise not configured)" : ""}`,
      );
      await heartbeat(
        "escrow-wise-reconcile",
        "ok",
        r.skippedNotConfigured
          ? "Skipped — platform Wise not configured"
          : `Scanned ${r.scanned}, confirmed ${r.confirmed}, failed ${r.failed}, pending ${r.stillPending}`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Escrow Wise reconcile tick error:", err);
      await heartbeat(
        "escrow-wise-reconcile",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "escrow-wise-reconcile" });

// ─── Stripe Connect payout reconciliation — hourly settle/transfer sweep ────
// The queue jobs do the actual work. This cron only enqueues idempotent ticks:
//  - reconcile-funding waits for ACH charge balance transactions to become
//    available before moving PAYMENT_SUCCEEDED → FUNDS_AVAILABLE.
//  - transfer sends pending creator transfers only after funding is available.
//  - track-payouts keeps transferred rows in the bank-payout lifecycle while
//    connected-account payout webhooks provide the PAID/FAILED terminal state.

// ─── Referral withdrawal reconciliation — hourly stuck-transfer sweep ─────
if (roles.has("housekeeping")) cron.schedule("35 * * * *", () => {
  void safeWithCronLock("referral-withdrawal-reconcile", 20 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const { recoverStuckReferralWithdrawals } = await import(
        "@/worker/referral-withdrawal-reconcile"
      );
      const r = await recoverStuckReferralWithdrawals();
      await heartbeat(
        "referral-withdrawal-reconcile",
        "ok",
        `Failed ${r.failed}, reconciled ${r.reconciled}`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Referral withdrawal reconcile error:", err);
      await heartbeat(
        "referral-withdrawal-reconcile",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_REFERRAL_WITHDRAWAL_RECONCILE,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "referral-withdrawal-reconcile" });

if (roles.has("housekeeping")) cron.schedule("20 * * * *", () => {
  void safeWithCronLock("stripe-connect-payouts", 20 * 60 * 1000, async () => {
    const start = Date.now();
    // FRESH read (bypass the 30 s cache): the worker is a separate process, so a
    // fresh read is what halts the money ticks within ONE tick when an admin
    // flips the toggle OFF — not up to 30 s later.
    //
    // Codex D3: the old code RETURNED here when OFF, so C1's orphan detector and the
    // strand-recovery/reconcile passive observers NEVER ran in prod while OFF —
    // stranded money orphaned silently with no alert. Fix: the two PASSIVE observers
    // (strand-recovery, reconcile-funding) are enqueued REGARDLESS of the toggle; the
    // jobs themselves gate only money INITIATION (debit/transfer creation) internally
    // while detection + alerts always run. Only the transfer job (which CREATES
    // transfers) and payout tracking are gated on ON.
    const isEnabled = await getStripeConnectEnabled({ fresh: true });
    try {
      const bucket = Math.floor(Date.now() / (60 * 60 * 1000));
      // Strand recovery runs FIRST each tick: it heals (when ON) or alerts (when OFF)
      // any cycle CLOSED with sentinel-locked Payment rows but no funding.
      await stripeConnectPayoutQueue.add(
        "strand-recovery",
        { kind: "strand-recovery" },
        { jobId: `stripe-connect-strand-recovery-${bucket}` },
      );
      // Reconcile-funding carries C1's orphan/held-in-flight detection, which MUST run
      // while OFF (detect + alert only; it never initiates a debit while OFF).
      await stripeConnectPayoutQueue.add(
        "reconcile-funding",
        { kind: "reconcile-funding" },
        { jobId: `stripe-connect-reconcile-funding-${bucket}` },
      );
      // I-6: payout tracking is a PASSIVE observer too — it only READS Stripe payouts and
      // settles already-sent transfers to their terminal PAID/FAILED state (never initiates
      // money). Enqueue it REGARDLESS of the toggle, alongside strand-recovery and
      // reconcile-funding, so turning Connect OFF cannot freeze in-flight transfers unsettled.
      await stripeConnectPayoutQueue.add(
        "track-payouts",
        { kind: "track-payouts" },
        { jobId: `stripe-connect-track-payouts-${bucket}` },
      );
      // Only the transfer job CREATES transfers, so it alone is gated on the toggle here.
      if (isEnabled) {
        await stripeConnectPayoutQueue.add(
          "transfer",
          { kind: "transfer" },
          { jobId: `stripe-connect-transfer-${bucket}` },
        );
      }
      await heartbeat(
        "stripe-connect-payouts",
        "ok",
        isEnabled
          ? "Enqueued strand-recovery, reconcile-funding, transfer, and payout-tracking ticks"
          : "Connect OFF — enqueued PASSIVE observers only (strand-recovery + reconcile-funding + payout-tracking); money initiation skipped",
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Stripe Connect payout enqueue error:", err);
      await heartbeat(
        "stripe-connect-payouts",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "stripe-connect-payouts" });

// ─── Wise batch-payout reconcile cron — hourly track + strand sweep ─────────
// The batch job itself is enqueued at cycle close. This cron only enqueues the two
// idempotent PASSIVE observers each tick — they DETECT + advance/alert but never
// initiate a new payout, so (unlike the batch) they are NOT gated on the Wise kill
// switch: a stranded/short cycle must still be surfaced while the lane is OFF.
if (roles.has("housekeeping")) cron.schedule("25 * * * *", () => {
  void safeWithCronLock("wise-batch-payouts", 20 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const bucket = Math.floor(Date.now() / (60 * 60 * 1000));
      await wiseBatchPayoutQueue.add(
        "strand-recovery",
        { kind: "strand-recovery" },
        { jobId: `wise-batch-strand-recovery-${bucket}` },
      );
      await wiseBatchPayoutQueue.add(
        "track-payouts",
        { kind: "track-payouts" },
        { jobId: `wise-batch-track-payouts-${bucket}` },
      );
      await heartbeat(
        "wise-batch-payouts",
        "ok",
        "Enqueued Wise strand-recovery + payout-tracking ticks",
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Wise batch payout enqueue error:", err);
      await heartbeat(
        "wise-batch-payouts",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "wise-batch-payouts" });

// ─── Auto pay-cycle creation cron — runs daily at 05:15 UTC ─────────────────
// Ensures every brand program campaign with payCycleFrequency set has an OPEN
// pay cycle covering "now", aligned to the campaign's anchor
// (payCycleAnchorDay / payCycleAnchorWeekday) when one is set. The next cycle
// is created by the first run on or after the previous cycle's periodEnd.
// CREATION ONLY: this cron never closes cycles and never creates or sends
// Payments — closing stays a manual brand action, so no money can ever move
// because of this job. 05:15 sits between stripe-reconciliation (05:00) and
// creator-trend-alerts (05:30). Idempotent within a day (the created window
// always covers now) plus a (campaignId, periodStart) unique index, so the
// lock TTL is a safety net, not a correctness requirement.

if (roles.has("housekeeping")) cron.schedule("15 5 * * *", () => {
  // 10 min TTL — a single sweep over campaigns with auto cycles enabled.
  void safeWithCronLock("auto-pay-cycles", 10 * 60 * 1000, async () => {
    console.log("[cron] Running auto pay-cycle creation...");
    const start = Date.now();
    try {
      const { autoCreatePayCycles } = await import("@/lib/pay-cycle-service");
      await autoCreatePayCycles();
      await heartbeat(
        "auto-pay-cycles",
        "ok",
        "Auto pay-cycle sweep complete",
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Auto pay-cycle creation error:", err);
      await heartbeat(
        "auto-pay-cycles",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_AUTO_PAY_CYCLES,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "auto-pay-cycles" });

// ─── Maturity settlement sweep — runs daily at 05:20 UTC (pay stack 3) ──────
// Cycle payout maturity window's settlement track. Finds every PENDING
// PayCycleMaturitySettlement row whose windowEndsAt has passed, recomputes its
// delta (lib/pay-cycle-service.ts's computeMaturitySettlementDelta), persists
// the entriesJson/totalDeltaCents snapshot, and flips status to READY (there
// is a positive top-up for the brand to confirm) or SKIPPED (nothing owed).
// READ + PERSIST ONLY: like auto-pay-cycles just above, this NEVER reserves
// escrow, NEVER creates a PayCycleMaturityPayment row, and NEVER moves money —
// only the brand's own confirm click (settleCycleMaturity, via
// app/api/brand/pay-cycles/[id]/maturity-settle) does that. Runs at 05:20,
// right after auto-pay-cycles (05:15) purely to keep the daily pay-stack
// crons clustered together; there's no ordering dependency between them (this
// sweep only reads PayCycleMaturitySettlement/PayCycleEntry rows that
// auto-pay-cycles never touches). No payday-view-refresh-style targeted
// re-sync precedes this: maturity windows aren't pinned to "today", so there
// is no single day's roster to pre-sync — computeMaturitySettlementDelta
// simply reads whatever viewCount the regular sync cadence has already
// landed.
if (roles.has("housekeeping")) cron.schedule("20 5 * * *", () => {
  void safeWithCronLock("maturity-settlement-sweep", 10 * 60 * 1000, async () => {
    console.log("[cron] Running maturity settlement sweep...");
    const start = Date.now();
    try {
      const { sweepMaturitySettlements } = await import("@/lib/pay-cycle-service");
      const r = await sweepMaturitySettlements();
      console.log(
        `[cron] maturity settlement sweep: ${r.scanned} scanned, ${r.readyCount} -> READY, ${r.skippedCount} -> SKIPPED`,
      );
      await heartbeat(
        "maturity-settlement-sweep",
        "ok",
        `${r.scanned} scanned, ${r.readyCount} ready, ${r.skippedCount} skipped`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Maturity settlement sweep error:", err);
      await heartbeat(
        "maturity-settlement-sweep",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_MATURITY_SETTLEMENT,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "maturity-settlement-sweep" });

// ─── Payday-morning view refresh — runs daily at 07:00 UTC ──────────────────
// Re-syncs creator analytics for every brand whose pay cycle pays TODAY (an
// OPEN cycle with periodEnd on today's UTC day), so payouts close on fresh
// numbers instead of the last cached sync. Targeted (paydays only, that brand's
// roster) — a deliberate, cost-bounded exception to the global daily
// auto-view-sync being off. Killable via PAYDAY_VIEW_REFRESH_ENABLED=false.
// Runs after auto-pay-cycles (05:15) so today's terminal cycles already exist.
if (roles.has("housekeeping")) cron.schedule("0 7 * * *", () => {
  // 20 min TTL — sequential roster sync across every brand paying today.
  void safeWithCronLock("payday-view-refresh", 20 * 60 * 1000, async () => {
    const start = Date.now();
    if (process.env.PAYDAY_VIEW_REFRESH_ENABLED === "false") {
      await heartbeat(
        "payday-view-refresh",
        "ok",
        "Skipped — PAYDAY_VIEW_REFRESH_ENABLED is false",
        Date.now() - start,
      );
      return;
    }
    console.log("[cron] Running payday view refresh...");
    try {
      const { refreshTodaysPaydayRosters } = await import(
        "@/lib/pay-cycle-payday-refresh"
      );
      const r = await refreshTodaysPaydayRosters(new Date());
      await heartbeat(
        "payday-view-refresh",
        "ok",
        `${r.brandsRefreshed} brand(s) paying today, ${r.accountsSynced} account(s) synced${
          r.errors.length ? `, ${r.errors.length} sync error(s)` : ""
        }`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Payday view refresh error:", err);
      await heartbeat(
        "payday-view-refresh",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_PAYDAY_VIEW_REFRESH,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "payday-view-refresh" });

// ─── Sapient scan poll-sweep — runs every 10 min ───────────────────────────
// Settles brain-response scans whose completion webhook never arrived (backstop
// for /api/webhooks/sapient). Gated on SAPIENT_FEEDBACK_ENABLED; skips quietly
// (no alert) when off so the worker doesn't fire a noise alert.
if (roles.has("housekeeping")) cron.schedule("*/10 * * * *", () => {
  void safeWithCronLock("sapient-poll-sweep", 5 * 60 * 1000, async () => {
    const start = Date.now();
    if (process.env.SAPIENT_FEEDBACK_ENABLED !== "true") {
      await heartbeat(
        "sapient-poll-sweep",
        "ok",
        "Skipped — SAPIENT_FEEDBACK_ENABLED is off",
        Date.now() - start,
      );
      return;
    }
    try {
      const { runSapientPollSweep } = await import("@/lib/sapient/sweep");
      const r = await runSapientPollSweep();
      await heartbeat(
        "sapient-poll-sweep",
        "ok",
        `Scanned ${r.scanned}, settled ${r.settled}${
          r.errors ? `, ${r.errors} errors` : ""
        }`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Sapient poll-sweep error:", err);
      await heartbeat(
        "sapient-poll-sweep",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_SAPIENT_POLL_SWEEP,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "sapient-poll-sweep" });

// ─── Editor deadline sweep — runs every 10 min ──────────────────────────────
// Bounds the editor hold. A post handed to an editor sits in EDITING and
// lib/posts/editor-hold.ts refuses to publish the creator's RAW clips while it
// is there; nothing ever timed that out, so an editor who never pressed Start
// (or never delivered) held the post forever. This tick raises an
// EditorEscalation and notifies the creator.
//
// ⛔ IT IS NOT A PUBLISH GATE and it releases none either: it changes no
// creativePhase, no status and no video pointer. lib/posts/editor-hold.ts
// remains the single authority on the hold.
//
// ponytail: logs only, no `heartbeat()`. A new heartbeat service costs three
// edits in files this unit does not own (the `ServiceName` union AND
// `STALE_THRESHOLDS` in lib/worker-heartbeat.ts, plus `HEARTBEAT_OWNER` in
// lib/worker/roles.ts, which a unit test asserts stays exhaustive). Upgrade
// path when a silently-dead sweep matters: add "edit-deadline-sweep" to those
// three maps under `housekeeping` with a 20 min threshold (the sapient-poll-
// sweep shape — same 10 min cadence), and swap these logs for heartbeat calls.
if (roles.has("housekeeping")) cron.schedule("*/10 * * * *", () => {
  // 5 min TTL — an indexed scan over two SPARSE columns, capped at 200 rows.
  void safeWithCronLock("edit-deadline-sweep", 5 * 60 * 1000, async () => {
    try {
      const { runEditDeadlineSweep } = await import("@/worker/edit-deadline-sweep");
      const r = await runEditDeadlineSweep();
      console.log(
        `[cron] edit-deadline-sweep: ${r.scanned} overdue, ${r.escalated} escalated, ${r.alreadyEscalated} already open`,
      );
    } catch (err) {
      console.error("[cron] Edit deadline sweep error:", err);
    }
  });
}, { name: "edit-deadline-sweep" });


// ─── Clip retention sweep — runs hourly ────────────────────────────────────
// Owner ruling 2026-08-31: posted footage must not sit in S3 forever. This
// tick deletes `Video.storagePath`'s object once EVERY post using it is
// genuinely published and past the grace period, on BOTH rails (normal =
// publishHandoff NULL, boosted = SHEET_PUBLISHED). SHEET_WRITTEN is refused by
// name — the partner has not posted yet and is about to download that file.
//
// ⚠️ DESTRUCTIVE and fleet-wide single-flight: two worker processes running
// this at once would double-delete and double-stamp. The cron lock is the only
// thing preventing that; worker/__tests__/clip-retention-cron.source.test.ts
// pins both the lock and the call site.
if (roles.has("housekeeping")) cron.schedule("0 * * * *", () => {
  // 30 min TTL — up to 200 S3 DeleteObject round trips per tick.
  void safeWithCronLock("clip-retention-sweep", 30 * 60 * 1000, async () => {
    // Stamped into the heartbeat hash at the END of the tick (both halves), so
    // the admin panel can answer "what did the sweep actually delete?" — the
    // whole point of the feature — instead of only "did the cron fire". A tick
    // that threw writes an `error` heartbeat, so a sweep that has silently
    // stopped freeing bytes cannot look identical to one that found nothing.
    const sweepStart = Date.now();
    try {
      const { runClipRetentionSweep, runEditAssetRetentionSweep } = await import("@/worker/clip-retention-sweep");
      const r = await runClipRetentionSweep();
      console.log(
        `[cron] clip-retention-sweep: ${r.scanned} scanned, ${r.deleted} deleted, ${r.kept} kept, ${r.failed} failed, ${r.bytes} bytes`,
      );
      // Second half, SAME tick and SAME lock deliberately: the raw clips a
      // creator handed an editor. They inherit the finished cut's publish state
      // through `EditRequest.deliveredAssetPath -> Video.storagePath`, so they
      // are judged by the same predicate and the same grace. A second cron
      // would be a second registration and a second lock for one question.
      const a = await runEditAssetRetentionSweep();
      console.log(
        `[cron] clip-retention-sweep assets: ${a.requestsScanned} requests, ${a.scanned} scanned, ${a.deleted} deleted, ${a.kept} kept, ${a.failed} failed, ${a.bytes} bytes`,
      );
      const deleted = r.deleted + a.deleted;
      const freed = r.bytes + a.bytes;
      const failed = r.failed + a.failed;
      // ⛳ AN ALERT, NOT ONLY A STATUS FIELD. `checkHeartbeatStaleness` filters
      // on `s.stale` — a heartbeat that is FRESH but says `error` is invisible
      // to it and to the admin panel, which shows a recent run. So a sweep
      // failing on every tick (a revoked S3 credential is the ordinary case)
      // silently stopped freeing bytes while looking healthy, and the storage
      // bill kept growing. escrow-disburse, escrow-reconcile and stripe-connect
      // all pair the error heartbeat with a recordAlert; this did not.
      if (failed > 0) {
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message:
            `Clip retention sweep could not delete ${failed} object(s) this tick ` +
            `(${r.failed} clip(s), ${a.failed} edit asset(s)). S3 retention is not ` +
            `keeping up and storage cost keeps growing until it is fixed.`,
          entityType: "ServiceHeartbeat",
          entityId: "clip-retention-sweep",
          context: { clips: { ...r, bytes: String(r.bytes) }, assets: { ...a, bytes: String(a.bytes) } },
        });
      }
      await heartbeat(
        "clip-retention-sweep",
        failed > 0 ? "error" : "ok",
        // `freed` is ORIGINALS ONLY. The Instagram-compat sibling of a finished
        // cut is deleted with it, but its size lives in no column, so counting
        // it would cost a HeadObject per swept video every tick. Real bytes
        // reclaimed are this figure or a little more, never less.
        `Deleted ${deleted} object${deleted === 1 ? "" : "s"}, freed ${formatFreedBytes(freed)} (originals only)` +
          ` (scanned ${r.scanned + a.scanned}, kept ${r.kept + a.kept}, failed ${failed})`,
        Date.now() - sweepStart,
      );
      if (failed === 0) {
        await noteAlertRecovery({
          source: ALERT_SOURCES.WORKER_PROCESS,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          entityType: "ServiceHeartbeat",
          entityId: "clip-retention-sweep",
        });
      }
    } catch (err) {
      console.error("[cron] Clip retention sweep error:", err);
      await heartbeat(
        "clip-retention-sweep",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - sweepStart,
      );
      // Same reasoning as the `failed > 0` alert above: a FRESH `error`
      // heartbeat pages nobody, so the throw needs a row of its own.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WORKER_PROCESS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message:
          `Clip retention sweep THREW — S3 retention has stopped entirely and ` +
          `storage cost keeps growing: ${err instanceof Error ? err.message : String(err)}`,
        error: err,
        entityType: "ServiceHeartbeat",
        entityId: "clip-retention-sweep",
      });
    }
  });
}, { name: "clip-retention-sweep" });

// ─── Creator trend alerts — runs daily at 05:30 UTC ─────────────────────────
// Evaluates the 9-type creator trend catalog (lib/alerts/creator-trends) for
// every BRAND-role org (brands AND communities) and upserts CreatorTrendAlert
// rows. 05:30 runs after token-refresh (02:00) and the 04:00 reconciler;
// 05:00 is taken by stripe-reconciliation. Idempotent within a UTC day
// (composite-unique upsert + cooldown-skip), so the lock TTL is a safety net,
// not a correctness requirement.

if (roles.has("housekeeping")) cron.schedule("30 5 * * *", () => {
  // 15 min TTL — full sweep over every org; well under the daily cadence.
  void safeWithCronLock("creator-trend-alerts", 15 * 60 * 1000, async () => {
    console.log("[cron] Running creator trend evaluation...");
    const start = Date.now();
    try {
      const r = await evaluateAllCreatorTrends();
      await heartbeat(
        "creator-trend-alerts",
        "ok",
        `Evaluated ${r.creators} creators across ${r.orgs} orgs — ${r.upserted} alerts upserted, ${r.errors} errors`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Creator trend evaluation error:", err);
      await heartbeat(
        "creator-trend-alerts",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CREATOR_TREND_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "creator-trend-alerts" });


// ─── Editor trend alerts — runs daily at 05:45 UTC ──────────────────────────
// Evaluates editor queue/throughput alerts after creator-trend-alerts (05:30).

if (roles.has("housekeeping")) cron.schedule("45 5 * * *", () => {
  void safeWithCronLock("editor-trend-alerts", 15 * 60 * 1000, async () => {
    console.log("[cron] Running editor trend evaluation...");
    const start = Date.now();
    try {
      const r = await evaluateAllEditorTrends();
      await heartbeat(
        "editor-trend-alerts",
        "ok",
        `Evaluated ${r.editors} editors across ${r.orgs} orgs — ${r.upserted} alerts upserted, ${r.errors} errors`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Editor trend evaluation error:", err);
      await heartbeat(
        "editor-trend-alerts",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_EDITOR_TREND_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "editor-trend-alerts" });

// ─── TOMBSTONE (2026-08-08): the VA trend-alert cron lived here ──────────────
//
// `0 6 * * *` under `housekeeping`, cron-locked as "va-trend-alerts", writing
// the "va-trend-alerts" heartbeat. It evaluated the four `VaTrendAlert` types —
// VA_WARMUP_BACKLOG / VA_WARMUP_SLOW / VA_WARMUP_STRONG / VA_QUEUE_CLEARED —
// every one of which was a threshold over that VA's `WarmupTask` counts. The
// whole family went with the in-app warmup product (worker/va-trend-alerts.ts,
// lib/alerts/va-trends/*, the VaTrendAlert model, and the "va" arm of the org
// alert feed).

// ─── Campaign pace alerts — runs daily at 06:31 UTC ─────────────────────────
// Evaluates campaign under-delivery (published pace vs dailyVideos target)
// after editor-trend-alerts (05:45).

if (roles.has("housekeeping")) cron.schedule("31 6 * * *", () => {
  void safeWithCronLock("campaign-pace-alerts", 15 * 60 * 1000, async () => {
    console.log("[cron] Running campaign pace evaluation...");
    const start = Date.now();
    try {
      const r = await evaluateAllCampaignTrends();
      await heartbeat(
        "campaign-pace-alerts",
        "ok",
        `Evaluated ${r.campaigns} campaigns across ${r.orgs} orgs — ${r.upserted} alerts upserted, ${r.errors} errors`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Campaign pace evaluation error:", err);
      await heartbeat(
        "campaign-pace-alerts",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CAMPAIGN_PACE_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "campaign-pace-alerts" });

// ─── Creator performance check-in emails — runs daily at 06:15 UTC ──────────
// Re-evaluates the pure trend rules for EVERY creator with an active
// connected account (community-style lens, no org scoping) and sends the
// weekly motivational check-in email when at least one type fired in either
// direction: wins get the celebration tone, declines the coaching tone, and
// a mixed week sends ONE email leading with the wins. One email per creator
// per ISO week (outbox messageKey), so daily re-runs after the first send of
// the week are no-ops. 06:15 runs after the 05:30 trend cron so both read
// the same UTC-day windows.

if (roles.has("housekeeping")) cron.schedule("15 6 * * *", () => {
  // 15 min TTL — full creator sweep; well under the daily cadence.
  void safeWithCronLock("creator-performance-emails", 15 * 60 * 1000, async () => {
    console.log("[cron] Running creator performance check-in emails...");
    const start = Date.now();
    try {
      const r = await runCreatorPerformanceEmails();
      await heartbeat(
        "creator-performance-emails",
        "ok",
        `Scanned ${r.creators} creators — ${r.emailed} emailed, ${r.deduped} deduped, ${r.optedOut} opted out, ${r.errors} errors`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Creator performance email error:", err);
      await heartbeat(
        "creator-performance-emails",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CREATOR_PERFORMANCE_EMAILS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "creator-performance-emails" });

// ─── Post view-milestone congrats emails — runs daily at 06:45 UTC ──────────
// Emails creators when a post crosses 5k/10k/50k/100k/500k/1M views. Only the
// highest newly-crossed tier per post per run; PlatformPost.milestoneEmailedViews
// + the outbox messageKey make re-runs no-ops. Capped per run so a backfilled
// view-sync can't blast thousands of emails at once.

if (roles.has("housekeeping")) cron.schedule("45 6 * * *", () => {
  // 15 min TTL — capped sweep; well under the daily cadence.
  void safeWithCronLock("post-milestone-emails", 15 * 60 * 1000, async () => {
    console.log("[cron] Running post milestone congrats emails...");
    const start = Date.now();
    try {
      const r = await runPostMilestoneEmails();
      await heartbeat(
        "post-milestone-emails",
        "ok",
        `Scanned ${r.scanned} posts — ${r.emailed} emailed, ${r.deduped} deduped, ${r.optedOut} opted out, ${r.overflow} deferred, ${r.errors} errors`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Post milestone email error:", err);
      await heartbeat(
        "post-milestone-emails",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_POST_MILESTONE_EMAILS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "post-milestone-emails" });

// ─── Editing-marketplace "new job" email — every 5 minutes ─────────────────
// Owner, 2026-08-14: *"they should get an email for every job and they can
// choose to disable that in their settings"* / *"make it opt out"*. REPLACES
// the batched 4-hourly digest this cron used to run — see
// worker/editor-job-notify.ts's docblock for why one email per job is now
// safe off the paid critical path at a near-real-time cadence, and why no
// aligned time-window bookkeeping is needed (every AVAILABLE job is rescanned
// every tick; the outbox messageKey absorbs the repeats). The per-request
// in-app notification stays instant and unchanged.
//
// 5-minute cadence, same shape as this file's other housekeeping sweeps
// (editor-pool-mint, edit-request-timeout-sweep): no dedicated heartbeat
// entry, matching those — `safeWithCronLock` already logs + alerts on a
// rejected tick.
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock("editor-job-notify", 5 * 60 * 1000, async () => {
    const r = await runEditorJobNotify();
    if (r.emailed > 0 || r.errors > 0) {
      console.log(
        `[cron] editor-job-notify: scanned ${r.jobsScanned} job(s) (${r.jobsOverflow} deferred), ` +
          `${r.recipientsAttempted} recipient(s) attempted — ${r.emailed} emailed, ${r.deduped} deduped, ` +
          `${r.skippedOptedOut} opted out, ${r.skippedUnmailable} unmailable, ${r.errors} errors`,
      );
    }
  });
}, { name: "editor-job-notify" });

// ─── System-health alert digest — runs every 10 min (Feature A) ────────────
// Emails admins about NEW/reopened ERROR+CRITICAL SystemAlerts. CRITICALs go
// out immediately on their own path; ERRORs are batched into a per-10-min
// digest. All sends are deduped via the EmailOutbox messageKey so repeats and
// replica races never double-send. The cron body itself is in lib/health/digest.ts.

if (roles.has("housekeeping")) cron.schedule("*/10 * * * *", () => {
  // 5 min TTL — well under the 10-min cadence.
  void safeWithCronLock("health-alert-digest", 5 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const r = await runHealthAlertDigest();
      await heartbeat(
        "health-alert-digest",
        "ok",
        `${r.criticalAlerts} crit (${r.criticalSent} paged), ${r.errorAlerts} err${r.digestSent ? " (digest sent)" : ""}, ${r.persistentWarnAlerts} stuck warn${r.warnDigestSent ? " (warn digest sent)" : ""}`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Health alert digest error:", err);
      await heartbeat(
        "health-alert-digest",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_HEALTH_ALERT_DIGEST,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "health-alert-digest" });

// Account import only. This never switches the publishing rail or writes Sheets.
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock("swello-account-sync", 5 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const result = await runSwelloAccountSync();
      const message = "skipped" in result
        ? `Skipped: ${result.skipped}; no Swello requests`
        : `${Object.values(result.counts).reduce<number>((sum, n) => sum + (n ?? 0), 0)} accounts checked${result.capped ? "; remaining work deferred" : ""}`;
      await heartbeat("swello-account-sync", "ok", message, Date.now() - start);
    } catch (error) {
      await heartbeat("swello-account-sync", "error", "Swello account import failed", Date.now() - start);
      throw error;
    }
  });
}, { name: "swello-account-sync" });

// Receipts and uncertain sends, on their own cron: GET-only, never behind the
// creators import (a creators failure used to skip both). Default-off unless
// its own switch or Swello dispatch is on.
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  // A failed tick is filed as an alert by safeWithCronLock.
  void safeWithCronLock("swello-receipt-reconciliation", 5 * 60 * 1000, () => runSwelloReceiptReconciliation());
}, { name: "swello-receipt-reconciliation" });

// Each deployed service samples its own cgroup. Shared queue/database pressure
// is sampled only by housekeeping; the stable service lock spans rolling deploys.
const runtimeCapacityWorker = roles.has("housekeeping") ? "scheduler" : "inspiration";
const runtimeCapacityKey = `runtime-capacity:${process.env.RAILWAY_SERVICE_ID || runtimeCapacityWorker}`;
const runtimeCapacityService = roles.has("housekeeping") ? "runtime-capacity-scheduler" : "runtime-capacity-inspiration";
if (roles.has("housekeeping") || roles.has("enrich")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock(runtimeCapacityKey, 5 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const result = await runResourceCapacity({
        workerName: runtimeCapacityWorker,
        housekeeping: roles.has("housekeeping"),
        queues: [postQueue, emailOutboxQueue, scrapeQueue, transcribeQueue,
          videoMirrorQueue, matchQueue, filmstripQueue, coverStillQueue,
          lessonTranscodeQueue, driveWatchQueue, stripeConnectPayoutQueue, wiseBatchPayoutQueue],
      });
      await heartbeat(runtimeCapacityService, "ok", `${result.metrics} metrics / ${result.unknown} unknown`, Date.now() - start);
    } catch (error) {
      await heartbeat(runtimeCapacityService, "error", "Runtime capacity sampling failed", Date.now() - start);
      throw error;
    }
  });
}, { name: runtimeCapacityService });

// ─── Provider capacity check — runs daily at 07:00 UTC (Feature B) ──────────
// Collects usage per provider (DB size, Redis memory, Resend sends, RapidAPI /
// PFM / OpenAI counters), compares to each configured limit, and emails the
// admins a warning when anything is at/near capacity (with projected runway).
// Graceful degradation: an unreadable metric → "unknown", never a false 0/ok.
// Writes a daily UsageSnapshot row for the runway slope. Body in lib/capacity/run.ts.

if (roles.has("housekeeping")) cron.schedule("0 7 * * *", () => {
  // 10 min TTL — read-heavy but quick; daily run never overruns.
  void safeWithCronLock("capacity-check", 10 * 60 * 1000, async () => {
    console.log("[cron] Running provider capacity check...");
    const start = Date.now();
    try {
      const r = await runCapacityCheck();
      await heartbeat(
        "capacity-check",
        "ok",
        `${r.crit} crit / ${r.warn} warn / ${r.unknown} unknown${r.emailed ? " (emailed)" : ""}`,
        Date.now() - start,
      );
    } catch (err) {
      console.error("[cron] Capacity check error:", err);
      await heartbeat(
        "capacity-check",
        "error",
        err instanceof Error ? err.message : "Unknown error",
        Date.now() - start,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CAPACITY_CHECK,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "capacity-check" });

// ─── Groq model-availability check — runs daily at 07:20 UTC ───────────────
// Groq retired `llama-3.3-70b-versatile` under us and help chat was hard-down
// in production with nobody the wiser. This asks Groq which models the account
// is actually served and files a CRITICAL alert for any model string our code
// depends on that has gone missing — BEFORE a user hits it, and for Whisper as
// well as chat. FAILS OPEN: findRetiredGroqModels returns null when it cannot
// establish an answer (no key, non-OK, network error, odd payload) and we do
// nothing with null. One network call a day, never on a request path.

if (roles.has("housekeeping")) cron.schedule("20 7 * * *", () => {
  void safeWithCronLock("groq-model-check", 5 * 60 * 1000, async () => {
    const missing = await findRetiredGroqModels();
    if (missing === null) {
      console.log("[cron] Groq model check: could not determine (failing open)");
      return;
    }
    if (missing.length === 0) return;
    console.error(`[cron] Groq no longer serves: ${missing.join(", ")}`);
    // One alert per model — entity-scoped so a dead chat model and a dead
    // Whisper model are two rows, not one collapsing over the other.
    for (const model of missing) {
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.PROVIDER_GROQ,
        code: ALERT_CODES.PROVIDER_MODEL_UNAVAILABLE,
        message:
          `Groq no longer serves model "${model}" to this account. Every code ` +
          `path pinned to it will fail permanently. Update the model string in ` +
          `lib/groq-models.ts (and lib/usage/cost-model.ts) and deploy.`,
        context: { model, missing },
        entityType: "groq-model",
        entityId: model,
      });
    }
  });
}, { name: "groq-model-check" });

// ─── Heartbeat-staleness check — runs every 15 min (post-mortem #19) ───────
// Walks every service's heartbeat and files a CRITICAL alert if any
// service's lastRunAt is older than its expected cadence. Catches the
// silent-Redis-disconnect case that the per-worker `failed` + `stalled`
// events miss.

if (roles.has("housekeeping") || roles.has("enrich")) cron.schedule("*/15 * * * *", () => {
  // Role-specific locks let Inspiration evaluate a stopped Scheduler even
  // when the Scheduler's last lease has not expired. Replicas of one role
  // still coalesce; incident fingerprints remain shared across monitors.
  const service = heartbeatMonitorService(roles);
  if (!service) return;
  void safeWithCronLock(service, 5 * 60 * 1000, async () => {
    await runHeartbeatMonitor(service);
  });
}, { name: heartbeatMonitorService(roles)! });

// ─── Synthetic alert-health probe — runs every 30 min (post-mortem #20) ────
// Records one synthetic INFO alert each tick. Admin UI surfaces "Last
// synthetic" — if the timestamp gets stale (> 60 min) the recordAlert
// pipeline itself is degraded.

if (roles.has("housekeeping")) cron.schedule("*/30 * * * *", () => {
  // 5 min TTL — well under the 30-min interval.
  void safeWithCronLock("alert-health-probe", 5 * 60 * 1000, async () => {
    try {
      const { runSyntheticAlertHealth } = await import("@/lib/alerts/synthetic-health");
      await runSyntheticAlertHealth();
    } catch (err) {
      // Probe failure IS the signal — log to stdout so Railway logs catch
      // it, but don't try to recordAlert (would loop).
      console.error("[cron] Synthetic alert-health probe failed:", err);
    }
  });
}, { name: "alert-health-probe" });

// ─── Alert rollup — runs every 5 min (Phase C anomaly detector) ────────────
// Folds each recently-touched SystemAlert's delta occurrences into the current
// UTC hour's AlertRollup bucket + advances its lastRolledCount cursor. Idempotent
// (a re-run adds 0). Feeds the anomaly-check baseline. Body in lib/alerts/rollup.ts.

if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  // 4 min TTL — well under the 5-min cadence.
  void safeWithCronLock("alert-rollup", 4 * 60 * 1000, async () => {
    try {
      const { runAlertRollup } = await import("@/lib/alerts/rollup");
      const r = await runAlertRollup();
      if (r.rolled > 0 || r.baselined > 0 || r.failed > 0) {
        console.log(
          `[cron] Alert rollup: ${r.rolled} rolled (+${r.addedOccurrences} occ), ${r.baselined} baselined, ${r.failed} skipped, ${r.scanned} scanned`,
        );
      }
    } catch (err) {
      console.error("[cron] Alert rollup error:", err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.INTERNAL_ANOMALY,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Alert rollup failed: ${err instanceof Error ? err.message : String(err)}`,
        error: err,
      });
    }
  });
}, { name: "alert-rollup" });

// ─── Anomaly check — runs every 10 min (Phase C anomaly detector) ──────────
// Reads AlertRollup history, computes per-source baselines (same-hour median
// over prior 7 days, fallback trailing-24h mean) and fires INFLUX / SPIKE /
// OUTAGE anomalies via recordAlert (CRITICAL/ERROR → the existing health digest
// pages the owner). Auto-resolves cleared anomalies (hysteresis). Pure detector
// in lib/alerts/anomaly.ts; driver in lib/alerts/anomaly-check.ts.

if (roles.has("housekeeping")) cron.schedule("*/10 * * * *", () => {
  // 5 min TTL — well under the 10-min cadence.
  void safeWithCronLock("anomaly-check", 5 * 60 * 1000, async () => {
    try {
      const { runAnomalyCheck } = await import("@/lib/alerts/anomaly-check");
      const r = await runAnomalyCheck();
      if (r.fired > 0 || r.resolved > 0) {
        console.log(
          `[cron] Anomaly check: ${r.fired} fired, ${r.resolved} resolved (${r.scannedBuckets} buckets)`,
        );
      }
    } catch (err) {
      console.error("[cron] Anomaly check error:", err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.INTERNAL_ANOMALY,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Anomaly check failed: ${err instanceof Error ? err.message : String(err)}`,
        error: err,
      });
    }
  });
}, { name: "anomaly-check" });

// Recovery owns its renewable lease and durable cursor; default-off returns
// before Redis, database or provider calls. Never dispatch uncertain attempts.
if (roles.has("publish")) cron.schedule("*/2 * * * *", () => {
  void runSwelloIntentRecovery().catch(() => {
    console.error("[swello-intent-recovery] recovery tick failed");
  });
}, { name: "swello-intent-recovery" });

if (roles.has("publish")) cron.schedule("*/2 * * * *", () => {
  void safeWithCronLock("swello-drive-pending-retry", 90_000, async () => {
    await retryPendingDriveSwelloPosts({ limit: 10 });
  });
}, { name: "swello-drive-pending-retry" });

// Independently default-off; no creator-import dependency and no remote writes.
if (roles.has("housekeeping")) cron.schedule("*/15 * * * *", () => {
  void swelloStatusObserver!.run().catch(() => {
    console.error("[swello-status-sync] observation tick failed");
  });
}, { name: "swello-status-sync" });

// ─── Refresh crons — TWO INDEPENDENT LANES ──────────────────────────────────
//
// These two used to be ONE tick: a single `withCronLock("refresh-orchestrator")`
// body that ran the heavy all-user view sync FIRST and the stray-creator
// rotation second. Measured in production on 2026-07-26 that body took
// 2,946,427 ms (49 minutes), and all three heartbeats
// (`refresh-orchestrator`, `auto-refresh-views`, `inspiration-scraper`)
// carried the identical timestamp and duration because one combined body
// wrote them all — so a stall was unattributable, and any throw from the view
// sync skipped the rotation entirely for the rest of the UTC day.
//
// Now: two crons, two Redis locks, two heartbeats, two independent day gates.
// A slow or failing view sync cannot delay, skip, or fail the rotation, and
// vice versa. See worker/refresh-orchestrator-tick.ts for the full rationale.
//
// The legacy cron that wrapped this same body in an outer 5-minute
// inspiration-refresh cron lock is DELETED: a 5-minute TTL around a 49-minute
// critical section is a lock an order of magnitude shorter than the section it
// guards, and it was a third redundant caller of the same tick.
//
// Metric refresh and payday refresh stay on their own crons.

if (roles.has("enrich")) cron.schedule("0 * * * *", () => {
  // Lane 1 — enqueue-only, seconds. Lock + heartbeat live inside the tick.
  void runInspirationRotationTick();
}, { name: "inspiration-rotation" });

if (roles.has("enrich")) cron.schedule("0 * * * *", () => {
  // Lane 2 — the heavy all-user view sync, deadline-bounded inside the tick.
  void runAutoRefreshViewsTick();
}, { name: "auto-refresh-views" });

// ─── Apify metrics refresh — REMOVED ────────────────────────────────────────
// The Facebook ("facebook-metrics-refresh", "0 */6 * * *") and Instagram/TikTok
// ("social-metrics-refresh", "30 */6 * * *") Apify scraper crons were deleted
// with the whole Apify integration. Apify existed only as a provider-
// independent way to read a creator's back catalogue, on the belief that
// Outstand could not — that belief was wrong; Outstand's historical import API
// works. The IG/TikTok job never ran in production (it was OFF by default
// behind APIFY_SOCIAL_METRICS_ENABLED). The Facebook job DID run, so Facebook
// view metrics now come from the Post for Me feed sync ALONE.

// ─── Partner analytics refresh (boosted / partner-managed handles) ──────────
// Same 6-hourly enrich cadence as facebook-metrics-refresh. The partner API
// shape is a guess isolated in lib/partner-analytics/client.ts; the job
// no-ops with skipped-no-token when the env is unset. Never writes 0 on miss.
if (roles.has("enrich")) cron.schedule("0 */6 * * *", () => {
  void safeWithCronLock("partner-analytics-refresh", 55 * 60 * 1000, async () => {
    await runPartnerAnalyticsRefresh();
  });
}, { name: "partner-analytics-refresh" });

// ─── Boosted YouTube public history and metrics ──────────────────────────
// Checkpoints resume bounded uploads pages every 15 minutes; a completed
// history scan refreshes the campaign's resolved view-freeze window every six
// hours. Old videos remain attributed and frozen. The shared writer locks the
// account/campaign and post rows before updating metrics and the checkpoint.
// Keep the 55-minute lock lease: the pass has up to 60 bounded HTTP calls,
// thumbnail work and database writes, so a 14-minute lease could expire while
// the pass still runs. The lock releases on completion; TTL is crash recovery,
// not the cadence. Checkpoint CAS also rejects overlapping stale writes.
if (roles.has("enrich")) cron.schedule("*/15 * * * *", () => {
  void safeWithCronLock("boosted-youtube-refresh", 55 * 60 * 1000, async () => {
    await runBoostedYouTubeRefresh();
  });
}, { name: "boosted-youtube-refresh" });

// Instagram and TikTok use the same bounded pass and 55-minute crash lease.
if (roles.has("enrich")) cron.schedule("*/15 * * * *", () => {
  void safeWithCronLock("boosted-instagram-refresh", 55 * 60 * 1000, async () => {
    console.log("[boosted-instagram]", await runBoostedInstagramRefresh());
  });
}, { name: "boosted-instagram-refresh" });
if (roles.has("enrich")) cron.schedule("*/15 * * * *", () => {
  void safeWithCronLock("boosted-tiktok-refresh", 55 * 60 * 1000, async () => {
    console.log("[boosted-tiktok]", await runBoostedTikTokRefresh());
  });
}, { name: "boosted-tiktok-refresh" });

// Facebook history resumes across bounded passes; completed scans refresh every six hours.
if (roles.has("enrich")) cron.schedule("*/15 * * * *", () => {
  void safeWithCronLock("boosted-facebook-refresh", 14 * 60 * 1000, async () => {
    console.log("[boosted-facebook]", await runBoostedFacebookRefresh());
  });
}, { name: "boosted-facebook-refresh" });

// ─── Popular-creator metric refresh — daily at 06:00 UTC (post-mortem #4) ───
// Tiered, capped refresh of PublicCreatorVideo view/like/comment counts.
// Runs at 06:00 UTC daily; the actual selection + pacing happens inside the
// dedicated worker via `popularCreatorMetricRefreshQueue.add(...)`. The
// worker itself is registered via the side-effect import at the top of the
// file (./popular-creator-metric-refresh).

if (roles.has("enrich")) cron.schedule("0 6 * * *", () => {
  // 60 min TTL — worst case 1000 videos × 500 ms pace ≈ 9 min real time,
  // well under the lock window.
  void safeWithCronLock("popular-creator-metric-refresh", 60 * 60 * 1000, async () => {
    console.log("[cron] Enqueuing popular-creator metric refresh tick...");
    try {
      // PR-A item 7 — a UTC date key instead of Date.now() so BullMQ's jobId
      // dedupe actually dedupes a same-day re-fired cron (e.g. a manual
      // re-trigger) against the day's already-enqueued tick. If
      // removeOnComplete keeps the day's completed job around, a same-day
      // re-fire is a no-op — that IS the desired semantics (never double-run
      // the 1,000-call/day tick on the same UTC day).
      await popularCreatorMetricRefreshQueue.add(
        "daily-metric-refresh",
        {},
        { jobId: `metric-refresh-${utcDateKey(new Date())}` },
      );
      await heartbeat(
        "popular-creator-metric-refresh",
        "ok",
        "Enqueued daily metric refresh tick",
      );
    } catch (err) {
      console.error("[cron] Metric refresh enqueue error:", err);
      await heartbeat(
        "popular-creator-metric-refresh",
        "error",
        err instanceof Error ? err.message : "Unknown error",
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.POPULAR_CREATOR_METRIC_REFRESH,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
    }
  });
}, { name: "popular-creator-metric-refresh" });

// ─── Drive watch worker — polls Google Drive folders for new videos ─────────

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: string;
  createdTime: string;
  webContentLink?: string;
}

// Drive access-token refresh lives in lib/drive/access-token.ts
// (getValidDriveAccessToken for the on-demand poll below; ensureDriveTokenFresh
// for the proactive cron — both single-flight under one per-folder lock).

/**
 * Raise the auth-class Drive alert when (and only when) a failure is one that
 * retrying can never fix.
 *
 * Why this exists: an `invalid_client` outage ran across a dozen watch folders
 * while the ONLY signal was a `console.error` inside a per-folder catch. The
 * poll kept reporting "Poll cycle complete" and the folders that still had an
 * unexpired access token kept succeeding, so nothing looked broken from the
 * outside — the integration could only be found to be rotting by grepping
 * Railway logs. Every auth-class refusal now records an alert.
 *
 * Severity mirrors who can act: a CONFIG fault (our OAuth client is wrong on
 * this service) is CRITICAL and operator-fixable; a GRANT fault (one user's
 * consent died) is ERROR and only that user can fix it. Entity-scoped per
 * folder so repeated ticks dedupe into occurrenceCount.
 *
 * Returns true when the error WAS auth-class (caller may use it for counting).
 * Never throws — alerting must not break the poll.
 */
async function alertOnDriveTokenAuthFailure(
  err: unknown,
  folder: { id: string; folderName: string | null; userId?: string | null },
): Promise<boolean> {
  if (!isDriveTokenAuthError(err)) return false;
  const cause = describeDriveTokenAuthFailure(err);
  const label = folder.folderName || folder.id;
  try {
    await recordAlert({
      severity: err.kind === "CONFIG" ? "CRITICAL" : "ERROR",
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.DRIVE_TOKEN_AUTH_FAILED,
      message:
        `Google Drive imports are STOPPED for folder "${label}" — ` +
        `Google refused the token refresh (${err.googleError}). ${cause}`,
      error: err,
      entityType: "driveWatchFolder",
      entityId: folder.id,
      context: {
        folderId: folder.id,
        folderName: folder.folderName,
        userId: folder.userId ?? null,
        googleError: err.googleError,
        kind: err.kind,
        operatorFixable: err.kind === "CONFIG",
        cause,
      },
    });
  } catch {
    // recordAlert is self-bounded and non-throwing, but never let alerting
    // failure take down the poll.
  }
  return true;
}

// getNextScheduleTime + parseCustomTimes live in lib/drive/schedule-time.ts
// (pure, unit-tested) and are imported at the top of this file.

// ─── Drive watch worker ─────────────────────────────────────────────────────

const driveWatchWorker = roles.has("scrape") ? new Worker(
  "drive-watch",
  withWorkerAlerts<unknown, void>(
    {
      source: ALERT_SOURCES.DRIVE_WATCH,
    },
    async () => {
    console.log("[drive-watch] Polling all active watch folders...");

    const folders = await prisma.driveWatchFolder.findMany({
      // Skip folders whose campaign is soft-archived: an archived campaign is
      // excluded from the plan cap and cannot accept new posts, so the poller
      // must never auto-import into it (those scheduledPosts would bypass the
      // cap and undermine downgrade reconcile). Archiving also pauses folders
      // (isActive=false) as the primary guard; this campaign filter is the
      // defense-in-depth backstop for any folder left active.
      where: { isActive: true, campaign: { archivedAt: null } },
      include: {
        // Include the brand.orgType relation alongside all campaign scalars so
        // the Auto Feedback gate (postNeedsApproval → isBrandSponsoredCampaign)
        // can run on auto-imported drive-watch posts. Without orgType the gate
        // fails closed and a brand-managed-approval campaign would wrongly
        // auto-publish instead of holding.
        campaign: { include: { brand: { select: { orgType: true } } } },
        // #78 owner-plan re-check: load the EFFECTIVE_PLAN_SELECT fields (not
        // just the raw `plan` string) so processDriveWatchFolder can resolve the
        // owner's EFFECTIVE plan every tick and fail closed on a lapsed trial.
        user: {
          select: {
            id: true,
            email: true,
            plan: true,
            creatorTrialAcceptedAt: true, creatorTrialCompletedAt: true,
            trialEndsAt: true,
            stripeSubscriptionId: true,
            trialDecisionMade: true,
          },
        },
      },
    });

    if (folders.length === 0) {
      console.log("[drive-watch] No active watch folders found");
      return;
    }

    console.log(`[drive-watch] Processing ${folders.length} folder(s)...`);

    // Per-cycle failure tally. Without it the cycle ends on an unconditional
    // "Poll cycle complete", which reads identically whether every folder
    // imported cleanly or every folder failed to authenticate — the exact
    // ambiguity that let an invalid_client outage hide in plain sight.
    let failedFolders = 0;
    let authFailedFolders = 0;

    for (const folder of folders) {
      try {
        await processDriveWatchFolder(folder);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        failedFolders++;
        console.error(
          `[drive-watch] Error processing folder "${folder.folderName}" (${folder.id}): ${message}`
        );
        // AUTH-class failures are terminal (see DriveTokenAuthError): the
        // folder imports NOTHING until an operator or the user acts, so it
        // must page rather than scroll past as one more log line.
        if (await alertOnDriveTokenAuthFailure(err, folder)) {
          authFailedFolders++;
        }
      }
    }

    // Always state the outcome in the SAME line an operator already greps for,
    // so a broken cycle can never be mistaken for a quiet one.
    console.log(
      `[drive-watch] Poll cycle complete — ${folders.length - failedFolders}/${folders.length} folder(s) OK` +
        (failedFolders > 0
          ? `, ${failedFolders} FAILED (${authFailedFolders} auth-class, imports stopped until fixed)`
          : ""),
    );

    // A cycle in which EVERY folder failed on auth is an integration-wide
    // outage, not N independent folder problems. Record it once, at the source
    // level (not entity-scoped), so it surfaces as a single unmistakable
    // CRITICAL even if the per-folder alerts are throttled or deduped away.
    if (authFailedFolders > 0 && authFailedFolders === folders.length) {
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.DRIVE_WATCH,
        code: ALERT_CODES.DRIVE_TOKEN_AUTH_FAILED,
        message:
          `ALL ${folders.length} Google Drive watch folder(s) failed to authenticate this cycle — ` +
          "Drive auto-import is fully down. This is almost always GOOGLE_CLIENT_ID / " +
          "GOOGLE_CLIENT_SECRET missing or wrong on the worker service running the " +
          "`scrape` role, not a per-user problem.",
        context: { folderCount: folders.length, authFailedFolders },
      }).catch(() => {});
    }

    // ...and the mirror image: a cycle in which folders were actually polled
    // and NONE failed on auth means the integration-wide outage is over, so
    // close the cycle-level row. Guarded on `folders.length > 0` because a
    // cycle with nothing to poll is silence, not evidence.
    //
    // This row is filed with NO entity pointer, so its fingerprint is the
    // legacy sha256(source:code) shape; resolving it with the same absent
    // pointer targets that row and leaves every per-folder
    // sha256(source:code:driveWatchFolder:<id>) row alone.
    if (folders.length > 0 && authFailedFolders === 0) {
      await resolveAlert({
        source: ALERT_SOURCES.DRIVE_WATCH,
        code: ALERT_CODES.DRIVE_TOKEN_AUTH_FAILED,
      }).catch(() => {
        // Belt-and-braces. resolveAlert is contractually non-throwing and
        // self-bounded, but alert hygiene must NEVER be able to fail a path
        // that already moved money or already imported a file.
      });
    }
  },
  ),
  { connection: getRedisConnection(), prefix: getQueuePrefix(), concurrency: 1, stalledInterval: 5 * 60 * 1000, maxStalledCount: 2 }
) : null;

if (driveWatchWorker) attachWorkerEventAlerts(driveWatchWorker, ALERT_SOURCES.DRIVE_WATCH);

// ─── Post warm-up reminder worker ───────────────────────────────────────────
// Fires ~5 min before a scheduled post goes live (enqueued by the scheduling
// routes). Emails the owner the accounts the post will publish to so they can
// warm them up. Writes to the EmailOutbox (idempotent), drained by the email
// worker. A stale-guard skips posts that are no longer SCHEDULED (cancelled,
// published, deleted, or rescheduled — reschedule removes + re-adds this job).
const postReminderWorker = roles.has("publish") ? new Worker<PostReminderJobData, void>(
  "post-reminder",
  withWorkerAlerts<PostReminderJobData, void>(
    { source: ALERT_SOURCES.POST_REMINDER },
    async (job) => {
      const { scheduledPostId } = job.data;
      const post = await prisma.scheduledPost.findUnique({
        where: { id: scheduledPostId },
        select: {
          ...warmupReminderSelect,
          user: {
            select: { email: true, name: true, emailOnPostReminder: true },
          },
          campaign: { select: { name: true } },
        },
      });

      // Only remind for a post that is still going to publish.
      if (!post || post.status !== "SCHEDULED") return;

      // Dedupe target accounts (platform+username) and drop any nulls.
      // FACEBOOK is EXCLUDED from the reminder: warm-up is a manual browser
      // ritual (scroll/like before go-live) and Facebook connects are
      // PFM/API-only — `isWarmupEligibleAccount` rejects them too — so asking
      // a user to "warm up" an FB Page is noise (Bugbot). A post targeting
      // ONLY Facebook sends no reminder at all.
      const accounts = warmupReminderAccounts(post);
      if (accounts.length === 0) return;

      // In-app Notification Center entry — fires whenever a warm-up reminder is
      // due, independent of the EMAIL opt-out below (separate channel; powers
      // the bell + sound/OS alert so people actually get reminded).
      await notifyWarmupReminder({
        userId: post.userId,
        postId: post.id,
        accountCount: accounts.length,
      }).catch((e) =>
        console.error("[post-reminder] warm-up notification failed:", e),
      );

      // Email reminder — only if the user kept email reminders on.
      if (post.user?.email && post.user.emailOnPostReminder) {
        await sendWarmupReminderEmail(
          post.user.email,
          post.id,
          post.campaign?.name ?? "your campaign",
          accounts,
          { firstName: post.user.name ?? null },
        );
        console.log(
          `[post-reminder] queued warm-up reminder for post ${post.id} (${accounts.length} account(s))`,
        );
      }
    },
  ),
  { connection: getRedisConnection(), prefix: getQueuePrefix(), concurrency: 5 },
) : null;

if (postReminderWorker) attachWorkerEventAlerts(postReminderWorker, ALERT_SOURCES.POST_REMINDER);


type DriveWatchFolderWithRelations = Awaited<
  ReturnType<typeof prisma.driveWatchFolder.findMany>
>[number] & {
  campaign: Awaited<ReturnType<typeof prisma.campaign.findUniqueOrThrow>> & {
    // Loaded for the Auto Feedback gate (postNeedsApproval).
    brand: { orgType: string } | null;
  };
  user: {
    id: string;
    email: string | null;
    plan: string;
    // #78: effective-plan inputs (see EFFECTIVE_PLAN_SELECT in lib/plan.ts) so
    // the poller can re-resolve the owner's effective plan each tick.
    trialEndsAt: Date | null;
    stripeSubscriptionId: string | null;
    trialDecisionMade: boolean;
  };
};

/**
 * ⛳ THE FOLDER'S EFFECTIVE RAIL — DERIVED ONCE, HERE.
 *
 * `stampPremiumRail(campaignBoosted, folder.premiumRail)` is the campaign-gates
 * / folder-chooses rule (lib/plan/publish-routing.ts). It was already computed
 * inline on the new-row ingest path; it is now ALSO what decides the schedule
 * buffer and what a slot fill stamps, so it gets one name instead of three
 * copies that can disagree about which rail this folder is on.
 */
function driveFolderRail(folder: DriveWatchFolderWithRelations): boolean {
  return stampPremiumRail(
    folder.campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
    folder.premiumRail,
  );
}

function resolveDriveNextScheduleTime(args: {
  folder: DriveWatchFolderWithRelations;
  lastScheduledAt: Date;
  scheduledTodayCount: number;
  occupiedSlotKeys: ReadonlySet<number>;
  now: Date;
  /** Held for approval: a Boosted post then needs the 4-hour held floor. */
  held?: boolean;
}): Date | null {
  return getNextScheduleTime(
    args.folder.customTimes,
    args.folder.scheduleInterval,
    args.folder.scheduleStartTime,
    args.lastScheduledAt,
    args.folder.campaign.dailyVideos,
    args.scheduledTodayCount,
    args.folder.timezone,
    args.now,
    args.occupiedSlotKeys,
    {
      // ⚠️ THE 3-HOUR BOOSTED FLOOR, REACHING DRIVE FOR THE FIRST TIME. A
      // boosted auto-post is handed to a HUMAN through the handoff Sheet, so
      // Drive's own 5-minute publish buffer produced imports nobody could
      // service. The number lives in lib/scheduling/lead-time.ts and is not
      // repeated here or in schedule-time.ts.
      boosted: driveFolderRail(args.folder),
      held: args.held,
      windowStartHour: args.folder.postWindowStartHour,
      windowEndHour: args.folder.postWindowEndHour,
    },
  );
}

function trackDriveScheduledTime(args: {
  scheduleTime: Date;
  tz: string | null;
  todayStart: Date;
  occupiedSlotKeys: Set<number>;
  lastScheduledAt: Date;
  scheduledTodayCount: number;
}): { lastScheduledAt: Date; scheduledTodayCount: number } {
  const nextLast = new Date(
    Math.max(args.lastScheduledAt.getTime(), args.scheduleTime.getTime()),
  );
  args.occupiedSlotKeys.add(slotKey(args.scheduleTime));
  let scheduledTodayCount = args.scheduledTodayCount;
  if (
    startOfDayInstant(args.scheduleTime, args.tz).getTime() ===
    args.todayStart.getTime()
  ) {
    scheduledTodayCount++;
  }
  return { lastScheduledAt: nextLast, scheduledTodayCount };
}

/**
 * ⛳ Tell the creator their Drive videos are waiting on a deal whose Boosted
 * posting is paused (owner, 2026-10-19). Inbox only (the daily charge sweep
 * already emails once a period), once per deal per UTC month. Best effort: a
 * lost notice must not break the poll.
 */
async function notifyDriveImportPaused(
  userId: string,
  campaignId: string,
  dealName: string,
  reason: BoostedUncoveredReason | null,
): Promise<void> {
  try {
    await createNotification({
      userId,
      type: BOOST_SUSPENDED_NOTIFICATION_TYPE,
      title: `Drive videos are waiting on ${dealName}`,
      body:
        `${boostedDealUncoveredMessage(reason)} New videos in this UGC deal's Google Drive folder ` +
        `stay in Drive and are not imported until then.`,
      linkUrl: `/campaigns/${campaignId}`,
      dedupeKey: `boosted-drive-paused:${campaignId}:${new Date().toISOString().slice(0, 7)}`,
      skipEmail: true,
    });
  } catch (err) {
    console.error(`[drive-watch] could not tell the creator Drive import is paused on ${campaignId}`, err);
  }
}

async function processDriveWatchFolder(
  folder: DriveWatchFolderWithRelations
): Promise<void> {
  const label = `[drive-watch] [${driveWatchFolderLabel(folder)}]`;

  // #78 (drive-watch survives plan lapse): re-check the OWNER'S EFFECTIVE plan
  // every tick. Creation gates the plan once (requireSoftwareFeatureUser in the route), but
  // nothing re-checked it here — so a folder provisioned during a trial kept
  // auto-importing FOREVER after the trial (or paid plan) lapsed to FREE. Fail
  // CLOSED: skip this tick and LOG a structured reason so ops can see why
  // imports stopped. The watch row is left completely intact (no delete, no
  // column mutation), so a re-upgrade resumes imports on the next tick with no
  // reprovisioning. Placed FIRST so a lapsed owner never reaches Drive I/O.
  const planDecision = evaluateDriveWatchPlan(folder.user);
  if (!planDecision.allowed) {
    console.warn(`${label} ${driveWatchPlanSkipMessage(folder, planDecision)}`);
    return;
  }

  const importFolderId = resolveDriveImportFolderId(folder);

  // FAIL-CLOSED (raw-guard): never import from a folder KNOWN to be the RAW
  // inbox, the one folder the importer must never touch. resolveDriveImport
  // returns null when the config is unsafe — a config that knows about a RAW
  // inbox but has no READY folder, or a READY folder that aliases the RAW one.
  // Alert admin (deduped per folder) with a message that names WHICH
  // misconfiguration it is, and skip until it is fixed.
  if (!importFolderId) {
    const message =
      driveImportSkipAlertMessage(folder) ??
      `drive-watch folder "${driveWatchFolderLabel(folder)}" — auto-import paused (fail-closed).`;
    console.warn(`${label} ${message}`);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.DRIVE_READY_FOLDER_MISSING,
      message,
      entityType: "driveWatchFolder",
      entityId: folder.id,
      context: { campaignId: folder.campaignId, userId: folder.userId },
    });
    return;
  }

  // The fail-closed config is FIXED — `resolveDriveImportFolderId` just returned
  // a safe READY folder, which is the exact condition whose absence raised the
  // alert above, re-tested on every single poll tick. Nothing else ever closed
  // that row, so a corrected folder config kept nagging until a human cleared it.
  // Mirrors the raise's ("driveWatchFolder", folder.id) scoping, so one folder's
  // fixed config cannot clear another folder's still-broken one.
  await resolveAlert({
    source: ALERT_SOURCES.DRIVE_WATCH,
    code: ALERT_CODES.DRIVE_READY_FOLDER_MISSING,
    entityType: "driveWatchFolder",
    entityId: folder.id,
  }).catch(() => {
    // Belt-and-braces; resolveAlert is contractually non-throwing and bounded.
  });

  // 0. Never import into a soft-archived campaign. The poll query already
  // filters these out, but guard here too (defense-in-depth) so a direct call
  // or a campaign archived mid-poll can never create scheduledPosts that
  // bypass the plan cap and undermine downgrade reconcile.
  if (folder.campaign.archivedAt) {
    console.log(`${label} Campaign is archived — skipping import`);
    return;
  }

  // ⛳ A BOOSTED FOLDER ON A DEAL THE PLAN NO LONGER COVERS IMPORTS NOTHING
  // (owner, 2026-10-19: *"u cant post more vids unless u switch it back to
  // normal campaign"*). Skipped BEFORE any Drive I/O, so no Boosted row is
  // created for the Swello send to refuse and the pending-Drive retry to loop
  // on. The files stay in Drive: once the deal is covered again, or the creator
  // switches it to normal posting, the next tick imports them.
  // The creator is TOLD (ruling 4: say why, with the ways out): one inbox
  // notice per deal per month, deduped, so a 2-minute poll cannot spam.
  if (driveFolderRail(folder)) {
    const coverage = await loadBoostedDealCoverage(folder.campaignId);
    if (!coverage.covered) {
      console.warn(`${label} Boosted posting is not covered by the owner's plan on this UGC deal — skipping import`);
      await notifyDriveImportPaused(folder.userId, folder.campaignId, folder.campaign.name, coverage.reason);
      return;
    }
  }

  // Dual-account F1 (task #75 D5): NEVER auto-import into a brand org's ROOT
  // program campaign (userId === brandId). A post minted there becomes a
  // pay-cycle entry with creatorId === brandId (the org paying its own owner —
  // the F1/#821 self-payment leak). Skip fail-closed and log the reason; a
  // scope rejection must never route through the error path or crash the poll
  // loop. The poll query loads every campaign scalar (userId + brandId) via its
  // `campaign` include, so the shared predicate can decide here.
  if (isOrgRootBrandCampaign(folder.campaign)) {
    console.warn(
      `${label} Campaign is a brand org-root program campaign (userId === brandId) — skipping auto-import (fail-closed, task #75)`,
    );
    return;
  }

  // 1. Get a valid access token. Fast-skip folders that were never connected;
  // getValidDriveAccessToken handles freshness + single-flight refresh (and
  // throws DriveNotConnectedError if credentials vanished) for the rest.
  if (!folder.driveAccessToken || !folder.driveRefreshToken) {
    console.warn(`${label} Missing Drive tokens — skipping`);
    return;
  }

  const accessToken = await getValidDriveAccessToken(folder.id);

  // Google just accepted this folder's credentials, so "imports are STOPPED for
  // folder X" is no longer true — close the row alertOnDriveTokenAuthFailure
  // filed for it. This is the exact proof point and nothing weaker: the two
  // early returns above (inactive folder, missing tokens) reach neither Google
  // nor this line, so a folder that is merely SKIPPED never clears its alert.
  //
  // Same (source, code, entityType "driveWatchFolder", entityId folder.id)
  // tuple as the raise, so one folder recovering cannot clear another folder's
  // still-dead grant. Best-effort: resolveAlert never throws and is bounded, so
  // it cannot break the poll it sits in.
  await resolveAlert({
    source: ALERT_SOURCES.DRIVE_WATCH,
    code: ALERT_CODES.DRIVE_TOKEN_AUTH_FAILED,
    entityType: "driveWatchFolder",
    entityId: folder.id,
  }).catch(() => {
    // Belt-and-braces. resolveAlert is contractually non-throwing and
    // self-bounded, but alert hygiene must NEVER be able to fail a path
    // that already moved money or already imported a file.
  });

  // 2. Query Google Drive for every video in the folder.
  //
  // We intentionally do NOT filter by `createdTime` or `mimeType` in the query:
  //   - `createdTime > lastCheckedAt` permanently skipped files whose Drive
  //     indexing lagged past the next poll, or that were MOVED into the folder
  //     (createdTime stays in the past) — and a manual resync couldn't recover
  //     them. Dedup is already handled below via the `driveFileId` marker, so
  //     listing the full folder every poll is both correct and idempotent.
  //   - `mimeType contains 'video/'` drops valid videos Drive reports as
  //     `application/octet-stream`; we filter with `isVideoFile` (mime OR
  //     extension) instead.
  const collected: DriveFile[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const params = new URLSearchParams({
      q: `'${importFolderId}' in parents and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,size,createdTime,webContentLink)",
      orderBy: "createdTime",
      pageSize: "1000",
      includeItemsFromAllDrives: "true",
      supportsAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);

    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );

    if (!driveRes.ok) {
      const errBody = await driveRes.text();
      throw new Error(`Drive API error ${driveRes.status}: ${errBody}`);
    }

    const driveData = await driveRes.json();
    for (const f of (driveData.files ?? []) as DriveFile[]) collected.push(f);
    pageToken = driveData.nextPageToken;
    pages += 1;
  } while (pageToken && pages < 20);

  const allFiles: DriveFile[] = collected.filter((f) => isVideoFile(f.name, f.mimeType));

  if (allFiles.length === 0) {
    console.log(`${label} No new videos found`);
    await prisma.driveWatchFolder.update({
      where: { id: folder.id },
      data: { lastCheckedAt: new Date() },
    });
    return;
  }

  // Deduplicate: skip Drive files that have already been imported.
  //
  // `driveFileId` is a PER-USER import marker, not a global one — the same
  // Drive file (e.g. a video in a folder shared between two creators, or a
  // file copied across folders) can legitimately be imported once by each
  // user. The dedup read MUST therefore be scoped to this folder's owner;
  // an unscoped query would let one user's import permanently mask the file
  // for every other user (silent, unrecoverable data loss with no error).
  const driveFileIds = allFiles.map((f) => f.id);
  const alreadyImported = await prisma.video.findMany({
    where: { driveFileId: { in: driveFileIds }, userId: folder.userId },
    select: { driveFileId: true },
  });
  const importedSet = new Set(alreadyImported.map((v) => v.driveFileId));
  const files = allFiles.filter((f) => !importedSet.has(f.id));

  console.log(
    `${label} Found ${allFiles.length} video(s) from Drive, ${allFiles.length - files.length} already imported, ${files.length} new`
  );

  if (files.length === 0) {
    await prisma.driveWatchFolder.update({
      where: { id: folder.id },
      data: { lastCheckedAt: new Date() },
    });
    return;
  }

  // The folder's timezone defines the creator's wall clock — "today", the
  // per-day cap, and the custom slot times are all evaluated in it. Null =
  // legacy folder → worker-local (UTC on Railway); the tz backfill migration
  // + client auto-heal populate it for existing folders.
  const now = new Date();
  const tz = folder.timezone;
  const slots = parseCustomTimes(folder.customTimes);
  const isCustomMode = slots.length > 0;
  // Interval mode: no custom times, an interval configured. It now consults
  // occupiedSlotKeys like custom mode (owner decision 2026-07-16) so an
  // occupied interval slot advances to the next free one and cross-poll
  // continuation re-reads today's rows and continues the sequence.
  const isIntervalMode =
    slots.length === 0 &&
    !!folder.scheduleInterval &&
    folder.scheduleInterval > 0;

  // Count posts already scheduled "today" (in the folder's timezone) for this
  // campaign — the interval-mode daily cap. Using the folder tz (not the
  // worker's local midnight) keeps the cap aligned with the creator's day.
  const todayStart = startOfDayInstant(now, tz);
  let scheduledTodayCount = await prisma.scheduledPost.count({
    where: {
      campaignId: folder.campaignId,
      scheduledAt: { gte: todayStart },
      // Interval-mode daily cap: only posts that still hold a slot today.
      // Cancelled/published rows must not push new imports to tomorrow.
      status: { in: ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"] },
    },
  });

  // Track the last scheduled time for interval calculation.
  const lastPost = await prisma.scheduledPost.findFirst({
    where: { campaignId: folder.campaignId },
    orderBy: { scheduledAt: "desc" },
    select: { scheduledAt: true },
  });
  let lastScheduledAt = lastPost?.scheduledAt ?? now;

  // Custom-times mode is a slot allocator: build the set of slot minutes that
  // are already reserved for this campaign (from today onward) so new uploads
  // fill the EARLIEST OPEN slot instead of appending after the campaign-wide
  // latest post ("goes long"). Only statuses that still hold a future slot
  // count; terminal / cancelled posts free their slot. Off-slot posts (e.g. a
  // 03:15 manual post) never match a configured slot minute, so they neither
  // block the real slots nor consume the per-day cap.
  const occupiedSlotKeys = new Set<number>();
  if (isCustomMode || isIntervalMode) {
    const reserving = await prisma.scheduledPost.findMany({
      where: {
        campaignId: folder.campaignId,
        status: { in: ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"] },
        scheduledAt: { gte: todayStart },
      },
      select: { scheduledAt: true },
    });
    for (const p of reserving) occupiedSlotKeys.add(slotKey(p.scheduledAt));
  }

  // Spend guardrail: if NONE of the folder's selected accounts can actually
  // publish with the folder's current settings (TikTok needs a privacy level;
  // YouTube needs privacy + an explicit made-for-kids choice; Instagram always
  // can), there is nothing publishable — so do NOT download/upload anything.
  // The old path downloaded + uploaded EACH file, found no target, then
  // deleted the DB row (clearing the dedup marker), so the SAME file was
  // re-downloaded + re-uploaded (and orphaned in S3) on every 2-min poll until
  // settings were configured. Bail before the expensive work.
  const folderAccounts = await prisma.connectedAccount.findMany({
    // #SEC-1 (cross-tenant publish, belt-and-suspenders): scope by the folder
    // owner so a postToAccountIds entry that belongs to another org can never
    // resolve to a publishable target — even if a foreign id slipped past the
    // route's ownership check. The route now rejects foreign ids up front; this
    // is the defense-in-depth backstop on the worker's own load.
    where: { id: { in: folder.postToAccountIds }, userId: folder.userId, disconnectedAt: null },
    select: { platform: true },
  });
  const anyPublishable = folderAccounts.some(
    (a) =>
      a.platform === "INSTAGRAM" ||
      // Facebook (like Instagram) needs no per-post settings — always publishable.
      a.platform === "FACEBOOK" ||
      (a.platform === "TIKTOK" && !!folder.tiktokPrivacyLevel) ||
      (a.platform === "YOUTUBE" &&
        !!folder.youtubePrivacy &&
        folder.youtubeMadeForKids !== null &&
        folder.youtubeMadeForKids !== undefined),
  );
  if (shouldSkipPollForNoPublishableTargets({ anyPublishable })) {
    console.warn(
      `${label} ${files.length} new file(s) found but NO selected account is publishable with the folder's current settings — skipping download until TikTok privacy / YouTube made-for-kids defaults are configured.`,
    );
    await prisma.driveWatchFolder.update({
      where: { id: folder.id },
      data: { lastCheckedAt: new Date() },
    });
    return;
  }

  // 3. Process each new video.
  // `fileIndex` only exists to give each imported row a DISTINCT sortOrder
  // (see the create below) — a poll that delivers five files should not stack
  // five rows on one value.
  for (const [fileIndex, file] of files.entries()) {
    try {
      // Check upload limits
      const limitCheck = await canUploadVideo(folder.userId);
      if (!limitCheck.allowed) {
        console.warn(`${label} Upload limit reached: ${limitCheck.reason} — stopping`);
        break;
      }

      // Download from Google Drive
      const downloadRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!downloadRes.ok) {
        throw new Error(`Failed to download file ${file.name}: ${downloadRes.status}`);
      }
      const arrayBuffer = await downloadRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      // Reject truncated transfers / HTML error pages up front so a corrupt
      // file never gets imported (and later fails to publish with a cryptic
      // "moov atom not found"). Throws → caught by this loop's catch → the
      // file is skipped, no Video row created.
      assertCompleteVideoDownload(buffer, {
        expectedBytes:
          Number(downloadRes.headers.get("content-length")) ||
          Number(file.size) ||
          null,
        filename: file.name,
      });

      // Upload to S3 with a COLLISION-PROOF key (Inc 8 re-gate: the PutObject
      // below is unconditional and runs BEFORE Video.create, so a key that
      // matched an existing Video.storagePath would overwrite that Video's
      // object before P2002 could fire — the uuid component makes a collision
      // impossible by construction). ensureVideoStoragePath (inside) keeps the
      // video extension so platform media fetchers accept the publish URL.
      const storagePath = buildDriveImportStoragePath(
        folder.userId,
        file.name,
        file.mimeType,
      );
      await uploadBuffer(storagePath, buffer, file.mimeType);
      console.log(`${label} Uploaded "${file.name}" to storage`);

      // Create the Video without claiming the Drive-file marker yet. Both
      // scheduling paths assign driveFileId inside their atomic transaction,
      // so a credit rollback cannot strand this delivery even if cleanup fails.
      const video = await prisma.video
        .create({
          data: {
            userId: folder.userId,
            filename: file.name,
            storagePath,
            sizeBytes: BigInt(file.size || "0"),
            mimeType: file.mimeType,
            driveFileId: null,
          },
        })
        .catch((err: unknown) => {
          // ONLY the (userId, driveFileId) dedupe unique is an already-imported
          // no-op. A storagePath P2002 (also @unique) must propagate — deleting
          // its object below would remove an EXISTING Video's file (Inc 8 fix).
          if (isDriveFileDedupeViolation(err)) return null;
          throw err;
        });
      if (!video) {
        console.warn(
          `${label} "${file.name}" was already imported by a concurrent tick (P2002) — skipping`,
        );
        await deleteStorageObject(storagePath).catch((e) =>
          console.warn(
            `${label} Failed to delete duplicate storage object ${storagePath}:`,
            e,
          ),
        );
        continue;
      }

      // Caption: filename (default) or the folder's one shared caption.
      // Empty custom never becomes a blank post (falls back to the file name).
      const filenameWithoutExt = stripDriveFilenameExtension(file.name);
      const autoCaption = resolveDriveAutoCaption({
        mode: folder.captionMode,
        customCaption: folder.customCaption,
        fileName: file.name,
      }).caption;

      // Auto Feedback: an auto-imported drive-watch post into a brand-managed
      // campaign whose brand force-enabled approval is HELD at PENDING_APPROVAL
      // instead of SCHEDULED — it doesn't publish until the brand approves.
      // Brand-managed ONLY (postNeedsApproval → isBrandSponsoredCampaign,
      // tightened vs. the old bare brandId check so community orgs are excluded
      // and the gate fails closed if brand.orgType is missing).
      const needsApproval = postNeedsApproval(folder.campaign);
      const status = needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";

      // Resolve full account records so we can inspect platform and apply
      // per-platform defaults from the folder config to each PostTarget.
      // Shared by BOTH the slot-fill path (planned row without its own
      // targets) and the new-row path below.
      const folderRail = driveFolderRail(folder);
      const postToAccounts = await prisma.connectedAccount.findMany({
        // #SEC-1 (cross-tenant publish, belt-and-suspenders): owner-scoped so a
        // foreign connectedAccount id can never become a live PostTarget on
        // another org's social account. See the folderAccounts load above.
        //
        // ⛳ AND RAIL-SCOPED (2026-08-31). The drive-watch route now refuses to
        // PERSIST a wrong-rail id, but this array long predates that guard and
        // has no foreign key, so a legacy boosted folder can still hold the
        // creator's own API accounts. Billing is `PREMIUM_POST_CREDITS *
        // targetCount`, so admitting them here would charge the partner rate
        // for destinations the partner cannot post to. `sameRailWhere` is the
        // blessed SQL half of `hasApiRail` — the boosted rail is the token-LESS
        // one, hence the negation.
        where: {
          id: { in: folder.postToAccountIds },
          userId: folder.userId,
          disconnectedAt: null,
          ...sameRailWhere(!folderRail),
        },
        select: { id: true, platform: true, username: true },
      });
      if (
        folder.postToAccountIds.length > 0 &&
        postToAccounts.length === 0
      ) {
        // Loud, because it is the one shape this filter can produce that the
        // creator did not ask for: every stored target is on the other rail.
        // Nothing is charged (the charge follows targetCount), but nothing
        // publishes either, so it must not pass silently.
        console.warn(
          `${label} folder ${folder.id} is on the ${folderRail ? "BOOSTED" : "NORMAL"} rail but none of its ` +
            `${folder.postToAccountIds.length} stored posting account(s) are on that rail — no targets will be created. ` +
            `Re-save the Drive settings for this UGC deal to pick accounts on the rail it now uses.`,
        );
      }

      // YouTube titles are capped at 100 chars by the Data API (and by the
      // normal POST /api/posts schema). The watch folder has no per-folder
      // title default, so mirror the normal path by deriving the title from
      // the video's filename (without extension), truncated to 100 chars.
      const youtubeTitle = filenameWithoutExt.slice(0, 100);
      const targetSeeds = buildDriveTargetSeeds(
        { ...folder, premiumRail: folderRail },
        postToAccounts,
        status,
        youtubeTitle,
        label,
      );

      // ── Drive fills your plan ──────────────────────────────────────────
      // BEFORE creating a new row, try to attach this video to the OPEN
      // planned slot whose caption MATCHES this file's title — a real
      // videoless ScheduledPost the creator made in the planner — for this
      // campaign + user. Falls through to the unchanged new-row path when no
      // slot matches, the match is ambiguous, or the claim was released
      // because nothing is publishable.
      const filled = await fillPlannedSlot({
        folder,
        videoId: video.id,
        driveFileId: file.id,
        storagePath,
        fileName: file.name,
        // No `needsApproval` / `status`: a fill derives both from the row it
        // claims, because that row may carry the creator's own hold. The
        // folder-level pair above still governs the NEW-ROW path below.
        // Caption comes from resolveDriveIngestCaption inside the fill
        // (folder.captionMode + fileName), not a precomputed filename string.
        targetSeeds,
        now,
        lastScheduledAt,
        scheduledTodayCount,
        occupiedSlotKeys,
        label,
      });
      if (filled) {
        console.log(
          `${label} Filled planned slot ${filled.postId} with "${file.name}" → ${filled.scheduledAt.toISOString()} (${filled.status})`,
        );
        // Batch bookkeeping for BOTH kept and moved fills (Bugbot, PR #338
        // round 3): interval-mode allocation chains off lastScheduledAt, so
        // a filled slot the chain hasn't passed yet must advance it or a
        // later NEW-ROW file in this same tick computes the SAME
        // scheduledAt as the just-filled row. Monotonic max — a moved time
        // can land before rows allocated later in the chain, and rewinding
        // would re-issue their slots.
        ({ lastScheduledAt, scheduledTodayCount } = trackDriveScheduledTime({
          scheduleTime: filled.scheduledAt,
          tz,
          todayStart,
          occupiedSlotKeys,
          lastScheduledAt,
          scheduledTodayCount,
        }));
        if (filled.moved) {
          if (
            startOfDayInstant(filled.scheduledAt, tz).getTime() ===
              todayStart.getTime() &&
            filled.previousScheduledAt.getTime() < todayStart.getTime()
          ) {
            // Moved from before today into today — it now counts against
            // the interval-mode daily cap. A row that KEPT its time (or
            // already sat inside today) was counted by the
            // scheduledTodayCount query at the top of this poll.
            scheduledTodayCount++;
          }
        }
        continue;
      }

      // No open planned slot — create a new row exactly as before.
      // Calculate schedule time
      const scheduleTime = resolveDriveNextScheduleTime({
        folder,
        lastScheduledAt,
        scheduledTodayCount,
        occupiedSlotKeys,
        now,
        held: needsApproval,
      });

      if (!scheduleTime) {
        console.warn(`${label} Could not determine schedule time for "${file.name}" — skipping post creation`);
        continue;
      }

      // Empty-targets check BEFORE creating the post — previously we created
      // the ScheduledPost first and relied on Video-cascade delete to clean it
      // up, which opened a crash window with a target-less shell (#42).
      if (targetSeeds.length === 0 && !hasExplicitSwelloIntent(folder)) {
        // No marker has been claimed yet, so a later poll can already retry.
        // Reclaim the exact unreferenced DB row first, then its bytes.
        const cleanup = await cleanupUncommittedDriveVideo(
          { id: video.id, userId: folder.userId, storagePath },
          deleteStorageObject,
        );
        console.warn(
          `${label} No publishable targets for "${file.name}" — all accounts were skipped due to missing platform settings. ` +
            `No import marker was claimed, so it will retry after defaults are configured.` +
            (cleanup.rowDeleted && !cleanup.storageDeleted
              ? ` The uncommitted storage object ${storagePath} could not be deleted.`
              : ""),
        );
        continue;
      }

      // Atomic post + targets (#42). A crash between the two separate awaits
      // used to leave a SCHEDULED shell with a Video but zero PostTargets —
      // never publishable, never re-enqueued by the overdue sweep (which
      // requires targets), and mis-classified as "awaiting production" because
      // drive imports always carry a campaignId. One transaction closes that
      // window; recoverDriveTargetlessShells heals any pre-existing orphans.
      //
      // F4 hardening (2026-07-29): this is a simple 2-statement all-or-nothing
      // unit — Postgres rolls the transaction back on any error it OBSERVES.
      // (F17, 2026-07-30: "a rejected promise means nothing committed" is NOT
      // true in general — see the catch below.) But the Video (+ its (userId,
      // driveFileId) dedupe marker) was created ABOVE, before this
      // transaction — previously the per-file `catch`
      // at the bottom of this loop only logged "Failed to process", leaving
      // that Video + marker stranded forever: the marker blocks every future
      // poll from re-importing this file, silently losing the delivery with
      // no ScheduledPost, no cleanup, and no alert. Clean up unconditionally
      // here so the next poll can re-import cleanly. F13: explicit
      // maxWait/timeout so this never relies on Prisma's 2s default maxWait
      // under pool pressure.
      // ⛳ SWELLO'S POSTING WINDOW AND SPACING (incident 2026-10-04). Refusing
      // here would strand the imported file, so a boosted slot Swello would
      // refuse MOVES to the next slot it accepts. BOOSTED_SLOT_LOCK is the first
      // lock in the transaction, the same order every API writer uses.
      const driveBoostedLimits = driveFolderRail(folder) ? await getBoostedLimits() : null;
      const plannedScheduleTime = scheduleTime;
      const slot = { at: plannedScheduleTime };
      const post = await prisma
        .$transaction(
          async (tx) => {
            // Shadows the planned time for the create below; `slot.at` carries it out.
            const slotMove = driveBoostedLimits
              ? await moveBoostedSlotInTx(tx, { connectedAccountIds: targetSeeds.map((seed) => seed.connectedAccountId), scheduledAt: plannedScheduleTime, limits: driveBoostedLimits })
              : null;
            const scheduleTime = slotMove?.at ?? plannedScheduleTime;
            slot.at = scheduleTime;
            const lockedAccounts = await lockDriveImportSettingsInTx(tx, folder);
            const marker = await tx.video.updateMany({
              where: {
                id: video.id,
                userId: folder.userId,
                storagePath,
                driveFileId: null,
              },
              data: { driveFileId: file.id },
            });
            if (marker.count !== 1) {
              throw new Error(
                `Drive import marker claim for video ${video.id} matched ${marker.count} row(s)`,
              );
            }
            const lockedTargetSeeds = buildDriveTargetSeeds({ ...folder, premiumRail: driveFolderRail(folder) }, lockedAccounts, status, youtubeTitle, label);
            // Shared scheduling layer (lib/scheduling/create.ts) — same tx,
            // same payload, same returned row. lib/scheduling is Prisma-only,
            // so this adds NO Next.js import to the worker's graph.
            //
            // CREDIT-CHARGED as of Ripple V2 (owner spec Q1/Q3). `tx` is the
            // load-bearing field: the 1-credit POST debit is posted through
            // `debitCreditsInTx` on THIS handle, so the charge and the row
            // commit or roll back together and a refusal cannot leave an
            // unbilled post behind. Without it `lib/scheduling/hooks.ts` fails
            // CLOSED and this path throws for every PRO/MAX creator.
            //
            // `plan` is resolved through `lib/credits/effective-plan.ts` — the
            // worker-safe mirror — because there is no session here and
            // `lib/plan.ts` pulls next-auth. Reading it on `tx` puts the plan in
            // the SAME snapshot as the row being charged for. Passing it
            // explicitly also keeps the hook from re-querying inside the
            // advisory-locked debit (this runs inside the $transaction below,
            // maxWait 5s / timeout 10s — slow I/O in the hook blows that).
            // ⛳ RESOLVED ONCE, USED TWICE — the row's stamp AND the charge
            // descriptor below read this same pair. Threading them is what
            // stops "handed to the partner" and "paid for the partner" from
            // being two independent reads on this path (the exact defect
            // lib/scheduling/hooks.ts's `isPremiumRailIntent` docblock
            // records for the four re-resolve paths).
            const driveCampaignBoosted =
              folder.campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
            // ⚠️ SPELLED OUT HERE ON PURPOSE, not routed through
            // `driveFolderRail`. Two source sentinels
            // (worker/__tests__/drive-fill-premium-rail.test.ts and
            // lib/scheduling/__tests__/campaign-rail.test.ts) pin this literal
            // pair, because the defect they guard was this site re-deriving the
            // rail differently from the charge descriptor two lines below. Same
            // rule as `driveFolderRail`, deliberately written where it is read.
            const driveStampedPremiumRail = stampPremiumRail(
              driveCampaignBoosted,
              folder.premiumRail,
            );
            const created = await createScheduledPostRow(
              {
                origin: "DRIVE_WATCH_WORKER",
                // The watch folder's owner — there is no session user here.
                userId: folder.userId,
                campaignId: folder.campaignId,
                hasVideo: true,
                hasTargets: lockedTargetSeeds.length > 0,
                willPublish: !needsApproval && !(hasExplicitSwelloIntent(folder) && !lockedTargetSeeds.some(hasExplicitSwelloIntent)),
                premiumRail: driveStampedPremiumRail,
                campaignBoosted: driveCampaignBoosted,
                tx,
                plan: await loadEffectivePlan(folder.userId, tx),
              },
              () =>
                tx.scheduledPost.create({
                  data: {
                    userId: folder.userId,
                    campaignId: folder.campaignId,
                    videoId: video.id,
                    description: autoCaption,
                    hashtags: folder.campaign.defaultHashtags,
                    scheduledAt: scheduleTime,
                    status,
                    // Explicit sortOrder so a Drive import never inherits the
                    // `@default(0)` "needs backfill" sentinel. sortOrder is the
                    // planner's PRIMARY key (`sortOrder DESC`), so a 0 row sorts
                    // below every row any other writer created at Date.now()
                    // scale — a freshly delivered video landed at the very
                    // bottom of its column, under work from months ago.
                    // Production 2026-08-02: 815 rows at the sentinel, 767 of
                    // them Drive-imported, 224 in the last 7 days. `+ fileIndex`
                    // keeps a multi-file poll's rows distinct instead of piling
                    // them on one value. Matches lib/posts/ensure-daily-rows.ts
                    // and app/api/posts/route.ts.
                    //
                    // MERGE NOTE (V2 <- main): git collided this with V2's
                    // credit-charge descriptor above, because V2 wrapped this
                    // create in `createScheduledPostRow(descriptor, createFn)`.
                    // They are different objects. The descriptor carries the
                    // charge metadata; the row data carries sortOrder. Taking
                    // either side wholesale would have dropped the other —
                    // silently unbilling the post, or re-stranding Drive
                    // imports at the bottom of the planner.
                    // ⛳ THE CAMPAIGN GATES, THE FOLDER CHOOSES (owner
                    // 2026-08-29). This read `fulfilment === BOOSTED` alone
                    // from 2026-08-15, which made the folder's own rail column
                    // dead — the thing the owner had asked for on 2026-08-14
                    // (*"For Google Drive I should be able to choose whether
                    // post should be posted normally or boosted"*). It is live
                    // again, and `WatchFolder.premiumRail` is ALREADY the
                    // three-state column this needs: null = never chose =
                    // follow the campaign, so every existing folder keeps
                    // stamping exactly what it stamps today.
                    premiumRail: driveStampedPremiumRail,
                    ...(hasExplicitSwelloIntent(folder) && (!needsApproval || !lockedTargetSeeds.some(hasExplicitSwelloIntent)) ? { publishTransport: "SWELLO_PENDING" } : {}),
                    targets: { create: lockedTargetSeeds },
                    sortOrder: INITIAL_TOP_SORT_ORDER + fileIndex,
                  },
                }),
            );
            // Say why the slot is not the one the folder's schedule produced.
            if (slotMove?.log) await tx.postLog.create({ data: { scheduledPostId: created.id, level: "INFO", message: slotMove.log } });
            return created;
          },
          { maxWait: 5_000, timeout: 10_000 },
        )
        .catch(async (err: unknown) => {
          // ─── CREDIT REFUSAL (V2): AN EXPECTED OUTCOME, NOT A FAILURE ──────
          //
          // The creator is out of Hyper Credits (or the kill switch is engaged,
          // or their account is frozen). `recordScheduledPostsCreated` threw
          // INSIDE the transaction callback, so unlike every other rejection
          // here this one PROVES a clean rollback: the callback never returned,
          // so the commit was never attempted and the lost-commit-ack case
          // below is impossible. No commit-witness read is needed.
          //
          // driveFileId was assigned inside this same transaction, so rollback
          // inherently clears the marker. Cleanup is only space reclamation;
          // even a DB/S3 cleanup failure cannot block a later top-up retry.
          //
          // WARN, not ERROR, and its own alert code path: this is a billing
          // outcome the product intends (owner spec Q6, "block with an upsell"),
          // and routing it into DRIVE_IMPORT_TX_FAILED would bury a real
          // transaction bug under routine out-of-credit noise.
          if (isScheduleCreditsRefusedError(err)) {
            console.warn(
                `${label} "${file.name}" NOT scheduled — creator ${folder.userId} has insufficient Hyper Credits ` +
                `(needs ${err.requiredCredits}, has ${err.balanceCredits}, short ${err.shortfallCredits}; reason ${err.reason}). ` +
                `Rolled back cleanly, including its import marker; this file will retry after a top-up.`,
            );
            const cleanup = await cleanupUncommittedDriveVideo(
              { id: video.id, userId: folder.userId, storagePath },
              deleteStorageObject,
            );
            if (!cleanup.rowDeleted) {
              console.warn(
                `${label} Could not delete uncommitted video ${video.id} after a credit refusal; ` +
                  `its Drive marker rolled back, so a later poll can still retry safely.`,
                cleanup.rowError,
              );
            } else if (!cleanup.storageDeleted) {
              console.warn(
                `${label} Deleted uncommitted video ${video.id}, but could not delete storage object ${storagePath}:`,
                cleanup.storageError,
              );
            }
            await recordAlert({
              severity: "WARN",
              source: ALERT_SOURCES.DRIVE_WATCH,
              code: ALERT_CODES.DRIVE_IMPORT_TX_FAILED,
              message:
                `Drive watch import for "${file.name}" (folder ${folder.id}) was BLOCKED by Hyper Credits: ` +
                `${err.reason} — ${err.requiredCredits} credit(s) required, ${err.balanceCredits} available. ` +
                `Nothing was scheduled and nothing was charged; the import marker rolled back with the ` +
                `transaction, so the file re-imports automatically once the creator has credits.`,
              error: err,
              entityType: "video",
              entityId: video.id,
              context: {
                fileName: file.name,
                folderId: folder.id,
                campaignId: folder.campaignId,
                creatorUserId: folder.userId,
                outcome: "credits-refused",
                reason: err.reason,
                requiredCredits: err.requiredCredits,
                balanceCredits: err.balanceCredits,
                shortfallCredits: err.shortfallCredits,
              },
            });
            return null;
          }

          // The marker claim precedes post creation/debit. A P2002 therefore
          // means another poll already owns this same (user, Drive file), and
          // this callback rolled back without scheduling or charging.
          if (isDriveFileDedupeViolation(err)) {
            const cleanup = await cleanupUncommittedDriveVideo(
              { id: video.id, userId: folder.userId, storagePath },
              deleteStorageObject,
            );
            console.warn(
              `${label} "${file.name}" was claimed by a concurrent poll; this tick scheduled and charged nothing.` +
                (cleanup.rowDeleted && cleanup.storageDeleted
                  ? " Its duplicate upload was cleaned up."
                  : cleanup.rowDeleted
                    ? " Its duplicate Video was removed, but the storage object could not be deleted."
                    : " Its unmarked Video and media were preserved."),
            );
            return null;
          }

          // F17 (2026-07-30 cross-review, codex GPT-5.6): CONFIRM BEFORE
          // COMPENSATING. A rejected `$transaction` does NOT prove the
          // transaction rolled back. Postgres can COMMIT and then lose the
          // commit acknowledgement — a dropped connection, a proxy/pooler
          // restart, a client-side timeout fired after the server committed —
          // and Prisma surfaces exactly the same rejection. The old code
          // inferred "nothing committed" from the rejection and unconditionally
          // deleted the pre-created Video, whose delete CASCADES
          // (`ScheduledPost.video onDelete: Cascade`, prisma/schema.prisma:1355)
          // through the ScheduledPost that DID commit and, via
          // `PostTarget.scheduledPost onDelete: Cascade` (:1459), its targets.
          // A successfully scheduled post was destroyed by its own cleanup.
          //
          // So: re-read. The Video was created moments ago in this iteration
          // and nothing else can reference it, so "a ScheduledPost points at
          // this Video" is a sound commit witness.
          //   found     → it DID commit; adopt it and carry on (the tx is
          //               atomic, so its targets committed with it).
          //   null      → provably nothing committed; compensate as before.
          //   read fail → UNKNOWN. Do NOT delete. A stranded Video + dedupe
          //               marker is a recoverable, alerted delivery stall;
          //               deleting a committed post is unrecoverable data loss.
          const committed = await prisma.scheduledPost
            .findFirst({ where: { videoId: video.id } })
            .catch((e) => {
              console.error(
                `${label} Could not verify whether the import transaction for "${file.name}" committed (video ${video.id}): ${
                  e instanceof Error ? e.message : e
                } — NOT deleting the video; a committed post must never be destroyed by its own cleanup.`,
              );
              return undefined;
            });

          if (committed) {
            console.warn(
              `${label} Import transaction for "${file.name}" REJECTED but ScheduledPost ${committed.id} is present — the commit acknowledgement was lost, not the commit. Adopting the committed post instead of deleting video ${video.id}.`,
            );
            await recordAlert({
              severity: "WARN",
              source: ALERT_SOURCES.DRIVE_WATCH,
              code: ALERT_CODES.DRIVE_IMPORT_TX_FAILED,
              message: `Drive import transaction for "${file.name}" (folder ${folder.id}) rejected, but its ScheduledPost ${committed.id} DID commit (lost commit ack) — adopted the committed post; NO cleanup was performed. The old unconditional cleanup would have cascade-deleted this post.`,
              error: err,
              entityType: "scheduledPost",
              entityId: committed.id,
              context: {
                fileName: file.name,
                folderId: folder.id,
                campaignId: folder.campaignId,
                creatorUserId: folder.userId,
                videoId: video.id,
                outcome: "committed-adopted",
              },
            });
            return committed;
          }

          const unverified = committed === undefined;
          console.error(
            `${label} Failed to create ScheduledPost+targets for "${file.name}": ${
              err instanceof Error ? err.message : err
            } — ${
              unverified
                ? `could NOT verify the rollback, so video ${video.id} is left in place for manual triage`
                : `confirmed nothing committed; cleaning up the stranded video ${video.id} so the next poll re-imports it`
            }`,
          );

          if (!unverified) {
            await cleanupUncommittedDriveVideo(
              { id: video.id, userId: folder.userId, storagePath },
              deleteStorageObject,
            );
          }

          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.DRIVE_WATCH,
            code: ALERT_CODES.DRIVE_IMPORT_TX_FAILED,
            message: unverified
              ? `Drive import transaction FAILED for "${file.name}" (folder ${folder.id}) and the follow-up read that would confirm whether it committed ALSO failed — the pre-created video was deliberately left in place. Its marker either committed with the post or rolled back, so the next poll safely dedupes or retries without deleting a possibly committed post.`
              : `Drive import transaction FAILED for "${file.name}" (folder ${folder.id}) after its Video was pre-created — confirmed nothing committed. Its Drive marker rolled back, so the next poll can re-import even if cleanup failed.`,
            error: err,
            entityType: "video",
            entityId: video.id,
            context: {
              fileName: file.name,
              folderId: folder.id,
              campaignId: folder.campaignId,
              creatorUserId: folder.userId,
              outcome: unverified ? "unverified-left-in-place" : "rollback-confirmed-cleaned",
            },
          });
          return null;
        });

      if (!post) {
        // Cleaned up above; nothing further to dispatch/sync/track for this file.
        continue;
      }

      console.log(
        `${label} Scheduled "${file.name}" → ${slot.at.toISOString()} (${status})`
      );

      // Approval hold vs direct publish enqueue — the SAME dispatch the
      // slot-fill path uses (extracted so the two ingest paths can't drift).
      await dispatchDriveImportedPost({
        post,
        folder,
        needsApproval,
        scheduleTime: slot.at,
        label,
      });

      // ATTACH PATH 6 of 7 — Drive poller creates a NEW row already holding the
      // video (Railway). Past the empty-targets cleanup above, so the row and
      // its Video are both durable by the time a token is minted for them.
      await syncReviewLinkForPostSafe(post.id);

      // Track for the next file in this batch.
      ({ lastScheduledAt, scheduledTodayCount } = trackDriveScheduledTime({
        scheduleTime: slot.at,
        tz,
        todayStart,
        occupiedSlotKeys,
        lastScheduledAt,
        scheduledTodayCount,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      console.error(`${label} Failed to process "${file.name}": ${message}`);
      // Continue with other files
    }
  }

  // 4. Update lastCheckedAt
  await prisma.driveWatchFolder.update({
    where: { id: folder.id },
    data: { lastCheckedAt: new Date() },
  });
}

// ─── Drive ingest helpers (slot fill + shared target/dispatch logic) ─────────
// DriveTargetSeed + buildDriveTargetSeeds live in lib/drive/target-seeds.ts
// (shared with recoverDriveTargetlessShells).

/**
 * Prisma-backed store for the slot-fill claim. The arg shapes are built (and
 * unit-tested) in lib/drive/slot-fill.ts; the updateMany `videoId: null`
 * guard is what makes two concurrent ingest ticks unable to double-fill one
 * slot — the loser sees count 0 and moves on.
 */
const driveSlotFillStore: SlotFillStore = {
  // The select literal is restated inline (instead of `args.select`) so
  // Prisma's generic inference narrows the payload to the candidate shape;
  // it is the same shape openSlotQueryArgs pins (and tests assert).
  findOpenSlots: (args) =>
    prisma.scheduledPost.findMany({
      where: args.where,
      orderBy: args.orderBy,
      select: {
        id: true,
        description: true,
        hashtags: true,
        scheduledAt: true,
        creatorRequireApproval: true,
        targets: { select: { id: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true, tiktokSoundUrl: true } },
      },
      take: args.take,
      skip: args.skip,
    }),
  claimSlot: (args) => prisma.scheduledPost.updateMany(args),
};

/**
 * "Drive fills your plan": atomically claim the open planned slot whose
 * caption MATCHES the Drive file's title (videoless SCHEDULED row, same
 * campaign + user, today-or-future with a small grace window) and attach the
 * freshly ingested video to it. Matching: normalized exact caption equality
 * first, else a single normalized prefix match; ambiguous or no match means
 * no fill (lib/drive/slot-fill.ts).
 *
 *   - The row's own caption/scheduledFor/targets win when present; the Drive
 *     filename caption and the folder's accounts are fallbacks only.
 *   - A just-passed time (inside the grace window) moves to the Drive
 *     scheduler's next slot time.
 *   - Approval/auto-approve flows through the SAME dispatch as the new-row
 *     ingest (dispatchDriveImportedPost).
 *
 * Returns null when no slot matches (caller creates a new row exactly as
 * before) or when the claim had to be released because neither the row nor
 * the folder produced a publishable target.
 */
async function fillPlannedSlot(args: {
  folder: DriveWatchFolderWithRelations;
  videoId: string;
  /** Drive-file dedupe marker, assigned atomically with the filled row. */
  driveFileId: string;
  /** Storage path of the just-uploaded video (freed if the fill rolls back). */
  storagePath: string;
  /** Raw Drive file name (with extension) — the matching key. */
  fileName: string;
  /**
   * ⛳ NO `needsApproval` / `status` HERE, DELIBERATELY. Both used to be passed
   * in from the folder-level answer the new-row path uses, and that is the bug
   * this signature closes: the fill acts on a row the CREATOR made, which may
   * carry its own `creatorRequireApproval`. Derived per row below, from the
   * claimed candidate, so the two answers cannot drift.
   */
  targetSeeds: DriveTargetSeed[];
  now: Date;
  lastScheduledAt: Date;
  scheduledTodayCount: number;
  occupiedSlotKeys: ReadonlySet<number>;
  label: string;
}): Promise<{
  postId: string;
  scheduledAt: Date;
  moved: boolean;
  previousScheduledAt: Date;
  /** The row's OWN resolved status — may differ from the folder-level one. */
  status: "PENDING_APPROVAL" | "SCHEDULED";
} | null> {
  const { folder, label } = args;

  let claimed: SlotCandidate | null;
  try {
    claimed = await claimMatchingOpenSlot(
      {
        ...driveSlotFillStore,
        // Attach the planned row and claim the per-user Drive marker in one
        // transaction. A marker race rolls the row attachment back; a later
        // fill failure keeps the durable marker until rollback releases both.
        claimSlot: (claimArgs) =>
          prisma.$transaction(async (tx) => {
            const row = await tx.scheduledPost.updateMany(claimArgs);
            if (row.count !== 1) return row;
            const marker = await tx.video.updateMany({
              where: {
                id: args.videoId,
                userId: folder.userId,
                storagePath: args.storagePath,
                driveFileId: null,
              },
              data: { driveFileId: args.driveFileId },
            });
            if (marker.count !== 1) {
              throw new Error(
                `Drive slot-fill marker claim for video ${args.videoId} matched ${marker.count} row(s)`,
              );
            }
            return row;
          }),
      },
      {
        campaignId: folder.campaignId,
        userId: folder.userId,
        videoId: args.videoId,
        fileName: args.fileName,
        now: args.now,
      },
    );
  } catch (err) {
    // A unique marker race rolled back the slot attachment. Clean only this
    // poll's still-unmarked Video; the winner's row/media are never targeted.
    if (isDriveFileDedupeViolation(err)) {
      await cleanupUncommittedDriveVideo(
        { id: args.videoId, userId: folder.userId, storagePath: args.storagePath },
        deleteStorageObject,
      );
    }
    throw err;
  }
  if (!claimed) return null;

  // ⛳ THE APPROVAL ANSWER FOR *THIS ROW*, not for the folder.
  //
  // The poller's folder-level `postNeedsApproval(folder.campaign)` omits the
  // post, so the gate's creator branch reads `undefined === true` → false. That
  // is correct for the NEW-ROW path — an unattended import has no per-post user
  // intent, and lib/approval/gate.ts says so — and wrong here, because a FILL
  // targets a row the creator built in the planner. `POST /api/posts/draft` and
  // `POST /api/posts/batch-plan` both stamp `creatorRequireApproval: true` on
  // exactly those videoless rows, and the slide-out renders its toggle ON from
  // that column — so the creator was shown "this waits for me" while the fill
  // published it anyway.
  //
  // The BRAND branch is untouched: it wins on any brand-sponsored campaign and
  // never consults the creator flag, and a campaign with any `brandId` refuses
  // the creator branch outright. So this can only ever ADD a hold on a
  // creator-owned campaign — the one place the creator's own flag is the rule.
  const needsApproval = postNeedsApproval(folder.campaign, claimed);
  const rowStatus: "PENDING_APPROVAL" | "SCHEDULED" = needsApproval
    ? "PENDING_APPROVAL"
    : "SCHEDULED";

  const hasOwnTargets = claimed.targets.length > 0;

  // EVERYTHING after the claim is compensated: the claim already persisted
  // videoId + filledFromDriveAt, and the video row carries the driveFileId
  // import marker — if any later step throws and we just bailed, the row
  // would sit filled-but-undispatched forever while the Drive file is
  // treated as imported and never retried. On ANY post-claim failure, roll
  // back to the pre-claim state and rethrow (the per-file catch in
  // processDriveWatchFolder keeps the sweep fail-soft).
  try {
    if (!hasOwnTargets && args.targetSeeds.length === 0 && !hasExplicitSwelloIntent(folder)) {
      // Neither the row nor the folder config yields a publishable target.
      // Release the claim untouched so the new-row path runs and its existing
      // empty-targets cleanup deletes the Video (clearing the dedup marker for
      // a retry once the folder's platform defaults are configured).
      const released = await prisma.$transaction(async (tx) => {
        const row = await tx.scheduledPost.updateMany({
          where: { id: claimed.id, videoId: args.videoId },
          data: { videoId: null, filledFromDriveAt: null },
        });
        if (row.count !== 1) return false;
        const marker = await tx.video.updateMany({
          where: {
            id: args.videoId,
            userId: folder.userId,
            storagePath: args.storagePath,
            driveFileId: args.driveFileId,
          },
          data: { driveFileId: null },
        });
        if (marker.count !== 1) {
          throw new Error(
            `empty-target marker release for video ${args.videoId} matched ${marker.count} row(s)`,
          );
        }
        return true;
      });
      if (!released) {
        // The row no longer holds our video (external mutation mid-flight) —
        // the video's linkage is unknown, so the new-row fallback must NOT
        // run: its empty-target cleanup deletes the Video, and the
        // post→video cascade would take down whichever planned row still
        // references it (Bugbot, PR #338). Throw instead: the rollback below
        // no-ops on the same count-0 guard and the per-file catch skips the
        // file, leaving the import marker for the next sweep to re-evaluate.
        throw new Error(
          `release of planned row ${claimed.id} matched no row — skipping the new-row fallback to protect the video linkage`,
        );
      }
      return null;
    }

    // Keep the row's planned time when still in the future; a just-passed time
    // (inside the grace window) moves to the Drive scheduler's next slot.
    let scheduledAt = claimed.scheduledAt;
    let moved = false;
    // A Boosted row under its floor moves too (3 hours, or 4 when held, so
    // the approval window is still open; nobody is there to read a refusal).
    if (resolveFillSchedule(claimed.scheduledAt, args.now, { boosted: driveFolderRail(folder), held: needsApproval }) === "move") {
      const next = resolveDriveNextScheduleTime({
        folder,
        lastScheduledAt: args.lastScheduledAt,
        scheduledTodayCount: args.scheduledTodayCount,
        occupiedSlotKeys: args.occupiedSlotKeys,
        now: args.now,
        held: needsApproval,
      });
      if (next) {
        scheduledAt = next;
        moved = true;
      } else {
        // Effectively unreachable (see getNextScheduleTime); keep the row's
        // own time rather than dropping the fill — the publish job then runs
        // as soon as the queue picks it up.
        console.warn(
          `${label} Could not compute a new slot time for just-passed planned slot ${claimed.id} — keeping its original time`,
        );
      }
    }

    // Guarded write + targets in ONE transaction (#42 / Bugbot PR #338 round 4).
    // id alone is NOT enough: the creator can cancel the planned row between
    // our atomic claim and this update, and an unguarded write would resurrect
    // the cancelled row and publish it. Only a row still in the claim-time
    // status and still holding our video may proceed; anything else throws
    // into the rollback (whose own status guard refuses to resurrect a cancel).
    // Wrapping targets in the same tx closes the crash window that used to
    // leave a filled row with videoId set but zero PostTargets. F13: explicit
    // maxWait/timeout (this path already has proper failure cleanup via the
    // outer try/catch's rollbackDriveSlotFill — this addition is ONLY about
    // not relying on Prisma's 2s default maxWait under pool pressure).
    // ⛳ SWELLO'S POSTING WINDOW AND SPACING — same rule as new-row ingest: a
    // boosted fill Swello would refuse moves to the next slot it accepts.
    const fillBoostedLimits = driveFolderRail(folder) ? await getBoostedLimits() : null;
    const fillAccountIds = fillBoostedLimits
      ? hasOwnTargets
        ? (await prisma.postTarget.findMany({ where: { scheduledPostId: claimed.id }, select: { connectedAccountId: true } })).map((t) => t.connectedAccountId)
        : args.targetSeeds.map((seed) => seed.connectedAccountId)
      : [];
    const updated = await prisma.$transaction(async (tx) => {
      // `moved` already true means Drive picked this time (the planned slot had
      // passed); false means it is the time the creator set in the planner.
      const fillMove = fillBoostedLimits
        ? await moveBoostedSlotInTx(tx, { connectedAccountIds: fillAccountIds, scheduledAt, excludePostId: claimed.id, limits: fillBoostedLimits, planned: !moved })
        : null;
      if (fillMove?.log) {
        scheduledAt = fillMove.at;
        moved = true;
      }
      const lockedAccounts = await lockDriveImportSettingsInTx(tx, folder);
      const lockedTargetSeeds = buildDriveTargetSeeds({ ...folder, premiumRail: driveFolderRail(folder) }, lockedAccounts, rowStatus, args.fileName.replace(/\.[^/.]+$/, "").slice(0, 100), label);
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${claimed.id} FOR UPDATE`;
      const currentTargets = await tx.postTarget.findMany({ where: { scheduledPostId: claimed.id }, include: { connectedAccount: true } });
      if (currentTargets.length !== claimed.targets.length || currentTargets.some(target =>
        !claimed.targets.some(prior => prior.id === target.id && prior.swelloUseAccountDefaults === target.swelloUseAccountDefaults && prior.igFacebookCrosspost === target.igFacebookCrosspost && (prior.tiktokSoundUrl ?? null) === (target.tiktokSoundUrl ?? null)) || target.connectedAccount.userId !== folder.userId ||
        (hasExplicitSwelloIntent(target) && target.connectedAccount.campaignId !== folder.campaignId) ||
        (hasExplicitSwelloIntent(target) && !driveFolderRail(folder)) ||
        (folder.swelloUseAccountDefaults === true && target.connectedAccount.platform === "TIKTOK" && (target.swelloUseAccountDefaults !== true || (target.tiktokSoundUrl ?? null) !== (folder.tiktokSoundUrl ?? null))) ||
        (typeof folder.igFacebookCrosspost === "boolean" && target.connectedAccount.platform === "INSTAGRAM" && target.igFacebookCrosspost !== folder.igFacebookCrosspost))) {
        throw new DriveSwelloSettingsRefusal("Planned targets changed or carry different Swello consent. Review the planned post before filling it from Drive.");
      }
      const rowWrite = await tx.scheduledPost.updateMany({
        where: { id: claimed.id, videoId: args.videoId, status: "SCHEDULED", publishTransport: null },
        data: {
          // Same helper as new-row ingest. Custom mode overwrites the
          // planned caption; filename mode keeps a non-blank planned caption.
          description: resolveDriveIngestCaption({
            mode: folder.captionMode,
            customCaption: folder.customCaption,
            fileName: args.fileName,
            existingCaption: claimed.description,
          }),
          // Row hashtags win; campaign defaults are the fallback (new-row parity).
          hashtags: resolveFillHashtags(
            claimed.hashtags,
            folder.campaign.defaultHashtags,
          ),
          status: rowStatus,
          // ⛳ A FILL STAMPS THE FOLDER'S RAIL — CORRECTED 2026-08-31.
          //
          // The row's OWN `premiumRail` is still not read, for the reason this
          // comment has always given: `ScheduledPost.premiumRail` is a
          // NON-nullable `@default(false)` column, so on a videoless planner
          // shell "the creator chose the API rail" and "no shell writer ever
          // set this" are the SAME VALUE. There is no three-state to honour.
          //
          // What changed is the OTHER side. This used to read `fulfilment`
          // alone, which was right only while `WatchFolder.premiumRail` was
          // dead. Now that the folder's toggle is live, `fulfilment` alone
          // would stamp BOOSTED on a fill whose PostTargets were built from a
          // folder the creator switched to NORMAL — partner-rate billing
          // against the creator's own API accounts, which is the exact defect
          // the rail guard in the drive-watch route exists to prevent. The
          // targets and the rail must come from ONE answer, so both come from
          // `driveFolderRail`.
          //
          // Freeze and delete-refund also key off this column, so a wrong
          // value here skips or mis-fires both.
          premiumRail: driveFolderRail(folder),
          ...(moved ? { scheduledAt } : {}),
        },
      });
      if (rowWrite.count !== 1) {
        throw new Error(
          `planned row ${claimed.id} changed under the fill (cancelled or re-pointed) — aborting before dispatch`,
        );
      }
      if (fillMove?.log) await tx.postLog.create({ data: { scheduledPostId: claimed.id, level: "INFO", message: fillMove.log } });
      const row = await tx.scheduledPost.findUnique({
        where: { id: claimed.id },
      });
      if (!row) {
        throw new Error(
          `planned row ${claimed.id} disappeared after the fill write`,
        );
      }

      if (hasOwnTargets) {
        // The row's own targets win — just align their status with the fill so
        // the publish worker's per-target claim sees a consistent state.
        await tx.postTarget.updateMany({
          where: { scheduledPostId: claimed.id },
          data: { status: rowStatus },
        });
      } else {
        // The seeds were built ONCE for this folder, carrying the folder-level
        // status. Override it with this row's own — a held row whose targets
        // said SCHEDULED would be claimed by the publish worker's per-target
        // sweep and go out while the post itself was still waiting.
        await tx.postTarget.createMany({
          data: lockedTargetSeeds.map((seed) => ({
            ...seed,
            status: rowStatus,
            scheduledPostId: claimed.id,
          })),
        });
      }
      const hasPersistedConsent = (hasOwnTargets ? currentTargets : lockedTargetSeeds).some(hasExplicitSwelloIntent);
      // Spec §2.1 (owner, 2026-10-16: "Even without approval, it should still
      // schedule it with Swello"): a HELD Boosted row reserves the transport
      // too, so the pending sweep sends it now and approval only gates posting.
      if (needsApproval ? driveFolderRail(folder) : hasExplicitSwelloIntent(folder) || hasPersistedConsent) {
        await tx.scheduledPost.update({ where: { id: row.id, publishTransport: null }, data: { publishTransport: "SWELLO_PENDING" } });
      }
      return row;
    }, { maxWait: 5_000, timeout: 10_000 });

    await dispatchDriveImportedPost({
      post: updated,
      folder,
      needsApproval,
      scheduleTime: scheduledAt,
      label,
    });

    // ATTACH PATH 5 of 7 — Drive slot-fill onto an EXISTING videoless planner
    // row (Railway). Deliberately placed INSIDE the try, AFTER the dispatch and
    // immediately before the success return: everything from the atomic claim
    // to here is compensated by `rollbackDriveSlotFill`, and minting from here
    // means a fill that fails later has its videoId released before any
    // subsequent attach re-reads the row. (Even in the worst interleaving the
    // link is inert: `resolveReviewLink` re-checks `videoId != null` on every
    // public request, so a token on a rolled-back row resolves to nothing.)
    await syncReviewLinkForPostSafe(claimed.id);

    return {
      postId: claimed.id,
      scheduledAt,
      moved,
      previousScheduledAt: claimed.scheduledAt,
      status: rowStatus,
    };
  } catch (err) {
    console.error(
      `${label} Slot fill for planned row ${claimed.id} failed AFTER the claim (file "${args.fileName}") — rolling back so the row stays claimable and the Drive file is retried:`,
      err,
    );
    await rollbackDriveSlotFill({
      claimed,
      videoId: args.videoId,
      userId: folder.userId,
      driveFileId: args.driveFileId,
      storagePath: args.storagePath,
      hasOwnTargets,
      label,
    });
    // Rethrow (NOT return null): the video row is gone after the rollback,
    // so falling through to the new-row path would create a post pointing at
    // a deleted video. The per-file catch logs and moves on to the next file.
    throw err;
  }
}

/**
 * Compensating rollback for a slot fill that failed after the atomic claim.
 *
 *   1. Atomically restore the planned row to its pre-claim snapshot
 *      (rollbackSlotClaimArgs), guarded on `videoId = ours` so a row that was
 *      legitimately mutated underneath us is NEVER clobbered (count 0 → leave
 *      everything alone and log).
 *   2. Put the row's targets back: seeds we created are deleted; the row's
 *      own targets return to SCHEDULED (the only status an open planned row's
 *      targets can hold — user writes are restricted to SCHEDULED, and the
 *      fill is what moved them).
 *   3. Clear the marker in the SAME transaction as the row/target restore.
 *      Only after that commits, lock and freshly recheck the exact unmarked,
 *      unreferenced Video before deleting its row, then delete its bytes.
 *
 * Never throws: a rollback failure is logged loudly (the row/file then need
 * manual attention) but must not mask the original error or kill the sweep.
 */
async function rollbackDriveSlotFill(args: {
  claimed: SlotCandidate;
  videoId: string;
  userId: string;
  driveFileId: string;
  storagePath: string;
  hasOwnTargets: boolean;
  label: string;
}): Promise<void> {
  const { claimed, label } = args;
  try {
    const released = await prisma.$transaction(async (tx) => {
      const row = await tx.scheduledPost.updateMany(
        rollbackSlotClaimArgs({ slot: claimed, videoId: args.videoId }),
      );
      if (row.count !== 1) return false;

      if (args.hasOwnTargets) {
        await tx.postTarget.updateMany({
          where: { scheduledPostId: claimed.id },
          data: { status: "SCHEDULED" },
        });
      } else {
        await tx.postTarget.deleteMany({
          where: { scheduledPostId: claimed.id },
        });
      }

      const marker = await tx.video.updateMany({
        where: {
          id: args.videoId,
          userId: args.userId,
          storagePath: args.storagePath,
          driveFileId: args.driveFileId,
        },
        data: { driveFileId: null },
      });
      if (marker.count !== 1) {
        throw new Error(
          `slot-fill marker release for video ${args.videoId} matched ${marker.count} row(s)`,
        );
      }
      return true;
    });
    if (!released) {
      console.error(
        `${label} Slot-fill rollback for planned row ${claimed.id} matched no row — it no longer holds video ${args.videoId} (concurrent mutation). Leaving the row, targets and import marker untouched.`,
      );
      return;
    }

    // Row release and marker clear committed together. Delete the exact
    // unmarked DB row first, and only then its bytes.
    const cleanup = await cleanupUncommittedDriveVideo(
      { id: args.videoId, userId: args.userId, storagePath: args.storagePath },
      deleteStorageObject,
    );
    if (!cleanup.rowDeleted) {
      throw cleanup.rowError ?? new Error("uncommitted Video cleanup lost its exact CAS");
    }
    if (!cleanup.storageDeleted) {
      console.warn(
        `${label} Rollback removed video ${args.videoId}, but could not delete storage object ${args.storagePath}:`,
        cleanup.storageError,
      );
    }

    console.warn(
      `${label} ROLLED BACK slot fill on planned row ${claimed.id}: row is claimable again and the Drive file's import marker was cleared — it will be retried next sweep.`,
    );
  } catch (rollbackErr) {
    console.error(
      `${label} Slot-fill ROLLBACK FAILED for planned row ${claimed.id} / video ${args.videoId} — the row or import marker may need manual attention (the Drive file will NOT retry automatically):`,
      rollbackErr,
    );
  }
}

/**
 * Shared tail of the Drive ingest (both the slot-fill and new-row paths):
 * a held post notifies the brand (DISCORD/SLACK modes) and gets NO publish
 * job — the brand's approve action mints the publishJobId + enqueues later;
 * ON_SITE surfaces in the on-site queue. An auto-approved post gets the
 * publish job + the ~5-min-before warm-up reminder, matching the manual /
 * planner / drive-batch scheduling paths.
 */
async function dispatchDriveImportedPost(args: {
  post: {
    id: string;
    userId: string;
    description: string;
    scheduledAt: Date;
    videoId: string | null;
    status: string;
    /**
     * ⛳ THE ROW'S OWN RAIL OPT-IN — read, never assumed. Declared here (and
     * not made optional) so BOTH ingest call sites are forced to hand over the
     * real column instead of silently omitting it. See the intent below.
     */
    premiumRail: boolean;
  };
  folder: DriveWatchFolderWithRelations;
  needsApproval: boolean;
  scheduleTime: Date;
  label: string;
}): Promise<void> {
  const { post, folder, needsApproval, scheduleTime, label } = args;
  if (needsApproval) {
    // notifyApprovalRequest never throws — a held post stays decidable
    // on-site even if the bot send fails.
    if (
      folder.campaign.approvalMode === "DISCORD" ||
      folder.campaign.approvalMode === "SLACK"
    ) {
      const { notifyApprovalRequest } = await import("@/lib/messaging");
      await notifyApprovalRequest({
        id: post.id,
        userId: post.userId,
        description: post.description,
        scheduledAt: post.scheduledAt,
        videoId: post.videoId,
        status: post.status,
        campaign: { id: folder.campaign.id, name: folder.campaign.name },
        user: null,
      }).catch((err) => {
        console.error(`${label} notifyApprovalRequest failed (post still held):`, err);
      });
    }
  } else {
    // Shared scheduling layer (lib/scheduling/enqueue.ts) — the same
    // mint/persist/enqueue/remind sequence the two Vercel-side scheduling
    // paths now use. Parity with the manual / planner / drive-batch paths:
    // the ~5-min-before warm-up reminder is queued inside the helper so Drive
    // auto-scheduled posts get the same nudge instead of silently skipping it.
    const outcome = await enqueueScheduledPublish({
      postId: post.id,
      scheduledAt: scheduleTime,
      intent: {
        origin: "DRIVE_WATCH_WORKER",
        userId: post.userId,
        campaignId: folder.campaignId,
        hasVideo: post.videoId != null,
        // This dispatch only ever runs for a row that already has publishable
        // targets — both callers (new-row create and slot fill) seed them
        // first and bail out when `targetSeeds` is empty.
        hasTargets: true,
        willPublish: true,
        // ⛳ ONE DECISION FOR THIS DISPATCH, resolved here and threaded.
        //
        // `enqueueScheduledPublish` fans this one intent out to THREE consumers
        // that each used to read the plan for themselves: the promotion charge
        // (`recordScheduledPostPublishable`), the destination choice
        // (`resolvePublishDestination`) and the compensating refund
        // (`refundUnplaceableScheduledPost`). With stable inputs they agree —
        // which is why this never went red — but a plan or trial transition
        // landing between them splits the debit from the rail, and every split
        // is a money bug: a premium debit whose post goes out on the free API
        // queue with no refund, or a partner post nobody billed.
        //
        // `loadEffectivePlan` is the WORKER-SAFE mirror of `effectivePlan`
        // (lib/credits/effective-plan.ts) — this process has no session and the
        // scheduling layer may not import `lib/plan.ts`. `null` (no User row)
        // is the same sentinel the consumers already use, so it falls through
        // to their own fail-CLOSED read rather than skipping a charge.
        //
        // Net effect is FEWER queries than before, not more: one read here in
        // place of one per consumer.
        plan: await loadEffectivePlan(post.userId),
        // ⛳ THE ROW'S PREMIUM (PARTNER / BOOSTED) RAIL OPT-IN.
        //
        // This dispatch serves TWO ingest paths and they differ here, which is
        // exactly why the column is READ rather than assumed:
        //
        //   · NEW ROW — the worker just created it, so it carries the `false`
        //     default (`PREMIUM_RAIL_OPT_IN_DEFAULT`). Threading it is a no-op
        //     and this path stays free, as `lib/plan/publish-routing.ts` says
        //     every non-composer client must.
        //   · SLOT FILL — the row is the CREATOR's, made in the planner before
        //     any video existed. `POST /api/posts/batch-plan` writes
        //     `premiumRail: true` on exactly that shape (videoless, SCHEDULED),
        //     which is the shape `openSlotQueryArgs` selects as a fill
        //     candidate. Omitting the field made `resolvePublishRouting` return
        //     AUTO_PUBLISH on its first line, so a BOOSTED campaign's post —
        //     whose accounts are partner-operated and hand-run on real devices
        //     precisely so they do not look automated — was enqueued onto the
        //     API rail and published by us, unbilled.
        //
        // The rail is still DECIDED in one place (`resolvePublishDestination`);
        // this only stops feeding it a fact the row already knows. The campaign
        // gate is re-read there from `campaignId`, and the charge consumes the
        // same resolved destination, so the debit and the rail cannot disagree.
        premiumRail: post.premiumRail,
      },
      // TOMBSTONE (2026-08-08): the `afterEnqueue` tail here scheduled the VA
      // warmup reminders with the POST's own userId (there is no session on this
      // path) and minted NO `VaWarmupTask` rows. Gone with the warmup product.
    });
    logDrivePublishOutcome(outcome);
    // ⛔ NO SECOND ENQUEUE HERE. Production's version of this branch minted its
    // own jobId and called `postQueue.add` + `enqueuePostReminder` inline; the
    // catch-up merge left that tail sitting under V2's
    // `enqueueScheduledPublish` call, which already does the mint, the
    // `publishJobId` persist, the queue add AND the reminder — so the row would
    // have been enqueued twice, the second time with an undefined jobId the
    // worker refuses. The shared layer owns this sequence.
  }
}

driveWatchWorker?.on("completed", (job) => {
  console.log(`[drive-watch] Job ${job.id} completed`);
  heartbeat("google-drive-watcher", "ok", `Poll cycle completed`);
});

driveWatchWorker?.on("failed", (job, err) => {
  console.error(`[drive-watch] Job ${job?.id} failed:`, err.message);
  heartbeat("google-drive-watcher", "error", `Poll failed: ${err.message}`);
});

// Register (or re-register) the single repeatable drive-watch poll job.
//
// This runs once per replica at boot. Two issues the lock + targeted cleanup
// fix:
//   1. Concurrent boots / a rolling deploy previously ran remove-ALL-then-add
//      on EVERY replica with no coordination, opening a transient window with
//      no scheduled poll while the repeatables were briefly gone. Wrapping the
//      whole register in `safeWithCronLock` lets exactly one replica do it.
//   2. The old code removed *every* repeatable on the queue; we now remove only
//      the drive-watch poll's own repeatables (name === "poll") whose interval
//      no longer matches, and skip re-adding when a correct one already exists
//      — so a healthy poll is never flapped.
const DRIVE_WATCH_POLL_NAME = "poll";
const DRIVE_WATCH_POLL_INTERVAL_MS = 2 * 60 * 1000;
if (roles.has("scrape")) (async () => {
  // 5 min TTL: registration is a few Redis calls; well under any sane boot
  // cadence so it auto-expires long before the next replica boot.
  void safeWithCronLock("drive-watch-register", 5 * 60 * 1000, async () => {
    const repeatableJobs = await driveWatchQueue.getRepeatableJobs();
    const pollJobs = repeatableJobs.filter(
      (j) => j.name === DRIVE_WATCH_POLL_NAME,
    );
    // A "current" repeatable is one with the exact interval we want.
    const hasCurrent = pollJobs.some(
      (j) => Number(j.every) === DRIVE_WATCH_POLL_INTERVAL_MS,
    );
    // Remove only STALE drive-watch poll repeatables (wrong interval) — never
    // the current one, and never repeatables belonging to other job names.
    for (const job of pollJobs) {
      if (Number(job.every) !== DRIVE_WATCH_POLL_INTERVAL_MS) {
        await driveWatchQueue.removeRepeatableByKey(job.key);
      }
    }
    if (hasCurrent) {
      console.log(
        "[drive-watch] Repeatable poll job already registered (every 2 min) — leaving in place",
      );
      return;
    }
    await driveWatchQueue.add(
      DRIVE_WATCH_POLL_NAME,
      {},
      {
        repeat: { every: DRIVE_WATCH_POLL_INTERVAL_MS },
        jobId: "drive-watch-poll",
      },
    );
    console.log("[drive-watch] Repeatable poll job registered (every 2 min)");
  });
})();

// ─── Proactive Drive token refresh (every 45 min) ────────────────────────────
// Google access tokens expire after 1 hour. Refresh proactively so the
// poll job never hits a 401.
if (roles.has("housekeeping")) cron.schedule("*/45 * * * *", () => {
  // 20 min TTL — loops active Drive folders refreshing Google tokens. Kept well
  // below the 45 min interval so it auto-expires before the next tick.
  void safeWithCronLock("drive-token-refresh", 20 * 60 * 1000, async () => {
    try {
      const folders = await prisma.driveWatchFolder.findMany({
        where: { isActive: true, driveRefreshToken: { not: null } },
        select: { id: true, folderName: true, userId: true },
      });

      for (const folder of folders) {
        try {
          // Refresh proactively when <20 min remain. ensureDriveTokenFresh runs
          // under the SAME per-folder lock as the on-demand poll/route path, so
          // a concurrent on-demand refresh and this cron never both hit Google.
          const refreshed = await ensureDriveTokenFresh(folder.id, 20 * 60 * 1000);
          if (refreshed) {
            console.log(`[drive-token-refresh] Refreshed token for folder "${folder.folderName}"`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unknown error";
          console.error(`[drive-token-refresh] Failed for folder "${folder.folderName}": ${msg}`);
          // This cron is what keeps tokens fresh AHEAD of the poll, so it is
          // usually the FIRST place an auth-class fault becomes observable —
          // and it runs on a different role (`housekeeping`) than the poll
          // (`scrape`), which means it can be healthy while the poll is not.
          // Alerting from both sides is what makes that split visible.
          await alertOnDriveTokenAuthFailure(err, folder);
        }
      }
    } catch (err) {
      console.error("[drive-token-refresh] Cron error:", err);
    }
  });
}, { name: "drive-token-refresh" });

// ─── Daily auto-refresh views ───────────────────────────────────────────────
// REMOVED — this was a SECOND hourly cron delegating to the same combined
// tick, taking an outer 50-minute auto-refresh-views cron lock nested inside
// the tick's own 55-minute refresh-orchestrator lock. The view sync now has
// its own dedicated cron + lock + deadline registered above; see
// "Refresh crons — TWO INDEPENDENT LANES".

// ─── Stale session cleanup on startup ───────────────────────────────────────
// REMOVED (Tier B warmup-strip, owner decision 2026-07-12: VAs do warmups, not
// a bot). This swept stale EngagementSession rows left by the manual
// engagement-session flow / the automated bot, both now deleted along with
// their only producers and consumer worker. EngagementSession rows are
// historical data only now — nothing creates new ones.

writeWorkerStarted().catch(() => {});
console.log("[worker] Started. Waiting for jobs...");

// ═══════════════════════════════════════════════════════════════════════════
// ⬅️ RE-REGISTERED BY THE V2 CATCH-UP MERGE (2026-08-26)
//
// The merge took production's cron block, which dropped five V2 registrations.
// For four of them the REGISTRATION IS THE FEATURE: without the tick, an
// AVAILABLE edit request never times out and never refunds, a stale pool task
// never nudges anyone, a Discord guild's dead invite is never noticed, and the
// trending-drop sweep never runs. Handlers all still exist; only the wiring was
// lost.
//
// ⛔ ONE IS NOT BACK: `runFacebookMetricsRefresh` ("0 */6 * * *", role
// `enrich`). Its handler (worker/facebook-metrics-refresh.ts) depends on
// `lib/apify/*`, which the merge deleted wholesale — restoring it is an Apify
// subsystem decision, not a merge repair. Flagged to the integrator.
// ═══════════════════════════════════════════════════════════════════════════

// ─── editor POOL stale nudge (Inc 6b) ────────────────────────────────────────
//
// TOMBSTONE (2026-08-14): the sibling `editor-pool-mint` cron and
// `mintPoolTasksForOpenUltraRows` were deleted with the Ripple-operated
// managed-creator program. That sweep required `ultraScriptDroppedAt != null`,
// which only the deleted `ultra-script-drop` cron ever set, so it was a
// permanent no-op once that cron went. The per-creator RAW-arrival sibling
// `mintOpenUltraRowsForCreator` is deliberately LEFT in lib/editor/pool-mint.ts:
// it is wired into the shared Drive tick via lib/editor/raw-footage-signal.ts,
// and unpicking that reaches into the live editing marketplace.
//
// stale: claimed >6h → editor reminder; unclaimed >2h → admin alert. A GLOBAL
// system sweep riding EditTask indexes; runs every 5 minutes.
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock("editor-pool-stale-sweep", 5 * 60 * 1000, async () => {
    const summary = await sweepStalePoolTasks();
    if (summary.nudged > 0 || summary.unclaimedStale > 0) {
      console.log(
        `[cron] editor-pool-stale-sweep: ${summary.nudged} nudged, ${summary.unclaimedStale} unclaimed>2h`,
      );
    }
  });
}, { name: "editor-pool-stale-sweep" });

// ─── EDITING MARKETPLACE: the Q14 timeout sweep (V2) ─────────────────────────
//
// Owner spec Q14 ("auto-refund on timeout, both cases"), two timers in one pass:
//   - AVAILABLE past its claim deadline (24h)     → cancel + refund 4 credits;
//   - CLAIMED  past its delivery deadline (72h)   → RETURN TO THE POOL first, and
//     only a request that has already had that second chance is cancelled+refunded.
//
// ⚠️ THIS SWEEP MOVES MONEY (refunds), so its safety properties matter:
//   - every transition is a compare-and-set, so two overlapping ticks cannot both
//     act on one row (proven by a concurrent-sweep test, not assumed);
//   - refunds go through lib/credits' `refundCredits`, whose per-reference LEDGER
//     BOUND makes a double refund impossible even if a retry re-derives a
//     different idempotency key;
//   - each row fail-softs, so one poisoned row cannot stall the sweep.
//
// Prisma-only lib logic (lib/editor/request-sweep.ts imports no next/*), so it is
// safe in this process. 5-minute cadence: the windows are hours long, so tick
// granularity is irrelevant and a cheap indexed scan is all this costs.
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock("edit-request-timeout-sweep", 5 * 60 * 1000, async () => {
    const sweepStart = Date.now();
    const summary = await sweepEditRequestTimeouts();
    // ⛳ A HEARTBEAT, BECAUSE SILENCE IS THIS CRON'S NORMAL OUTPUT (QA G8).
    // On a healthy platform almost every tick refunds nothing and logs
    // nothing, which is exactly what a housekeeping replica that never booted
    // also looks like. `safeWithCronLock` alerts a REJECTED tick — a tick that
    // ran and lost the lock — and so says nothing at all about a role that
    // never started. This stamp is the only thing that distinguishes the two,
    // and it is written BEFORE the alert below so a failing alert write cannot
    // also cost the run its proof-of-life.
    await heartbeat(
      "edit-request-timeout-sweep",
      summary.failed > 0 ? "error" : "ok",
      `${summary.cancelledUnclaimed} unclaimed-cancelled, ${summary.returnedToPool} returned-to-pool, ` +
        `${summary.cancelledAbandoned} abandoned-cancelled, ${summary.reclaimedRefunds} stranded-refunds-reclaimed, ` +
        `${summary.refundedCredits} credits refunded, ${summary.failed} failed`,
      Date.now() - sweepStart,
    );
    // ⛳ EVERY CREDIT THIS TICK GAVE BACK IS ACCOUNTED FOR — editing-assignment-16.
    //
    // `reclaimedRefunds` is the stranded-refund pass: rows whose CANCEL
    // committed while their REFUND did not, given back on a later tick
    // (lib/editor/request-sweep.ts). It was in the summary and in NEITHER the
    // log gate nor the line, with two consequences an operator has to unpick by
    // hand:
    //   · a tick that ONLY reclaimed logged nothing at all, so the one event
    //     that means "a cancel/refund split actually broke" was invisible;
    //   · a tick that also cancelled printed `refundedCredits` INFLATED by the
    //     reclaim, with no term to explain it — "1 unclaimed-cancelled, 8
    //     credits refunded" for a 4-credit job reads as a double refund.
    if (
      summary.cancelledUnclaimed > 0 ||
      summary.returnedToPool > 0 ||
      summary.cancelledAbandoned > 0 ||
      summary.reclaimedRefunds > 0 ||
      summary.failed > 0
    ) {
      console.log(
        `[cron] edit-request-timeout-sweep: ${summary.cancelledUnclaimed} unclaimed-cancelled, ` +
          `${summary.returnedToPool} returned-to-pool, ${summary.cancelledAbandoned} abandoned-cancelled, ` +
          `${summary.reclaimedRefunds} stranded-refunds-reclaimed, ` +
          `${summary.refundedCredits} credits refunded, ${summary.failed} failed`,
      );
    }

    // ⛳ A CRON THAT GIVES MONEY BACK MUST SAY SO WHEN IT GIVES NONE BACK.
    // `sweepEditRequestTimeouts` fail-softs every row into `summary.failed` BY
    // DESIGN (lib/editor/request-sweep.ts) — so that counter is the only signal
    // a refund did not happen, and it reached a `console.log` and nothing else.
    // A tick where EVERY refund throws produced no alert row, no heartbeat and
    // nothing admin-visible: the creator is simply 4 credits short for an edit
    // nobody claimed, and is told nothing. escrow-disburse has followed this
    // rule since it shipped.
    if (summary.failed > 0) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WORKER_PROCESS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message:
          `Edit-request timeout sweep failed on ${summary.failed} request(s): those creators have ` +
          `NOT had their edit credits refunded, and nothing tells them. The next 5-minute tick ` +
          `retries them; a figure that does not fall needs a human.`,
        context: { ...summary },
      });
    }

    // ── ABANDONED INGREDIENT UPLOADS ────────────────────────────────────────
    // Ingredients are PUT straight to S3 before the request that references them
    // exists, so a creator who stages files and then walks away leaves bytes
    // nothing points at. Rejected and creator-removed uploads are deleted
    // synchronously; this is the third case — genuine abandonment — and without
    // it we would silently pay to store it forever.
    //
    // Deliberately folded into THIS tick rather than given its own cron: it is
    // edit-request housekeeping, it already holds the right lock, and a separate
    // schedule would be a second thing to forget. It fail-softs on its own so a
    // LIST/DELETE error can never stop the refund sweep above from having run.
    try {
      const orphans = await sweepOrphanEditRequestIngredients();
      if (orphans.deleted > 0) {
        console.log(
          `[cron] edit-request-ingredient-sweep: ${orphans.deleted} abandoned ingredient(s) deleted ` +
            `of ${orphans.scanned} scanned`,
        );
      }
    } catch (err) {
      console.error("[cron] edit-request-ingredient-sweep failed:", err);
    }

    // ── "IS AN EDITOR HANDING BACK TOO MANY JOBS?" ──────────────────────────
    // Owner, 2026-08-15: "if theres an editor thats cancelling a lot of jobs I
    // should get notified". Same reasoning as the ingredient sweep above for
    // folding it into THIS tick rather than giving it its own cron: it is
    // edit-request housekeeping, it already holds the right lock, and a separate
    // schedule is a second thing to forget.
    //
    // ⚠️ IT IS NOT PER-RELEASE. One grouped index scan returns only editors
    // already past the absolute floor (usually none), and the resolve pass is
    // bounded by the number of OPEN incidents — so a quiet platform costs two
    // indexed reads and zero writes, rather than the write-per-tick shape that
    // once produced 100 writes for an answer of 0. `reconcileEditorReleaseAlerts`
    // never throws, so this cannot stop the refund sweep above from having run.
    const releaseAlerts = await reconcileEditorReleaseAlerts();
    if (releaseAlerts.recorded > 0 || releaseAlerts.resolved > 0) {
      console.log(
        `[cron] editor-release-alerts: ${releaseAlerts.recorded} recorded, ` +
          `${releaseAlerts.resolved} resolved, ${releaseAlerts.candidates} candidate(s) checked`,
      );
    }
  });
}, { name: "edit-request-timeout-sweep" });

// ─── Discord guild health: every 6 hours ───────────────────────────────────
// runDiscordHealthChecks used to have exactly one caller (an admin click).
// A dead invite or missing category stayed silent until someone opened the
// panel. This tick is the same pattern as discord-member-provision: one
// housekeeping lock, one alert on a DEFINITIVE fail, quiet when clean.
if (roles.has("housekeeping")) cron.schedule("15 */6 * * *", () => {
  void safeWithCronLock("discord-health", 5 * 60 * 1000, async () => {
    const summary = await runDiscordHealthSweep();
    if (summary.failed > 0 || summary.stoppedReason) {
      console.log(
        `[cron] discord health: ${summary.failed} failed, ${summary.unknown} unknown, ` +
          `${summary.passed} passed` +
          (summary.stoppedReason ? `. stopped: ${summary.stoppedReason}` : ""),
      );
    }
  });
}, { name: "discord-health" });

// 15:00 UTC daily — selects + claims candidates for every DUE, enabled,
// unblocked feed config and enqueues one "deliver" job per claim. This is
// the ONLY code path allowed to write DiscordTrendingFeedConfig.lastDropDay
// (plan §4.1) — never calls Discord itself.
if (roles.has("housekeeping")) cron.schedule("0 15 * * *", () => {
  void safeWithCronLock("discord-trending-drops", 10 * 60 * 1000, async () => {
    const summary = await runTrendingDropSweep();
    console.log(
      `[cron] discord trend drop sweep: ${summary.configsDue}/${summary.configsSwept} due, ` +
        `${summary.claimed} claimed, ${summary.skipped} skipped, ${summary.errors} error(s)`,
    );
  });
}, { name: "discord-trending-drops" });

// Every 5 minutes — re-enqueues any delivery whose progress stalled (a
// crash, a kill-switch pause, or a 429/5xx backoff whose nextAttemptAt has
// passed). What makes a mid-sequence crash self-healing (plan §8.2).
if (roles.has("housekeeping")) cron.schedule("*/5 * * * *", () => {
  void safeWithCronLock("discord-trend-drop-resume", 4 * 60 * 1000, async () => {
    const summary = await runTrendingDropResumeSweep();
    if (summary.enqueued > 0) {
      console.log(`[cron] discord trend drop resume: ${summary.enqueued} re-enqueued`);
    }
  });
}, { name: "discord-trend-drop-resume" });
