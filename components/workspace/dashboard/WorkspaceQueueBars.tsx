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
import type { WorkspaceQueueBar } from "./types";

export interface WorkspaceQueueBarsProps {
  title: string;
  bars: WorkspaceQueueBar[];
  loading?: boolean;
  footerHref?: string;
  footerLabel?: string;
  emptyMessage?: string;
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
  emptyMessage = "Queue is empty",
}: WorkspaceQueueBarsProps) {
  const total = bars.reduce((n, b) => n + b.count, 0);

  return (
    <section className="surface-card p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-heading-3 text-themed">{title}</h2>
        {!loading && total > 0 && (
          <span className="font-mono text-micro uppercase tabular-nums text-themed-muted">
            {total} total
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
        <p className="mt-4 text-body-sm text-themed-muted">{emptyMessage}</p>
      ) : (
        <>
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
          className="mt-4 inline-flex items-center gap-1.5 font-mono text-micro uppercase text-[var(--link)] hover:underline"
        >
          {footerLabel}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      ) : null}
    </section>
  );
}
