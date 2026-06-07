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
import { Users, Video, Eye, DollarSign } from "lucide-react";
import type { ComponentType } from "react";
import type { HeroKpis, KpiDelta } from "@/lib/community/dashboard-types";
import {
  ACCENT,
  DeltaPill,
  fmtCompact,
  fmtCurrency,
} from "./chart-kit";

interface HeroKpiRowProps {
  hero: HeroKpis;
}

interface KpiSpec {
  label: string;
  value: string;
  delta: KpiDelta;
  icon: ComponentType<{ className?: string }>;
  /** Accent hue (a `--chart-*` var) for the icon chip + top hairline. */
  accent: string;
}

export function HeroKpiRow({ hero }: HeroKpiRowProps) {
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
    {
      label: "Earnings",
      value: fmtCurrency(hero.totalEarnings),
      delta: hero.deltas.earnings,
      icon: DollarSign,
      accent: ACCENT.earnings,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card, i) => {
        const Icon = card.icon;
        const isUp = card.delta.direction === "up";
        const isDown = card.delta.direction === "down";
        const deltaTone =
          card.delta.deltaPct === null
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

            {/* Delta + comparison period on one quiet line. */}
            <div className="mt-3 flex items-center gap-2">
              <DeltaPill
                direction={card.delta.direction}
                deltaPct={card.delta.deltaPct}
              />
              <span className={`text-[11px] font-medium ${deltaTone}`}>
                {card.delta.deltaPct === null
                  ? "new this period"
                  : "vs. prior 30 days"}
              </span>
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}
