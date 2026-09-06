/**
 * Popular-creator daily sync worker — research-agent overhaul follow-up.
 *
 * A BullMQ repeatable job ticks every 24h (see SYNC_INTERVAL_MS), walks every
 * PublicCreator flagged isPopular = true, and runs an incremental scrape via
 * {@link syncCreator}. Newly-inserted PublicCreatorVideo ids are pushed into
 * popularCreatorEnrichQueue so they get transcribed + embedded promptly
 * instead of waiting for the enrich worker's 15-minute tick to discover them.
 *
 * Owner decision (2026-07-11): the daily script-drop pipeline needs
 * popular-creator metadata that's fresh every day, not every ~3 days — so
 * the tick cadence moved back to 24h. The looter2 bulk-tier budget gate
 * (lib/scrape/looter2-budget.ts) still protects interactive/user-triggered
 * scrapes: bulk-tier calls (this worker included) defer once today's spend
 * hits 80% of the daily limit, and any creators skipped that way are simply
 * picked up on the NEXT tick, never-scraped-then-oldest-`lastScrapedAt`-first
 * (see the Looter2BudgetExhaustedError handling below — NULLS FIRST so a
 * budget-exhaustion `break` can never permanently strand a never-scraped
 * creator behind the already-scraped pool). Owner is raising the RapidAPI
 * Instagram plan limit if the ~3x call-volume increase from daily (vs.
 * every-3-days) needs more daily/monthly headroom.
 *
 * The first sync of a creator is a FULL backfill; every sync after that uses
 * a 7-day window and soft-retires older rows so the metric-refresh worker
 * re-polls far fewer videos — keeping the bulk-tier looter2 burn well under
 * the daily budget so user-triggered scrapes always have headroom.
 *
 * Why this exists separately from scrapeQueue:
 *   - scrapeQueue's refreshPublicCreator runs the full IG fallback chain
 *     (web API → RapidAPI → Graph API), burning ~3 API calls per refresh
 *     even on healthy accounts.
 *   - This worker uses a single direct call per creator (the canonical
 *     RapidAPI path for IG, yt-dlp for TikTok) and a 2-second pace, so
 *     the daily run costs ~PER_CREATOR_VIDEO_LIMIT × creators API calls
 *     total — well under any platform rate-limit.
 *
 * Idempotency: every video write goes through the
 * (creatorId, platformVideoId) unique constraint via upsert(), so
 * re-running mid-tick produces zero duplicate rows. The enrich worker's
 * own `enrichedAt IS NULL` filter prevents double ASR calls even
 * if we over-enqueue here. Runs alongside the existing scrapeQueue cron
 * — they target different creators (scrapeQueue cron syncs ALL public
 * creators by oldest-first; this worker only syncs popular ones, more
 * frequently and with enrichment trigger).
 *
 * Registered via a side-effect import from worker/index.ts so Railway
 * picks it up alongside the publish + enrich workers.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import {
  popularCreatorDailySyncQueue,
  popularCreatorEnrichQueue,
  type PopularCreatorDailySyncJobData,
} from "@/lib/queue";
import { HANDLE_ALIVE_WHERE } from "@/lib/inspiration/handle-dead-state";
import {
  syncCreator,
  POPULAR_OR_LINKED_SELECTION_WHERE,
} from "@/lib/popular-creator-sync";
import { reconcileConnectedAccountsIntoPopularCreators } from "@/lib/inspiration/connected-account-popular-sync";
import { reconcileAutoPopularity } from "@/lib/inspiration/auto-popularity-reconcile";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { upsertEnrichmentBatch } from "@/lib/inspiration/enrichment-batch-run";
import { utcDateKey } from "@/lib/date-utc";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { withCronLock } from "@/lib/cron-lock";
import { keepRegistered } from "./repeatable-registration";

/**
 * How often the repeatable sync job ticks. Default every 24h (owner decision,
 * 2026-07-11): the daily script-drop pipeline needs popular-creator metadata
 * refreshed daily, not every ~3 days. This does re-scrape the same 7-day
 * overlap window more often, which raises the bulk-tier looter2 call volume
 * roughly 3x versus the old cadence — but the budget gate
 * (lib/scrape/looter2-budget.ts) still defers bulk-tier calls at 80% of the
 * daily limit so user-triggered "interactive" scrapes keep headroom, and any
 * deferred creators are simply picked up on the next tick, oldest-first
 * (orderBy lastScrapedAt asc). Env-overridable via
 * POPULAR_CREATOR_SYNC_INTERVAL_MS.
 */
