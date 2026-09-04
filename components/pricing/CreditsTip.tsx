"use client";

/**
 * THE `i` BESIDE A CREDITS FIGURE — what those credits buy, in videos.
 *
 * Owner, 2026-09-04: *"next to the credits have an i that breaks down how many
 * videos those credits will get you in terms of videos fully edited and posted
 * to 3 platforms and warmed up and only warmup and posting to 3 platforms, also
 * mention how you can buy more credits at a discount"*, *"and how you can post
 * normally to all platforms without warmup and editing for free up to posting
 * limit"*, *"and it doesn't cost any credits"*.
 *
 * ⚠️ IT IS THE SAME PRIMITIVE AS `BoostedTip`. `InfoTip` (components/ui) is a
 * real `<button>` inside Radix's `TooltipTrigger`, so it opens on FOCUS and on
 * TAP as well as on hover, and the sentence is announced through
 * `aria-describedby` when it opens. A bare icon with a `title` is none of
 * those things.
 *
 * ⚠️ EVERY FIGURE IS DERIVED, NONE ARE TYPED. `creditBreakdown()`
 * (lib/pricing/credit-breakdown.ts) prices through the ledger's own rate table,
 * so the sentence cannot drift from the charge. The one thing the copy does NOT
 * quote is a discount percent — see that module's "WHAT IS DELIBERATELY ABSENT"
 * note: pack prices live in Stripe and are unreachable for an anonymous
 * landing visitor, so the ladder is described by its SHAPE and no number is
 * invented.
 *
 * ⛔ IT RENDERS FOR CREDIT-METERED TIERS ONLY. LITE is outside the credit
 * system (lib/credits/plans.ts) — not on a zero balance — so an `i` on a Lite
 * row would open a tooltip about a budget that tier can never hold.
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
      {/* Three sentences, three separate keys: they answer three different
          questions and a translator needs to be able to reorder inside each
          without the other two moving. */}
      <span className="block">
        {t("flow.plan.creditsTip.videos", {
          credits: b.credits,
          full: b.fullVideos,
          boostOnly: b.boostOnlyVideos,
          platforms: b.platforms,
        })}
      </span>
      {/* ⚠️ `{posts}` IS THE PLAN'S OWN CEILING, NOT THE WORDS "your daily
          limit". Owner: *"how you can post normally to all platforms without
          warmup and editing for free up to posting limit"* — a sentence that
          names the limit without saying it makes the reader go and look. It
          comes from `PLAN_LIMITS` through `creditBreakdown`, same as every
          other figure here. */}
      <span className="mt-2 block">
        {t("flow.plan.creditsTip.free", { posts: b.freePostsPerDay })}
      </span>
      <span className="mt-2 block">{t("flow.plan.creditsTip.packs")}</span>
    </InfoTip>
  );
}
