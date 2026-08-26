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
  plan: "pro" | "max";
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
        <TrendingUp className="w-3.5 h-3.5 shrink-0" />
        Make up to {formatUSD(e.monthlyEarnings)}+/mo
        <Info className="w-3 h-3 text-[var(--text-faint)]" />
      </button>

      {open && (
        <div className="overlay-shadow absolute left-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-3rem)] rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 text-left">
          <p className="mb-2 text-[13px] font-medium text-[var(--text-primary)]">
            Why {formatUSD(e.monthlyEarnings)}+/mo?
          </p>
          <ul className="flex flex-col gap-1.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
            <li>
              RippleUGC automates upload &amp; cross-posting, about{" "}
              <span className="font-medium text-[var(--text-primary)]">
                {a.minutesSavedPerVideo} min saved
              </span>{" "}
              per video.
            </li>
            <li>
              {PLAN_LABEL[plan]}:{" "}
              <span className="font-medium text-[var(--text-primary)]">
                {e.brands} brands × {a.videosPerBrandPerDay}/day ={" "}
                {e.videosPerDay} videos/day
              </span>
              .
            </li>
            <li>
              That&apos;s ~
              <span className="font-medium text-[var(--text-primary)]">
                {e.hoursSavedPerMonth} hrs
              </span>{" "}
              back each month, enough to film{" "}
              <span className="font-medium text-[var(--text-primary)]">
                ~{e.extraVideosPerMonth} more videos
              </span>
              .
            </li>
            <li>
              At ${a.payPerVideo}/video, that&apos;s{" "}
              <span className="font-medium text-[var(--color-success)]">
                ~{formatUSD(e.monthlyEarnings)}+/month
              </span>{" "}
              in extra earning potential.
            </li>
          </ul>
          <p className="mt-2 text-[10px] text-[var(--text-faint)]">
            Rough estimate. Doesn&apos;t include view bonuses.
          </p>
        </div>
      )}
    </div>
  );
}