const SYNC_INTERVAL_MS =
  Number(process.env.POPULAR_CREATOR_SYNC_INTERVAL_MS) ||
  24 * 60 * 60 * 1000;
/** Cap on videos pulled per creator per tick — bounds API spend. */
const PER_CREATOR_VIDEO_LIMIT = 20;
/**
 * Re-scrape this many days of recent videos to catch view-count drift. Tracks
 * the 7-day retention window: subsequent syncs only keep the last 7 days
 * active, so re-scraping a wider overlap would just re-touch rows the age-out
 * is about to retire. (The INITIAL sync of a creator ignores this and pulls
 * the full history — see lib/popular-creator-sync.ts::syncCreator.)
 */
const OVERLAP_DAYS = 7;
/** Spacing between per-creator scrapes — avoids platform rate limits. */
const PER_CREATOR_DELAY_MS = 2000;
/** Hard kill switch — set to "false" to disable the daily run entirely. */
const ENABLED = process.env.POPULAR_CREATOR_SYNC_ENABLED !== "false";

/**
 * Process one tick. Exported only for tests that drive the loop directly;
 * production callers go through the BullMQ worker.
 */
async function runDailySync(
  scopedCreatorId?: string,
): Promise<{
  creatorsSynced: number;
  newVideos: number;
  updatedVideos: number;
  /** Rows soft-retired by the 7-day age-out across all creators this tick. */
  retiredVideos: number;
  errors: number;
  /** Creators NOT attempted because the looter2 daily budget ran out. */
  deferred: number;
  /**
   * Net-new PublicCreator rows the connected-account reconciler created THIS
   * tick (the scrape-volume delta from owner ruling 2026-07-23 — "every
   * connected account joins the corpus"). 0 on a scoped (admin single-creator)
   * run, which skips the reconciler entirely (see below).
   */
  reconciledCreated: number;
  /**
   * Rows the DB-only popularity reconcile flipped isPopular false → true this
   * tick (owner ruling 2026-07-26 — external creators auto-promote at the
   * same >=10k bar). 0 on a scoped (admin single-creator) run, which skips
   * the reconcile entirely.
   */
  autoPromoted: number;
}> {
  if (!ENABLED) {
    console.log(
      "[popular-creator-daily-sync] Disabled via POPULAR_CREATOR_SYNC_ENABLED=false — skipping tick",
    );
    return {
      creatorsSynced: 0,
      newVideos: 0,
      updatedVideos: 0,
      retiredVideos: 0,
      errors: 0,
      deferred: 0,
      reconciledCreated: 0,
      autoPromoted: 0,
    };
  }

  // Connected-account → popular-creators reconciliation (owner ruling
  // 2026-07-23) runs FIRST, reusing this tick's cadence — see
  // lib/inspiration/connected-account-popular-sync.ts. This is deliberately
  // NOT a separate BullMQ queue/worker: the selection query right below
  // (POPULAR_OR_LINKED_SELECTION_WHERE) already matches newly-reconciled
  // `source: PLATFORM, autoActive: true` rows, so running the reconciler
  // in-line, in the SAME tick, BEFORE that query means a freshly-connected
  // account is eligible for its first scrape in this very tick rather than
  // waiting for a second, independently-scheduled job to catch up. Also
  // doubles as the one-time backfill for every pre-existing ConnectedAccount
  // (idempotent — ordinary re-runs after the first tick are no-ops for
  // already-reconciled rows). Skipped on a scoped (admin single-creator)
  // run — scanning every ConnectedAccount on a manual single-creator
  // re-scrape trigger would be pure waste. Best-effort: a reconciler hiccup
  // must never block the scrape tick that follows it.
  let reconciledCreated = 0;
  if (!scopedCreatorId) {
    try {
      const reconciled = await reconcileConnectedAccountsIntoPopularCreators();
      reconciledCreated = reconciled.created;
      console.log(
        `[popular-creator-daily-sync] reconcile: scanned=${reconciled.scannedAccounts} ` +
          `created=${reconciled.created} updated=${reconciled.updated} ` +
          `skipped_admin_owned=${reconciled.skippedAdminOwned} churned=${reconciled.churned} ` +
          `nicheless=${reconciled.nicheless}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[popular-creator-daily-sync] connected-account reconcile failed (tick continues): ${msg}`,
      );
    }
  }

  // DB-only popularity reconcile (owner ruling 2026-07-26). Runs AFTER the
  // connected-account reconciler (so rows it just created are included) and
  // BEFORE the selection query below (so anything promoted here joins the
  // isPopular arm of POPULAR_OR_LINKED_SELECTION_WHERE in this very tick,
  // exactly like the reconciler's own ordering rationale above).
  //
  // This is what actually promotes the admin-curated "External creators"
  // corpus. Fixing deriveAutoIsPopular's `source !== "PLATFORM"` bail alone
  // could not: the derivation only ever runs as a side effect of a scrape,
  // and a not-popular, not-campaign-linked ADMIN row is in NONE of the three
  // selection arms below — only the capped hourly stray rotation would ever
  // reach it, days later, at the cost of a paid scrape per creator to
  // rediscover view counts already in our own database. It also self-heals
  // the `maxVideoViews` drift that worker/popular-creator-metric-refresh.ts
  // leaves behind. Costs zero external API calls — see
  // lib/inspiration/auto-popularity-reconcile.ts.
  //
  // Skipped on a scoped (admin single-creator) run for the same reason the
  // connected-account reconciler is: a whole-corpus sweep on a manual
  // one-creator re-scrape trigger is pure waste, and that creator's own
  // derivation is recomputed by syncCreator below anyway. Best-effort — a
  // reconcile hiccup must never block the scrape tick that follows it.
  let autoPromoted = 0;
  if (!scopedCreatorId) {
    try {
      const popularity = await reconcileAutoPopularity();
      autoPromoted = popularity.promoted;
      console.log(
        `[popular-creator-daily-sync] popularity reconcile: scanned=${popularity.scanned} ` +
          `updated=${popularity.updated} views_corrected=${popularity.viewsCorrected} ` +
          `promoted=${popularity.promoted} demoted=${popularity.demoted}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[popular-creator-daily-sync] popularity reconcile failed (tick continues): ${msg}`,
      );
    }
  }

  // Coverage note (freshness for campaign-linked inspiration sources): the
  // tick's target set is every PublicCreator that is EITHER admin-flagged
  // isPopular=true OR linked into at least one ACTIVE campaign as an
  // inspiration source (PublicCreator → refreshTargets → RefreshTarget →
  // campaignLinks → CampaignRefreshLink → campaign; "active" = not
  // soft-archived, not a master/template campaign). This predicate is
  // DELIBERATELY PLAN-AGNOSTIC — see ELIGIBLE_CAMPAIGN_LINK_WHERE's doc
  // comment in lib/popular-creator-sync.ts for why (today's campaign-linked
  // creators serve brand-tier inspiration surfaces). A
  // soft-archived/master campaign keeps its CampaignRefreshLink row alive
  // (only a hard delete cascades), so a naive "linked to ANY campaign" check
  // would daily-scrape creators whose only link is dead weight. See
  // POPULAR_OR_LINKED_SELECTION_WHERE + ELIGIBLE_CAMPAIGN_LINK_WHERE in
  // lib/popular-creator-sync.ts — THE SAME exported object also backs
  // syncCreator's own guard, so the two can never drift apart. That shape
  // also excludes YOUTUBE/FACEBOOK at the where-level: syncCreator skips
  // both anyway, so this just stops re-selecting + re-pacing (2s/creator)
  // through creators that can never do anything but skip — a pure
  // efficiency change, behavior-preserving for those creators.
  //
  // The scoped (admin manual-trigger) branch below intentionally stays
  // isPopular-only: its caller (app/api/admin/inspiration/
  // sync-popular-creators/route.ts) validates the target is isPopular
  // up-front and 400s otherwise ("Toggle the popular flag first"), so
  // widening this branch would silently disagree with that caller's own
  // contract. See CONCERNS in the PR description.
  // NULLS FIRST (not Postgres's ASC default of NULLS LAST): a never-scraped
  // creator must sort ahead of one scraped a moment ago, or a budget-exhausted
  // `break` below (see the deferred/Looter2BudgetExhaustedError handling)
  // permanently strands it behind the already-scraped pool — the same
  // rotation-starvation defect #1102 fixed in worker/refresh-orchestrator-
  // tick.ts, reproduced here because this tick has its own independent
  // selection query.
  const creators = scopedCreatorId
    ? await prisma.publicCreator.findMany({
        where: { id: scopedCreatorId, isPopular: true, ...HANDLE_ALIVE_WHERE },
        select: { id: true, username: true, platform: true },
      })
    : await prisma.publicCreator.findMany({
        where: POPULAR_OR_LINKED_SELECTION_WHERE,
        orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
        select: { id: true, username: true, platform: true },
      });

  if (creators.length === 0) {
    console.log(
      `[popular-creator-daily-sync] tick=${new Date().toISOString()} creators_synced=0 new_videos=0 errors=0 (no popular/campaign-linked creators${
        scopedCreatorId ? ` matching id=${scopedCreatorId}` : ""
      })`,
    );
    return {
      creatorsSynced: 0,
      newVideos: 0,
      updatedVideos: 0,
      retiredVideos: 0,
      errors: 0,
      deferred: 0,
      reconciledCreated,
      autoPromoted,
    };
  }

  let creatorsSynced = 0;
  let newVideos = 0;
  let updatedVideos = 0;
  let retiredVideos = 0;
  let errors = 0;
  let deferred = 0;
  const newVideoIds: string[] = [];

  for (let i = 0; i < creators.length; i++) {
    const creator = creators[i];
    try {
      const result = await syncCreator(creator.id, {
        overlapDays: OVERLAP_DAYS,
        videoLimit: PER_CREATOR_VIDEO_LIMIT,
      });

      if (result.skipped) {
        // YouTube / not-popular / not-found — counts as neither synced nor
        // errored; just logged so the operator can spot dropped creators.
        console.log(
          `[popular-creator-daily-sync] @${creator.username} (${creator.platform}): skipped (${result.skipReason})`,
        );
      } else if (result.error) {
        errors++;
        // syncCreator already persisted scrapeError on the creator row.
        console.warn(
          `[popular-creator-daily-sync] @${creator.username} (${creator.platform}): scrape error — ${result.error}`,
        );
      } else {
        creatorsSynced++;
        newVideos += result.newVideoCount;
        updatedVideos += result.updatedVideoCount;
        retiredVideos += result.retiredVideoCount;
        newVideoIds.push(...result.newVideoIds);
        console.log(
          `[popular-creator-daily-sync] @${creator.username} (${creator.platform}): ` +
            `${result.initialSync ? "INITIAL full backfill " : ""}new=${result.newVideoCount} ` +
            `updated=${result.updatedVideoCount} retired=${result.retiredVideoCount}`,
        );
      }
    } catch (err) {
      // Looter2 daily budget exhausted (bulk tier blocks at 80% of the
      // day's call budget): STOP the tick instead of re-hitting the gate
      // once per remaining creator. The deferred creators are simply
      // picked up by tomorrow's tick (orderBy lastScrapedAt asc NULLS FIRST
      // puts never-scraped creators first, then oldest-scraped). The
      // once-per-day admin alert is fired by the gate itself
      // (lib/scrape/looter2-budget.ts), not here.
      if (err instanceof Looter2BudgetExhaustedError) {
        deferred = creators.length - i;
        console.warn(
          `[popular-creator-daily-sync] ${err.message} — stopping tick; ` +
            `${deferred} creator(s) deferred to the next tick`,
        );
        break;
      }
      // syncCreator should otherwise never throw (its own catch wraps
      // everything), but a defensive net here means one creator's surprise
      // bug can't sink the whole tick.
      errors++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[popular-creator-daily-sync] @${creator.username} (${creator.platform}): unexpected exception — ${msg}`,
      );
    }

    if (i < creators.length - 1) {
      await new Promise((r) => setTimeout(r, PER_CREATOR_DELAY_MS));
    }
  }

  // Enqueue same-day enrichment for the freshly-inserted videos. The
  // enrich worker also filters by enrichedAt IS NULL, so even if a video
  // somehow got enqueued twice (a previous tick's straggler + this tick),
  // no duplicate ASR call ever fires.
  if (newVideoIds.length > 0) {
    // ── Post-mortem #8 codex revision: register today's batch BEFORE
    // enqueueing the enrich jobs, so when the enrich worker later checks
    // "is the batch complete?", it has the right expected count even on a
    // fast-completing job.
    //
    // The batch row is keyed by date string (YYYY-MM-DD UTC). Multiple
    // daily-sync ticks within the same day (e.g. an admin manual trigger
    // after the cron) MERGE into the same row by appending the new IDs to
    // expectedVideoIds. The format-discovery trigger fires once when
    // completed + terminal >= expected.
    try {
      await upsertEnrichmentBatch(newVideoIds);
    } catch (err) {
      // Don't fail the whole tick on a batch-record hiccup — the enrich
      // worker can fall back to its standalone 15-min poll for these.
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[popular-creator-daily-sync] Failed to upsert EnrichmentBatchRun for ${newVideoIds.length} new videos: ${msg} — chain trigger may not fire today`,
      );
    }

    try {
      // PR-A item 7 — a UTC date key instead of Date.now() so BullMQ's
      // jobId dedupe actually dedupes a same-day re-fired tick. A second
      // same-UTC-day daily-sync run (e.g. an admin manual trigger after the
      // cron already ran) would collide on this jobId and no-op — that IS
      // the desired semantics for THIS queue: the recurring 15-min enrich
      // poll (worker/popular-creator-enrich.ts) already covers every
      // isPopular/campaign-linked creator's un-enriched videos as a safety
      // net (this worker's selection, POPULAR_OR_LINKED_SELECTION_WHERE,
      // never includes stray creators), so a no-op'd duplicate enqueue here
      // just means "the next 15-min poll picks it up instead" rather than a
      // dropped video.
      const dateKey = utcDateKey(new Date());
      await popularCreatorEnrichQueue.add(
        "daily-sync-enrich",
        { videoIds: newVideoIds },
        { jobId: `daily-sync-enrich-${dateKey}` },
      );
      console.log(
        `[popular-creator-daily-sync] Enqueued ${newVideoIds.length} new video(s) for same-day enrichment`,
      );
    } catch (err) {
      // Don't fail the whole tick on a queue hiccup — the 15-min enrich
      // worker will still pick these up via its own poll.
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[popular-creator-daily-sync] Failed to enqueue enrichment for ${newVideoIds.length} new videos: ${msg} — they'll be picked up by the next enrich poll`,
      );
    }
  }

  console.log(
    `[popular-creator-daily-sync] tick=${new Date().toISOString()} creators_synced=${creatorsSynced} new_videos=${newVideos} updated_videos=${updatedVideos} retired_videos=${retiredVideos} errors=${errors} deferred=${deferred} reconciled_created=${reconciledCreated} auto_promoted=${autoPromoted}`,
  );

  return {
    creatorsSynced,
    newVideos,
    updatedVideos,
    retiredVideos,
    errors,
    deferred,
    reconciledCreated,
    autoPromoted,
  };
}

