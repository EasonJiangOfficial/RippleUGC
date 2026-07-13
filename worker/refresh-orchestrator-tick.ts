/**
 * Unified refresh orchestrator — runs auto view-sync + inspiration scrape
 * enqueue under one hourly decision + heartbeat. Legacy cron names in
 * worker/index.ts delegate here during the transition period.
 */
import type { Prisma, SiteSettings } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import { generateHashes } from "@/lib/matching/hash";
import { matchByCaption } from "@/lib/matching/caption-match";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { withCronLock } from "@/lib/cron-lock";
import { decideRefreshOrchestrator } from "@/lib/refresh-orchestrator";
import { getEffectiveOrchestratorHour } from "@/lib/refresh-orchestrator-hour";
import {
  readHeartbeat,
  writeHeartbeat,
  type ServiceHeartbeat,
} from "@/lib/worker-heartbeat";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { POPULAR_OR_LINKED_SELECTION_WHERE } from "@/lib/popular-creator-sync";
import { utcDateKey } from "@/lib/date-utc";

const ORCHESTRATOR_LOCK_TTL_MS = 55 * 60 * 1000;

export interface AutoRefreshJobResult {
  totalUsers: number;
  totalSynced: number;
  totalErrors: number;
}

async function runAutoRefreshViewsJob(
  settings: SiteSettings,
): Promise<AutoRefreshJobResult> {
  let totalUsers = 0;
  let totalSynced = 0;
  let totalErrors = 0;

  const users = await prisma.user.findMany({
    where: {
      campaigns: {
        some: {
          connectedAccounts: {
            some: {
              disconnectedAt: null,
              OR: [
                { tokenExpiresAt: { gt: new Date() } },
                { tokenExpiresAt: null },
              ],
            },
          },
        },
      },
    },
    include: {
      campaigns: {
        include: {
          connectedAccounts: {
            where: {
              disconnectedAt: null,
              OR: [
                { tokenExpiresAt: { gt: new Date() } },
                { tokenExpiresAt: null },
              ],
            },
          },
        },
      },
    },
  });

  for (const user of users) {
    totalUsers++;
    const syncedAccountIds = new Set<string>();

    for (const campaign of user.campaigns) {
      for (const account of campaign.connectedAccounts) {
        if (syncedAccountIds.has(account.id)) continue;
        syncedAccountIds.add(account.id);

        const label = `${account.platform} @${account.username}`;
        try {
          const result = await syncPostsForAccount(account, {
            viewFreezeDays: settings.viewFreezeDays,
          });
          totalSynced += result.synced;
          if (result.errors > 0) totalErrors += result.errors;
          await new Promise((r) => setTimeout(r, 2000));
        } catch (err) {
          totalErrors++;
          console.error(`[refresh-orchestrator] Error syncing ${label}:`, err);
        }
      }
    }

    try {
      await generateHashes(user.id);
    } catch (e) {
      console.error("[refresh-orchestrator] Hash generation error:", e);
    }
    try {
      await matchByCaption(user.id);
    } catch (e) {
      console.error("[refresh-orchestrator] Caption match error:", e);
    }
    try {
      await linkFromScheduledPosts(user.id);
    } catch (e) {
      console.error("[refresh-orchestrator] Scheduled post linking error:", e);
    }

    await new Promise((r) => setTimeout(r, 3000));
  }

  return { totalUsers, totalSynced, totalErrors };
}

/**
 * ROTATION SCOPE — strays only (PR-A item 1).
 *
 * This tick used to select every non-YOUTUBE PublicCreator, oldest
 * `lastScrapedAt` first. That double-scraped every isPopular / campaign-
 * linked creator once the rotation cap allowed it — those are ALREADY
 * covered daily by worker/popular-creator-daily-sync.ts (see
 * POPULAR_OR_LINKED_SELECTION_WHERE), so this tick's job is now the
 * complement: rotate through the "stray" creators (neither popular nor
 * linked into an active campaign) that daily-sync never touches.
 *
 * The NOT(OR[...]) below reuses POPULAR_OR_LINKED_SELECTION_WHERE.OR
 * directly (the SAME exported array daily-sync's own selection uses) so the
 * two selections can never silently drift apart — see
 * lib/popular-creator-sync.ts for the underlying predicates
 * (ELIGIBLE_CAMPAIGN_LINK_WHERE / CAMPAIGN_LINKED_INSPIRATION_WHERE).
 *
 * FACEBOOK is also excluded here (in addition to YOUTUBE) — neither
 * platform has a working per-account scraper (see the unsupported-platform
 * branch in lib/scrape/refresh-public-creator.ts), so selecting them just
 * burns rotation slots on creators that always no-op. Item 2 of this PR
 * additionally stamps lastScrapedAt on that no-op path so any FACEBOOK rows
 * that slip through some other selection path still rotate out instead of
 * sorting oldest-first forever.
 */
