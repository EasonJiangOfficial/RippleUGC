/**
 * Heartbeat-staleness check (post-mortem #19).
 *
 * The existing `attachWorkerEventAlerts` wires `failed` + `stalled` events,
 * but those only fire when a worker is RUNNING and saw a job fail. If a
 * worker is fully down (Redis disconnect, process crashed before BullMQ
 * could reconnect, replica unscheduled), no event fires — silence.
 *
 * The fix: walk the heartbeat hash, compare each service's `lastRunAt` to
 * its `STALE_THRESHOLDS` cadence, and file a CRITICAL alert when older.
 *
 * Called from a periodic cron (every 15 min) — see `worker/index.ts`. The
 * 15-min cadence is the right compromise: tight enough to detect a dead
 * worker within one cycle, loose enough that the cron + Redis read load is
 * negligible.
 *
 * Auto-resolve on recovery — mirrors the D3 pattern in
 * `lib/ultra/late-rollover.ts`'s `fireBacklogAlerts`: query the currently-OPEN
 * heartbeat-missed alerts (scoped to this check's own source+code, so it can
 * NEVER touch a billing/other-type alert), then close any whose service has
 * since written a FRESH heartbeat. `resolveAlert` only flips rows that are
 * still open via an `updateMany` status predicate (no read-then-write race),
 * so repeat ticks / concurrent replicas observing the same recovery are
 * no-ops rather than double-resolves or throws.
 */
import { prisma } from "@/lib/prisma";
import { readAllHeartbeats, STALE_THRESHOLDS, RETIRED_HEARTBEAT_SERVICES } from "@/lib/worker-heartbeat";
import { recordAlert, resolveAlert } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";

export interface StaleHeartbeatReport {
  scanned: number;
  staleCount: number;
  /**
   * Every service this tick considers unobservable: the STALE ones (present in
   * the hash but past their threshold) AND the ABSENT ones (expected for a
   * role this deployment runs, but never present in the hash at all).
   */
  staleServices: string[];
  /**
   * The absent subset of `staleServices` — expected, enabled, and has NEVER
   * written a heartbeat. See `absentExpectedServices` for why this is its own
   * field and why it is NOT alerted from here.
   */
  absentServices: string[];
  /**
   * Services whose newest heartbeat is FRESH but reports `status: "error"`.
   * These are alerted: a cron that fails on every tick keeps a recent
   * `lastRunAt`, so the staleness filter can never see it.
   */
  erroringServices: string[];
  /** Stale services skipped because their feature is intentionally OFF. */
  skippedDisabled: string[];
  /** Services whose open heartbeat-missed alert was auto-resolved this tick. */
  recoveredServices: string[];
}

/**
 * Services that are intentionally OFF right now and therefore NEVER write a
 * heartbeat — so their staleness is BY DESIGN, not a dead worker. Alerting on
 * them produces permanent false-positive CRITICALs (the
 * `auto-refresh-views`/`engagement-bot` rows that buried the System Health
 * feed). Fails OPEN: if a flag/setting can't be read, the service is treated
 * as enabled so a genuinely-dead worker still alerts.
 */
async function disabledServiceNames(): Promise<Set<string>> {
  const disabled = new Set<string>(RETIRED_HEARTBEAT_SERVICES);

  // The engagement/warmup bot is PERMANENTLY off: the in-app warmup product was
  // deleted 2026-08-08 (see lib/posts/warmup-gate.ts) and nothing writes this
  // heartbeat any more. It used to be suppressed conditionally, behind
  // `WARMUP_FEATURE_ENABLED` — that flag is gone, so the suppression is now
  // unconditional. The `engagement-bot` ServiceName stays in STALE_THRESHOLDS
  // because historical WorkerHeartbeat rows still carry it.
  disabled.add("engagement-bot");

  // Daily auto view-sync is gated on a site setting; when off, the
  // auto-refresh-views cron returns before ever writing a heartbeat.
  try {
    const { getSiteSettings } = await import("@/lib/site-settings");
    const settings = await getSiteSettings();
    if (!settings.autoRefreshEnabled) disabled.add("auto-refresh-views");
    if (
      !settings.autoRefreshEnabled &&
      !settings.inspirationAutoRefresh
    ) {
      disabled.add("refresh-orchestrator");
    }
    if (!settings.inspirationAutoRefresh) disabled.add("inspiration-scraper");
  } catch {
    // Unreadable settings → fail open (still alert): a false CRITICAL beats
    // silently hiding a real dead worker.
  }

  return disabled;
}