const popularCreatorDailySyncWorker = new Worker<PopularCreatorDailySyncJobData>(
  "popular-creator-daily-sync",
  async (job: Job<PopularCreatorDailySyncJobData>) => {
    return runDailySync(job.data.creatorId);
  },
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    // Serial — the per-creator 2-second pacing already gates how fast we
    // hit the scrape APIs; running two of these in parallel would burn
    // through rate limits.
    concurrency: 1,
    // The tick population is no longer a fixed ~44 (39 isPopular + minimal
    // overlap) now that the selection also covers creators linked into at
    // least one ACTIVE campaign as an inspiration source (see
    // POPULAR_OR_LINKED_SELECTION_WHERE in lib/popular-creator-sync.ts) — it
    // will grow/shrink as campaigns get created, archived, or converted to
    // masters. What actually protects a long-running tick from being
    // reclaimed isn't this fixed stalledInterval math — it's BullMQ's own
    // lock auto-renewal (the Worker renews its job lock on an interval while
    // actively processing, well before lockDuration expires), which keeps an
    // in-progress job's lock alive regardless of how long the tick runs.
    // stalledInterval only controls how often BullMQ checks for jobs whose
    // lock WASN'T renewed (a crashed/hung worker), so it's kept generous
    // here mainly to avoid false-positive stall detection during the
    // per-creator 2s pacing, not as a ceiling on total tick duration.
    stalledInterval: 30 * 60 * 1000,
    maxStalledCount: 1,
  },
);

