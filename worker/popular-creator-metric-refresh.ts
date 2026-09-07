/**
 * Popular-creator metric refresh worker — post-mortem #4 codex revision.
 *
 * Why tiered (not naive daily 90-day full scan)
 * ──────────────────────────────────────────────
 * A naive "refresh every video in the last 90 days, daily" would burn
 * ~80k API calls/day on our corpus. The codex review rejected that approach
 * and proposed three tiers with progressively longer intervals + a per-run
 * cap. The math at current scale:
 *
 *   tier 1: posted < 14d, refreshed daily              ~5,000 calls
 *   tier 2: posted < 30d, refreshed every 3 days        ~3,300 calls
 *   tier 3: posted < 90d, refreshed every 7 days        ~5,700 calls
 *   --------------------------------------------------  ------------
 *                                                        ~14,000 calls/day
 *
 * Plus a hard daily cap (METRIC_REFRESH_DAILY_CAP, default 1000) per run
 * so even a corpus explosion stays inside the rate limits.
 *
 * Selection
 * ─────────
 * Each tick pulls videos where `lastMetricSyncAt < now() - tierInterval`
 * ORDER BY `lastMetricSyncAt ASC` (NULLS FIRST in PostgreSQL by default),
 * capped at METRIC_REFRESH_DAILY_CAP. Tier 1 fills the cap first, then
 * tier 2, then tier 3 — so the freshest content always gets refreshed
 * before any tier-2/3 work runs.
 *
 * Soft-retired rows (`retiredAt IS NOT NULL`) are excluded. After a creator's
 * initial full backfill, the daily-sync age-out
 * (lib/popular-creator-sync.ts) retains only the last 7 days of videos and
 * stamps `retiredAt` on the rest — so this worker re-polls far fewer videos,
 * which is what keeps the daily looter2 budget from maxing out.
 *
 * Per-video fetch
 * ───────────────
 * We use {@link fetchSingleVideo} from lib/scrape — it pulls only the
 * metric fields we care about (view/like/comment counts) plus a thumbnail.
 * Caption / mediaUrl / hook / format / embedding are LEFT ALONE — they
 * came from the original full scrape and don't need re-fetching here.
 *
 * Registered via a side-effect import from worker/index.ts so Railway
 * picks it up alongside the publish + enrich workers.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import {
  popularCreatorMetricRefreshQueue,
  type PopularCreatorMetricRefreshJobData,
} from "@/lib/queue";
import { fetchSingleVideo } from "@/lib/scrape/fetch-single-video";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { POPULAR_OR_LINKED_SELECTION_WHERE } from "@/lib/popular-creator-sync";

/** Per-run hard cap. Default 1000 — env-overridable. */
const DEFAULT_DAILY_CAP =
  Number(process.env.METRIC_REFRESH_DAILY_CAP) || 1000;
/** Pacing between per-video fetches — 500 ms keeps platform rate limits happy. */
const PER_VIDEO_DELAY_MS = 500;
/** Hard kill switch. */
const ENABLED = process.env.METRIC_REFRESH_ENABLED !== "false";

const TIER_1_DAYS = 14;
const TIER_2_DAYS = 30;
const TIER_3_DAYS = 90;
const TIER_1_INTERVAL_DAYS = 1; // refresh daily
const TIER_2_INTERVAL_DAYS = 3; // refresh every 3 days
const TIER_3_INTERVAL_DAYS = 7; // refresh every 7 days

/** Per-tier configuration used when picking the next batch of videos. */
interface Tier {
  label: 1 | 2 | 3;
  /** Videos must be posted within this many days. */
  recencyDays: number;
  /** Videos must not have been synced more recently than this many days ago. */
  intervalDays: number;
}

const TIERS: readonly Tier[] = [
  { label: 1, recencyDays: TIER_1_DAYS, intervalDays: TIER_1_INTERVAL_DAYS },
  { label: 2, recencyDays: TIER_2_DAYS, intervalDays: TIER_2_INTERVAL_DAYS },
  { label: 3, recencyDays: TIER_3_DAYS, intervalDays: TIER_3_INTERVAL_DAYS },
];

/** Pure selector — exported for unit tests. */
export interface MetricRefreshCandidate {
  id: string;
  platformVideoId: string;
  postUrl: string;
  creator: { platform: string; username: string };
}

