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
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface PlanEarningsBadgeProps {
  plan: SoldTier;
  className?: string;
}

/**
 * i18n-exempt: plan tier names. "Ripple Lite", "Creator Pro" and "Ripple Max"
 * are PRODUCT names — they are what the buyer sees on the card, on the Stripe
 * receipt and in the app, in every language. Translating them would invent
 * three tiers that do not exist.
 */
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
 *
 * ═══ COPY LIVES IN THE `landing` CATALOGUE ════════════════════════════════
 * `app/page.tsx` mounts `EditorLocaleProvider persist={false}`, so this badge
 * renders in the visitor's language there. `/pricing` mounts no provider and
 * `useEditorT` falls back to English outside one, so that page is unchanged.
 *
 * ⚠️ THE MONEY IS A `{token}`, WHICH IS WHAT KEEPS `$266` UPRIGHT IN URDU.
 * `translate()` bidi-isolates every substituted value; a `$` typed as a raw
 * literal beside `{formatUSD(...)}` in JSX gets no isolate and flips to the
 * wrong side of the figure. `formatUSD` already emits the symbol, so the
 * whole money string arrives as one isolated value.
 */
export function PlanEarningsBadge({
  plan,
  className = "",
}: PlanEarningsBadgeProps) {
  const t = useEditorT("landing");
  const [open, setOpen] = useState(false);
  const e = computePlanEarnings(plan);

  /**
   * THE ASSUMPTION, IN ONE LINE, SO A READER CAN FALSIFY IT. Every figure in
   * it is interpolated from the same call that produced the headline — there
   * is no sentence here that can be true of a number the card is not showing.
   */
  const assumption = t("badge.assumption", {
    plan: PLAN_LABEL[plan],
    videosPerDay: e.videosPerDay,
    minutesSaved: e.minutesSavedPerVideo,
    days: DAYS_PER_MONTH,
    hoursBack: formatHours(e.hoursSavedPerMonth),
    minutesPerVideo:
      FLOW_DEFAULTS.minutesPerLeg.ideate +
      FLOW_DEFAULTS.minutesPerLeg.film +
      FLOW_DEFAULTS.minutesPerLeg.edit +
      FLOW_DEFAULTS.minutesPerLeg.post,
    basePay: formatUSD(FLOW_DEFAULTS.basePayPerVideo),
  });

  /**
   * Three WHOLE sentences, not one sentence with a clause dropped into it.
   * "Bound by {x}." reads fine in English and is unbuildable in a language
   * that puts the bound before the verb, so the branch picks a key.
   */
  const boundKey =
    e.boundBy === "plan-posting-cap"
      ? "badge.bound.postingCap"
      : e.boundBy === "working-day"
        ? "badge.bound.workingDay"
        : "badge.bound.brands";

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
        {t("badge.cta", { amount: formatUSD(e.monthlyEarnings) })}
        <Info className="w-3 h-3 text-[var(--text-faint)]" aria-hidden="true" />
      </button>

      {open && (
        <div className="overlay-shadow absolute start-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-3rem)] rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 text-start">
          <p className="mb-2 text-[13px] font-medium text-[var(--text-primary)]">
            {t("badge.why", { amount: formatUSD(e.monthlyEarnings) })}
          </p>
          <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
            {assumption}
          </p>
          <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-faint)]">
            {t(boundKey)}
          </p>
        </div>
      )}
    </div>
  );
}
