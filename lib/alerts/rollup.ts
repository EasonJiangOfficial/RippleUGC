/**
 * Phase C bug-detection — hourly rollup writer.
 *
 * `runAlertRollup` runs every ~5 min (see worker/index.ts). For every SystemAlert
 * touched in the last ~2 hours it folds the DELTA occurrences since the last roll
 * into the CURRENT UTC hour's AlertRollup bucket, keyed by (hourBucket,
 * fingerprint), then advances the alert's `lastRolledCount` cursor.
 *
 * Idempotency: the cursor is advanced to the alert's `occurrenceCount` in the
 * SAME transaction as the bucket increment. A re-run immediately after sees
 * `delta = occurrenceCount - lastRolledCount = 0` and writes nothing. The
 * increment + cursor-advance are transactional so a crash between them cannot
 * double-count.
 *
 * First-sight baseline: a never-rolled alert (`lastRolledCount = NULL`) is
 * baselined to its current `occurrenceCount` (cursor set, ZERO added to any
 * bucket). This prevents a pre-existing alert's accumulated history (which can
 * be thousands of throttle-folded occurrences spanning days) from being dumped
 * into one hour bucket and blowing up the anomaly baseline. Genuinely-new
 * alerts lose at most their first ~5-min window of counts — an acceptable warm-up.
 *
 * Money-safety: only source/code/fingerprint/count are written — no PII.
 */
import { prisma } from "@/lib/prisma";
import { hourBucketKey } from "./anomaly";

/** Only alerts touched within this window are (re)rolled each tick. */
export const ROLLUP_LOOKBACK_MS = 2 * 60 * 60 * 1000;
/** Safety cap on alerts processed per run. */
const ROLLUP_MAX_ALERTS = 5_000;

export interface RollupRunResult {
  /** Alerts considered (lastSeenAt within the lookback window). */
  scanned: number;
  /** Alerts whose delta was folded into a bucket this run. */
  rolled: number;
  /** Alerts baselined on first sight (cursor set, 0 added). */
  baselined: number;
  /** Total occurrences added across all buckets this run. */
  addedOccurrences: number;
  /**
   * Alerts whose own write failed and were SKIPPED this run. A skipped alert
   * keeps its old cursor, so the next tick re-folds the same delta — the
   * cursor advance is transactional, so skipping can never lose or
   * double-count occurrences.
   */
  failed: number;
}

export async function runAlertRollup(
  now: Date = new Date(),
): Promise<RollupRunResult> {
  const since = new Date(now.getTime() - ROLLUP_LOOKBACK_MS);
  const hourBucket = hourBucketKey(now);

  const alerts = await prisma.systemAlert.findMany({
    where: { lastSeenAt: { gte: since } },
    select: {
      source: true,
      code: true,
      fingerprint: true,
      occurrenceCount: true,
      lastRolledCount: true,
    },
    orderBy: { lastSeenAt: "desc" },
    take: ROLLUP_MAX_ALERTS,
  });

  let rolled = 0;
  let baselined = 0;
  let addedOccurrences = 0;
  let failed = 0;
  let lastError: unknown = null;

  for (const a of alerts) {
    const current = a.occurrenceCount;

    try {
      // First-sight baseline: set the cursor, add nothing.
      if (a.lastRolledCount === null || a.lastRolledCount === undefined) {
        await prisma.systemAlert.update({
          where: { fingerprint: a.fingerprint },
          data: { lastRolledCount: current },
        });
        baselined++;
        continue;
      }

      const delta = current - a.lastRolledCount;
      // Idempotent: unchanged (delta 0) or a cursor already ahead (delta < 0,
      // e.g. after a manual reset) rolls nothing.
      if (delta <= 0) continue;

      // Increment the bucket + advance the cursor atomically so a crash between
      // them can't double-count on the next run.
      await prisma.$transaction([
        prisma.alertRollup.upsert({
          where: {
            hourBucket_fingerprint: { hourBucket, fingerprint: a.fingerprint },
          },
          create: {
            hourBucket,
            source: a.source,
            code: a.code,
            fingerprint: a.fingerprint,
            count: delta,
          },
          update: { count: { increment: delta } },
        }),
        prisma.systemAlert.update({
          where: { fingerprint: a.fingerprint },
          data: { lastRolledCount: current },
        }),
      ]);

      rolled++;
      addedOccurrences += delta;
    } catch (err) {
      // Per-alert isolation. A single row that times out (statement_timeout /
      // pool checkout timeout during a DB brownout) used to abort the ENTIRE
      // run, so every alert queued behind it went unrolled and the cron paged
      // an ERROR on every 5-min tick. Skip this one and keep going; the
      // untouched cursor makes the next tick retry it for free.
      failed++;
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[alerts] rollup skipped ${a.source}:${a.code} (${a.fingerprint}): ${msg}`,
      );
    }
  }

  // Only a WHOLESALE failure is worth paging: nothing at all got written even
  // though there was work to do. A partial failure is self-healing (next tick
  // re-folds the same delta), so it degrades quietly instead of alerting.
  if (failed > 0 && rolled === 0 && baselined === 0) {
    throw lastError instanceof Error
      ? lastError
      : new Error(`Alert rollup failed for all ${failed} alert(s)`);
  }

  return {
    scanned: alerts.length,
    rolled,
    baselined,
    addedOccurrences,
    failed,
  };
}
