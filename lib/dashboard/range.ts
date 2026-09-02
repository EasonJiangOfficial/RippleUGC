/**
 * Creator-dashboard PAGE-LEVEL analytics range — pure helpers.
 *
 * The owner's global time-frame selector ("1d · 1w · 2w · 1m · All time ·
 * Custom") windows every time-attributable aggregate on /dashboard at once.
 * This module owns the range vocabulary, the range → `from`/`to` window
 * resolution, the URL (search-param) persistence codec and the "Via Ripple"
 * label honesty — kept in a leaf module (no React/Next imports) so the math
 * is unit-testable without the heavy page, exactly like
 * lib/dashboard/greeting-name.ts.
 *
 * Window semantics: presets are TRAILING windows ending at `now` (1d = last
 * 24h, 1w = 7d, 2w = 14d, 1m = 30d) — the same convention as the Top-videos
 * card's Day/Week/Month presets (lib/community/dashboard/content.ts
 * `resolveRangeWindow`). "All time" resolves to NO window (the API's
 * missing-params default → today's exact behavior). "Custom" passes the
 * picked YYYY-MM-DD bounds through; the API treats a date-only `to` as
 * inclusive of its whole UTC day.
 */

export type DashboardRangeKey = "1d" | "1w" | "2w" | "1m" | "all" | "custom";

