/**
 * Automatic enrichment nudge for `TrendVideo` — the niche-ingest half of
 * "from any source".
 *
 * ## Why this is a NUDGE and not a per-video enqueue
 *
 * `TrendEnrichJobData` is `{ batchSize? }` — `trendEnrichQueue` has no
 * `videoIds` branch, unlike `popularCreatorEnrichQueue`. It does not need one:
 * `worker/trend-enrich.ts`'s claim selector is **unscoped** (`enrichedAt: null,
 * unEnrichable: false`, plus the `asrDeferredUntil` gate) — every TrendVideo
 * ever created is already in scope. TrendVideo's gap was therefore never
 * correctness, only up to 15 minutes of latency waiting for the repeatable
 * tick.
 *
 * Adding a `videoIds` branch to the trend worker to close a latency-only gap
 * would be a schema+worker change for no correctness gain, so this file does
 * the same thing the admin "Seed Trend index" route has always done
 * (`app/api/admin/inspiration/seed-trend-from-creators/route.ts`): fire one
 * empty-payload job that makes the existing batch worker run NOW.
 *
 * ## Why the jobId is time-bucketed rather than content-hashed
 *
 * A nudge carries no payload, so there is no content to hash. What must be
 * bounded is FREQUENCY: `ingestNiche` runs per niche on an hourly fan-out, and
 * a future higher-frequency caller must not be able to turn "new rows landed"
 * into a nudge storm. Bucketing the id at {@link TREND_NUDGE_BUCKET_MS} caps
 * this at **one nudge per niche per bucket**, no matter how many times it is
 * called — the same cooldown-width-bucket trick `videoMirrorJobId` uses, and
 * for the same BullMQ reason (an existing jobId is a silent no-op, so within a
 * bucket the duplicates collapse, and at the bucket boundary the key rotates
 * so the path can never wedge).
 */
import { trendEnrichQueue } from "@/lib/queue";
import { raceEnqueue } from "@/lib/inspiration/auto-enrich-policy";

/**
 * Nudge de-duplication window.
 *
 * Set to the trend-enrich worker's DEFAULT repeatable interval (15 min,
 * `TREND_ENRICH_INTERVAL_MS` in `worker/trend-enrich.ts`), which makes the
 * nudge exactly "don't wait for the next tick" and never "run the batch worker
 * more often than it would have run anyway".
 *
 * Deliberately a constant rather than a read of that env var: this module is
 * imported by the Next.js app graph, where the worker's env is not guaranteed
 * to be present, and a mismatch is harmless in both directions — a narrower
 * bucket only means a slightly more eager nudge, a wider one only means the
 * tick handles it. Correctness never depends on this number.
 */
export const TREND_NUDGE_BUCKET_MS = 15 * 60 * 1000;

/** Deterministic, bucket-scoped nudge id. `now` injectable for tests. */
export function trendEnrichNudgeJobId(
  nicheId: string,
  now: number = Date.now(),
): string {
  return `trend-ingest-nudge-${nicheId}-${Math.floor(now / TREND_NUDGE_BUCKET_MS)}`;
}

/**
 * Ask `trendEnrichQueue` to run its batch now because `createdCount` new
 * TrendVideo rows just landed for `nicheId`.
 *
 * No-op when nothing was created — a re-discovery pass that only refreshed
 * engagement counts has nothing to enrich. Never throws; a Redis outage
 * degrades to "the 15-minute tick handles it".
 */
export async function nudgeTrendEnrich(input: {
  nicheId: string;
  createdCount: number;
  now?: number;
}): Promise<boolean> {
  if (input.createdCount <= 0) return false;

  const jobId = trendEnrichNudgeJobId(input.nicheId, input.now);
  return raceEnqueue(
    () => trendEnrichQueue.add("trend-ingest-nudge", {}, { jobId }),
    (err) => {
      console.warn(
        `[trend-ingest] Failed to nudge trend enrichment for niche ${input.nicheId} (job ${jobId}): ${
          err instanceof Error ? err.message : String(err)
        } — the 15-min enrich tick will still pick these rows up`,
      );
    },
  );
}
