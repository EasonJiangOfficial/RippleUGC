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
//
// ⚠️ 7 AND 8 CAP AT FOUR WIDE, AND THAT IS THE POINT (owner: "it's too
// cramped"). They used to reach a single `xl:grid-cols-8` row, which at 1440
// leaves each tile roughly 150px — LESS after the icon and padding — so the
// band failed three ways at once: labels broke mid-phrase ("AVG EDIT / TIME",
// "COMPLETED / THIS / WEEK"), the figure "1h 38m" wrapped under its own label,
// and the widest tile ("EARNED (30D)  $31.50") ran past the right edge.
//
// The fix is the WRAP, never shorter labels: "Earned (30d)" has to keep saying
// which window it covers, because an implicit window is the exact defect an
// external review already caught on this page. Eight tiles at four wide is a
// clean 4x2; seven is 4+3, whose ragged trailing cell the container's own
// hairline fill closes (see the grid comment below and this file's test).
const COL_CLASS: Record<NonNullable<WorkspaceOverviewTilesProps["columns"]>, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
  7: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4",
  8: "grid-cols-2 sm:grid-cols-4",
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
    </div>
  );
}
