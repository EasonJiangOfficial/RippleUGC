/**
 * Synthetic alert-health probe (post-mortem #20).
 *
 * If `recordAlert` itself is broken — buggy SQL, Prisma client mismatch,
 * permission denial — by definition NO alert fires telling admin about
 * the outage. The probe closes that gap:
 *
 *   1. A periodic cron (every 30 min, see `worker/index.ts`) calls
 *      `runSyntheticAlertHealth()`.
 *   2. That call records ONE INFO alert with `code: ALERT_HEALTH_SYNTHETIC`
 *      and `context: { synthetic: true, ...timestamp/jitter }`.
 *   3. The admin UI surfaces "Last synthetic" in the System Health header.
 *      If the timestamp is older than ~2× cadence (60 min), the recording
 *      pipeline is degraded and admin can investigate.
 *
 * The probe row persists forever — every tick refreshes both `lastSeenAt` and
 * (via the self-resolve below) `resolvedAt`, and TTL prunes on `resolvedAt`,
 * so it is never collected. occurrenceCount climbs to whatever the deploy
 * lifetime × ticks is, which is fine.
 *
 * A HEALTHY TICK LEAVES NO UNRESOLVED ROW (step 4, below). Recording the
 * heartbeat as a permanently-open alert was a bug in the probe: it had sat
 * unresolved since 2026-05-27 with 2,928 occurrences, and every consumer had
 * to grow its own `fingerprint: { not: SYNTHETIC_PROBE_FINGERPRINT }` clause
 * to hide it (see app/api/admin/alerts/{route,count,summary}). "Healthy" is
 * not an alert condition, so the probe now closes its own row after each tick
 * it can PROVE landed. Those exclusion clauses stay — defence in depth, and
 * they still matter for the window between recordAlert and the resolve, and
 * for the degraded case below.
 *
 * Degraded case: the resolve is conditional on `lastSeenAt` having advanced to
 * this tick. If recordAlert silently dropped the write (its contract is to
 * swallow and never throw), `lastSeenAt` is stale, the conditional update
 * matches zero rows, and the row is left exactly as it was — an open row stays
 * open, and a previously-closed row keeps a visibly stale `lastSeenAt`. The
 * probe can never mark a broken pipeline healthy.
 *
 * The 30-min cadence balances:
 *   - detection latency (alert pipeline outages should surface in < 1 h)
 *   - cost (the probe DB write is cheap but not free; 48/day is OK)
 */
import { prisma } from "@/lib/prisma";
import { recordAlert, computeFingerprint } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";

export const SYNTHETIC_PROBE_FINGERPRINT_CODE = ALERT_CODES.ALERT_RECORD_DROPPED;
// ↑ reusing the existing INTERNAL_ALERTS code — the synthetic probe uses a
// distinct source + a marker in context so the admin UI can filter it
// from real ALERT_RECORD_DROPPED rows.

/**
 * Deterministic dedup fingerprint of the synthetic alert-health probe row.
 *
 * The probe always records under the same (source, code) with NO entity, so it
 * collapses into a SINGLE SystemAlert with this stable fingerprint (the row
 * carrying `context.synthetic === true`). Consumers use it to keep the self-test
 * tick OUT of the real-signal surfaces:
 *   - the anomaly detector excludes it from influx/spike counting + baseline
 *     (lib/alerts/anomaly-check.ts — no self-test inflation of influx), and
 *   - the admin open-alert list / open counts filter it out so it never clutters
 *     the "what's on fire now" feed (app/api/admin/alerts/*).
 * It equals `recordAlert`'s fingerprint for the same (source, code) exactly.
 */
export const SYNTHETIC_PROBE_FINGERPRINT = computeFingerprint(
  ALERT_SOURCES.INTERNAL_ALERTS,
  SYNTHETIC_PROBE_FINGERPRINT_CODE,
);

/** Audit label written to `resolvedBy` when a healthy tick closes its own row. */
export const SYNTHETIC_PROBE_RESOLVED_BY = "auto/alert-health-probe";

/**
 * Clock-skew tolerance for the "did this tick's write land?" check.
 *
 * `lastSeenAt` is stamped by Postgres `NOW()`; `tickAt` comes from the Node
 * process clock, and the two can disagree by a little. The tolerance must be
 * generous enough to survive that skew and far SMALLER than the 30-min probe
 * cadence, so a genuinely dropped write (≥ 30 min stale) can never be mistaken
 * for a landed one.
 */
const TICK_FRESHNESS_TOLERANCE_MS = 5 * 60 * 1000;

export async function runSyntheticAlertHealth(): Promise<void> {
  const tickAt = new Date();
  await recordAlert({
    severity: "INFO",
    source: ALERT_SOURCES.INTERNAL_ALERTS,
    code: SYNTHETIC_PROBE_FINGERPRINT_CODE,
    message: `Synthetic alert-health probe tick (${tickAt.toISOString()})`,
    context: {
      synthetic: true,
      tickAt: tickAt.toISOString(),
      // Add some jitter context so the UI can show a sparkline of recent
      // probe ticks — recentOccurrences buffer carries the last 5.
    },
  });
  await closeProbeRowIfTickLanded(tickAt);
}

/**
 * Close the probe's own row — but ONLY if the write above actually landed.
 *
 * The `lastSeenAt` predicate is the proof: `recordAlert` stamps it to `NOW()`
 * on both the insert and the ON CONFLICT update, so a row whose `lastSeenAt`
 * has advanced to (about) this tick is a row this tick just wrote. If
 * recordAlert dropped the write, nothing matches and nothing is closed.
 *
 * `reopenCount` is reset because recordAlert's ON CONFLICT clears `resolvedAt`
 * and bumps `reopenCount` on every tick once the row is being closed each time
 * — for a heartbeat that counter measures nothing but uptime × 48/day, and a
 * five-digit "reopened ×N" badge in the admin feed is noise, not signal.
 *
 * Mirrors recordAlert's contract: never throws. A failure here leaves the row
 * open, which is the safe direction.
 */
async function closeProbeRowIfTickLanded(tickAt: Date): Promise<void> {
  try {
    await prisma.systemAlert.updateMany({
      where: {
        fingerprint: SYNTHETIC_PROBE_FINGERPRINT,
        lastSeenAt: {
          gte: new Date(tickAt.getTime() - TICK_FRESHNESS_TOLERANCE_MS),
        },
      },
      data: {
        resolvedAt: new Date(),
        resolvedBy: SYNTHETIC_PROBE_RESOLVED_BY,
        reopenCount: 0,
      },
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[alerts] synthetic probe self-resolve failed: ${errMsg}`);
  }
}