/**
 * Scan all heartbeats and file a CRITICAL alert for each stale service.
 *
 * `recordAlert` is fingerprint-deduped, so re-running this check every 15
 * min while a service is down increments occurrenceCount on a single row
 * rather than creating new rows. When the service recovers (lastRunAt
 * refreshes), the auto-resolve pass below closes the row on the next tick —
 * no human action required. A later genuine outage reopens as a fresh
 * incident (recordAlert's ON CONFLICT clears resolvedAt + bumps
 * reopenCount), so it is never confused with the stale, already-closed one.
 */
export async function checkHeartbeatStaleness(signal?: AbortSignal): Promise<StaleHeartbeatReport> {
  signal?.throwIfAborted();
  const all = await readAllHeartbeats();
  const disabled = await disabledServiceNames();
  const allStale = Object.entries(all.services).filter(([, s]) => s.stale);
  // Skip services that are stale only because their feature is turned OFF.
  const stale = allStale.filter(([name]) => !disabled.has(name));
  const skippedDisabled = allStale
    .filter(([name]) => disabled.has(name))
    .map(([name]) => name);

  for (const [serviceName, heartbeat] of stale) {
    signal?.throwIfAborted();
    const ageMin = Math.round(
      (Date.now() - new Date(heartbeat.lastRunAt).getTime()) / 60_000,
    );
    await recordAlert({
      severity: "CRITICAL",
      // A stale heartbeat means the worker is down — file it under the
      // internal-alerts source, NOT cron/alert-cleanup (a copy-paste that
      // mislabelled dead-worker alerts as cleanup-cron alerts and hid them
      // from the heartbeat view in the System Health tab).
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_STALLED,
      message: `Service ${serviceName} heartbeat is stale by ${ageMin} min — worker may be down or Redis-disconnected`,
      context: {
        service: serviceName,
        lastRunAt: heartbeat.lastRunAt,
        ageMinutes: ageMin,
        lastStatus: heartbeat.status,
        lastMessage: heartbeat.message,
      },
      entityType: "ServiceHeartbeat",
      entityId: serviceName,
    });
  }

  // ── A FRESH HEARTBEAT THAT SAYS `error` (QA D7) ───────────────────────────
  //
  // The filter above can only see `stale`. A cron that THROWS on every tick
  // writes an `error` heartbeat with `lastRunAt = now`, so it is never stale:
  // no alert row was ever written and the admin panel showed a recent run
  // while the work had silently stopped. Measured on `clip-retention-sweep`,
  // whose failure mode (a revoked S3 key) fails every tick forever.
  //
  // Distinct CODE from WORKER_STALLED on purpose — "it is running and failing"
  // and "it is not running" are different incidents with different first
  // moves, and folding them into one fingerprint would let a recovery from one
  // auto-resolve the other.
  const erroring = Object.entries(all.services).filter(
    ([name, s]) => !s.stale && s.status === "error" && !disabled.has(name),
  );
  for (const [serviceName, heartbeat] of erroring) {
    signal?.throwIfAborted();
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
      message: `Service ${serviceName} reported status=error on its most recent run — it is ticking and failing, so its heartbeat never goes stale`,
      context: {
        service: serviceName,
        lastRunAt: heartbeat.lastRunAt,
        lastMessage: heartbeat.message,
        ...(serviceName === "auto-refresh-views"
          ? { heartbeatFailure: "auto-refresh-views" }
          : {}),
      },
      entityType: "ServiceHeartbeat",
      entityId: serviceName,
    });
  }

  signal?.throwIfAborted();
  await resolveCleanAutoRefresh(all, disabled, signal);
  await resolveRecoveredHeartbeatErrors(all, disabled, signal);
  const recoveredServices = await autoResolveRecoveredHeartbeats(all, signal);
  const absent = absentExpectedServices(all, disabled);

  return {
    scanned: Object.keys(all.services).length,
    staleCount: stale.length + absent.length,
    staleServices: [...stale.map(([name]) => name), ...absent],
    absentServices: absent,
    erroringServices: erroring.map(([name]) => name),
    skippedDisabled,
    recoveredServices,
  };
}

