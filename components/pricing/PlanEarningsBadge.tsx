"use client";

import { useState } from "react";
import { Info, TrendingUp } from "lucide-react";
import {
  computePlanEarnings,
  formatUSD,
  EARNINGS_ASSUMPTIONS,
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
  const a = EARNINGS_ASSUMPTIONS;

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
          <ul className="flex flex-col gap-1.5 text-xs leading-relaxed text-themed-muted">
            <li>
              RippleUGC automates upload &amp; cross-posting, about{" "}
              <span className="nums font-semibold text-themed">
                {a.minutesSavedPerVideo} min saved
              </span>{" "}
              per video.
            </li>
            <li>
              {PLAN_LABEL[plan]}:{" "}
              <span className="nums font-semibold text-themed">
                {e.brands} brands × {a.videosPerBrandPerDay}/day ={" "}
                {e.videosPerDay} videos/day
              </span>
              .
            </li>
            <li>
              That&apos;s ~
              <span className="nums font-semibold text-themed">
                {e.hoursSavedPerMonth} hrs
              </span>{" "}
              back each month, enough to film{" "}
              <span className="nums font-semibold text-themed">
                ~{e.extraVideosPerMonth} more videos
              </span>
              .
            </li>
            <li>
              At <span className="nums">${a.payPerVideo}</span>/video, that&apos;s{" "}
              <span className="nums font-semibold text-[var(--color-success)]">
                ~{formatUSD(e.monthlyEarnings)}+/month
              </span>{" "}
              in extra earning potential.
            </li>
          </ul>
          <p className="mt-2 font-mono text-micro uppercase text-themed-dim">
            Rough estimate. Doesn&apos;t include view bonuses.
          </p>
        </div>
      )}
    </div>
  );
}
