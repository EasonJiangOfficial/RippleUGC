/** Two consecutive five-minute readings confirm pressure; gaps never clear it. */
export interface RuntimeMetric {
  id: string;
  label: string;
  used: number | null;
  limit: number | null;
  unit: "bytes" | "count" | "minutes";
  warnPct: number;
  critPct: number;
  recoverPct: number;
  estimated?: boolean;
}
export interface RuntimeState {
  lastAt: number;
  warn: number;
  crit: number;
  recovering: number;
  missing: number;
  readable: number;
  pressure: "warn" | "crit" | null;
  visibilityGap: boolean;
}
export const SAMPLE_INTERVAL_MS = 5 * 60_000;
export function advanceRuntimeState(previous: RuntimeState | undefined, metric: RuntimeMetric, now: number): RuntimeState {
  const state: RuntimeState = previous ? { ...previous } : { lastAt: 0, warn: 0, crit: 0, recovering: 0, missing: 0, readable: 0, pressure: null, visibilityGap: false };
  // Duplicate/overlapping ticks must not manufacture a sustained condition.
  if (previous && now - previous.lastAt < SAMPLE_INTERVAL_MS * 0.9) return state;
  if (previous && now - previous.lastAt > SAMPLE_INTERVAL_MS * 2.1) {
    state.warn = state.crit = state.recovering = state.missing = state.readable = 0;
  }
  state.lastAt = now;
  const valid = metric.used !== null && Number.isFinite(metric.used) && metric.used >= 0 && metric.limit !== null && Number.isFinite(metric.limit) && metric.limit > 0;
  if (!valid) {
    state.missing++;
    state.warn = state.crit = state.recovering = state.readable = 0;
    if (state.missing >= 2) state.visibilityGap = true;
    return state;
  }
  state.missing = 0;
  if (++state.readable >= 2) state.visibilityGap = false;
  const pct = metric.used! / metric.limit!;
  state.warn = pct >= metric.warnPct ? state.warn + 1 : 0;
  state.crit = pct >= metric.critPct ? state.crit + 1 : 0;
  state.recovering = pct < metric.recoverPct ? state.recovering + 1 : 0;
  if (state.crit >= 2) state.pressure = "crit";
  else if (state.warn >= 2 && !state.pressure) state.pressure = "warn";
  if (state.recovering >= 2) state.pressure = null;
  return state;
}
export function resourceMetric(id: string, label: string, used: number | null, limit: number | null, unit: RuntimeMetric["unit"] = "count"): RuntimeMetric {
  return { id, label, used, limit, unit, warnPct: 0.7, critPct: 0.85, recoverPct: 0.6 };
}
