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
 * The probe row persists forever — its `lastSeenAt` refreshes every tick
 * so TTL never collects it. occurrenceCount climbs to whatever the deploy
 * lifetime × ticks is, which is fine.
 *
 * The 30-min cadence balances:
 *   - detection latency (alert pipeline outages should surface in < 1 h)
 *   - cost (the probe DB write is cheap but not free; 48/day is OK)
 */
import { recordAlert } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";

export const SYNTHETIC_PROBE_FINGERPRINT_CODE = ALERT_CODES.ALERT_RECORD_DROPPED;
// ↑ reusing the existing INTERNAL_ALERTS code — the synthetic probe uses a
// distinct source + a marker in context so the admin UI can filter it
// from real ALERT_RECORD_DROPPED rows.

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
}