/** A normal service's successful, completed tick closes only an older error.
 * The time and ownership checks are part of the write so a newer failure
 * recorded while this scan runs remains open. Auto-refresh has its own
 * stricter full-clean-completion proof above. */
async function resolveRecoveredHeartbeatErrors(
  all: Awaited<ReturnType<typeof readAllHeartbeats>>,
  disabled: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  for (const [serviceName, hb] of Object.entries(all.services)) {
    if (serviceName === "auto-refresh-views" || disabled.has(serviceName) ||
        hb.service !== serviceName || hb.stale || hb.status !== "ok" ||
        (typeof hb.message === "string" && /^\s*(?:skipped\b|rotation skipped\b)/i.test(hb.message)) ||
        (serviceName === "escrow-reconcile" &&
          (typeof hb.message !== "string" || !/^Clean — \d+ account\(s\), treasury OK$/.test(hb.message)))) continue;
    const completedAt = new Date(hb.lastRunAt);
    if (!Number.isFinite(completedAt.getTime()) || completedAt.getTime() > Date.now()) continue;
    signal?.throwIfAborted();
    await prisma.systemAlert.updateMany({
      where: {
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        entityType: "ServiceHeartbeat",
        entityId: serviceName,
        resolvedAt: null,
        lastSeenAt: { lt: completedAt },
      },
      data: { resolvedAt: new Date(), resolvedBy: "auto/heartbeat-error-recovery" },
    });
  }
}

/** A full, newer clean pass may close this monitor's own failure incident.
 * Bounded/deferred passes and arbitrary process errors are not recovery proof.
 * All ownership and freshness predicates stay in the UPDATE, so a concurrent
 * newer failure or changed error context cannot be cleared by an older read. */
async function resolveCleanAutoRefresh(
  all: Awaited<ReturnType<typeof readAllHeartbeats>>,
  disabled: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  const hb = all.services["auto-refresh-views"];
  if (!hb || hb.service !== "auto-refresh-views" || hb.stale || hb.status !== "ok" ||
      disabled.has(hb.service) || typeof hb.message !== "string" ||
      // Optional suffix: a clean same-day catch-up that resumed finished users.
      !/^\d+ users, \d+ posts synced, 0 errors(?:; \d+ users already done today)?$/.test(hb.message)) return;
  const completedAt = new Date(hb.lastRunAt);
  if (!Number.isFinite(completedAt.getTime()) || completedAt.getTime() > Date.now()) return;
  signal?.throwIfAborted();
  await prisma.systemAlert.updateMany({
    where: {
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
      entityType: "ServiceHeartbeat",
      entityId: "auto-refresh-views",
      resolvedAt: null,
      lastSeenAt: { lt: completedAt },
      context: { path: ["heartbeatFailure"], equals: "auto-refresh-views" },
    },
    data: { resolvedAt: new Date(), resolvedBy: "auto/auto-refresh-clean-completion" },
  });
}