export const STRAY_ROTATION_WHERE: Prisma.PublicCreatorWhereInput = {
  platform: { notIn: ["YOUTUBE", "FACEBOOK"] },
  NOT: { OR: POPULAR_OR_LINKED_SELECTION_WHERE.OR },
};

/** Exported for tests — otherwise only called from runRefreshOrchestratorTick. */
export async function runInspirationRefreshJob(
  settings: SiteSettings,
): Promise<number> {
  const { scrapeQueue } = await import("@/lib/queue");
  const cap = settings.inspirationMaxScrapePerRun;
  const creators = await prisma.publicCreator.findMany({
    where: STRAY_ROTATION_WHERE,
    orderBy: { lastScrapedAt: "asc" },
    take: cap,
    select: { id: true, username: true, platform: true },
  });

  // Date-keyed jobId (PR-A item 7): a UTC date key instead of Date.now() so
  // BullMQ's jobId dedupe actually dedupes a same-day re-fired tick (e.g. a
  // catch-up run after a missed hourly tick) against an already-queued job
  // for the same creator. If the queue's removeOnComplete setting keeps
  // completed jobs around for the day, a same-day re-fire becomes a no-op —
  // that is the DESIRED semantics here (never double-queue the same creator
  // on the same UTC day), not a bug.
  const dateKey = utcDateKey(new Date());
  for (const creator of creators) {
    await scrapeQueue.add(
      `daily-${creator.id}`,
      { creatorId: creator.id },
      { jobId: `daily-${creator.id}-${dateKey}` },
    );
  }

  // Saturation signal: the cap was fully consumed this run — there MAY be
  // stray creators still waiting behind it. Fire a WARN once (per tick) so
  // an operator notices the rotation cap (SiteSettings.inspirationMaxScrapePerRun)
  // needs raising, rather than the backlog silently growing forever behind a
  // cap that can never fully drain it. A cheap count query (same where, no
  // take) gives the exact remaining-uncovered number for the alert message.
  //
  // verifier round 1, item 8 (correctness F3) — `creators.length === cap`
  // alone is NOT saturation: when the total stray pool is EXACTLY equal to
  // the cap (every stray got covered this tick, nothing left behind), the
  // old code still fired the alert with a misleading "0 stray creator(s)
  // not covered" message. The alert must reflect reality: only fire when
  // there is a real backlog (`remaining > 0`), i.e. the count query strictly
  // exceeds what this tick already queued.
  if (cap > 0 && creators.length === cap) {
    try {
      const totalStrays = await prisma.publicCreator.count({
        where: STRAY_ROTATION_WHERE,
      });
      const remaining = Math.max(0, totalStrays - creators.length);
      if (remaining > 0) {
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
          code: ALERT_CODES.INSPIRATION_ROTATION_SATURATED,
          message:
            `Inspiration rotation saturated: cap=${cap} reached this tick, ` +
            `${remaining} stray creator(s) not covered. Raise ` +
            `SiteSettings.inspirationMaxScrapePerRun if this persists.`,
          context: { cap, totalStrays, remaining },
        });
      }
    } catch (err) {
      // The saturation alert is observability, not correctness — never let a
      // count-query hiccup break the tick that already queued its creators.
      console.warn(
        "[refresh-orchestrator] Failed to compute/record rotation-saturation alert:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return creators.length;
}

async function writeOrchestratorHeartbeat(
  hb: Omit<ServiceHeartbeat, "service">,
): Promise<void> {
  await writeHeartbeat({ service: "refresh-orchestrator", ...hb });
}

/** Legacy heartbeats kept during cron-name transition for admin observability. */
async function mirrorLegacyHeartbeats(
  jobs: { autoRefresh: boolean; inspirationRefresh: boolean },
  autoResult: AutoRefreshJobResult | null,
  inspirationQueued: number | null,
  durationMs: number,
): Promise<void> {
  if (jobs.autoRefresh && autoResult) {
    const msg = `${autoResult.totalUsers} users, ${autoResult.totalSynced} posts synced, ${autoResult.totalErrors} errors`;
    const status =
      autoResult.totalSynced === 0 && autoResult.totalErrors > 0
        ? "error"
        : "ok";
    await writeHeartbeat({
      service: "auto-refresh-views",
      status,
      lastRunAt: new Date().toISOString(),
      lastDurationMs: durationMs,
      message: msg,
    });
  }

  if (jobs.inspirationRefresh && inspirationQueued != null) {
    await writeHeartbeat({
      service: "inspiration-scraper",
      status: "ok",
      lastRunAt: new Date().toISOString(),
      message: `Queued ${inspirationQueued} creators for scraping`,
    });
  }
}

/**
 * Single hourly refresh orchestrator body. Gated by a dedicated Redis lock so
 * legacy cron names can delegate here without double-running the same day.
 */
export async function runRefreshOrchestratorTick(): Promise<void> {
  const { ran } = await withCronLock(
    "refresh-orchestrator",
    ORCHESTRATOR_LOCK_TTL_MS,
    async () => {
      const start = Date.now();
      let autoResult: AutoRefreshJobResult | null = null;
      let inspirationQueued: number | null = null;

      try {
        const { getSiteSettings } = await import("@/lib/site-settings");
        const settings = await getSiteSettings();

        let lastRunAt: Date | null = null;
        try {
          const lastHb = await readHeartbeat("refresh-orchestrator");
          lastRunAt = lastHb ? new Date(lastHb.lastRunAt) : null;
        } catch (e) {
          console.warn(
            "[refresh-orchestrator] Could not read heartbeat — assuming not run today:",
            e,
          );
        }

        const orchestratorHour = getEffectiveOrchestratorHour(settings);
        const decision = decideRefreshOrchestrator({
          autoRefreshEnabled: settings.autoRefreshEnabled,
          inspirationAutoRefresh: settings.inspirationAutoRefresh,
          orchestratorHour,
          now: new Date(),
          lastRunAt,
        });

        if (!decision.run) return;

        if (decision.reason === "catchup") {
          console.log(
            `[refresh-orchestrator] Catch-up — the ${orchestratorHour}:00 UTC tick was missed today; running now.`,
          );
        }

        const parts: string[] = [];

        if (decision.jobs.autoRefresh) {
          console.log(
            "[refresh-orchestrator] Starting daily view refresh for all users...",
          );
          autoResult = await runAutoRefreshViewsJob(settings);
          parts.push(
            `auto: ${autoResult.totalUsers} users, ${autoResult.totalSynced} synced, ${autoResult.totalErrors} errors`,
          );
        }

        if (decision.jobs.inspirationRefresh) {
          console.log(
            "[refresh-orchestrator] Queuing daily public creator inspiration refresh...",
          );
          inspirationQueued = await runInspirationRefreshJob(settings);
          parts.push(`inspiration: queued ${inspirationQueued} creators`);
          console.log(
            `[refresh-orchestrator] Queued ${inspirationQueued} creators for scraping`,
          );
        }

        const durationMs = Date.now() - start;
        const msg = parts.join("; ") || "no jobs enabled";
        const status =
          autoResult != null &&
          autoResult.totalSynced === 0 &&
          autoResult.totalErrors > 0
            ? "error"
            : "ok";

        await writeOrchestratorHeartbeat({
          status,
          lastRunAt: new Date().toISOString(),
          lastDurationMs: durationMs,
          message: msg,
        });
        await mirrorLegacyHeartbeats(
          decision.jobs,
          autoResult,
          inspirationQueued,
          durationMs,
        );
      } catch (err) {
        console.error("[refresh-orchestrator] Tick error:", err);
        const detail = err instanceof Error ? err.message : "Unknown error";
        const failMsg = autoResult
          ? `failed after auto ${autoResult.totalUsers} users, ${autoResult.totalSynced} synced: ${detail}`
          : detail;
        await writeOrchestratorHeartbeat({
          status: "error",
          lastRunAt: new Date().toISOString(),
          lastDurationMs: Date.now() - start,
          message: failMsg,
        });
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.CRON_INSPIRATION_REFRESH,
          code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
          message: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    },
  );

  if (!ran) {
    console.log(
      '[cron-lock] "refresh-orchestrator" held by another replica — skipping',
    );
  }
}