/**
 * Pull the next batch of videos to refresh, in tier order, capped by `cap`.
 *
 * Tier 1 fills the cap first, then tier 2 with whatever's left, then tier 3.
 * Within each tier, ordered by `lastMetricSyncAt ASC` so the oldest cursor
 * is always refreshed first.
 *
 * Excludes rows that have been picked by a prior tier (deduped by id).
 */
export async function pickRefreshBatch(
  cap: number,
  now: Date = new Date(),
): Promise<{ tier: 1 | 2 | 3; videos: MetricRefreshCandidate[] }[]> {
  const out: { tier: 1 | 2 | 3; videos: MetricRefreshCandidate[] }[] = [];
  const seen = new Set<string>();
  let remaining = Math.max(0, Math.floor(cap));

  for (const tier of TIERS) {
    if (remaining <= 0) break;

    // postedAt window for THIS tier (exclusive of stricter tiers via `seen`).
    const postedAfter = new Date(
      now.getTime() - tier.recencyDays * 24 * 60 * 60 * 1000,
    );
    const refreshedBefore = new Date(
      now.getTime() - tier.intervalDays * 24 * 60 * 60 * 1000,
    );

    // Fetch up to `remaining` rows — over-fetch a bit so we can drop dupes
    // and still hit the cap. Cap the over-fetch at 2x to bound the page size.
    const take = Math.min(remaining * 2, remaining + 100);
    const rows = await prisma.publicCreatorVideo.findMany({
      where: {
        postedAt: { gte: postedAfter },
        OR: [
          { lastMetricSyncAt: null },
          { lastMetricSyncAt: { lt: refreshedBefore } },
        ],
        // PR-A item 5 — widened from `{ isPopular: true }` alone to the SAME
        // popular-or-linked predicate worker/popular-creator-daily-sync.ts
        // uses to select creators (POPULAR_OR_LINKED_SELECTION_WHERE,
        // lib/popular-creator-sync.ts): isPopular=true OR linked into at
        // least one ACTIVE (non-archived, non-master) campaign as an
        // inspiration source. Before this, a linked-but-not-popular
        // creator's videos — which lib/refresh/inspiration-read.ts serves to
        // brand-tier campaign inspiration surfaces regardless of isPopular —
        // never had their view/like/comment counts refreshed here. Reusing
        // the exported predicate (not a re-typed literal) keeps the two
        // selections from silently drifting apart.
        creator: POPULAR_OR_LINKED_SELECTION_WHERE,
        // Skip soft-retired videos. After a creator's initial full backfill,
        // the daily-sync age-out stamps `retiredAt` on rows that fell outside
        // the 7-day retention window — they drop out of the refresh set, which
        // is the whole point of the retention change (shrinks the daily
        // looter2 burn so user-triggered scrapes always have headroom).
        retiredAt: null,
      },
      orderBy: [
        // NULLS FIRST is the default in PostgreSQL for ASC — never-synced
        // rows get picked before any time-cursor row.
        { lastMetricSyncAt: "asc" },
      ],
      take,
      select: {
        id: true,
        platformVideoId: true,
        postUrl: true,
        creator: { select: { platform: true, username: true } },
      },
    });

    const picked: MetricRefreshCandidate[] = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      picked.push(row);
      if (picked.length >= remaining) break;
    }
    remaining -= picked.length;
    out.push({ tier: tier.label, videos: picked });
  }

  return out;
}

/**
 * Refresh a single video's metrics via `fetchSingleVideo`. Updates only the
 * count columns + `lastMetricSyncAt` — leaves caption/mediaUrl/enrichment
 * columns alone. Returns true on success, false on failure (logged).
 */
