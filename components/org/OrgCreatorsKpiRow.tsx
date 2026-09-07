"use client";

/**
 * OrgCreatorsKpiRow — the ONE hero KPI band above BOTH creator rosters
 * (/brand/creators and /community/creators).
 *
 * The two pages used to hand-roll their own `kpis` array over the same rows:
 * brand emitted four tiles ABOVE the invite surface, community emitted three
 * BELOW it, under different labels ("Creators" vs "Total Creators") and a
 * different formatter (`String(n)` vs `fmtCompact`). Same feature, two
 * presentations — exactly the drift the roster unification exists to stop.
 * One component means the band cannot diverge again by accident.
 *
 * MONEY is the ONE sanctioned difference (CR-8). It rides the SAME
 * `showEarnings` opt-in the shared roster already takes
 * (components/org/OrgCreatorsRoster) rather than a second flag, and its label
 * is read from `CREATOR_MONEY_SORT_COLUMN_LABEL` in lib/org/creator-sort.ts —
 * the one place the money exception is named. A page that does not pass
 * `showEarnings` cannot render a money tile, and the community page simply
 * never passes it.
 *
 * Formatters come from the PURE components/leaderboard/format module, not from
 * the chart-kit re-export: this band needs two number formatters, not recharts.
 */
import type { ComponentType, SVGProps } from "react";
import { Users, Video, Eye, DollarSign } from "lucide-react";
import { StatCard } from "@/components/ui/StatCard";
import { fmtCompact, fmtMoney } from "@/components/leaderboard/format";
import { CREATOR_MONEY_SORT_COLUMN_LABEL } from "@/lib/org/creator-sort";
import type { OrgRosterCreator } from "@/lib/org/roster-row";

/** One tile in the band. */
export interface OrgCreatorsKpi {
  label: string;
  /** Pre-formatted figure. */
  value: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** True for the MONEY tile — the only tile the community lens never gets. */
  money: boolean;
}

/**
 * The money-free tiles BOTH lenses always show, in render order. Named here
 * because this module IS the band's contract; the parity guard compares the
 * two RENDERED bands against each other rather than restating this list.
 */
export const SHARED_CREATOR_KPI_LABELS = [
  "Total Creators",
  "Total Videos",
  "Total Views",
] as const;

/**
 * The MONEY tile's label. Read from the shared money contract so the exception
 * stays named in exactly one place (lib/org/creator-sort.ts).
 */
export const BRAND_ONLY_CREATOR_KPI_LABEL: string =
  CREATOR_MONEY_SORT_COLUMN_LABEL.paid;

/** Everything a tile needs off a roster row — nothing else is read. */
export type OrgCreatorsKpiRow = Pick<
  OrgRosterCreator,
  "totalViews" | "videoCount" | "totalPaid"
>;

/**
 * Build the band for a lens. PURE — exported so a guard can compare the two
 * lenses' tile sets without rendering, and so the component below has no
 * branching of its own.
 */
export function orgCreatorsKpis(
  creators: readonly OrgCreatorsKpiRow[],
  showEarnings = false,
): OrgCreatorsKpi[] {
  const tiles: OrgCreatorsKpi[] = [
    {
      label: SHARED_CREATOR_KPI_LABELS[0],
      value: fmtCompact(creators.length),
      icon: Users,
      money: false,
    },
    {
      label: SHARED_CREATOR_KPI_LABELS[1],
      value: fmtCompact(creators.reduce((sum, c) => sum + c.videoCount, 0)),
      icon: Video,
      money: false,
    },
    {
      label: SHARED_CREATOR_KPI_LABELS[2],
      value: fmtCompact(creators.reduce((sum, c) => sum + c.totalViews, 0)),
      icon: Eye,
      money: false,
    },
  ];
  if (showEarnings) {
    tiles.push({
      label: BRAND_ONLY_CREATOR_KPI_LABEL,
      value: fmtMoney(creators.reduce((sum, c) => sum + (c.totalPaid ?? 0), 0)),
      icon: DollarSign,
      money: true,
    });
  }
  return tiles;
}

/**
 * Column classes per tile count. Written as WHOLE literals (never composed
 * from a template string) because Tailwind v3 scans source text — a
 * `xl:grid-cols-${n}` would be purged and the band would silently collapse to
 * one column.
 */
const COLUMNS_CLASS: Record<number, string> = {
  3: "grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3",
  4: "grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4",
};

export function OrgCreatorsKpiRow({
  creators,
  showEarnings = false,
}: {
  creators: readonly OrgCreatorsKpiRow[];
  /** MONEY opt-in — the brand lens only (CR-8). Same flag as the roster. */
  showEarnings?: boolean;
}) {
  const kpis = orgCreatorsKpis(creators, showEarnings);
  return (
    <div
      data-testid="creators-kpi-row"
      className={`grid ${COLUMNS_CLASS[kpis.length] ?? COLUMNS_CLASS[3]}`}
    >
      {kpis.map((kpi) => (
        <StatCard
          key={kpi.label}
          label={kpi.label}
          value={kpi.value}
          icon={kpi.icon}
        />
      ))}
    </div>
  );
}
