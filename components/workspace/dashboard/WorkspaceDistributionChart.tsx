"use client";

/**
 * WorkspaceDistributionChart — a bucketed histogram (V2.1 · Signal · Grid · Klein).
 *
 * The fix for a mean with no shape behind it. "Avg edit time 1h 38m" is the
 * same figure whether every edit took 1h 38m or half took 40m and half took
 * three hours, and only the second one tells an editor anything. This draws
 * the spread the mean came from; the mean stays on its tile, unchanged.
 *
 * ═══ THREE HONEST NON-CHART STATES, NOT ONE ════════════════════════════════
 *   1. loading  — a static block (never `animate-*`: motion is an event).
 *   2. no data  — "No data for this period", the SAME wording the trend chart
 *                 and the queue donut use on this page. One page, one phrase
 *                 for nothing.
 *   3. thin     — below `MIN_DISTRIBUTION_SAMPLES` it says how many samples it
 *                 has and declines to draw. A four-bar chart of three edits is
 *                 individual variance presented as a tendency, and the reader
 *                 has no way to tell that from the picture.
 *
 * The bucket counts are ALSO printed as a plain ruled list under the bars, so
 * the chart never becomes the only way to read a number.
 */

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { MIN_DISTRIBUTION_SAMPLES } from "@/lib/editor/edit-distribution";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { WorkspaceDistribution } from "./types";

export interface WorkspaceDistributionChartProps {
  /** Must name the window it covers, e.g. "Edit time spread (30d)". */
  title: string;
  distribution: WorkspaceDistribution | null | undefined;
  loading?: boolean;
  /** Shown when there is nothing at all in the window. */
  emptyMessage?: string;
  /**
   * The supporting line under `emptyMessage`: the fact behind the blank, then
   * the next move. Same contract as the creator analytics page's `ChartEmpty`.
   */
  emptyHint?: string;
  /** Noun for the sample count, e.g. "finished edits". */
  sampleNoun?: string;
}

const TICK = {
  fill: "var(--chart-axis)",
  fontSize: 11,
  // Inter, inherited (owner 2026-11-04: no mono); tabular so ticks align.
  // Under `style` because recharts drops tick props that are not SVG
  // attributes, and `fontVariantNumeric` is not one.
  style: { fontVariantNumeric: "tabular-nums" },
};

/** The ramp wraps — no distribution here has more buckets than the ramp. */
function bucketColor(index: number): string {
  return `var(--chart-${(index % 4) + 1})`;
}

export function WorkspaceDistributionChart({
  title,
  distribution,
  loading,
  emptyMessage,
  emptyHint,
  sampleNoun,
}: WorkspaceDistributionChartProps) {
  // Both defaults moved out of the parameter list because a hook cannot be
  // called there. Outside `EditorLocaleProvider` `t` is the English
  // translator, so every existing caller renders the same words.
  const t = useEditorT("workspace");
  const empty = emptyMessage ?? t("dashboard.empty.noDataForPeriod");
  const noun = sampleNoun ?? t("dashboard.distribution.sampleNoun");
  const buckets = distribution?.buckets ?? [];
  const sampleCount = distribution?.sampleCount ?? 0;
  const thin = sampleCount > 0 && sampleCount < MIN_DISTRIBUTION_SAMPLES;

  return (
    <section className="surface-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-body-sm text-themed">{title}</h2>
        {!loading && sampleCount > 0 && (
          <span className="text-micro uppercase tabular-nums text-themed-muted">
            {t("dashboard.distribution.sampleCount", {
              count: sampleCount,
              noun,
            })}
          </span>
        )}
      </div>

      {loading ? (
        <div
          className="mt-4 h-[220px] bg-[var(--surface-secondary)]"
          aria-busy="true"
        />
      ) : sampleCount === 0 ? (
        // A STRIP, NOT A 220px CENTRED POSTER — the `ChartEmpty` shape the
        // creator analytics page uses, so a card with nothing to plot stops
        // reserving a chart's worth of scroll to say so.
        <div className="mt-4 min-w-0 py-1 text-left" data-chart-empty="true">
          <p className="text-body-sm text-themed-muted">{empty}</p>
          {emptyHint && (
            <p className="text-label mt-1 max-w-[56ch] leading-relaxed text-themed-dim">
              {emptyHint}
            </p>
          )}
        </div>
      ) : thin ? (
        // Deliberately NOT a chart. Saying "3 edits so far" is more useful than
        // a shape the reader would over-read, and it names the threshold so the
        // absence looks like a rule rather than a bug. Left-aligned on the same
        // strip geometry as the other two non-chart states — the message and
        // the threshold are unchanged.
        <div className="mt-4 min-w-0 py-1 text-left" data-chart-empty="true">
          <p className="text-body-sm text-themed-muted">
            {t("dashboard.distribution.thin")}
          </p>
          <p className="text-label mt-1 leading-relaxed text-themed-dim">
            {t("dashboard.distribution.thinNeeded", {
              count: sampleCount,
              min: MIN_DISTRIBUTION_SAMPLES,
              noun,
            })}
          </p>
        </div>
      ) : (
        <>
          {/* `min-w-0` on the section's child + a percentage-width container is
              what keeps this off the page's horizontal scrollbar at 390px —
              recharts measures its parent, and an unconstrained parent lets a
              4-bucket axis push the card wider than the viewport. */}
          <div className="mt-4 min-w-0">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart
                data={buckets}
                margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
              >
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={TICK}
                  axisLine={false}
                  tickLine={false}
                  interval={0}
                />
                <YAxis
                  allowDecimals={false}
                  tick={TICK}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: "var(--surface-secondary)" }}
                  contentStyle={{
                    background: "var(--surface)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 0,
                    color: "var(--glass-text)",
                    fontSize: 12,
                  }}
                  formatter={(value) => [
                    String(value ?? 0),
                    t("dashboard.distribution.tooltipUnit"),
                  ]}
                />
                {/* Square-ended bars, radius 0 (visual spec § edge). */}
                <Bar dataKey="count" isAnimationActive>
                  {buckets.map((bucket, i) => (
                    <Cell key={bucket.label} fill={bucketColor(i)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          {/* The raw counts, always. A bar you have to hover to read is not a
              number someone can glance at. */}
          <ul className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {buckets.map((bucket, i) => (
              <li
                key={bucket.label}
                className="flex items-center justify-between gap-3 px-1 py-2 text-body-sm"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-[7px] w-[7px] shrink-0"
                    style={{ background: bucketColor(i) }}
                  />
                  <span className="truncate text-themed">{bucket.label}</span>
                </div>
                <span className="shrink-0 text-mono-data font-medium tabular-nums text-themed">
                  {bucket.count}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
