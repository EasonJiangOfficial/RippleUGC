"use client";

/**
 * WorkspaceQueueBars — the queue split (V2.1 · Signal · Grid · Klein).
 *
 * Segments are decorative CATEGORIES, so they take the themed Klein data-viz
 * ramp instead of the per-bar `colorClass` the API sends (see `types.ts`:
 * every step of `--chart-N` clears 3:1 in both themes, and two of the old
 * Tailwind hues came from `lib/`, which Tailwind never scans — they painted
 * nothing). Legend markers are the spec's 7px square dot, not a pill.
 */

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Donut, type DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { WorkspaceQueueBar } from "./types";

export interface WorkspaceQueueBarsProps {
  title: string;
  bars: WorkspaceQueueBar[];
  loading?: boolean;
  footerHref?: string;
  footerLabel?: string;
  emptyMessage?: string;
  /**
   * The supporting line under `emptyMessage`: the fact behind the blank, then
   * the next move. Same contract as the creator analytics page's `ChartEmpty`
   * (`app/community/dashboard/charts/chart-kit.tsx`) — "an empty state that
   * does not explain itself reads as a broken feature".
   */
  emptyHint?: string;
  /**
   * Center caption under the donut's total (e.g. "Queue total"). Only
   * rendered alongside the donut, which itself is skipped when there is
   * nothing to chart — a pie of zero would be a lie, not an empty state.
   */
  chartCenterLabel?: string;
}

/** The ramp wraps — 4 steps is more segments than any real queue has. */
function segmentColor(index: number): string {
  return `var(--chart-${(index % 4) + 1})`;
}

export function WorkspaceQueueBars({
  title,
  bars,
  loading,
  footerHref,
  footerLabel,
  emptyMessage,
  emptyHint,
  chartCenterLabel,
}: WorkspaceQueueBarsProps) {
  // Both defaults moved out of the parameter list because a hook cannot be
  // called there. Outside `EditorLocaleProvider` `t` is the English
  // translator, so every existing caller renders the same words.
  const t = useEditorT("workspace");
  const empty = emptyMessage ?? t("dashboard.queue.emptyDefault");
  const centerLabel = chartCenterLabel ?? t("dashboard.queue.centerLabel");
  const total = bars.reduce((n, b) => n + b.count, 0);
  const slices: DonutSlice[] = bars.map((bar, i) => ({
    id: bar.label,
    label: bar.label,
    value: bar.count,
    color: segmentColor(i),
  }));

  return (
    <section className="surface-card p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-body-sm text-themed">{title}</h2>
        {!loading && total > 0 && (
          <span className="font-mono text-micro uppercase tabular-nums text-themed-muted">
            {t("dashboard.queue.total", { count: total })}
          </span>
        )}
      </div>
      {loading ? (
        <div className="mt-4 space-y-2" aria-busy="true">
          <div className="h-3 bg-[var(--surface-secondary)]" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-9 bg-[var(--surface-secondary)]" />
          ))}
        </div>
      ) : bars.length === 0 || total === 0 ? (
        <div className="mt-4 min-w-0 py-1 text-left" data-chart-empty="true">
          <p className="text-body-sm text-themed-muted">{empty}</p>
          {emptyHint && (
            <p className="text-label mt-1 max-w-[56ch] leading-relaxed text-themed-dim">
              {emptyHint}
            </p>
          )}
        </div>
      ) : (
        <>
          {/* The pie/composition view (owner: "should be represented in pie
              charts and graphs, similar to the student analytics page") —
              same `Donut` primitive + `--chart-*` tokens that page uses
              (app/community/dashboard/charts/chart-kit.tsx), reused rather
              than a second implementation. AUGMENTS the strip + numbered
              list below, never replaces them — the raw counts stay the
              source of truth. `hideLegend`: the list below IS the legend,
              so the donut doesn't repeat it. */}
          <div className="relative mt-4 h-[160px]">
            <Donut
              slices={slices}
              centerValue={String(total)}
              centerLabel={centerLabel}
              hideLegend
            />
          </div>
          {/* Segments are separated STRUCTURALLY — a 1px cut in the card's own
              fill — not by hue. Two steps of a monochrome ramp can land close
              enough to read as one segment (Night's `--chart-1` vs `--chart-3`
              did); a hairline boundary is legible whatever the ramp does. */}
          <div className="mt-4 flex h-3 gap-px bg-[var(--surface-secondary)]">
            {bars.map((bar, i) => {
              const pct = total > 0 ? (bar.count / total) * 100 : 0;
              if (pct <= 0) return null;
              return (
                <div
                  key={bar.label}
                  className="h-full"
                  style={{ width: `${pct}%`, background: segmentColor(i) }}
                  title={`${bar.label}: ${bar.count}`}
                />
              );
            })}
          </div>
          <ul className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {bars.map((bar, i) => (
              <li
                key={bar.label}
                className="flex items-center justify-between gap-3 px-1 py-2 text-body-sm"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-[7px] w-[7px] shrink-0"
                    style={{ background: segmentColor(i) }}
                  />
                  <span className="truncate text-themed">{bar.label}</span>
                </div>
                <span className="shrink-0 font-mono text-mono-data font-medium tabular-nums text-themed">
                  {bar.count}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {footerHref && footerLabel ? (
        <Link
          href={footerHref}
          className="mt-4 inline-flex items-center gap-1.5 text-control text-[var(--link)] hover:underline"
        >
          {footerLabel}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      ) : null}
    </section>
  );
}
