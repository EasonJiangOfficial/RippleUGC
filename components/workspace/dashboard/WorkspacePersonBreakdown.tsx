"use client";

import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import type { WorkspacePersonRow } from "./types";
import { formatDurationMs } from "./format";

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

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
    <GlassCard>
      <h2 className="mb-4 text-sm font-semibold text-themed">{title}</h2>
      {loading ? (
        <ul className="space-y-2">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-12 animate-pulse rounded-lg bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : rows.length === 0 ? (
        <p className="text-sm text-[var(--glass-text-muted)]">{emptyMessage}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => {
            const pct = maxCount > 0 ? Math.round((row.count / maxCount) * 100) : 0;
            const inner = (
              <div className="flex items-center gap-3 rounded-lg bg-[var(--surface-secondary)] px-3 py-2.5">
                {row.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={row.image}
                    alt=""
                    className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-black/5 dark:ring-white/10"
                  />
                ) : (
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-xs font-semibold text-themed">
                    {initials(row.name, row.email)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-themed">
                    {row.name ?? row.email}
                  </p>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface)]">
                    <div
                      className="h-full rounded-full bg-[var(--color-primary)] opacity-80"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
                {row.metrics?.map((m) => (
                  <span
                    key={m.label}
                    className="hidden shrink-0 text-xs tabular-nums text-[var(--glass-text-muted)] sm:inline"
                  >
                    {m.label === "avg" || m.label === "avg edit"
                      ? formatDurationMs(typeof m.value === "number" ? m.value : null)
                      : m.value}
                    {m.label !== "avg" && m.label !== "avg edit" ? ` ${m.label}` : " avg"}
                  </span>
                ))}
                <span className="shrink-0 text-sm font-semibold tabular-nums text-themed">
                  {row.count}
                </span>
              </div>
            );

            return (
              <li key={row.id}>
                {row.href ? (
                  <Link href={row.href} className="block transition hover:opacity-90">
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
    </GlassCard>
  );
}
