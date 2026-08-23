/**
 * Capacity-check orchestrator — the body of the daily `capacity-check` cron.
 *
 * Pipeline:
 *   1. collectAll()        — read every provider's usage (Promise.allSettled,
 *                            graceful degradation; unreadable → null).
 *   2. load history        — trailing N UsageSnapshot days per metric for the
 *                            runway slope.
 *   3. evaluate()          — threshold engine (>= 80/90, unknown ≠ ok).
 *   4. write today's row   — idempotent UsageSnapshot per (day, provider, metric).
 *   5. sendCapacityWarning — one email/recipient when anything is crit/warn/unknown.
 *   6. file a SystemAlert  — so the near-limit condition is ALSO visible in the
 *                            admin System Health tab and feeds Feature A's digest
 *                            (no extra email — the digest is deduped).
 *
 * Kept as a lib fn so the worker cron body stays thin and this is unit-testable.
 * Every external read is fail-soft; the only thing that can throw out of here is
 * a programming error, which the cron's try/catch converts into a heartbeat-error
 * + recordAlert (never crashing the worker).
 */
import { prisma } from "@/lib/prisma";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { providerLimits, type ProviderLimit } from "./limits";
import { collectAll } from "./collectors";
import {
  evaluate,
  summarise,
  hasActionableFindings,
  type CapacityFinding,
  type CollectedMetric,
} from "./evaluate";
import { sendCapacityWarning } from "@/lib/email/admin-alerts";

const RUNWAY_HISTORY_DAYS = 14;

/** UTC YYYY-MM-DD day key. */
export function dayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export interface CapacityRunResult {
  findings: CapacityFinding[];
  crit: number;
  warn: number;
  unknown: number;
  emailed: boolean;
}

/**
 * Run the full capacity check. Returns the findings + counts so the cron can
 * write a heartbeat message. Side effects: writes a UsageSnapshot row, may
 * enqueue a capacity email + file a SystemAlert.
 */
export async function runCapacityCheck(
  now: Date = new Date(),
): Promise<CapacityRunResult> {
  const limits = providerLimits();

  // 1. Collect raw usage (fail-soft per provider).
  const { metrics, redisMaxmemory } = await collectAll({ now, limits });

  // Back-fill the Redis limit from INFO maxmemory when none was configured.
  const effectiveLimits = applyRedisMaxmemory(limits, redisMaxmemory);

  // 2. Attach trailing history per metric for the runway slope.
  const withHistory = await attachHistory(metrics, now);

  // 3. Evaluate against thresholds.
  const findings = evaluate(withHistory, effectiveLimits, now);
  const summary = summarise(findings);

  // 4. Persist today's snapshot (idempotent on (day, provider, metric)).
  await writeSnapshot(findings, now);

  // 5. Email when anything is actionable.
  let emailed = false;
  if (hasActionableFindings(findings)) {
    const sent = await sendCapacityWarning(findings, summary, dayKey(now));
    emailed = sent.length > 0;

    // 6. Mirror into System Health (best-effort; never blocks the run).
    await fileCapacitySystemAlert(findings, summary).catch(() => {});
  } else {
    // The paired CLOSE. This run re-evaluated every provider against its limit
    // and found nothing actionable, so the condition the alert describes is
    // now demonstrably false — not merely quiet. That is stronger evidence
    // than any staleness timer, so it closes the row outright (a later
    // near-limit run reopens it as a fresh incident via recordAlert's
    // ON CONFLICT). Best-effort, exactly like the record above.
    await resolveAlert({
      source: ALERT_SOURCES.CRON_CAPACITY_CHECK,
      code: ALERT_CODES.CAPACITY_NEAR_LIMIT,
    }).catch(() => {});
  }

  return {
    findings,
    crit: summary.crit,
    warn: summary.warn,
    unknown: summary.unknown,
    emailed,
  };
}

/** Replace a 0/unconfigured Redis limit with the live INFO maxmemory value. */
function applyRedisMaxmemory(
  limits: ReadonlyArray<ProviderLimit>,
  redisMaxmemory: number | null,
): ProviderLimit[] {
  return limits.map((l) => {
    if (
      l.id === "redis:memory" &&
      (!Number.isFinite(l.limit) || l.limit <= 0) &&
      redisMaxmemory !== null &&
      redisMaxmemory > 0
    ) {
      return { ...l, limit: redisMaxmemory };
    }
    return l;
  });
}

