"use client";

/**
 * UnifiedEarningsChart — ONE chart for BOTH finances income views.
 *
 * The Current series (per-video earnings + the stacked aggregate-bonus
 * series, exactly like the original earnings chart) and the Projected series
 * (server-computed per-bucket projection — lib/finances/projection.ts) are
 * BOTH always rendered; the selected view's series is highlighted and the
 * other is dimmed grey. Switching views only swaps stroke/fill props, so a
 * 200ms CSS transition animates the highlight — no remount, no data change.
 *
 * The legend doubles as a view switcher: clicking "Current"/"Projected"
 * calls the SAME handler as the page's segmented control.
 *
 * Display only — the projected numbers never feed payouts.
 */
import {
  Area,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { UnifiedChartPoint } from "@/lib/finances/earnings-report";

export type UnifiedChartView = "current" | "projected";

/**
 * Series colors. V2.1 moves these onto the Klein-monochrome chart tokens in
 * globals.css (`--chart-*`), which are theme-aware and contrast-measured —
 * the old literals (emerald `#34d399`, amber `#fbbf24`, blue `#3b82f6`, grey
 * `#9ca3af`) were fixed hex that ignored the theme entirely.
 *
 * The DISTINCTION the old palette encoded is kept, because it is
 * information, not decoration: Current and Projected must never be mistaken
 * for one another (Projected is also dashed, and never feeds payouts).
 * Current is the anchor `--chart-1`, Bonus its darker sibling `--chart-3`,
 * Projected the light `--chart-2`, and dimmed uses the neutral axis grey.
 */
export const UNIFIED_CHART_COLORS = {
  current: "var(--chart-1)",
  bonus: "var(--chart-3)",
  projected: "var(--chart-2)",
  dimmed: "var(--chart-neutral)",
} as const;

const SERIES_LABELS: Record<string, string> = {
  earnings: "Current",
  bonus: "Bonus",
  projected: "Projected",
};

/**
 * Tooltip showing every series present at the hovered bucket, the SELECTED
 * view's series first. Null entries (future buckets carry no actuals) are
 * skipped rather than shown as $0.
 */
export function UnifiedTooltip({
  active,
  payload,
  label,
  view,
}: {
  active?: boolean;
  payload?: { dataKey?: string; value?: unknown; color?: string }[];
  label?: string;
  view: UnifiedChartView;
}) {
  if (!active || !payload?.length) return null;
  const order =
    view === "projected"
      ? ["projected", "earnings", "bonus"]
      : ["earnings", "bonus", "projected"];
  const entries = order
    .map((key) => payload.find((entry) => entry.dataKey === key))
    .filter(
      (entry): entry is { dataKey: string; value: number; color?: string } =>
        entry !== undefined && typeof entry.value === "number",
    );
  if (!entries.length) return null;
  return (
    <div className="border border-[var(--border-strong)] bg-[var(--surface)] p-3 text-body-sm">
      <p className="mb-2 font-mono text-micro uppercase text-themed-muted">{label}</p>
      {entries.map((entry) => (
        <div key={entry.dataKey} className="flex items-center gap-2">
          {/* 7px SQUARE series mark — the round dot was the pill-era tell. */}
          <div
            className="h-[7px] w-[7px] shrink-0"
            style={{ backgroundColor: entry.color }}
          />
          <span className="text-themed">
            {SERIES_LABELS[entry.dataKey] ?? entry.dataKey}
          </span>
          <span className="ml-1 font-mono font-semibold tabular-nums text-themed">
            ${entry.value.toFixed(2)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** One legend entry — clicking it switches the income view. */
function LegendButton({
  label,
  color,
  selected,
  dashed,
  onClick,
}: {
  label: string;
  color: string;
  selected: boolean;
  dashed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      title={`Highlight the ${label.toLowerCase()} line`}
      className={`flex items-center gap-1.5 font-mono text-micro uppercase transition-colors duration-state ease-state ${
        selected ? "font-semibold text-themed" : "text-themed-dim hover:text-themed"
      }`}
    >
      <span
        className={`inline-block w-4 border-t-2 transition-colors ${
          dashed ? "border-dashed" : ""
        }`}
        style={{ borderColor: selected ? color : UNIFIED_CHART_COLORS.dimmed }}
      />
      {label}
    </button>
  );
}

export function UnifiedEarningsChart({
  data,
  view,
  onViewChange,
}: {
  data: UnifiedChartPoint[];
  view: UnifiedChartView;
  onViewChange: (view: UnifiedChartView) => void;
}) {
  const isProjected = view === "projected";
  const hasBonus = data.some((d) => (d.bonus ?? 0) > 0);

  return (
    <div className="unified-earnings-chart" data-view={view}>
      {/* The highlight swap animation: only stroke/fill props change on a
          view switch, and this transition smooths them (recharts itself
          does not animate attribute-only changes). */}
      <style>{`.unified-earnings-chart path { transition: stroke 0.2s ease, stroke-opacity 0.2s ease, fill-opacity 0.2s ease; }`}</style>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3">
        <LegendButton
          label="Current"
          color={UNIFIED_CHART_COLORS.current}
          selected={!isProjected}
          onClick={() => onViewChange("current")}
        />
        <LegendButton
          label="Projected"
          color={UNIFIED_CHART_COLORS.projected}
          selected={isProjected}
          dashed
          onClick={() => onViewChange("projected")}
        />
      </div>
      <div className="h-52">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={data}
            margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
          >
            <defs>
              <linearGradient id="earningsGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={UNIFIED_CHART_COLORS.current} stopOpacity={0.4} />
                <stop offset="95%" stopColor={UNIFIED_CHART_COLORS.current} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="bonusGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={UNIFIED_CHART_COLORS.bonus} stopOpacity={0.4} />
                <stop offset="95%" stopColor={UNIFIED_CHART_COLORS.bonus} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="projectedGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={UNIFIED_CHART_COLORS.projected} stopOpacity={0.35} />
                <stop offset="95%" stopColor={UNIFIED_CHART_COLORS.projected} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
            <XAxis
              dataKey="week"
              tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => `$${v}`}
            />
            <Tooltip content={<UnifiedTooltip view={view} />} />
            {/* Current series — stacked per-video earnings + aggregate
                bonuses (the original chart's reconciliation invariant). On
                the Projected view both dim to grey and the fill collapses. */}
            <Area
              type="monotone"
              stackId="earned"
              dataKey="earnings"
              className="series-earnings"
              stroke={isProjected ? UNIFIED_CHART_COLORS.dimmed : UNIFIED_CHART_COLORS.current}
              strokeWidth={2}
              strokeOpacity={isProjected ? 0.45 : 1}
              fill="url(#earningsGrad)"
              fillOpacity={isProjected ? 0.08 : 1}
              dot={false}
              isAnimationActive={false}
            />
            {hasBonus && (
              <Area
                type="monotone"
                stackId="earned"
                dataKey="bonus"
                className="series-bonus"
                stroke={isProjected ? UNIFIED_CHART_COLORS.dimmed : UNIFIED_CHART_COLORS.bonus}
                strokeWidth={2}
                strokeOpacity={isProjected ? 0.45 : 1}
                fill="url(#bonusGrad)"
                fillOpacity={isProjected ? 0.08 : 1}
                dot={false}
                isAnimationActive={false}
              />
            )}
            {/* Projected line — thin grey on Current; bold blue with a soft
                gradient fill when selected. Dashed so the estimate can never
                read as recorded earnings. */}
            <Area
              type="monotone"
              dataKey="projected"
              className="series-projected"
              stroke={isProjected ? UNIFIED_CHART_COLORS.projected : UNIFIED_CHART_COLORS.dimmed}
              strokeWidth={isProjected ? 2.5 : 1.5}
              strokeOpacity={isProjected ? 1 : 0.45}
              strokeDasharray="6 4"
              fill="url(#projectedGrad)"
              fillOpacity={isProjected ? 1 : 0}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
