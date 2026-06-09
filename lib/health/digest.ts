/**
 * Feature A — system-health alert digest run body (extracted from the cron so it
 * is unit-testable).
 *
 * Severity routing (per the feature decisions):
 *   - CRITICAL alerts email IMMEDIATELY on their own short path (one email per
 *     alert, deduped on `health-critical:<alertId>:<reopenCount>:<recipient>`),
 *     so a CRITICAL never waits out the 10-minute window.
 *   - ERROR alerts are batched into ONE digest per 10-minute window, deduped on
 *     `health-digest:<windowKey>:<recipient>`. A burst of new ERROR codes (e.g.
 *     a bad deploy throwing 8 codes) becomes a single email, not 8.
 *
 * Selection:
 *   - resolvedAt: null, severity in (ERROR, CRITICAL), lastSeenAt within the
 *     lookback window (slightly wider than the cadence so a tick can't miss an
 *     alert that landed between runs). `recordAlert` advances `lastSeenAt` on
 *     every occurrence and clears `resolvedAt` on reopen, so a resolve→reopen
 *     re-enters the window and re-notifies.
 *
 * Dedupe across ticks is the EmailOutbox `messageKey`, not the alert table — so
 * even if two replicas race (only one holds the cron-lock anyway) a window sends
 * once. CRITICALs that persist across windows don't re-page because the
 * alertId+reopenCount key is stable until the incident is resolved+reopened.
 */
import { prisma } from "@/lib/prisma";
import {
  sendHealthAlertDigest,
  sendCriticalAlert,
  type HealthAlertRow,
} from "@/lib/email/admin-alerts";

/** Lookback window — slightly wider than the 10-min cadence to avoid gaps. */
export const DIGEST_LOOKBACK_MS = 11 * 60 * 1000;

/**
 * UTC 10-minute bucket key, e.g. `2026-06-08-1430`. Two ticks inside the same
 * 10-min window share a key → the digest sends once.
 */
export function bucket10min(now: Date = new Date()): string {
  const iso = now.toISOString(); // 2026-06-08T14:32:10.000Z
  const date = iso.slice(0, 10); // 2026-06-08
  const hh = iso.slice(11, 13); // 14
  const minute = Number(iso.slice(14, 16)); // 32
  const floored = String(Math.floor(minute / 10) * 10).padStart(2, "0"); // 30
  return `${date}-${hh}${floored}`;
}

/**
 * Stable dedupe window key for an ERROR digest, derived from the ALERT EVENTS'
 * own 10-min buckets — NOT the current tick. Uses the NEWEST `lastSeenAt` in the
 * batch so that two consecutive ticks whose overlapping lookback windows reselect
 * the same alert(s) produce the SAME key (the alert's event bucket doesn't move
 * just because `now` advanced), letting EmailOutbox dedupe collapse the retry to
 * a single email.
 *
 * `errors` is non-empty at every call site; an empty array degrades to the
 * current tick's bucket as a defensive no-crash fallback.
 */
export function digestWindowKey(
  errors: ReadonlyArray<{ lastSeenAt: Date }>,
): string {
  let newest = -Infinity;
  for (const e of errors) {
    const t = e.lastSeenAt.getTime();
    if (Number.isFinite(t) && t > newest) newest = t;
  }
  if (!Number.isFinite(newest)) return bucket10min();
  return bucket10min(new Date(newest));
}

export interface DigestRunResult {
  errorAlerts: number;
  criticalAlerts: number;
  digestSent: boolean;
  criticalSent: number;
}

/**
 * Find recent unresolved ERROR/CRITICAL alerts, email CRITICALs immediately and
 * batch ERRORs into a digest. Returns counts for the heartbeat message.
 *
 * Does NOT swallow its own errors — the cron wrapper owns the try/catch so a
 * failure becomes a heartbeat-error + recordAlert. (A throw here is a real
 * failure worth surfacing, not something to hide.)
 */
export async function runHealthAlertDigest(
  now: Date = new Date(),
): Promise<DigestRunResult> {
  const since = new Date(now.getTime() - DIGEST_LOOKBACK_MS);

  const alerts = await prisma.systemAlert.findMany({
    where: {
      resolvedAt: null,
      severity: { in: ["ERROR", "CRITICAL"] },
      lastSeenAt: { gt: since },
    },
    orderBy: [{ severity: "desc" }, { lastSeenAt: "desc" }],
    take: 50,
    select: {
      id: true,
      severity: true,
      source: true,
      code: true,
      message: true,
      occurrenceCount: true,
      lastSeenAt: true,
      reopenCount: true,
    },
  });

  const rows: HealthAlertRow[] = alerts.map((a) => ({
    id: a.id,
    severity: a.severity,
    source: a.source,
    code: a.code,
    message: a.message,
    occurrenceCount: a.occurrenceCount,
    lastSeenAt: a.lastSeenAt,
    reopenCount: a.reopenCount,
  }));

  const criticals = rows.filter((r) => r.severity === "CRITICAL");
  const errors = rows.filter((r) => r.severity === "ERROR");

  // CRITICAL → immediate, one email per alert (their own dedupe key).
  let criticalSent = 0;
  for (const c of criticals) {
    const sent = await sendCriticalAlert(c);
    // Count a CRITICAL as "sent" when at least one recipient row was freshly
    // enqueued (not all deduped from a previous tick).
    if (sent.some((s) => !s.deduped)) criticalSent++;
  }

  // ERROR → one digest for the window. (CRITICALs are intentionally NOT in the
  // digest — they already got their own immediate email.)
  //
  // The dedupe windowKey is derived from the ALERT EVENT's own 10-min bucket
  // (the newest `lastSeenAt` among the batch), NOT `bucket10min(now)`. The
  // 11-min lookback intentionally overlaps the 10-min cadence, so an alert that
  // landed near a window boundary is reselected on the next tick — if the key
  // tracked `now` it would land in a new window and email a second time. Keying
  // on the alert's own event bucket makes an overlapping-lookback retry reuse
  // the SAME messageKey, so EmailOutbox dedupe collapses it to one email.
  let digestSent = false;
  if (errors.length > 0) {
    const windowKey = digestWindowKey(errors);
    const sent = await sendHealthAlertDigest(errors, windowKey);
    digestSent = sent.some((s) => !s.deduped);
  }

  return {
    errorAlerts: errors.length,
    criticalAlerts: criticals.length,
    digestSent,
    criticalSent,
  };
}
