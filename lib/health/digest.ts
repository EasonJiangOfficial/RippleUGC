/**
 * Feature A — system-health alert digest run body (extracted from the cron so it
 * is unit-testable).
 *
 * Severity routing (per the feature decisions):
 *   - CRITICAL alerts email IMMEDIATELY on their own short path (one email per
 *     alert, deduped on `health-critical:<alertId>:<reopenCount>:<recipient>`),
 *     so a CRITICAL never waits out the 10-minute window. CRITICALs are fetched
 *     WITHOUT a tight cap (a generous CRITICAL_HARD_CAP only) — a large incident
 *     must NEVER silently drop a CRITICAL beyond a 50-row slice.
 *   - WARN alerts do NOT notify on their own. Only a WARN that
 *     `lib/alerts/persistent-warn.ts` judges NON-TRANSIENT (open >= 72 h, or
 *     >= 50 occurrences, and still firing) is batched into a separate, quieter
 *     email that re-notifies WEEKLY. Before this existed a WARN reached nobody
 *     at all, which is how YT_DLP_PIN_STALE fired correctly for 18 days and
 *     SCRAPE_PROVIDER_PAYMENT_REQUIRED was ignored for 422 occurrences.
 *   - ERROR alerts are batched into ONE digest, deduped on
 *     `health-digest:<windowKey>:<recipient>`. A burst of new ERROR codes (e.g.
 *     a bad deploy throwing 8 codes) becomes a single email, not 8.
 *
 * Re-notify suppression (the "every-10-min repeat" fix):
 *   - An ERROR that stays open and keeps advancing `lastSeenAt` used to enter
 *     EVERY 10-min digest window → an admin email every tick until it resolved.
 *   - Now each digested ERROR is stamped with `lastDigestedAt`. An ERROR is
 *     digest-eligible only when it has NEVER been digested (`lastDigestedAt` is
 *     NULL) OR was last digested more than DIGEST_RENOTIFY_MS ago (a long 6h
 *     re-notify so a multi-hour incident pings a couple of times, not 36×/6h).
 *     `recordAlert`'s reopen path clears `lastDigestedAt` → a resolve+reopen is a
 *     fresh incident that re-notifies. Net: one email per incident, plus an
 *     optional 6-hourly re-notify, never one per tick.
 *   - The displayed-count cap still bases its total on the TRUE eligible count
 *     (a separate `count`) so a >50-ERROR incident shows "top 50 + N more".
 *
 * Selection:
 *   - resolvedAt: null, severity in (ERROR, CRITICAL), lastSeenAt within the
 *     lookback window (slightly wider than the cadence so a tick can't miss an
 *     alert that landed between runs). `recordAlert` advances `lastSeenAt` on
 *     every occurrence and clears `resolvedAt` on reopen, so a resolve→reopen
 *     re-enters the window and re-notifies.
 *
 * Dedupe across ticks is BOTH the EmailOutbox `messageKey` (collapses a
 * boundary double-send within the same event window) AND the `lastDigestedAt`
 * marker (suppresses the multi-window repeat). The two are complementary: the
 * messageKey protects the overlapping-lookback BOUNDARY case (same event bucket,
 * two adjacent ticks); `lastDigestedAt` protects the LONG-RUNNING case (the
 * incident spans many windows). CRITICALs that persist across windows don't
 * re-page because the alertId+reopenCount key is stable until resolved+reopened.
 */
import { prisma } from "@/lib/prisma";
import {
  sendHealthAlertDigest,
  sendCriticalAlert,
  sendPersistentWarnDigest,
  type HealthAlertRow,
} from "@/lib/email/admin-alerts";
import {
  persistentWarnWhere,
  PERSISTENT_WARN_DISPLAY_CAP,
} from "@/lib/alerts/persistent-warn";

/** Lookback window — slightly wider than the 10-min cadence to avoid gaps. */
export const DIGEST_LOOKBACK_MS = 11 * 60 * 1000;

/**
 * Re-notify interval for an ongoing/unresolved ERROR. After an ERROR is
 * digested it is suppressed from further digests until it has not been digested
 * for this long (or it resolves+reopens). 6h → a multi-hour incident pings a
 * handful of times, never every 10-min tick.
 */
