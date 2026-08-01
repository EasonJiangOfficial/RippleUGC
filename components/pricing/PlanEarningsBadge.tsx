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
  /** "light" for the marketing landing page, "themed" for in-app surfaces. */
  variant?: "themed" | "light";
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
 */
export function PlanEarningsBadge({
  plan,
  variant = "themed",
  className = "",
}: PlanEarningsBadgeProps) {
  const [open, setOpen] = useState(false);
  const e = computePlanEarnings(plan);
  const a = EARNINGS_ASSUMPTIONS;

  const light = variant === "light";
  const subColor = light
    ? "text-emerald-600"
    : "text-emerald-600 dark:text-emerald-400";
  const subMuted = light ? "text-gray-400" : "text-themed-dim";
  const panelBg = light
    ? "bg-white border-gray-200 shadow-xl"
    : "bg-[var(--surface)] border border-themed shadow-xl";
  const panelText = light ? "text-gray-600" : "text-themed-muted";
  const panelStrong = light ? "text-gray-900" : "text-themed";

  return (
    <div
      className={`relative inline-flex ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1.5 text-sm font-semibold cursor-help ${subColor}`}
      >
        <TrendingUp className="w-3.5 h-3.5 shrink-0" />
        Make up to {formatUSD(e.monthlyEarnings)}+/mo
        <Info className={`w-3 h-3 ${subMuted}`} />
      </button>

      {open && (
        <div
          className={`absolute z-30 top-full left-0 mt-2 w-72 max-w-[calc(100vw-3rem)] rounded-xl p-4 text-left ${panelBg}`}
        >
          <p className={`text-sm font-bold mb-2 ${panelStrong}`}>
            Why {formatUSD(e.monthlyEarnings)}+/mo?
          </p>
          <ul
            className={`flex flex-col gap-1.5 text-xs leading-relaxed ${panelText}`}
          >
            <li>
              RippleUGC automates upload &amp; cross-posting, about{" "}
              <span className={`font-semibold ${panelStrong}`}>
                {a.minutesSavedPerVideo} min saved
              </span>{" "}
              per video.
            </li>
            <li>
              {PLAN_LABEL[plan]}:{" "}
              <span className={`font-semibold ${panelStrong}`}>
                {e.brands} brands × {a.videosPerBrandPerDay}/day ={" "}
                {e.videosPerDay} videos/day
              </span>
              .
            </li>
            <li>
              That&apos;s ~
              <span className={`font-semibold ${panelStrong}`}>
                {e.hoursSavedPerMonth} hrs
              </span>{" "}
              back each month, enough to film{" "}
              <span className={`font-semibold ${panelStrong}`}>
                ~{e.extraVideosPerMonth} more videos
              </span>
              .
            </li>
            <li>
              At ${a.payPerVideo}/video, that&apos;s{" "}
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                ~{formatUSD(e.monthlyEarnings)}+/month
              </span>{" "}
              in extra earning potential.
            </li>
          </ul>
          <p className={`mt-2 text-[10px] ${subMuted}`}>
            Rough estimate. Doesn&apos;t include view bonuses.
          </p>
        </div>
      )}
    </div>
  );
}
