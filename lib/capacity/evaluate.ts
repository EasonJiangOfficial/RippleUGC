/**
 * Threshold engine + runway projection for the capacity early-warning cron.
 *
 * Boundary semantics (fixed up front, these are the critical edge cases the
 * tests pin down):
 *   - `pct = used / limit`.
 *   - thresholds are `>=`: EXACTLY 80.0% trips `warn`, EXACTLY 90.0% trips `crit`.
 *   - `used === limit` (100%) → `crit`.
 *   - `used > limit` (over quota) → `crit` + `over: true`. `pct` is reported
 *     truthfully (>1) so the email shows e.g. "112%".
 *   - `used === null` (unreadable metric) → `unknown` — surfaced as a
 *     visibility-gap line, NEVER `ok`. A silent 0/ok would mask a real
 *     near-limit condition.
 *   - `limit <= 0` (no limit configured) → `unconfigured` — skipped from the
 *     threshold check (no divide-by-zero) and summarised separately.
 *
 * Only `warn` / `crit` / `unknown` findings are emailed; `ok` and `unconfigured`
 * are summarised as counts.
 */
import type { ProviderLimit } from "./limits";

export type CapacityLevel =
  | "ok"
  | "warn"
  | "crit"
  | "unknown"
  | "unconfigured";

/** Raw output of a collector for one provider. */
export interface CollectedMetric {
  id: string;
  /** Measured usage, or null when it could not be read (degrade safely). */
  used: number | null;
  /** True when the number is an estimate (no first-party usage API). */
  estimated: boolean;
  /**
   * Optional per-metric history of {day,used} points (UTC YYYY-MM-DD) for the
   * runway slope, most-recent-last. Sourced from UsageSnapshot.
   */
  history?: ReadonlyArray<{ day: string; used: number }>;
}

export interface CapacityFinding {
  id: string;
  label: string;
  unit: ProviderLimit["unit"];
  period: ProviderLimit["period"];
  level: CapacityLevel;
  used: number | null;
  limit: number;
  /** used/limit, or null when unknown/unconfigured. May exceed 1 when over. */
  pct: number | null;
  estimated: boolean;
  /** True when used > limit. */
  over: boolean;
  /** Projected days until the limit is hit, or null when not projectable. */
  runwayDays: number | null;
}

/** Number of trailing days of history to fit the runway slope over. */
const RUNWAY_WINDOW_DAYS = 7;

/**
 * Evaluate every collected metric against its configured limit. Collected
 * entries with no matching limit are ignored; configured limits with no
 * collected entry are reported as `unknown` (we expected a number and got
 * nothing).
 */
export function evaluate(
  collected: ReadonlyArray<CollectedMetric>,
  limits: ReadonlyArray<ProviderLimit>,
  now: Date = new Date(),
): CapacityFinding[] {
  const byId = new Map(collected.map((c) => [c.id, c]));
  return limits.map((limit) => evaluateOne(limit, byId.get(limit.id), now));
}

function evaluateOne(
  limit: ProviderLimit,
  metric: CollectedMetric | undefined,
  now: Date,
): CapacityFinding {
  const base = {
    id: limit.id,
    label: limit.label,
    unit: limit.unit,
    period: limit.period,
    limit: limit.limit,
    estimated: metric?.estimated ?? !limit.hasUsageApi,
  };

  // No limit configured → skip the threshold maths entirely.
  if (!Number.isFinite(limit.limit) || limit.limit <= 0) {
    return {
      ...base,
      level: "unconfigured",
      used: metric?.used ?? null,
      pct: null,
      over: false,
      runwayDays: null,
    };
  }

  const used = metric?.used ?? null;

  // Unreadable metric → unknown (never a false ok).
  if (used === null || !Number.isFinite(used) || used < 0) {
    return {
      ...base,
      level: "unknown",
      used: null,
      pct: null,
      over: false,
      runwayDays: null,
    };
  }

  const pct = used / limit.limit;
  const over = used > limit.limit;
  const level: CapacityLevel =
    pct >= limit.critPct ? "crit" : pct >= limit.warnPct ? "warn" : "ok";

  return {
    ...base,
    level,
    used,
    pct,
    over,
    runwayDays: projectRunway(limit, used, metric?.history, now),
  };
}

