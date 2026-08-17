"use client";

/**
 * MONEY-FREE hero KPI row for the CREATOR-FACING member view. Three large cards
 * — Members · Videos · Views — each with a 30d-vs-prior-30d ▲/▼ delta pill. This
 * is the money-stripped twin of the leader dashboard's `HeroKpiRow`: the leader's
 * fourth "Earnings" card is INTENTIONALLY ABSENT, and the `MemberHeroKpis` type
 * it consumes carries no earnings field — so there is nothing to render even by
 * accident.
 *
 * Reuses the SHARED chart-kit primitives (`DeltaPill`, `fmtCompact`, `ACCENT`)
 * and the EXACT card design (accent hairline, corner glow, big tabular number,
 * delta line) so the member view matches the dashboard.
 *
 * Client-safe: types from `@/lib/community/member-view/dashboard-types` only —
 * NEVER the `@/lib/community` server barrel.
 */
import { motion } from "framer-motion";
import { Users, Video, Eye } from "lucide-react";
import type { ComponentType } from "react";
import type { MemberHeroKpis } from "@/lib/community/member-view/dashboard-types";
import type { KpiDelta } from "@/lib/community/dashboard-types";
import {
  ACCENT,
  DeltaPill,
  fmtCompact,
} from "@/app/community/dashboard/charts/chart-kit";

interface MemberHeroKpiRowProps {
  hero: MemberHeroKpis;
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

const HERO_CARD_KEYS = {
  Members: "heroMembers",
  Videos: "heroVideos",
  Views: "heroViews",
} as const;

export function heroRowClass(visibleCount: number): string {
  if (visibleCount <= 1) return "grid grid-cols-1 gap-4";
  if (visibleCount === 2) return "grid grid-cols-1 gap-4 sm:grid-cols-2";
  return "grid grid-cols-1 gap-4 sm:grid-cols-3";
}

interface KpiSpec {
  label: keyof typeof HERO_CARD_KEYS;
  value: string;
  delta: KpiDelta;
  icon: ComponentType<{ className?: string }>;
  /** Accent hue (a `--chart-*` var) for the icon chip + top hairline. */
  accent: string;
}

export function MemberHeroKpiRow({ hero, hiddenCards }: MemberHeroKpiRowProps) {
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  const allCards: KpiSpec[] = [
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
  const cards = allCards.filter(
    (card) => !hidden.has(HERO_CARD_KEYS[card.label]),
  );
  if (cards.length === 0) return null;

  return (
    <div className={heroRowClass(cards.length)}>
      {cards.map((card, i) => {
        const Icon = card.icon;
        const isUp = card.delta.direction === "up";
        const isDown = card.delta.direction === "down";
        const deltaTone =
          card.delta.deltaPct === null
            ? "text-themed-dim"
            : isUp
              ? "text-[var(--chart-positive)]"
              : isDown
                ? "text-[var(--chart-negative)]"
                : "text-themed-dim";

        return (
          <motion.div
            key={card.label}
            data-dashboard-card={HERO_CARD_KEYS[card.label]}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.45,
              ease: [0.16, 1, 0.3, 1],
              delay: i * 0.07,
            }}
            className="chart-card relative flex flex-col overflow-hidden p-5 sm:p-6"
          >
            {/* Depth is STRUCTURAL in V2.1: a 3px inset accent rule, and
                nothing else. The blurred corner glow this used to carry was an
                atmospheric drop-shadow by another name — killed by the spec
                ("no blurs, no offset plates"). */}
            <span
              aria-hidden
              className="absolute inset-x-0 top-0 h-[3px]"
              style={{ background: card.accent }}
            />

            <div className="flex items-start justify-between">
              {/* Eyebrow label — micro mono caps, the system's label voice. */}
              <p className="font-mono text-micro uppercase text-themed-muted">
                {card.label}
              </p>
              <span
                aria-hidden
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center"
                style={{ color: card.accent }}
              >
                <Icon className="h-[18px] w-[18px]" />
              </span>
            </div>

            {/* The focal number — large, tabular, in the mono data voice. */}
            <p className="nums mt-3 font-mono text-[40px] font-semibold leading-none tracking-tight text-themed">
              {card.value}
            </p>

            {/* Delta + comparison period on one quiet line. */}
            <div className="mt-3 flex items-center gap-2">
              <DeltaPill
                direction={card.delta.direction}
                deltaPct={card.delta.deltaPct}
              />
              <span className={`font-mono text-micro uppercase ${deltaTone}`}>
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