/**
 * Load the trailing `RUNWAY_HISTORY_DAYS` of snapshots and attach each metric's
 * history (oldest→newest {day, used}). Fail-soft: a read failure leaves metrics
 * history-less (runway falls back to the coarse extrapolation / null).
 */
async function attachHistory(
  metrics: ReadonlyArray<CollectedMetric>,
  now: Date,
): Promise<CollectedMetric[]> {
  let rows: Array<{ day: string; provider: string; value: number | null }> = [];
  try {
    const since = new Date(
      now.getTime() - RUNWAY_HISTORY_DAYS * 24 * 60 * 60 * 1000,
    );
    rows = await prisma.usageSnapshot.findMany({
      where: { capturedAt: { gte: since } },
      select: { day: true, provider: true, value: true },
      orderBy: { day: "asc" },
    });
  } catch (err) {
    console.warn(
      "[capacity/run] could not load snapshot history — runway falls back:",
      err instanceof Error ? err.message : String(err),
    );
    return metrics.map((m) => ({ ...m }));
  }

  const byProvider = new Map<string, Array<{ day: string; used: number }>>();
  for (const r of rows) {
    if (r.value === null || r.value === undefined) continue;
    const list = byProvider.get(r.provider) ?? [];
    list.push({ day: r.day, used: r.value });
    byProvider.set(r.provider, list);
  }

  return metrics.map((m) => ({
    ...m,
    history: byProvider.get(m.id),
  }));
}

/**
 * Idempotently upsert today's snapshot rows (one per finding). Idempotent on the
 * (day, provider, metric) unique constraint, so a same-day retry refreshes
 * rather than duplicating. Best-effort — a write failure is logged, not thrown
 * (the run + email already happened / will happen).
 */
async function writeSnapshot(
  findings: ReadonlyArray<CapacityFinding>,
  now: Date,
): Promise<void> {
  const day = dayKey(now);
  for (const f of findings) {
    try {
      await prisma.usageSnapshot.upsert({
        where: {
          day_provider_metric: { day, provider: f.id, metric: f.unit },
        },
        create: {
          day,
          provider: f.id,
          metric: f.unit,
          value: f.used,
          limit: Number.isFinite(f.limit) && f.limit > 0 ? f.limit : null,
          pct: f.pct,
          capturedAt: now,
        },
        update: {
          value: f.used,
          limit: Number.isFinite(f.limit) && f.limit > 0 ? f.limit : null,
          pct: f.pct,
          capturedAt: now,
        },
      });
    } catch (err) {
      console.warn(
        `[capacity/run] snapshot upsert failed for ${f.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/**
 * File a single SystemAlert summarising the worst capacity state so it shows in
 * the admin System Health tab. Severity maps from the worst level (crit→ERROR,
 * warn/unknown→WARN). `recordAlert` dedups by source:code fingerprint, so this
 * collapses repeats and the digest (Feature A) won't double-email.
 */
async function fileCapacitySystemAlert(
  findings: ReadonlyArray<CapacityFinding>,
  summary: ReturnType<typeof summarise>,
): Promise<void> {
  const severity = summary.crit > 0 ? "ERROR" : "WARN";
  const named = findings
    .filter((f) => f.level === "crit" || f.level === "warn")
    .map((f) => {
      const pct = f.pct === null ? "?" : `${(f.pct * 100).toFixed(0)}%`;
      return `${f.label} (${pct})`;
    });
  const unknown = findings
    .filter((f) => f.level === "unknown")
    .map((f) => f.label);

  const parts: string[] = [];
  if (named.length > 0) parts.push(`Near/over limit: ${named.join("; ")}.`);
  if (unknown.length > 0) parts.push(`Unreadable: ${unknown.join("; ")}.`);
  const message =
    parts.join(" ") || "Capacity check produced actionable findings.";

  await recordAlert({
    severity,
    source: ALERT_SOURCES.CRON_CAPACITY_CHECK,
    code: ALERT_CODES.CAPACITY_NEAR_LIMIT,
    message,
    context: {
      crit: summary.crit,
      warn: summary.warn,
      unknown: summary.unknown,
    },
  });
}