/**
 * Expected services that have NEVER written a heartbeat (QA E2/G8/J5).
 *
 * `checkHeartbeatStaleness` could only ever flag a service PRESENT in the
 * hash, so a cron that never wrote one was not stale — it was ABSENT, and
 * absence is silence. Measured: `edit-request-timeout-sweep` REFUNDS CREDITS
 * and had no heartbeat entry at all, so "the role never booted" and "it ran
 * and found nothing to do" were the same observation. `STALE_THRESHOLDS` is
 * the roster of every service that is supposed to exist, so anything in it and
 * not in the hash is the answer.
 *
 * FLEET-WIDE, not process-wide: this check runs on the housekeeping replica,
 * and the whole point is to notice that some OTHER role never booted. Scoping
 * it to `WORKER_ROLES` of the process running it would re-hide exactly the
 * case J5 names.
 *
 * ⚠️ REPORTED, NOT ALERTED FROM HERE. One alert row per never-seen service
 * would mean a burst of N CRITICALs on any fresh environment (a new database,
 * a QA lane, a first deploy) — the false-positive storm `disabledServiceNames`
 * exists to prevent. The heartbeat-staleness cron in worker/index.ts files ONE
 * aggregate row instead, which is also the honest shape: "these N services
 * have never been seen" is one fact, not N.
 */
function absentExpectedServices(
  all: Awaited<ReturnType<typeof readAllHeartbeats>>,
  disabled: Set<string>,
): string[] {
  const workerStartedAt = all.workerStartedAt
    ? new Date(all.workerStartedAt).getTime()
    : Number.NaN;
  const workerAge = Number.isFinite(workerStartedAt)
    ? Math.max(0, Date.now() - workerStartedAt)
    : null;
  return Object.keys(STALE_THRESHOLDS).filter(
    (name) =>
      !(name in all.services) &&
      !disabled.has(name) &&
      // A newly deployed worker cannot have produced a once-daily heartbeat
      // before that cron's first due window. Give every absent service one
      // full expected cadence; after that, continued absence is actionable.
      (workerAge === null ||
        workerAge >= STALE_THRESHOLDS[name as keyof typeof STALE_THRESHOLDS]),
  );
}

/**
 * Close any OPEN `WORKER_STALLED` heartbeat alert whose service has since
 * written a FRESH (non-stale) heartbeat.
 *
 * Scoped strictly to this check's own (source, code) — the `findMany` below
 * can never see a billing/other-type alert row, so this function is
 * structurally incapable of touching anything but heartbeat-class alerts.
 *
 * A service that has disappeared from the heartbeat hash entirely (e.g. the
 * 48h Redis TTL expired while still down) is NOT "recovered" — only a
 * service present in `all.services` with `stale: false` counts, so a
 * genuinely-dead worker's alert stays open.
 */
async function autoResolveRecoveredHeartbeats(
  all: Awaited<ReturnType<typeof readAllHeartbeats>>,
  signal?: AbortSignal,
): Promise<string[]> {
  const openAlerts = await prisma.systemAlert.findMany({
    where: {
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_STALLED,
      entityType: "ServiceHeartbeat",
      resolvedAt: null,
    },
    select: { entityId: true },
  });
  if (openAlerts.length === 0) return [];

  const healthyServiceNames = new Set(
    Object.entries(all.services)
      .filter(([, s]) => !s.stale)
      .map(([name]) => name),
  );

  const recovered: string[] = [];
  for (const alert of openAlerts) {
    signal?.throwIfAborted();
    const serviceName = alert.entityId;
    if (!serviceName) continue;
    if (RETIRED_HEARTBEAT_SERVICES.has(serviceName)) {
      // Retirement is explicit policy, not recovery or a missing registration.
      // Recheck ownership and open state in the write, including after races.
      const resolved = await prisma.systemAlert.updateMany({
        where: {
          source: ALERT_SOURCES.INTERNAL_ALERTS,
          code: ALERT_CODES.WORKER_STALLED,
          entityType: "ServiceHeartbeat",
          entityId: serviceName,
          resolvedAt: null,
        },
        data: { resolvedAt: new Date(), resolvedBy: "auto/heartbeat-retirement" },
      });
      if (resolved.count > 0) recovered.push(serviceName);
      continue;
    }
    if (!healthyServiceNames.has(serviceName)) continue;
    const resolvedCount = await resolveAlert({
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_STALLED,
      entityType: "ServiceHeartbeat",
      entityId: serviceName,
      resolvedBy: "auto/heartbeat-recovery",
    });
    if (resolvedCount > 0) recovered.push(serviceName);
  }
  return recovered;
}
