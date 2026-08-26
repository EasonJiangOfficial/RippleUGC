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
 * "Make up to $X+/mo" line with a hover/tap popover that breaks down the
 * estimate: time saved per video → reinvested into more videos → money.
 * Numbers come from computePlanEarnings so cards + landing always agree.
 *
 * RIPPLE x LINEAR redesign: the `variant="light" | "themed"` prop is GONE.
 * It existed only because the landing page was hardcoded to the light theme
 * and needed its own `text-gray-400` / `bg-white` copy of every colour here;
 * the landing now flips with the rest of the app, so one token-driven set
 * serves both and the two palettes cannot drift apart.
 *
 * The figure keeps `--color-success`: it is a claim about money going UP,
 * which is exactly the semantic that token is for (spec §2). The popover
 * genuinely floats above the page, so it is one of the few places allowed the
 * single real drop shadow in the system (`.overlay-shadow`, spec §5).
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
        className="inline-flex cursor-help items-center gap-1.5 text-[13px] font-medium text-[var(--color-success)]"
      >
        <TrendingUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        Make up to {formatUSD(e.monthlyEarnings)}+/mo
        <Info className="w-3 h-3 text-[var(--text-faint)]" aria-hidden="true" />
      </button>

      {open && (
        <div className="overlay-shadow absolute left-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-3rem)] rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 text-left">
          <p className="mb-2 text-[13px] font-medium text-[var(--text-primary)]">
            Why {formatUSD(e.monthlyEarnings)}+/mo?
          </p>
          <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
            {PLAN_LABEL[plan]}: {assumption}
          </p>
          <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-faint)]">
            Bound by{" "}
            {e.boundBy === "plan-posting-cap"
              ? "this plan's posting cap"
              : e.boundBy === "working-day"
                ? "an 8-hour day"
                : "the brands modelled"}
            . Rough estimate; you still need the campaigns.
          </p>
        </div>
      )}
    </div>
  );
}
