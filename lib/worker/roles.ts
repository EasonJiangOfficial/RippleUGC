/**
 * Worker role registry — env-gated registration for the BullMQ worker.
 *
 * ## Why this module exists
 *
 * `worker/index.ts` runs the FULL worker: 18 BullMQ workers + 47 crons (the
 * exact cron count is pinned by worker/__tests__/cron-nesting.test.ts). On
 * Railway the same `railway.toml` start command boots that file on every
 * service that does NOT set `WORKER_ROLE=portfolio`. Today that is exactly
 * two services — Scheduler-Poster (`WORKER_ROLES=publish,housekeeping,
 * warmup`) and Inspiration-Scraper (`WORKER_ROLES=scrape,enrich`) — so both
 * run the entire worker file, gated down to their own role subset by
 * `parseWorkerRoles` below. (STALE PRIOR STATE, corrected 2026-07-24: this
 * doc used to also name a third `prepost-warmup` service — that service no
 * longer exists and had already been removed by the time this was fixed; a
 * stale reference here caused a false outage diagnosis earlier this
 * session. Verify against Railway's actual service list — this comment,
 * not just runtime code — if the two names above ever look wrong.)
 *
 * `WORKER_ROLES` (plural, comma-list) lets an operator assign each service a
 * SUBSET of roles, gating REGISTRATION (construction) of the matching worker /
 * cron groups. This module is the pure, side-effect-free core of that gate —
 * importable in unit tests (unlike `worker/index.ts`, which has cron/BullMQ/
 * Redis side-effects at import time and cannot be imported in a test).
 *
 * ## HARD RAIL — default is ALL (byte-identical to today)
 *
 * Unset / empty / whitespace-only `WORKER_ROLES` => ALL roles => the exact
 * registration set that ships today. Activating a subset is a LATER, explicit
 * Railway env change; importing/parsing here changes no deployed behavior.
 *
 * ## Fail-loud invariant
 *
 * An UNKNOWN token throws (naming the bad token + listing the valid roles).
 * `worker/index.ts` catches the throw at boot, logs it, and `process.exit(1)`
 * BEFORE any registration — Railway's `restartPolicyType = "ON_FAILURE"`
 * surfaces the crash-loop. Rationale: a silent typo (`WORKER_ROLES=publsh`)
 * that disabled a whole group would be a total silent outage; failing loud at
 * boot is strictly safer than fanning out with a hole in coverage.
 *
 * ## Coverage invariant (documented here, enforced by the unit test)
 *
 * EVERY role must be active on at least ONE service, or that role's
 * repeatable jobs / fan-outs silently die: a service that does not own a role
 * neither registers NOR clears that queue's repeatables (correct — it just
 * routes around it), so if NO service owns the role, nothing ever registers or
 * re-registers its repeatables. The three guards against this are: (1) the
 * fail-loud parse above, (2) DEFAULT=ALL, and (3) the boot announcement in
 * `worker/index.ts` that prints the active role set and each skipped group.
 */

export type WorkerRole =
  | "publish"
  | "warmup"
  | "scrape"
  | "enrich"
  | "housekeeping";

/** Canonical ordered list of every valid role (also the announcement order). */
const VALID_ROLES: readonly WorkerRole[] = [
  "publish",
  "warmup",
  "scrape",
  "enrich",
  "housekeeping",
];

/**
 * The full set of roles. Immutable (`ReadonlySet`) so callers cannot mutate the
 * canonical default; `parseWorkerRoles` returns a fresh copy for the ALL case.
 */
export const ALL_ROLES: ReadonlySet<WorkerRole> = new Set<WorkerRole>(
  VALID_ROLES,
);

/**
 * Parse the `WORKER_ROLES` env into the active role set.
 *
 * - unset / empty / whitespace-only  => a FRESH copy of ALL_ROLES
 * - case- and whitespace-tolerant (` Publish ,HOUSEKEEPING ` works)
 * - dedups (`publish,publish` => {publish})
 * - empty tokens between commas are ignored (`publish,,warmup` => {publish,warmup})
 * - an UNKNOWN token THROWS, naming the bad token and listing the valid roles
 *   (fail-loud — see module doc).
 */
export function parseWorkerRoles(env: string | undefined): Set<WorkerRole> {
  if (env === undefined || env.trim().length === 0) {
    return new Set<WorkerRole>(ALL_ROLES);
  }

  const tokens = env
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);

  // All tokens were empty/whitespace (e.g. ",,," or " , ") — treat as unset.
  if (tokens.length === 0) {
    return new Set<WorkerRole>(ALL_ROLES);
  }

  const result = new Set<WorkerRole>();
  for (const token of tokens) {
    if (!(VALID_ROLES as readonly string[]).includes(token)) {
      throw new Error(
        `Invalid WORKER_ROLES token "${token}". Valid roles: ${VALID_ROLES.join(", ")}.`,
      );
    }
    result.add(token as WorkerRole);
  }
  return result;
}

