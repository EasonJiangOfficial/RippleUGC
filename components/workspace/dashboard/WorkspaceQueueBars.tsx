"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { WorkspaceQueueBar } from "./types";

export interface WorkspaceQueueBarsProps {
  title: string;
  bars: WorkspaceQueueBar[];
  loading?: boolean;
  footerHref?: string;
  footerLabel?: string;
  emptyMessage?: string;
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
    <GlassCard>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-themed">{title}</h2>
        {!loading && total > 0 && (
          <span className="text-xs tabular-nums text-[var(--glass-text-muted)]">
            {total} total
          </span>
        )}
      </div>
      {loading ? (
        <div className="space-y-3">
          <div className="h-3 animate-pulse rounded-full bg-[var(--surface-secondary)]" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-8 animate-pulse rounded-lg bg-[var(--surface-secondary)]" />
          ))}
        </div>
      ) : bars.length === 0 || total === 0 ? (
        <p className="text-sm text-[var(--glass-text-muted)]">{emptyMessage}</p>
      ) : (
        <>
          <div className="mb-4 flex h-3 overflow-hidden rounded-full bg-[var(--surface-secondary)]">
            {bars.map((bar) => {
              const pct = total > 0 ? (bar.count / total) * 100 : 0;
              if (pct <= 0) return null;
              return (
                <div
                  key={bar.label}
                  className={`h-full ${bar.colorClass ?? "bg-[var(--color-primary)]"}`}
                  style={{ width: `${pct}%` }}
                  title={`${bar.label}: ${bar.count}`}
                />
              );
            })}
          </div>
          <ul className="space-y-2">
            {bars.map((bar) => (
              <li
                key={bar.label}
                className="flex items-center justify-between gap-3 rounded-lg bg-[var(--surface-secondary)] px-3 py-2 text-sm"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${bar.colorClass ?? "bg-[var(--color-primary)]"}`}
                  />
                  <span className="truncate text-themed">{bar.label}</span>
                </div>
                <span className="shrink-0 font-semibold tabular-nums text-themed">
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
          className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
        >
          {footerLabel}
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      ) : null}
    </GlassCard>
  );
}
