"use client";

/**
 * THE org stat tile. One label, one number, one optional delta or caption, on
 * the shared `.chart-card` surface — rendered by EVERY org surface that shows a
 * headline metric, so the same metric cannot look like two different cards
 * depending on who is looking.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
 * Owner, 2026-08-24, with two screenshots of "MEMBERS / 14" rendering as two
 * visibly different cards: *"is it me or are there design inconsistnacies with
 * the dashboard the person in the org sees vs what the team in the org sees"*.
 *
 * It was not them. The RIPPLE x LINEAR redesign had already stripped three
 * decorative devices off this card — a 3px coloured bar across the top, a
 * blurred corner glow, and a tinted icon plate — and moved glyph colour to the
 * shared meaning map. `BrandOverviewSection`, `CostPerDownloadTile` and
 * `BrandSection` all took that change. Two files were missed, and one of them
 * was then CLONED:
 *
 *   • `app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx`
 *   • `components/campaigns/analytics/CampaignAnalyticsSection.tsx` — whose
 *     `HeroCard` docstring literally read "the member-view hero card design,
 *     campaign-flavored".
 *
 * So the drift was not a taste disagreement, it was an unfinished migration
 * with a straggler that propagated. This component is that migration finished
 * and made unrepeatable: the markup now lives in ONE place, and
 * `__tests__/design/org-stat-tile-is-shared.test.ts` fails the build if a
 * seventh hand-rolled variant appears on an org surface.
 *
 * ── WHAT MAY STILL DIFFER, DELIBERATELY ─────────────────────────────────────
 * The rule this encodes is "same component, different data and different
 * visible cards" — NOT "every org surface is identical". The member view
 * omits the leader's Earnings/Payouts card, and that difference is correct.
 * A surface chooses WHICH tiles to render and WHAT to put in them; it does not
 * get to choose what a tile looks like.
 *
 * ── THE MONEY-FREE MEMBER LENS ──────────────────────────────────────────────
 * This component takes a pre-formatted `value: string` and knows nothing about
 * money, so it neither enforces nor weakens the member-view guarantee. That
 * guarantee lives where it belongs and where it is structural: `MemberHeroKpis`
 * (lib/community/member-view/dashboard-types.ts) carries NO earnings field, and
 * the aggregator selects no pay column — so a member-view caller has nothing to
 * pass. Do not "helpfully" add a money prop here; it would not make money
 * reachable on that path, but it would make this docstring a lie.
 */

import { motion } from "framer-motion";
import type { ComponentType, ReactNode } from "react";

import { MeaningIcon } from "@/components/ui/MeaningIcon";
import type { IconMeaning } from "@/lib/design/icon-meaning";
import { DeltaPill } from "@/app/community/dashboard/charts/chart-kit";

/** The delta shape every org surface already produces (`KpiDelta`-compatible). */
export interface StatTileDelta {
  /** Rounded percent change; null renders DeltaPill's "New" badge. */
  deltaPct: number | null;
  direction: "up" | "down" | "flat";
}

export interface StatTileProps {
  label: string;
  /** PRE-FORMATTED. Callers run `fmtCompact` / `fmtCurrency` themselves. */
  value: string;
  icon: ComponentType<{ className?: string }>;
  /**
   * What this tile is ABOUT. Decides the glyph colour — see
   * docs/design/NOTION-LAYER.md, "Icon colour is identity". Two tiles about
   * the same thing get the same colour on purpose; that is the rotation the
   * map exists to stop.
   */
  meaning: IconMeaning;
  /** Mount-stagger index. */
  index?: number;
  /** ▲/▼ delta. Null/undefined renders `caption` alone. */
  delta?: StatTileDelta | null;
  /**
   * The line under the number. Shown alone when there is no delta, and beside
   * the pill when there is — so it must say WHAT MOVED, not just "vs. prior 30
   * days". A stock value with a flow delta beside it (an all-time roster total
   * next to a new-joins percentage) reads as the total having moved, which is
   * the factual half of the bug this component was written for.
   */
  caption?: string;
  /** Chips row under the number (per-platform split, paid/pending, …). */
  children?: ReactNode;
  /** Stable dashboard-card key — inventory + per-card hide. */
  cardKey?: string;
}

export function StatTile({
  label,
  value,
  icon: Icon,
  meaning,
  index = 0,
  delta,
  caption,
  children,
  cardKey,
}: StatTileProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.45,
        ease: [0.16, 1, 0.3, 1],
        delay: index * 0.07,
      }}
      data-testid="stat-tile"
      data-dashboard-card={cardKey}
      className="chart-card relative flex flex-col overflow-hidden p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-micro uppercase text-themed-muted">{label}</p>
        <MeaningIcon meaning={meaning} icon={Icon} className="h-3.5 w-3.5" />
      </div>

      <p className="nums text-heading-2 mt-2.5 text-themed">{value}</p>

      {children}

      {(delta || caption) && (
        <div className="mt-2.5 flex items-center gap-2">
          {delta && (
            <DeltaPill direction={delta.direction} deltaPct={delta.deltaPct} />
          )}
          {caption && (
            <span className="text-label text-themed-dim">
              {delta && delta.deltaPct === null ? "new this period" : caption}
            </span>
          )}
        </div>
      )}
    </motion.div>
  );
}

/**
 * The grid the tiles sit in. Columns follow the VISIBLE tile count, because
 * every org surface lets a manager hide individual cards and a 3-column grid
 * holding one tile looks broken.
 */
export function statTileGridClass(visibleCount: number): string {
  if (visibleCount <= 1) return "grid grid-cols-1 gap-4";
  if (visibleCount === 2) return "grid grid-cols-1 gap-4 sm:grid-cols-2";
  if (visibleCount === 3) return "grid grid-cols-1 gap-4 sm:grid-cols-3";
  return "grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4";
}
