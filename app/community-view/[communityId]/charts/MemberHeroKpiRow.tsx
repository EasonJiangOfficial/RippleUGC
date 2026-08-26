"use client";

/**
 * MONEY-FREE hero KPI row for the CREATOR-FACING member view. Three cards —
 * Members · Videos · Views. This is the money-stripped twin of the LEADER
 * dashboard's Overview band: the leader's fourth "Earnings" card is
 * INTENTIONALLY ABSENT, and the `MemberHeroKpis` type it consumes carries no
 * earnings field — so there is nothing to render even by accident.
 *
 * Renders the SHARED `StatTile` (components/org/StatTile.tsx), which is the
 * same component `BrandOverviewSection` renders. It used to hand-roll its own
 * card — a 3px accent bar, a blurred corner glow, a tinted icon plate, a 40px
 * value and a bespoke eyebrow label — and its docstring claimed that was "the
 * EXACT card design ... so the member view matches the dashboard". It was not
 * and it did not: the redesign that removed those three devices from the leader
 * band never reached this file, so the same "MEMBERS / 14" rendered as two
 * different cards depending on who was looking. The words were wrong AND the
 * code was wrong; the code is what got fixed.
 *
 * ── THE CAPTIONS SAY WHAT ACTUALLY MOVED ────────────────────────────────────
 * The values here are ALL-TIME totals; the deltas are trailing-30d vs prior-30d
 * FLOW (see `aggregateMemberHeroKpis`). Pairing a stock number with a flow
 * delta under the old caption "vs. prior 30 days" read as the total having
 * moved 75%, which was never true — a roster of 14 whose joins-per-month rose
 * from 4 to 7 is not a roster that grew 75%. The captions now name the flow.
 * The leader band shows the roster with NO delta and the caption "current
 * roster", which is also correct, because the value IT shows is a
 * point-in-time snapshot and membership history is not retained (see
 * lib/brand/overview-types.ts). Same component, different data — which is the
 * rule, not a leftover inconsistency.
 *
 * Client-safe: types from `@/lib/community/member-view/dashboard-types` only —
 * NEVER the `@/lib/community` server barrel.
 */
import { Users, Video, Eye } from "lucide-react";
import type { ComponentType } from "react";
import type { MemberHeroKpis } from "@/lib/community/member-view/dashboard-types";
import type { KpiDelta } from "@/lib/community/dashboard-types";
import { fmtCompact } from "@/components/leaderboard/format";
import { StatTile, statTileGridClass } from "@/components/org/StatTile";
import type { IconMeaning } from "@/lib/design/icon-meaning";

interface MemberHeroKpiRowProps {
  hero: MemberHeroKpis;
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

const HERO_CARD_KEYS = {
  Members: "heroMembers",
  Videos: "heroVideos",
  Views: "heroViews",
} as const;

/**
 * Kept as a named export because the per-card-hide reflow tests import it.
 * Delegates to the shared grid so the member view and the leader band reflow
 * identically.
 */
export function heroRowClass(visibleCount: number): string {
  return statTileGridClass(visibleCount);
}

interface KpiSpec {
  label: keyof typeof HERO_CARD_KEYS;
  value: string;
  delta: KpiDelta;
  icon: ComponentType<{ className?: string }>;
  meaning: IconMeaning;
  /** What the DELTA measures — never what the value measures. */
  caption: string;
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
      meaning: "people",
      caption: "new members vs. prior 30 days",
    },
    {
      label: "Videos",
      value: fmtCompact(hero.totalVideos),
      delta: hero.deltas.videos,
      icon: Video,
      meaning: "content",
      caption: "new videos vs. prior 30 days",
    },
    {
      label: "Views",
      value: fmtCompact(hero.totalViews),
      delta: hero.deltas.views,
      icon: Eye,
      meaning: "performance",
      caption: "views in 30d vs. prior 30 days",
    },
  ];
  const cards = allCards.filter(
    (card) => !hidden.has(HERO_CARD_KEYS[card.label]),
  );
  if (cards.length === 0) return null;

  return (
    <div className={statTileGridClass(cards.length)}>
      {cards.map((card, i) => (
        <StatTile
          key={card.label}
          cardKey={HERO_CARD_KEYS[card.label]}
          index={i}
          label={card.label}
          value={card.value}
          icon={card.icon}
          meaning={card.meaning}
          delta={card.delta}
          caption={card.caption}
        />
      ))}
    </div>
  );
}