/** Pill options, in display order (owner-specified durations). */
export const DASHBOARD_RANGE_TABS: ReadonlyArray<{
  value: DashboardRangeKey;
  label: string;
}> = [
  { value: "1d", label: "1d" },
  { value: "1w", label: "1w" },
  { value: "2w", label: "2w" },
  { value: "1m", label: "1m" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Trailing-window length per preset, in days. */
const PRESET_DAYS = { "1d": 1, "1w": 7, "2w": 14, "1m": 30 } as const;

export type DashboardPresetKey = keyof typeof PRESET_DAYS;

export function isDashboardPresetKey(
  value: string | null | undefined,
): value is DashboardPresetKey {
  return value === "1d" || value === "1w" || value === "2w" || value === "1m";
}

/**
 * The resolved `from`/`to` query window for a selection, or `null` when no
 * window applies (all-time, or a custom pick still missing a bound — the
 * caller keeps the previous data until both dates are set, mirroring the
 * Top-videos custom picker).
 */
export interface DashboardWindow {
  /** Inclusive ISO start bound. */
  from: string;
  /** Inclusive ISO end bound (date-only custom ends are inclusive of their day). */
  to: string;
}

/**
 * Resolve the selected range into the `from`/`to` pair every windowed fetch
 * shares (/api/dashboard, /api/dashboard/views-by-campaign, and the
 * Top-videos card's controlled window):
 *
 *   - presets → trailing [now − N days, now] as full ISO timestamps
 *   - custom  → the picked YYYY-MM-DD bounds verbatim (server extends the
 *               date-only `to` to end-of-day); null until BOTH are picked
 *   - all     → null (no params — the API's all-time default)
 */
export function resolveDashboardWindow(
  range: DashboardRangeKey,
  opts: { customStart?: string; customEnd?: string; now?: Date } = {},
): DashboardWindow | null {
  if (range === "all") return null;
  if (range === "custom") {
    if (!opts.customStart || !opts.customEnd) return null;
    return { from: opts.customStart, to: opts.customEnd };
  }
  const now = opts.now ?? new Date();
  return {
    from: new Date(now.getTime() - PRESET_DAYS[range] * DAY_MS).toISOString(),
    to: now.toISOString(),
  };
}

/** Loose YYYY-MM-DD shape check for URL-restored custom bounds. */
function isDayKey(value: string | null): value is string {
  return value != null && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

/** The parsed page-level range state (URL is the source of truth). */
export interface DashboardRangeState {
  range: DashboardRangeKey;
  /** Custom bounds (YYYY-MM-DD); empty strings while unpicked. */
  customStart: string;
  customEnd: string;
}

/**
 * Decode the persisted selection from the URL search params:
 *
 *   - `?from=YYYY-MM-DD&to=YYYY-MM-DD` → a complete custom range (canonical
 *     custom form — no `range` param needed)
 *   - `?range=custom(&from=…)`         → custom still missing a bound
 *   - `?range=1d|1w|2w|1m`             → that preset
 *   - anything else / absent           → all-time (the default)
 */
export function parseDashboardRangeParams(
  params: URLSearchParams,
): DashboardRangeState {
  const range = params.get("range");
  const from = params.get("from");
  const to = params.get("to");
  if (isDayKey(from) && isDayKey(to) && from <= to) {
    return { range: "custom", customStart: from, customEnd: to };
  }
  if (range === "custom") {
    return {
      range: "custom",
      customStart: isDayKey(from) ? from : "",
      customEnd: isDayKey(to) ? to : "",
    };
  }
  if (isDashboardPresetKey(range)) {
    return { range, customStart: "", customEnd: "" };
  }
  return { range: "all", customStart: "", customEnd: "" };
}

/**
 * Encode a selection back onto a copy of the current search params (other
 * params — e.g. `?demo=true` — are preserved):
 *
 *   - all      → range/from/to removed (clean default URL)
 *   - presets  → `?range=…`
 *   - custom   → `?from&to` once complete; `?range=custom(&from|&to)` while a
 *                bound is still missing so a reload keeps the picker open
 */
export function encodeDashboardRangeParams(
  current: URLSearchParams,
  state: DashboardRangeState,
): URLSearchParams {
  const params = new URLSearchParams(current.toString());
  params.delete("range");
  params.delete("from");
  params.delete("to");
  if (state.range === "custom") {
    const complete = Boolean(state.customStart && state.customEnd);
    if (!complete) params.set("range", "custom");
    if (state.customStart) params.set("from", state.customStart);
    if (state.customEnd) params.set("to", state.customEnd);
  } else if (state.range !== "all") {
    params.set("range", state.range);
  }
  return params;
}

/**
 * Label honesty for the stat strip's published-via-Ripple tile: the response
 * key stays `publishedThisWeek`, but the number now follows the active
 * window, so the label must too. All-time keeps the historical "(7d)" —
 * that IS the stat's all-time semantic (the server falls back to the last 7
 * days when no window is sent).
 */
export function viaRippleLabel(range: DashboardRangeKey): string {
  if (range === "all") return "Via Ripple (7d)";
  if (range === "custom") return "Via Ripple (custom)";
  return `Via Ripple (${range})`;
}

/**
 * Human span text for the ported analytics bands' "Earnings over time" card
 * (`CreatorAnalyticsBands.tsx`). Mirrors `resolveDashboardWindow`'s own preset
 * semantics (trailing windows ending at now).
 *
 * Every string here is consumed in the empty-state copy `No views in the
 * ${span}` (`lib/community/chart-empty-copy.ts`) and must be grammatical
 * there — which is why "all" reads "all-time range" and not the bare "all
 * time". It had a SECOND consumer, the card subtitle `Accrued per day ·
 * ${span}`, deleted on 2026-09-01 (owner: *"accured pay and earnings over time
 * yeah get rid of it"*), so the card now shows no subtitle at all and this
 * label survives only for the blank state.
 *
 * `all` used to return "last 30 days", matching a client that sent a hardcoded
 * `window=30d` for the All-time selection. Both halves of that lie are gone:
 * the client now sends `window=all` and the endpoint resolves a real
 * no-lower-bound window (see `app/api/dashboard/analytics-bands/route.ts`).
 *
 * `default` is deliberately NOT folded in with `all`: an unrecognised key is
 * an unknown span, so it claims no duration at all rather than asserting a
 * window nobody asked for.
 *
 * ⚠️ GRAMMAR IS NOT THE WHOLE CONTRACT. "all-time range" slots into both
 * templates, but a span is also used to tell a creator to WIDEN the dates, and
 * for `all` there is nothing wider — which is how the view-distribution card
 * came to tell a creator with zero posts "It needs at least one post in the
 * all-time range". Callers that give date advice must branch on
 * {@link rangeIsAllTime} rather than reading the label; `chartEmptyCopy`'s
 * `allTime` input is that branch, made once for the whole copy family.
 */
export function earningsSpanLabel(range: DashboardRangeKey): string {
  switch (range) {
    case "1d":
      return "last 24 hours";
    case "1w":
      return "last 7 days";
    case "2w":
      return "last 14 days";
    case "1m":
      return "last 30 days";
    case "custom":
      return "custom range";
    case "all":
      return "all-time range";
    default:
      return "selected range";
  }
}

/**
 * True when the selected range has NO lower bound, so no wider range exists.
 * The one fact `earningsSpanLabel`'s string cannot carry — see its doc.
 */
export function rangeIsAllTime(range: DashboardRangeKey): boolean {
  return range === "all";
}