popularCreatorDailySyncWorker.on("completed", (job) => {
  console.log(`[popular-creator-daily-sync] Job ${job.id} completed`);
});

popularCreatorDailySyncWorker.on("failed", (job, err) => {
  console.error(
    `[popular-creator-daily-sync] Job ${job?.id} failed:`,
    err.message,
  );
});

// Register the repeatable daily tick — clear stale schedulers first so a
// changed interval (env var bump) takes effect on next deploy.
// ⛔ SINGLE-FLIGHT, AND REMOVE ONLY WHAT IS STALE.
//
// This was remove-ALL-then-add, unlocked, at module load. Two replicas booting
// 200 ms apart both ran it; if the second died between the remove and the add
// (a rolling deploy, an OOM, a SIGKILL) the queue was left with ZERO
// repeatables, enrichment silently stopped until the next boot, and NOTHING
// alerted — the heartbeats for these lanes are written by the enrich crons
// themselves, so the gap erases its own signal.
//
// The rule worker/index.ts's `drive-watch-register` already states and follows:
// registration is single-flight across replicas (a cron lock), it removes only
// repeatables of THIS job name whose interval no longer matches, and it does
// not re-add when a correct one already exists.
// ⛳ EXPORTED, NOT `void`ed (2026-09-06) — the same change made to
// worker/trend-ingest.ts, for the same measured reason. This promise settles
// AFTER a test that imports this module has finished, and its console.log then
// fires into a closing worker:
//
//   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
//   "onUserConsoleLog" was pending
//
// — ZERO failed tests and exit 1. The post-merge canary calls that `teardown`
// and does not page, but the push gate decides on the child's real exit code
// (correctly — its whole premise is that proof cannot come from parsed text),
// so a push is REFUSED for a run in which nothing failed. Measured here as
// `Tests 42858 passed | 0 failed` -> `test-gate: RED`.
//
// Production is unchanged: same tick, same lock, same catch. The export only
// gives a test something to await.
//
// ⛳ THE STANDING GAP IS CLOSED (2026-09-06, QA A8): `keepRegistered` re-runs
// this registration every 15 minutes for the life of the process. It used to
// run ONCE at module load with nothing to retry it, and `withCronLock` fails
// CLOSED on a Redis error (it warns and returns `{ ran: false }` WITHOUT
// throwing, so the old `.catch` never fired either) — so a Redis blip during
// boot left this queue with zero repeatables until the next deploy, silently.
// The body below is single-flight, remove-only-stale and a no-op when a
// correct repeatable exists, so re-running it is free.
export const popularCreatorDailySyncRepeatableRegistration = keepRegistered("popular-creator-daily-sync", () => withCronLock(
  "popular-creator-daily-sync-repeatable-register",
  5 * 60 * 1000,
  async () => {
  if (!ENABLED) {
    console.log(
      "[popular-creator-daily-sync] Disabled — skipping repeatable job registration",
    );
    return;
  }
  const repeatables = await popularCreatorDailySyncQueue.getRepeatableJobs();
  const mine = repeatables.filter((r) => r.name === "daily-tick");
  for (const r of mine) {
    if (Number(r.every) !== SYNC_INTERVAL_MS) {
      await popularCreatorDailySyncQueue.removeRepeatableByKey(r.key);
    }
  }
  if (mine.some((r) => Number(r.every) === SYNC_INTERVAL_MS)) {
    console.log(
      "[popular-creator-daily-sync] Repeatable daily sync already registered — leaving in place",
    );
    return;
  }
  await popularCreatorDailySyncQueue.add(
    "daily-tick",
    {},
    {
      repeat: { every: SYNC_INTERVAL_MS },
      jobId: "popular-creator-daily-sync-tick",
    },
  );
  console.log(
    `[popular-creator-daily-sync] Repeatable daily sync registered (every ${Math.round(
      SYNC_INTERVAL_MS / 60_000,
    )} min)`,
  );
}));

console.log(
  "[popular-creator-daily-sync] Ready — listening for popular-creator-daily-sync jobs",
);

export { popularCreatorDailySyncWorker, runDailySync };