/**
 * Every BullMQ queue name REGISTERED BY `worker/index.ts` (directly or via a
 * role-gated side-effect require), mapped to the single role that owns it.
 * Keep in exact sync with the `new Worker("<name>")` sites under `worker/`
 * that `index.ts` boots — the unit test asserts no orphan and no duplicate.
 */
export const ROLE_QUEUES: Record<WorkerRole, readonly string[]> = {
  // Direct workers in index.ts: publish-post, match-videos, post-reminder.
  publish: ["publish-post", "match-videos", "post-reminder"],
  // The engagement-session worker was removed in the Tier B warmup-strip
  // cleanup (owner decision 2026-07-12: VAs do warmups, not a bot) — its only
  // producer route was already dead. The `warmup` role now owns zero queues;
  // it still gates the VA warmup crons (missed-sweep, daily-queue generation)
  // and the "engagement-bot" heartbeat entry in HEARTBEAT_OWNER below (kept
  // for the same reason: heartbeat-staleness.ts already suppresses that
  // heartbeat while WARMUP_FEATURE_ENABLED is off, so this was already
  // effectively unwritten before this cleanup).
  warmup: [],
  // drive-watch worker (index.ts :3411) + scrape.ts (scrape-creator,
  // transcribe-video) loaded via the role-gated `require("./scrape")`, plus
  // video-mirror.ts — a platform-CDN byte fetch, the same class of outbound
  // work as scrape, so it shares the role. That module registers TWO workers:
  // the live play-triggered pool (`inspiration-video-mirror`) and the
  // speculative warm-at-ingest pool (`inspiration-video-mirror-warm`). They
  // are separate queues precisely so a backfill can never occupy a slot a real
  // user's play needs — see lib/queue.ts#VIDEO_MIRROR_WARM_QUEUE_NAME.
  scrape: [
    "drive-watch",
    "failed-account-refresh",
    "scrape-creator",
    "transcribe-video",
    "inspiration-video-mirror",
    "inspiration-video-mirror-warm",
  ],
  // Eight side-effect modules required under the enrich role.
  enrich: [
    "fetch-example-video",
    "trend-ingest",
    "trend-enrich",
    "popular-creator-enrich",
    "popular-creator-daily-sync",
    "popular-creator-metric-refresh",
    "format-discover",
    "inspiration-ask",
  ],
  // stripe-connect-payouts worker (index.ts :2276) + wise-batch-payouts +
  // email-outbox + media-url-backfill required under housekeeping, plus
  // lesson-transcode (worker/lesson-transcode.ts). The last one is housekeeping
  // rather than scrape ON PURPOSE: it is CPU-bound x264, and the scrape
  // service's mirror pools are user-facing work with a ~58 s poll ceiling that
  // must not share cores with an encode. Nothing waits on a lesson transcode —
  // the lesson plays from its original throughout — so it belongs with the
  // batch work.
  housekeeping: [
    "stripe-connect-payouts",
    "wise-batch-payouts",
    "media-url-backfill",
    "email-outbox",
    "lesson-transcode",
    // Cover-picker filmstrip (worker/filmstrip.ts). Housekeeping because
    // ffmpeg already lives on this service — but for the OPPOSITE reason to
    // lesson-transcode above: a creator IS waiting on this one, staring at the
    // cover picker. It earns the role by being CHEAP (seeked single-frame
    // grabs that range-read the source instead of downloading it), not by
    // being batch work, which is why its worker runs concurrency 3 rather
    // than lesson-transcode's 1.
    "video-filmstrip",
    // The boosted-handoff cover still (worker/cover-still.ts). Same role and
    // same argument as the filmstrip above: ffmpeg already lives here, and a
    // PARTNER is waiting on it — they just clicked `cover_url` in the staff
    // Sheet. A boosted post never reaches the publish worker, so this is the
    // only place its cover can become an image.
    "cover-still",
    // Discord trending-drops (U7, tmp/PLAN-discord-trending-drops.md §6.2) —
    // concurrency-1 worker shared by both the scheduled sweep and /trending.
    "discord-trend-drop",
  ],
};

/**
 * Queue names that belong to a SEPARATE Railway entrypoint (NOT registered by
 * `worker/index.ts`), listed so the coverage test can assert every known queue
 * is accounted for somewhere.
 *
 * - `generate-portfolio` — worker/portfolio.ts. Booted only when
 *   `WORKER_ROLE=portfolio` (worker/start.ts dispatch); never by index.ts.
 *   ⚠️ **NO SERVICE SETS THAT TODAY (2026-09-06).** Portfolio-builder was the
 *   only one, and the owner deleted it — the in-app creator portfolio at
 *   `/dashboard/portfolio` replaced that product and shares none of its code.
 *   So this queue has no consumer: anything enqueued to it waits forever.
 *   Measured the same day against production Redis (`bull` prefix): waiting 0,
 *   active 0, consumers 0, last completed job 2026-06-21. Dormant, not
 *   stranded. The remaining producer that a stranger can reach is the public
 *   `/portfolio-maker` form (`app/api/portfolio/submit/route.ts`); close it
 *   with the admin `generationEnabled` switch that route already checks.
 *   This entry stays listed so the coverage test keeps accounting for the
 *   queue — it is unhosted ON PURPOSE, which is not the same as forgotten.
 *
 * NOTE (2026-07-12): `warmup-session` (worker/warmup.ts, the automated warmup
 * bot) was removed here — owner decision that VAs, not a bot, do warmups.
 * worker/warmup.ts + Dockerfile.warmup were deleted, so there is no separate
 * warmup entrypoint to account for. A later Tier B cleanup also removed the
 * engagement-session worker itself (see ROLE_QUEUES above) — the `warmup`
 * role now owns zero queues, only the VA warmup crons + the (already-inert)
 * "engagement-bot" heartbeat entry.
 */
