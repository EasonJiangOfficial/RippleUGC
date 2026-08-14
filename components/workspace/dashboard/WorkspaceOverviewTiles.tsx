"use client";

/**
 * WorkspaceOverviewTiles — the metric strip (Ripple V2.1 · Signal · Grid · Klein).
 *
 * `components/ui/StatCard` was generalised FROM this file, so this is now the
 * thin part that was never generic: the divided strip frame and the column
 * reflow. One tile implementation, not two.
 */

import { StatCard, type StatTone } from "@/components/ui/StatCard";
import { cn } from "@/lib/utils";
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
  7: "grid-cols-2 sm:grid-cols-4 xl:grid-cols-7",
  8: "grid-cols-2 sm:grid-cols-4 xl:grid-cols-8",
};

/**
 * Compat shim for the deprecated `colorClass` (see `types.ts`). Delete it and
 * the field together once `components/team/Leader*View` pass `tone` instead —
 * this exists only so those two files keep a status tint without unit 5.1
 * editing files unit 4.1 owns. Anything unrecognised falls through to neutral,
 * which is the right answer for an off-brand hue.
 */
// ⚠️ These strings are LOOKUP KEYS matched against what callers pass, not
// classes this file renders. A palette sweep must not rewrite them to new
// tokens unless every caller is rewritten in the same change — otherwise the
// lookup silently misses and the tile loses its tint with nothing failing.
// (A sweep did exactly that here: it rewrote a dead "text-emerald-500" entry
// onto the live success token, which tsc caught only because it collided.)
const TONE_FROM_COLOR_CLASS: Record<string, StatTone> = {
  "text-[var(--color-warning)]": "warn",
  "text-[var(--color-success)]": "ok",
  "text-[var(--color-danger)]": "danger",
};

function toneOf(tile: WorkspaceOverviewTile): StatTone | undefined {
  return tile.tone ?? (tile.colorClass ? TONE_FROM_COLOR_CLASS[tile.colorClass] : undefined);
}

export function WorkspaceOverviewTiles({
  tiles,
  loading,
  columns = 6,
  className,
}: WorkspaceOverviewTilesProps) {
  const skeletonCount = Math.max(tiles.length, columns);

  return (
    <div className={cn("surface-card overflow-hidden", className)}>
      {/* Hairline-filled container + opaque cells (not `divide-x/y`, which
          only draws a line BETWEEN existing children — a ragged last row
          then trails into blank space with no divider closing it, reading as
          a missing border). The container's own background shows through
          any unfilled trailing grid cell as a hairline-toned block instead,
          so the band is enclosed on every edge regardless of tile count. */}
      <div className={cn("grid gap-px bg-[var(--hairline)]", COL_CLASS[columns])}>
        {loading
          ? Array.from({ length: skeletonCount }).map((_, i) => (
              <StatCard
                key={i}
                bare
                loading
                layout="row"
                label={tiles[i]?.label ?? "Loading"}
                value=""
              />
            ))
          : tiles.map((tile) => (
              <StatCard
                key={tile.label}
                bare
                layout="row"
                label={tile.label}
                value={tile.value}
                icon={tile.icon}
                tone={toneOf(tile)}
              />
            ))}
      </div>
    </div>
  );
}
