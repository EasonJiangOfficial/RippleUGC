"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import type { WorkspaceOverviewTile } from "./types";

export interface WorkspaceOverviewTilesProps {
  tiles: WorkspaceOverviewTile[];
  loading?: boolean;
  columns?: 2 | 3 | 4 | 6 | 7 | 8;
  className?: string;
}

// Each option reflows INTENTIONALLY at narrow widths (a clean 2-/4-wide grid)
// instead of orphaning a single tile onto a second row with a truncated label.
// 7 and 8 only reach a single row at xl so long labels get their full width.
const COL_CLASS: Record<NonNullable<WorkspaceOverviewTilesProps["columns"]>, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
  7: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4",
  8: "grid-cols-2 sm:grid-cols-4",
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
        className={`grid ${COL_CLASS[columns]} divide-x divide-y divide-[var(--glass-border)]`}
      >
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            /* A status tint on a ZERO is a false signal: "Completed this
               week 0" rendered a green glyph on a week with nothing done.
               Colour is earned by a non-zero value (RIPPLE x LINEAR §6). */
            <div key={tile.label} className="flex items-center gap-3 p-3.5 2xl:p-4">
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${
                  tile.colorClass && Number(tile.value) > 0
                    ? tile.colorClass
                    : "text-themed-dim"
                }`}
                aria-hidden
              />
              <div className="min-w-0">
                {/* Wrap (never truncate) so a long label like "Completed this
                    week" stays fully legible at every width. */}
                <p className="text-label leading-tight text-themed-dim">
                  {tile.label}
                </p>
                <p className="nums text-body-sm text-themed">{tile.value}</p>
              </div>
            </div>
          );
        })}
      </div>
    </GlassCard>
  );
}