export const SEPARATE_ENTRYPOINT_QUEUES: readonly string[] = [
  "generate-portfolio",
];

/**
 * Which role writes each service heartbeat (every key of STALE_THRESHOLDS in
 * lib/worker-heartbeat.ts). Mapped by the ACTUAL writer: e.g.
 * "inspiration-scraper" / "auto-refresh-views" / "refresh-orchestrator" are all
 * written from worker/refresh-orchestrator-tick.ts, which is driven by the
 * enrich crons — so they belong to enrich, not scrape. If a role is inactive on
 * every service, each heartbeat it owns goes stale and the health monitor flags
 * it (the intended signal — see the coverage invariant in the module doc).
 *
 * NOTE: this is a `ServiceName`-keyed record; import `ServiceName` from
 * lib/worker-heartbeat.ts to keep it exhaustive (the unit test asserts every
 * STALE_THRESHOLDS key is present).
 */
import type { ServiceName } from "@/lib/worker-heartbeat";

export const HEARTBEAT_OWNER: Record<ServiceName, WorkerRole | "vercel-cron"> = {
  // publish
  "posting-bot": "publish",
  // warmup
  "engagement-bot": "warmup",
  // scrape
  "google-drive-watcher": "scrape",
  // enrich — all written by the refresh-orchestrator funnel / enrich crons+worker
  "inspiration-scraper": "enrich",
  "inspiration-reconciler": "enrich",
  "refresh-orchestrator": "enrich",
  "auto-refresh-views": "enrich",
  "popular-creator-metric-refresh": "enrich",
  // housekeeping — the always-on ops/email/alert/payments group
  "token-refresh": "housekeeping",
  "alert-cleanup": "housekeeping",
  "stripe-reconciliation": "housekeeping",
  "health-alert-digest": "housekeeping",
  "capacity-check": "housekeeping",
  "swello-account-sync": "housekeeping",
  "runtime-capacity-scheduler": "housekeeping",
  "runtime-capacity-inspiration": "enrich",
  "heartbeat-monitor-scheduler": "housekeeping",
  "heartbeat-monitor-inspiration": "enrich",
  "heartbeat-monitor-vercel": "vercel-cron",
  "creator-trend-alerts": "housekeeping",
  "editor-trend-alerts": "housekeeping",
  "campaign-pace-alerts": "housekeeping",
  "creator-performance-emails": "housekeeping",
  "post-milestone-emails": "housekeeping",
  "auto-pay-cycles": "housekeeping",
  "maturity-settlement-sweep": "housekeeping",
  "payday-view-refresh": "housekeeping",
  "sapient-poll-sweep": "housekeeping",
  "stripe-connect-payouts": "housekeeping",
  "wise-batch-payouts": "housekeeping",
  "referral-withdrawal-reconcile": "housekeeping",
  "escrow-reconcile": "housekeeping",
  "escrow-deposit-release": "housekeeping",
  "escrow-disburse": "housekeeping",
  "escrow-wise-reconcile": "housekeeping",
  // Hourly S3 retention sweep — registered under `roles.has("housekeeping")`
  // in worker/index.ts (the `cron.schedule("0 * * * *")` clip-retention block).
  "clip-retention-sweep": "housekeeping",
  // Both daily money crons are registered under `roles.has("housekeeping")`
  // in worker/index.ts, so that is the role whose absence makes them stale.
  "credit-cycle-rollover": "housekeeping",
  "boosted-campaign-charges": "housekeeping",
  // The third money cron — the 5-minute edit-request refund sweep, registered
  // under `roles.has("housekeeping")` in worker/index.ts.
  "edit-request-timeout-sweep": "housekeeping",
  // The Swello outbox pair. The two roles differ, and that is the point: the
  // money outbox rides the PUBLISH replica (`roles.has("publish")`,
  // `*/2 * * * *`) while the observation lane rides HOUSEKEEPING
  // (`roles.has("housekeeping")`, `*/15 * * * *`). A deployment that scaled
  // publish to zero would take the outbox with it and leave housekeeping still
  // stamping, which is precisely the per-role blind spot the `stale` flags
  // exist to surface.
  "swello-intent-recovery": "publish",
  "swello-status-sync": "housekeeping",
};
