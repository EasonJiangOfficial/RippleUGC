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
  /** Accent hue for the icon chip + top hairline. */
  accent: string;
  iconClass: string;
}

export function HeroKpiRow({ hero }: HeroKpiRowProps) {
  const cards: KpiSpec[] = [
    {
      label: "Members",
      value: fmtCompact(hero.totalMembers),
      delta: hero.deltas.members,
      icon: Users,
      accent: ACCENT.members,
      iconClass: "text-indigo-500 dark:text-indigo-400",
    },
    {
      label: "Videos",
      value: fmtCompact(hero.totalVideos),
      delta: hero.deltas.videos,
      icon: Video,
      accent: ACCENT.videos,
      iconClass: "text-violet-500 dark:text-violet-400",
    },
    {
      label: "Views",
      value: fmtCompact(hero.totalViews),
      delta: hero.deltas.views,
      icon: Eye,
      accent: ACCENT.views,
      iconClass: "text-cyan-500 dark:text-cyan-400",
    },
    {
      label: "Earnings",
      value: fmtCurrency(hero.totalEarnings),
      delta: hero.deltas.earnings,
      icon: DollarSign,
      accent: ACCENT.earnings,
      iconClass: "text-emerald-500 dark:text-emerald-400",
    },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {cards.map((card, i) => {
        const Icon = card.icon;
        return (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.06 }}
            className="surface-card relative overflow-hidden p-5"
          >
            {/* Accent hairline + soft corner glow for hierarchy. */}
            <span
              aria-hidden
              className="absolute inset-x-0 top-0 h-[3px]"
              style={{ background: card.accent }}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full opacity-[0.12] blur-2xl"
              style={{ background: card.accent }}
            />

            <div className="flex items-center justify-between">
              <span
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl"
                style={{ background: `${card.accent}1A` }}
              >
                <Icon className={`h-5 w-5 ${card.iconClass}`} />
              </span>
              <DeltaPill
                direction={card.delta.direction}
                deltaPct={card.delta.deltaPct}
              />
            </div>

            <p className="mt-4 text-xs font-medium uppercase tracking-wide text-themed-dim">
              {card.label}
            </p>
            <p className="mt-1 text-3xl font-bold tracking-tight text-themed tabular-nums">
              {card.value}
            </p>
            <p className="mt-1 text-[11px] text-themed-dim">
              {card.delta.deltaPct === null
                ? "vs. prior 30 days"
                : `${fmtCompact(card.delta.current)} this 30d vs ${fmtCompact(
                    card.delta.previous,
                  )} prior`}
            </p>
          </motion.div>
        );
      })}
    </div>
  );
}