export const DIGEST_RENOTIFY_MS = 6 * 60 * 60 * 1000;

/**
 * Generous hard cap on CRITICALs loaded per run. CRITICALs email INDIVIDUALLY
 * (no 50-display-cap), so this exists only to keep a pathological storm bounded
 * — it sits far above any realistic simultaneous-CRITICAL count, so in practice
 * NO CRITICAL is ever dropped. If a run ever truly exceeds it, the next tick
 * picks up the remainder (they stay unresolved and in-window).
 */
export const CRITICAL_HARD_CAP = 1_000;

/** Max ERROR rows DISPLAYED in a single digest email. The TRUE total drives the
 * header + "+N more" line, so a >50-ERROR incident is reported accurately. */
export const ERROR_DISPLAY_CAP = 50;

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
  /** TRUE count of digest-eligible ERROR alerts (may exceed the displayed slice). */
  errorAlerts: number;
  criticalAlerts: number;
  digestSent: boolean;
  criticalSent: number;
  /** TRUE count of escalated (non-transient) open WARN alerts eligible to notify. */
  persistentWarnAlerts: number;
  warnDigestSent: boolean;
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
  // Re-notify cutoff: an ERROR last digested AT OR BEFORE this instant is
  // eligible again (renotify), and a never-digested ERROR (NULL) is always
  // eligible.
  const renotifyBefore = new Date(now.getTime() - DIGEST_RENOTIFY_MS);

  const selectFields = {
    id: true,
    severity: true,
    source: true,
    code: true,
    message: true,
    occurrenceCount: true,
    firstSeenAt: true,
    lastSeenAt: true,
    reopenCount: true,
  } as const;

  // ── CRITICALs: load ALL in-window (up to a generous hard cap) so a large
  // incident can NEVER silently drop one past a 50-row slice. They email
  // individually, so there is no display constraint to respect.
  const criticalAlerts = await prisma.systemAlert.findMany({
    where: {
      resolvedAt: null,
      severity: "CRITICAL",
      lastSeenAt: { gt: since },
    },
    orderBy: [{ lastSeenAt: "desc" }],
    take: CRITICAL_HARD_CAP,
    select: selectFields,
  });

  // ── ERRORs: only those eligible to (re)notify — never digested, or last
  // digested longer ago than the re-notify interval. This is the fix for the
  // "every-10-min repeat while open" storm.
  const errorWhere = {
    resolvedAt: null,
    severity: "ERROR" as const,
    lastSeenAt: { gt: since },
    OR: [
      { lastDigestedAt: null },
      { lastDigestedAt: { lte: renotifyBefore } },
    ],
  };

  // TRUE total of eligible ERRORs (drives the header + "+N more"), and the
  // DISPLAYED slice (capped). Issued together so the count reflects reality even
  // when the incident has hundreds of distinct ERROR codes.
  const [errorTotal, errorRows] = await Promise.all([
    prisma.systemAlert.count({ where: errorWhere }),
    prisma.systemAlert.findMany({
      where: errorWhere,
      orderBy: [{ lastSeenAt: "desc" }],
      take: ERROR_DISPLAY_CAP,
      select: selectFields,
    }),
  ]);

  const criticals: HealthAlertRow[] = criticalAlerts.map(toRow);
  const errors: HealthAlertRow[] = errorRows.map(toRow);

  // CRITICAL → immediate, one email per alert (their own dedupe key). No cap on
  // SENDING — every loaded CRITICAL is sent.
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
  // the SAME messageKey, so EmailOutbox dedupe collapses it to one email. The
  // `lastDigestedAt` stamp below ALSO suppresses the long-running repeat across
  // many windows; the two protections are complementary.
  let digestSent = false;
  if (errors.length > 0) {
    const windowKey = digestWindowKey(errors);
    // `errorTotal` may exceed the displayed `errors` slice (>50 ERROR codes in
    // one incident) — the email shows the slice but counts the true total.
    const sent = await sendHealthAlertDigest(errors, windowKey, errorTotal);
    digestSent = sent.some((s) => !s.deduped);

    // Stamp the digested ERRORs so they don't re-notify until the re-notify
    // interval elapses or they resolve+reopen. We stamp the DISPLAYED slice
    // (the rows actually surfaced); any overflow beyond the slice stays
    // un-stamped and rolls into the very next tick's digest so nothing is lost —
    // a >50-ERROR incident drains over a few ticks rather than re-paging the
    // same top-50 every window. Stamp regardless of EmailOutbox dedupe: a
    // boundary retry that deduped to zero fresh emails STILL must not re-arm the
    // every-tick repeat (the email was already delivered on the first tick).
    const digestedIds = errors.map((e) => e.id);
    if (digestedIds.length > 0) {
      await prisma.systemAlert.updateMany({
        where: { id: { in: digestedIds } },
        data: { lastDigestedAt: now },
      });
    }
  }

  // ── Persistent WARNs: the quiet-failure path. A WARN reached NOBODY before
  // this block existed — not this digest (ERROR+CRITICAL only) and not the admin
  // badge (red for critical/error only). We do NOT surface every WARN: only the
  // ones `lib/alerts/persistent-warn.ts` judges non-transient (open >= 72 h, or
  // >= 50 occurrences, and still firing). Re-notify is WEEKLY, not 6-hourly —
  // this channel is only useful while it stays readable.
  //
  // Deliberately independent of the ERROR path's `lastSeenAt > since` window: a
  // daily-cadence check like the yt-dlp pin only touches its row once a day, so
  // gating escalation on an 11-minute lookback would mean the escalation itself
  // depends on tick alignment. The row being OPEN is the condition; the
  // `lastDigestedAt` gate inside `persistentWarnWhere` is what stops repeats.
  const warnBase = persistentWarnWhere(now);
  const warnWhere = {
    ...warnBase,
    // Runtime warnings already have one durable per-incident capacity email.
    // Keep CRITICAL runtime alerts on the critical digest path above.
    AND: [...warnBase.AND, { OR: [{ entityType: null }, { entityType: { not: "runtime-capacity" } }] }],
  };
  const [warnTotal, warnRows] = await Promise.all([
    prisma.systemAlert.count({ where: warnWhere }),
    prisma.systemAlert.findMany({
      where: warnWhere,
      // Longest-running first — the oldest silent failure is the one that has
      // been costing us the longest.
      orderBy: [{ firstSeenAt: "asc" }],
      take: PERSISTENT_WARN_DISPLAY_CAP,
      select: selectFields,
    }),
  ]);

  let warnDigestSent = false;
  if (warnRows.length > 0) {
    // UTC-day window key: a WARN's `lastSeenAt` keeps advancing, so the ERROR
    // path's event-bucket key would not be stable across ticks. One email per
    // UTC day is the belt to `lastDigestedAt`'s braces.
    const warnWindowKey = now.toISOString().slice(0, 10);
    const sent = await sendPersistentWarnDigest(
      warnRows.map(toRow),
      warnWindowKey,
      warnTotal,
      now,
    );
    warnDigestSent = sent.some((s) => !s.deduped);
    await prisma.systemAlert.updateMany({
      where: { id: { in: warnRows.map((w) => w.id) } },
      data: { lastDigestedAt: now },
    });
  }

  return {
    errorAlerts: errorTotal,
    criticalAlerts: criticals.length,
    digestSent,
    criticalSent,
    persistentWarnAlerts: warnTotal,
    warnDigestSent,
  };
}

/** Map a selected Prisma row to the email-layer `HealthAlertRow` shape. */
function toRow(a: {
  id: string;
  severity: string;
  source: string;
  code: string;
  message: string;
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  reopenCount: number;
}): HealthAlertRow {
  return {
    id: a.id,
    severity: a.severity,
    source: a.source,
    code: a.code,
    message: a.message,
    occurrenceCount: a.occurrenceCount,
    firstSeenAt: a.firstSeenAt,
    lastSeenAt: a.lastSeenAt,
    reopenCount: a.reopenCount,
  };
}
