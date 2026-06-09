"use client";

/**
 * Visual 16 — Hero KPI row. Four large, visually dominant cards (Members ·
 * Videos · Views · Earnings) each carrying a 30d-vs-prior-30d ▲/▼ delta pill.
 * This is the top of the dashboard hierarchy: bigger type, accent gradients,
 * and the period-over-period story up front.
 *
 * Client-safe: types from `@/lib/community/dashboard-types` only. Earnings here
 * are read-only METRICS (leader path) — see docs/plans/community-dashboard.md.
 */
import { motion } from "framer-motion";
import { Users, Video, Eye, DollarSign, Target } from "lucide-react";
import type { ComponentType } from "react";
import type { HeroKpis, KpiDelta } from "@/lib/community/dashboard-types";
import { cpm as computeCpm, fmtCpm } from "@/lib/brand/cpm";
import {
  ACCENT,
  DeltaPill,
  fmtCompact,
  fmtCurrency,
} from "./chart-kit";

interface HeroKpiRowProps {
  hero: HeroKpis;
  /**
   * BRAND-only: when true, append a "CPM" tile (Total Paid ÷ Views × 1000).
   * Omitted/false on the community dashboard so its hero row stays the four
   * money-free-framed KPIs, byte-for-byte unchanged. The CPM is derived from
   * the hero's own `totalEarnings`/`totalViews` so it always reconciles with
   * the Views tile beside it.
   */
  showCpm?: boolean;
  /**
   * BRAND-only: when true, drop the "Earnings" tile. On a brand dashboard
   * that number is the brand's accrued SPEND — surfaced as "Total Paid" on
   * the creators table and the payments page — and showing it as "Earnings"
   * here read as nonsense to brands (owner feedback). The community
   * dashboard never sets this (members' earnings ARE the story there).
   */
  hideEarnings?: boolean;
}

interface KpiSpec {
  label: string;
  value: string;
  /** Period-over-period delta. `null` for a derived KPI (CPM) that has no
   *  trailing-window comparison — the card then shows a static caption. */
  delta: KpiDelta | null;
  icon: ComponentType<{ className?: string }>;
  /** Accent hue (a `--chart-*` var) for the icon chip + top hairline. */
  accent: string;
  /** Static caption shown under a delta-less KPI (CPM). */
  caption?: string;
}

export function HeroKpiRow({
  hero,
  showCpm = false,
  hideEarnings = false,
}: HeroKpiRowProps) {
  const cards: KpiSpec[] = [
    {
      label: "Members",
      value: fmtCompact(hero.totalMembers),
      delta: hero.deltas.members,
      icon: Users,
      accent: ACCENT.members,
    },
    {
      label: "Videos",
      value: fmtCompact(hero.totalVideos),
      delta: hero.deltas.videos,
      icon: Video,
      accent: ACCENT.videos,
    },
    {
      label: "Views",
      value: fmtCompact(hero.totalViews),
      delta: hero.deltas.views,
      icon: Eye,
      accent: ACCENT.views,
    },
  ];

  // Community keeps the Earnings tile; a brand hides it (its spend is framed
  // as "Total Paid" on the creators table / payments page instead).
  if (!hideEarnings) {
    cards.push({
      label: "Earnings",
      value: fmtCurrency(hero.totalEarnings),
      delta: hero.deltas.earnings,
      icon: DollarSign,
      accent: ACCENT.earnings,
    });
  }

  // BRAND-only tile: CPM = Total Paid ÷ Views × 1000 (cost to reach 1,000
  // views). Derived from the hero's own totals so it reconciles with the
  // Views tile; "—" when there are no views (cpm() returns null).
  if (showCpm) {
    cards.push({
      label: "CPM",
      value: fmtCpm(computeCpm(hero.totalEarnings, hero.totalViews)),
      delta: null,
      icon: Target,
      accent: ACCENT.positive,
      caption: "cost per 1K views",
    });
  }

  // 4 tiles → a clean xl:4-up; 5 tiles → xl:5-up so the last tile sits inline.
  const gridCols = cards.length >= 5 ? "xl:grid-cols-5" : "xl:grid-cols-4";

  return (
    <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${gridCols}`}>
      {cards.map((card, i) => {
        const Icon = card.icon;
        const isUp = card.delta?.direction === "up";
        const isDown = card.delta?.direction === "down";
        const deltaTone =
          !card.delta || card.delta.deltaPct === null
            ? "text-themed-dim"
            : isUp
              ? "text-emerald-600 dark:text-emerald-400"
              : isDown
                ? "text-rose-600 dark:text-rose-400"
                : "text-themed-dim";

        return (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.45,
              ease: [0.16, 1, 0.3, 1],
              delay: i * 0.07,
            }}
            className="chart-card relative flex flex-col overflow-hidden p-5 sm:p-6"
          >
            {/* Accent hairline + soft corner glow for hierarchy. */}
            <span
              aria-hidden
              className="absolute inset-x-0 top-0 h-[3px]"
              style={{ background: card.accent }}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full opacity-[0.10] blur-2xl"
              style={{ background: card.accent }}
            />

            <div className="flex items-start justify-between">
              {/* Eyebrow label */}
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
                {card.label}
              </p>
              <span
                aria-hidden
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{
                  background: `color-mix(in srgb, ${card.accent} 14%, transparent)`,
                  color: card.accent,
                }}
              >
                <Icon className="h-[18px] w-[18px]" />
              </span>
            </div>

            {/* The focal number — large, heavy, tabular. */}
            <p className="nums mt-3 text-[40px] font-bold leading-none tracking-tight text-themed">
              {card.value}
            </p>

            {/* Delta + comparison period on one quiet line. A delta-less KPI
                (CPM) shows a static caption instead of the ▲/▼ pill. */}
            <div className="mt-3 flex items-center gap-2">
              {card.delta ? (
                <>
                  <DeltaPill
                    direction={card.delta.direction}
                    deltaPct={card.delta.deltaPct}
                  />
                  <span className={`text-[11px] font-medium ${deltaTone}`}>
                    {card.delta.deltaPct === null
                      ? "new this period"
                      : "vs. prior 30 days"}
                  </span>
                </>
              ) : (
                <span className="text-[11px] font-medium text-themed-dim">
                  {card.caption}
                </span>
              )}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}