export async function refreshVideoMetrics(
  candidate: MetricRefreshCandidate,
): Promise<boolean> {
  try {
    // PR-A item 5 — this is a deferrable 1,000-call/day cron, not a
    // user-triggered fetch. Without an explicit tier, fetchSingleVideo's
    // Instagram path defaults to "interactive" (looter2.ts's own default),
    // letting this cron eat the 20% headroom the looter2 budget gate
    // reserves for real user scrapes. "bulk" defers at 80% instead.
    const meta = await fetchSingleVideo(candidate.postUrl, { tier: "bulk" });
    if (!meta) {
      console.warn(
        `[popular-creator-metric-refresh] No metadata returned for ${candidate.creator.platform}:${candidate.platformVideoId} (id=${candidate.id})`,
      );
      // Still bump lastMetricSyncAt so this row doesn't lock up the cursor
      // on a permanent fetch failure (e.g., deleted post). Counts stay as-is.
      await prisma.publicCreatorVideo.update({
        where: { id: candidate.id },
        data: { lastMetricSyncAt: new Date() },
      });
      return false;
    }

    await prisma.publicCreatorVideo.update({
      where: { id: candidate.id },
      data: {
        viewCount: meta.viewCount,
        likeCount: meta.likeCount,
        commentCount: meta.commentCount,
        lastMetricSyncAt: new Date(),
      },
    });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[popular-creator-metric-refresh] Failed to refresh ${candidate.creator.platform}:${candidate.platformVideoId} (id=${candidate.id}): ${msg}`,
    );
    // Bump the timestamp anyway — a persistent failure on one video must not
    // block the cursor and starve the rest of the corpus.
    await prisma.publicCreatorVideo
      .update({
        where: { id: candidate.id },
        data: { lastMetricSyncAt: new Date() },
      })
      .catch(() => {});
    return false;
  }
}

/**
 * Run one tick. Exported for tests so they can drive the loop directly
 * without going through BullMQ.
 */
export async function runMetricRefreshTick(opts?: {
  dailyCap?: number;
  now?: Date;
  /** Override delay for tests — defaults to PER_VIDEO_DELAY_MS. */
  perVideoDelayMs?: number;
}): Promise<{
  refreshed: number;
  failed: number;
  byTier: Record<1 | 2 | 3, number>;
}> {
  if (!ENABLED) {
    console.log(
      "[popular-creator-metric-refresh] Disabled via METRIC_REFRESH_ENABLED=false — skipping",
    );
    return { refreshed: 0, failed: 0, byTier: { 1: 0, 2: 0, 3: 0 } };
  }

  const cap = Math.max(opts?.dailyCap ?? DEFAULT_DAILY_CAP, 0);
  const now = opts?.now ?? new Date();
  const delayMs = opts?.perVideoDelayMs ?? PER_VIDEO_DELAY_MS;

  const batches = await pickRefreshBatch(cap, now);

  let refreshed = 0;
  let failed = 0;
  const byTier: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };

  for (const { tier, videos } of batches) {
    for (let i = 0; i < videos.length; i++) {
      const ok = await refreshVideoMetrics(videos[i]);
      if (ok) {
        refreshed++;
        byTier[tier]++;
      } else {
        failed++;
      }

      if (delayMs > 0 && i < videos.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  console.log(
    `[popular-creator-metric-refresh] tick=${now.toISOString()} cap=${cap} refreshed=${refreshed} failed=${failed} byTier=t1:${byTier[1]} t2:${byTier[2]} t3:${byTier[3]}`,
  );

  return { refreshed, failed, byTier };
}

const popularCreatorMetricRefreshWorker =
  new Worker<PopularCreatorMetricRefreshJobData>(
    "popular-creator-metric-refresh",
    withWorkerAlerts<PopularCreatorMetricRefreshJobData, unknown>(
      {
        source: ALERT_SOURCES.POPULAR_CREATOR_METRIC_REFRESH,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
      },
      async (job: Job<PopularCreatorMetricRefreshJobData>) => {
        return runMetricRefreshTick({ dailyCap: job.data.dailyCap });
      },
    ),
    {
      connection: getRedisConnection(),
      prefix: getQueuePrefix(),
      // Serial — pacing already gates how fast we hit the scrape APIs;
      // parallelism would burn through rate limits.
      concurrency: 1,
      // Worst case: 1000 videos × 500 ms pace ≈ 500 s. Stall window 30 min
      // is comfortably larger so a long tick doesn't get re-claimed.
      stalledInterval: 30 * 60 * 1000,
      maxStalledCount: 1,
    },
  );

attachWorkerEventAlerts(
  popularCreatorMetricRefreshWorker,
  ALERT_SOURCES.POPULAR_CREATOR_METRIC_REFRESH,
);

popularCreatorMetricRefreshWorker.on("completed", (job) => {
  console.log(`[popular-creator-metric-refresh] Job ${job.id} completed`);
});

popularCreatorMetricRefreshWorker.on("failed", (job, err) => {
  console.error(
    `[popular-creator-metric-refresh] Job ${job?.id} failed:`,
    err.message,
  );
});

console.log(
  "[popular-creator-metric-refresh] Ready — listening for popular-creator-metric-refresh jobs",
);

export { popularCreatorMetricRefreshWorker };
