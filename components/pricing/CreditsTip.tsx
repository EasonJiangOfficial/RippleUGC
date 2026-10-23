"use client";

/**
 * THE `i` BESIDE A CREDITS FIGURE — what those credits buy, in videos.
 *
 * Owner, 2026-09-04: *"next to the credits have an i that breaks down how many
 * videos those credits will get you"*. Owner, 2026-10-21: *"disable the
 * credits system except for editing"*. So the tip says one thing: how many
 * videos the month's credits edit. That credits are for editing only is said
 * once, in the posting note under the cards, not again here.
 *
 * `InfoTip` (components/ui) is a real `<button>` inside Radix's
 * `TooltipTrigger`, so it opens on FOCUS and on TAP as well as on hover.
 *
 * ⚠️ EVERY FIGURE IS DERIVED. `creditBreakdown()` (lib/pricing/credit-breakdown.ts)
 * prices through the ledger's own rate table, so the line cannot drift from
 * the charge.
 *
 * ⛔ IT RENDERS FOR CREDIT-METERED TIERS ONLY (Pro and Max).
 */
import { InfoTip } from "@/components/ui/InfoTip";
import { creditBreakdown } from "@/lib/pricing/credit-breakdown";
import type { CreditMeteredPlan } from "@/lib/credits/plans";
import type { Translator } from "@/lib/i18n/catalogue";

export function CreditsTip({
  t,
  plan,
  className = "text-[var(--loud-link)]",
}: {
  t: Translator<"landing">;
  plan: CreditMeteredPlan;
  /** The icon's colour: the loud plate's link by default, the page blue on a card. */
  className?: string;
}) {
  const b = creditBreakdown(plan);
  return (
    <InfoTip
      label={t("flow.plan.creditsTipLabel")}
      testId="credits-tip"
      className={className}
    >
      <ul className="flex list-none flex-col gap-1.5 p-0">
        <li className="nums">
          {t("flow.plan.creditsTip.edits", { edits: b.editOnlyVideos })}
        </li>
      </ul>
    </InfoTip>
  );
}
