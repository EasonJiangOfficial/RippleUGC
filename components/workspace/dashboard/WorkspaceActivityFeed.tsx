"use client";

import Link from "next/link";
import { Activity } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { WorkspaceActivityItem } from "./types";
import { formatActivityTime } from "./format";

export interface WorkspaceActivityFeedProps {
  title?: string;
  items: WorkspaceActivityItem[];
  loading?: boolean;
  emptyMessage?: string;
}

export function WorkspaceActivityFeed({
  title = "Recent activity",
  items,
  loading,
  emptyMessage = "No recent activity",
}: WorkspaceActivityFeedProps) {
  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-2">
        <Activity className="h-4 w-4 text-[var(--glass-text-dim)]" />
        <h2 className="text-sm font-semibold text-themed">{title}</h2>
      </div>
      {loading ? (
        <ul className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="h-10 animate-pulse rounded-lg bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className="text-sm text-[var(--glass-text-muted)]">{emptyMessage}</p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const row = (
              <div className="flex items-start justify-between gap-3 text-sm">
                <p className="min-w-0 flex-1 text-themed">{item.message}</p>
                <time
                  className="shrink-0 text-xs tabular-nums text-[var(--glass-text-dim)]"
                  dateTime={item.timestamp}
                >
                  {formatActivityTime(item.timestamp)}
                </time>
              </div>
            );
            return (
              <li
                key={item.id}
                className="rounded-lg border border-transparent px-2 py-1.5 transition hover:border-[var(--glass-border)] hover:bg-[var(--surface-secondary)]"
              >
                {item.href ? (
                  <Link href={item.href} className="block">
                    {row}
                  </Link>
                ) : (
                  row
                )}
              </li>
            );
          })}
        </ul>
      )}
    </GlassCard>
  );
}
