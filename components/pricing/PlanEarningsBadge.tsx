"use client";

import { useState } from "react";
import { Info, TrendingUp } from "lucide-react";
import {
  computePlanEarnings,
  formatUSD,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  formatHours,
  type SoldTier,
} from "@/lib/pricing-display";

interface PlanEarningsBadgeProps {
  plan: SoldTier;
  className?: string;
}

const PLAN_LABEL: Record<SoldTier, string> = {
  lite: "Ripple Lite",
  pro: "Creator Pro",
  max: "Ripple Max",
};

/**
 * "Make up to $X+/mo" subheading with a hover/tap popover that breaks down
 * the estimate: time saved per video → reinvested into more videos → money.
 * Numbers come from computePlanEarnings so cards + landing always agree.
 *
 * The `variant: "light" | "themed"` prop is gone (V2.1). It existed because
 * the marketing landing page hardcoded raw white/gray Tailwind colours while
 * every in-app surface used themed tokens — so this file carried five parallel
 * class ternaries that resolved to the same intent. Under V2.1 the tokens
 * resolve per theme on every surface, and the landing page is on tokens too,
 * so the fork produced one output from two branches. Same removal, same
 * reasoning as `components/CompetitorComparisonTable.tsx`.
 */
export function PlanEarningsBadge({
  plan,
  className = "",
}: PlanEarningsBadgeProps) {
  const [open, setOpen] = useState(false);
  const e = computePlanEarnings(plan);

  /**
   * THE ASSUMPTION, IN ONE LINE, SO A READER CAN FALSIFY IT. Every figure in
   * it is interpolated from the same call that produced the headline — there
   * is no sentence here that can be true of a number the card is not showing.
   */
  const assumption = `${e.videosPerDay} videos/day × ${e.minutesSavedPerVideo} min automated × ${DAYS_PER_MONTH} days = ${formatHours(e.hoursSavedPerMonth)} hrs back, reinvested at ${FLOW_DEFAULTS.minutesPerLeg.ideate + FLOW_DEFAULTS.minutesPerLeg.film + FLOW_DEFAULTS.minutesPerLeg.edit + FLOW_DEFAULTS.minutesPerLeg.post} min a video and ${formatUSD(FLOW_DEFAULTS.basePayPerVideo)} base pay.`;

  return (
    <div
      className={`relative inline-flex ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex cursor-help items-center gap-1.5 text-body-sm font-semibold text-[var(--color-success)]"
      >
        <TrendingUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span className="nums">Make up to {formatUSD(e.monthlyEarnings)}+/mo</span>
        <Info className="w-3 h-3 text-themed-dim" aria-hidden="true" />
      </button>

      {open && (
        /* The frame, per spec § Components → Modals: a 1px load-bearing
           border plus a second hairline at outline-offset 5px. No blur. */
        <div className="absolute z-30 top-full left-0 mt-2 w-72 max-w-[calc(100vw-3rem)] border border-[var(--border-strong)] bg-[var(--surface)] p-4 text-left outline outline-1 outline-offset-[5px] outline-[var(--hairline)]">
          <p className="mb-2 text-heading-3 text-themed">
            Why <span className="nums">{formatUSD(e.monthlyEarnings)}+</span>/mo?
          </p>
          <p className="nums text-xs leading-relaxed text-themed-muted">
            {PLAN_LABEL[plan]}: {assumption}
          </p>
          <p className="mt-2 font-mono text-micro uppercase leading-relaxed text-themed-dim">
            Bound by {e.boundBy === "plan-posting-cap" ? "this plan's posting cap" : e.boundBy === "working-day" ? "an 8-hour day" : "the brands modelled"}. Rough estimate; you still need the campaigns.
          </p>
        </div>
      )}
    </div>
  );
}
