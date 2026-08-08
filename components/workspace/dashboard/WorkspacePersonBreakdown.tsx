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
import { Avatar } from "@/components/ui/Avatar";
import type { WorkspacePersonRow } from "./types";
import { formatDurationMs } from "./format";

export interface WorkspacePersonBreakdownProps {
  title: string;
  rows: WorkspacePersonRow[];
  loading?: boolean;
  emptyMessage?: string;
}

export function WorkspacePersonBreakdown({
  title,
  rows,
  loading,
  emptyMessage = "No data yet",
}: WorkspacePersonBreakdownProps) {
  const maxCount = rows.reduce((m, r) => Math.max(m, r.count), 0);

  return (
    <section className="surface-card p-5">
      <h2 className="text-heading-3 text-themed">{title}</h2>
      {loading ? (
        // Static, never pulsing: motion is an event, and an infinite loop
        // outside RippleLoader fails the design-language audit.
        <ul className="mt-4 space-y-px" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-14 bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : rows.length === 0 ? (
        <p className="mt-4 text-body-sm text-themed-muted">{emptyMessage}</p>
      ) : (
        <ul className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
          {rows.map((row) => {
            const pct = maxCount > 0 ? Math.round((row.count / maxCount) * 100) : 0;
            const inner = (
              <div className="flex items-center gap-3 px-1 py-2.5">
                <Avatar name={row.name} fallback={row.email} src={row.image} size={32} />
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
                    {m.label !== "avg" && m.label !== "avg edit" ? ` ${m.label}` : " avg"}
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
      )}
    </section>
  );
}
