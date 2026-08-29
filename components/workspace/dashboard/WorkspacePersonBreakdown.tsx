"use client";

/**
 * WorkspacePersonBreakdown — "by student" / "by creator" (V2.1 · Signal · Grid · Klein).
 *
 * Rows are hairline-ruled, never tinted plates: no zebra, no pills, radius 0.
 * The magnitude bar is a data mark, so it takes the themed Klein data-viz
 * anchor (`--chart-1` — 10.24:1 in Day, 7.26:1 in Night) rather than the raw
 * `--color-primary` fill, which measures 1.86:1 on the Night ground.
 */

import Link from "next/link";
import { Donut, type DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { WorkspacePersonRow } from "./types";
import { formatDurationMs } from "./format";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";
import { UserAvatar } from "@/components/ui/UserAvatar";
// The one monogram helper (components/ui/Avatar) — the inline copies this file
// used to carry had the `??` bug that renders a blank plate for an empty name.
import { avatarInitials } from "@/components/ui/Avatar";

export interface WorkspacePersonBreakdownProps {
  title: string;
  rows: WorkspacePersonRow[];
  loading?: boolean;
  emptyMessage?: string;
  /**
   * The supporting line under `emptyMessage`: the fact behind the blank, then
   * the next move. Same contract as the creator analytics page's `ChartEmpty`
   * (`app/community/dashboard/charts/chart-kit.tsx`) — "an empty state that
   * does not explain itself reads as a broken feature".
   */
  emptyHint?: string;
}

/** The ramp wraps — legible past more clients than a list this size shows. */
function shareColor(index: number): string {
  return `var(--chart-${(index % 4) + 1})`;
}

/**
 * The SERVER writes these metric words (app/api/editor/dashboard/route.ts), so
 * the row re-keys them off the English label rather than inventing a second
 * vocabulary. A label with no key renders exactly what the server sent.
 */
const METRIC_LABEL_KEYS: Record<string, MessageKey<"workspace">> = {
  "in editing": "dashboard.person.inEditing",
};

function metricWord(label: string, t: Translator<"workspace">): string {
  const key = METRIC_LABEL_KEYS[label];
  return key ? t(key) : label;
}

export function WorkspacePersonBreakdown({
  title,
  rows,
  loading,
  emptyMessage,
  emptyHint,
}: WorkspacePersonBreakdownProps) {
  // English outside `EditorLocaleProvider` (the org-leader team views).
  const t = useEditorT("workspace");
  const empty = emptyMessage ?? t("dashboard.person.emptyDefault");
  const maxCount = rows.reduce((m, r) => Math.max(m, r.count), 0);
  const total = rows.reduce((n, r) => n + r.count, 0);
  const contributing = rows.filter((r) => r.count > 0);
  // A "share" of one contributor is a full ring stating 100% — a shape with no
  // comparison in it — and a share of zero work is an empty ring, which reads
  // as a broken chart rather than as "nothing happened". Both cases fall back
  // to the list alone, which still carries every count.
  //
  // No opt-in flag: this component has exactly one caller, and a boolean prop
  // that is always passed the same value is configuration for a constant.
  const showDonut = total > 0 && contributing.length >= 2;
  const slices: DonutSlice[] = contributing.map((row, i) => ({
    id: row.id,
    label: row.name ?? row.email,
    value: row.count,
    color: shareColor(i),
  }));
  // The list is the donut's legend, so the row swatch and the arc must be the
  // same colour. Keyed by id off `contributing` — indexing `rows` instead would
  // shift every colour the moment one client has no work in the window.
  const colorById = new Map(slices.map((s) => [s.id, s.color]));

  return (
    <section className="surface-card p-5">
      <h2 className="text-body-sm text-themed">{title}</h2>
      {loading ? (
        // Static, never pulsing: motion is an event, and an infinite loop
        // outside RippleLoader fails the design-language audit.
        <ul className="mt-4 space-y-px" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-14 bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : rows.length === 0 ? (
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
          {showDonut && (
            // Same `Donut` primitive + `--chart-*` tokens as the student
            // analytics page and the queue snapshot, reused rather than a
            // second implementation. `hideLegend`: the ruled list below IS the
            // legend and carries the raw counts, so the donut never repeats it.
            <div className="relative mt-4 h-[160px]">
              <Donut
                slices={slices}
                centerValue={String(total)}
                centerLabel={t("dashboard.person.total")}
                hideLegend
              />
            </div>
          )}
          <ul className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
          {rows.map((row) => {
            const pct = maxCount > 0 ? Math.round((row.count / maxCount) * 100) : 0;
            const swatch = showDonut ? colorById.get(row.id) : undefined;
            const inner = (
              <div className="flex items-center gap-3 px-1 py-2.5">
                {showDonut && (
                  // Legend marker: the spec's 7px square dot, matching the arc.
                  // Rendered (transparent) even for a zero-work row so every
                  // name stays on one baseline grid instead of jogging left.
                  <span
                    aria-hidden="true"
                    className="inline-block h-[7px] w-[7px] shrink-0"
                    style={{ background: swatch ?? "transparent" }}
                  />
                )}
                <UserAvatar
                  image={row.image}
                  fallback={avatarInitials(row.name, row.email)}
                  className="h-8 w-8 shrink-0 rounded-full ring-1 ring-black/5 dark:ring-white/10"
                  fallbackClassName="bg-[var(--surface-secondary)] font-semibold text-themed"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm font-medium text-themed">
                    {row.name ?? row.email}
                  </p>
                  {/* The track is a hairline, not a 5% tint — at 3px tall the
                      tint was invisible in both themes, so the fill read as an
                      underline under the name rather than a gauge with an
                      extent. */}
                  <div className="mt-1.5 h-[3px] bg-[var(--hairline)]">
                    <div
                      className="h-full bg-[var(--chart-1)]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
                {row.metrics?.map((m) => (
                  <span
                    key={m.label}
                    className="hidden shrink-0 font-mono text-micro uppercase text-themed-muted sm:inline"
                  >
                    {m.label === "avg" || m.label === "avg edit"
                      ? formatDurationMs(typeof m.value === "number" ? m.value : null)
                      : m.value}
                    {m.label !== "avg" && m.label !== "avg edit"
                      ? ` ${metricWord(m.label, t)}`
                      : ` ${t("dashboard.person.avg")}`}
                  </span>
                ))}
                <span className="shrink-0 font-mono text-mono-data font-medium tabular-nums text-themed">
                  {row.count}
                </span>
              </div>
            );

            return (
              <li key={row.id}>
                {row.href ? (
                  <Link
                    href={row.href}
                    className="block transition-colors duration-state ease-state hover:bg-[var(--surface-secondary)]"
                  >
                    {inner}
                  </Link>
                ) : (
                  inner
                )}
              </li>
            );
          })}
          </ul>
        </>
      )}
    </section>
  );
}
