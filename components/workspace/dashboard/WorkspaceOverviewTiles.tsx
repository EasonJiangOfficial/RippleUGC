"use client";

/**
 * WorkspaceOverviewTiles — the divided strip of metric tiles at the top of the
 * editor / VA / team-leader dashboards.
 *
 * The tile BODY is `components/ui/StatCard` (`layout="row"` + `bare`), which
 * that file's own docblock says it was generalised out of this component to
 * replace. This is the caller that migrates it. Two things come free:
 *   · the `animate-pulse` skeletons became StatCard's deliberately STATIC
 *     placeholder — motion is an event, never an ambience;
 *   · the 12px `text-label` figure became StatCard's mono tabular number, so a
 *     column of counts actually lines up.
 *
 * ⚠️ THE ZERO-SUPPRESSION RULE SURVIVES VERBATIM. A status tint on a ZERO is a
 * false signal — "Completed this week 0" once shipped a green glyph on a week
 * with nothing done. Colour is earned by a non-zero value. Callers express it
 * as `tone={value > 0 ? "ok" : undefined}`; the `colorClass` fallback below
 * re-applies it for the callers that have not migrated yet.
 *
 * ⚠️ `colorClass` IS STILL HONOURED. `VaDashboardView`, `WorkspacePersonStatsBand`
 * and four `components/team/Leader*View` files still pass it. Migrating them is
 * its own ticket; delete the map and the field together, not one of them.
 */
import { GlassCard } from "@/components/ui/GlassCard";
import { StatCard, type StatTone } from "@/components/ui/StatCard";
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
// ⚠️ 4 IS THE ONLY TRUE SINGLE-ROW OPTION and it is what the editor dashboard
// now uses. 7 maps to `lg:grid-cols-4` (4 + 3, with a hole in the 8th cell and
// a dangling divider) and 8 to `sm:grid-cols-4` (4 + 4). A comment here used to
// claim "7 and 8 only reach a single row at xl"; that was never true of either.
// They stay for the un-migrated callers.
const COL_CLASS: Record<NonNullable<WorkspaceOverviewTilesProps["columns"]>, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
  7: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4",
  8: "grid-cols-2 sm:grid-cols-4",
};

/** A legacy raw Tailwind icon class, mapped onto the tone scale. */
const COLOR_CLASS_TONE: Record<string, StatTone> = {
  "text-[var(--color-success)]": "ok",
  "text-[var(--color-warning)]": "warn",
  "text-[var(--color-danger)]": "danger",
  "text-[var(--color-primary)]": "accent",
};

function toneOf(tile: WorkspaceOverviewTile): StatTone | undefined {
  if (tile.tone) return tile.tone;
  if (!tile.colorClass) return undefined;
  // The zero-suppression rule, for the un-migrated `colorClass` callers.
  if (!(Number(tile.value) > 0)) return undefined;
  return COLOR_CLASS_TONE[tile.colorClass] ?? "accent";
}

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
        <div className={`grid ${COL_CLASS[columns]} gap-px bg-[var(--glass-border)]`}>
          {Array.from({ length: skeletonCount }).map((_, i) => (
            <StatCard key={i} label="" value="" layout="row" bare loading />
          ))}
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard className={`p-0 overflow-hidden ${className ?? ""}`}>
      {/* `gap-px` over a hairline background, not `divide-x divide-y`: the
          divide utilities left a dangling edge whenever the tile count did not
          fill the last row, which is exactly what a 7-in-4-columns grid does.
          Each StatCard is opaque (`bare` gives it its own `--surface` fill),
          so the background only shows through as the 1px seams. */}
      <div className={`grid ${COL_CLASS[columns]} gap-px bg-[var(--glass-border)]`}>
        {tiles.map((tile) => (
          <StatCard
            key={tile.label}
            label={tile.label}
            value={tile.value}
            icon={tile.icon}
            tone={toneOf(tile)}
            layout="row"
            bare
          />
        ))}
      </div>
    </GlassCard>
  );
}
