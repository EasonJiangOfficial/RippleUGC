"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import type { WorkspaceOverviewTile } from "./types";

export interface WorkspaceOverviewTilesProps {
  tiles: WorkspaceOverviewTile[];
  loading?: boolean;
  columns?: 2 | 3 | 4 | 6;
  className?: string;
}

const COL_CLASS: Record<NonNullable<WorkspaceOverviewTilesProps["columns"]>, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
};

export function WorkspaceOverviewTiles({
  tiles,
  loading,
  columns = 6,
  className,
}: WorkspaceOverviewTilesProps) {
  const skeletonCount = Math.max(tiles.length, columns);

  if (loading) {
    return (
      <GlassCard className={`p-0 overflow-hidden ${className ?? ""}`}>
        <div className={`grid ${COL_CLASS[columns]} divide-x divide-[var(--glass-border)]`}>
          {Array.from({ length: skeletonCount }).map((_, i) => (
            <div key={i} className="p-4 2xl:p-5">
              <div className="h-4 w-16 animate-pulse rounded bg-[var(--surface-secondary)]" />
              <div className="mt-2 h-7 w-12 animate-pulse rounded bg-[var(--surface-secondary)]" />
            </div>
          ))}
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard className={`p-0 overflow-hidden ${className ?? ""}`}>
      <div
        className={`grid ${COL_CLASS[columns]} divide-x divide-y sm:divide-y-0 divide-[var(--glass-border)]`}
      >
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <div key={tile.label} className="flex items-center gap-3 p-4 2xl:p-5">
              <Icon className={`h-4 w-4 shrink-0 ${tile.colorClass ?? "text-themed"}`} />
              <div className="min-w-0">
                <p className="truncate text-xs text-[var(--glass-text-dim)]">{tile.label}</p>
                <p className="text-lg font-semibold tabular-nums text-themed 2xl:text-xl">
                  {tile.value}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </GlassCard>
  );
}