/**
 * Project days of runway until `used` reaches `limit`.
 *
 * Strategy:
 *   1. If we have >= 2 history points, fit a least-squares slope (units/day)
 *      over the trailing window. A positive slope → runway = (limit-used)/slope.
 *      A flat/negative slope → null (not approaching the limit).
 *   2. Without enough history, fall back ONLY for rolling-period counters
 *      (month/day): linear month-to-date extrapolation. Absolute metrics
 *      (DB/S3/Redis size) get null until >= 2 snapshots exist — a single point
 *      gives no growth rate.
 *
 * Returns a non-negative integer day count, or null when not projectable. An
 * already-over metric returns 0 (no runway left).
 */
export function projectRunway(
  limit: ProviderLimit,
  used: number,
  history: CollectedMetric["history"],
  now: Date = new Date(),
): number | null {
  if (used >= limit.limit) return 0;
  const remaining = limit.limit - used;

  // 1. Slope from history (preferred — works for absolute + rolling metrics).
  const slope = slopePerDay(history, now);
  if (slope !== null) {
    if (slope <= 0) return null; // flat/shrinking — not approaching the limit
    return Math.max(0, Math.floor(remaining / slope));
  }

  // 2. Fallback for rolling counters only: month/day-to-date extrapolation.
  if (limit.period === "month") {
    const dayOfMonth = now.getUTCDate(); // 1-based
    if (dayOfMonth <= 0) return null;
    const dailyRate = used / dayOfMonth; // avg consumption per elapsed day
    if (dailyRate <= 0) return null;
    return Math.max(0, Math.floor(remaining / dailyRate));
  }
  if (limit.period === "day") {
    // A daily counter resets every day — runway isn't a multi-day concept.
    return null;
  }

  // Absolute metric with < 2 snapshots → can't project yet.
  return null;
}

/**
 * Least-squares slope (units/day) over the trailing RUNWAY_WINDOW_DAYS of
 * history. Returns null when there are fewer than 2 distinct-day points.
 *
 * x-axis = whole days since the earliest point in the window (integer day
 * index, derived from the UTC YYYY-MM-DD label), so irregular capture gaps are
 * handled correctly.
 */
function slopePerDay(
  history: CollectedMetric["history"],
  now: Date,
): number | null {
  if (!history || history.length < 2) return null;

  // Keep only the trailing window, sorted by day ascending.
  const sorted = [...history]
    .filter((p) => typeof p.day === "string" && Number.isFinite(p.used))
    .sort((a, b) => a.day.localeCompare(b.day));
  if (sorted.length < 2) return null;

  const windowed = sorted.slice(-RUNWAY_WINDOW_DAYS);
  if (windowed.length < 2) return null;

  const baseDay = dayIndex(windowed[0].day);
  if (baseDay === null) return null;

  const pts: Array<{ x: number; y: number }> = [];
  for (const p of windowed) {
    const di = dayIndex(p.day);
    if (di === null) continue;
    pts.push({ x: di - baseDay, y: p.used });
  }
  if (pts.length < 2) return null;

  // If every x is identical (same day, shouldn't happen post-sort) bail.
  const n = pts.length;
  const sumX = pts.reduce((a, p) => a + p.x, 0);
  const sumY = pts.reduce((a, p) => a + p.y, 0);
  const sumXY = pts.reduce((a, p) => a + p.x * p.y, 0);
  const sumXX = pts.reduce((a, p) => a + p.x * p.x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;

  void now; // reserved for future time-decay weighting
  return (n * sumXY - sumX * sumY) / denom;
}

/** Convert a UTC YYYY-MM-DD label to an absolute integer day index (epoch days). */
function dayIndex(day: string): number | null {
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / (24 * 60 * 60 * 1000));
}

/** Convenience: does this set of findings warrant an alert email? */
export function hasActionableFindings(
  findings: ReadonlyArray<CapacityFinding>,
): boolean {
  return findings.some(
    (f) => f.level === "warn" || f.level === "crit" || f.level === "unknown",
  );
}

/** Roll a findings list into a summary header. */
export interface FindingsSummary {
  crit: number;
  warn: number;
  unknown: number;
  ok: number;
  unconfigured: number;
}

export function summarise(
  findings: ReadonlyArray<CapacityFinding>,
): FindingsSummary {
  const s: FindingsSummary = {
    crit: 0,
    warn: 0,
    unknown: 0,
    ok: 0,
    unconfigured: 0,
  };
  for (const f of findings) s[f.level]++;
  return s;
}
