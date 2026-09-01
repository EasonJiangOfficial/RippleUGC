"use client";

/**
 * BoostedDealCostSummary — the ONE rendering of what a boosted UGC Deal costs.
 *
 * Owner, 2026-08-26, verbatim: *"you need to mention the cost of editing in
 * all these surfaces involvign sendign clips to be edited into a vieo, I dont
 * see a credit cost for anythign right now in the ui"*, scoped to include
 * *"posting with boosted campaigns becuase of autowarmup and posting cost"*.
 *
 * This block was inline in `FulfilmentChoice` and MISSING from `StepReview`,
 * which is the last screen before the deal is created and `boostRequestedAt`
 * is stamped. Extracted so the two surfaces cannot drift: the choice screen
 * and the confirm screen now render the same component, with the same test
 * ids, from the same constants.
 *
 * ⛳ ONE CHARGE, NOT TWO, SINCE 2026-08-31. `PREMIUM_POST_CREDITS` per
 * platform published to (posting and auto-warmup are one coupled action) is
 * the only price on this card now.
 *
 * ⛔ THE "Extra: 30 credits a month per UGC Deal" CHIP IS GONE. Owner, on the
 * inclusion: *"For Pro Yeah limited to three boosted campaigns. Once they meet
 * the three, then obviously make them upgrade to max, which is unlimited
 * boosted campaigns."* There is no extra to buy any more — past the inclusion
 * `boostCampaign` REFUSES (`PLAN_BOOST_CAP`) — so a chip quoting a price for
 * one would be advertising a purchase the server will not accept.
 *
 * ⚠️ EVERY NUMBER IS READ, NEVER RE-TYPED. Both constants are
 * `priceCredits(...)` against the versioned rate table (lib/credits/rates.ts),
 * the same values the boost route and the composer's premium-rail control
 * debit. The included count is `includedBoostedCampaigns(plan)` and the spent
 * count is server-measured through `GET /api/campaigns/boosted-picker`, which
 * counts with `BOOSTED_CAMPAIGN_WHERE` — the same predicate the charge path
 * prices against.
 *
 * ⛳ Q8: a plan outside the credit system is shown NO figure at all, not a
 * zero. Renders `null` until the plan is known and eligible, so a still
 * loading or non-boosting plan never sees a price.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { Plan as PrismaPlan } from "@prisma/client";

import { useCreditBalance } from "@/components/credits/use-credit-balance";
import {
  includedBoostedCampaigns,
  isUnlimitedIncluded,
} from "@/lib/plan/boosted-campaigns";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";

/** `0.5 -> "$0.50"`. 1 credit is exactly $1.00 (lib/credits/cash-value.ts). */
function dollars(credits: number): string {
  return `$${credits.toFixed(2)}`;
}

export interface BoostedDealCostSummaryProps {
  /** Rendered under the chips, inside the SAME eligibility gate, so a timing
   *  sentence can never appear on a screen that is showing no price. */
  readonly footnote?: ReactNode;
}

export function BoostedDealCostSummary({ footnote }: BoostedDealCostSummaryProps) {
  const { balance, loading } = useCreditBalance();
  const plan = (balance?.plan ?? null) as PrismaPlan | null;
  // Unknown while the balance hasn't resolved — never assume ineligible on a
  // still-loading plan (that would flash "upgrade to boost" at a MAX creator).
  const planKnown = plan !== null && !loading;
  /**
   * ⛳ SPEC Q8 IS THE SECOND HALF OF THIS, AND IT WAS MISSING. Owner's rule: a
   * creator outside the credit system must never be shown a credit figure, not
   * even a zero. `isExternalHandoffPlan` answers "may this tier be boosted at
   * all", which is a DIFFERENT question from "is this account charged in
   * credits" — and they come apart on exactly one live account type today, the
   * `{ metered: false, unlimited: true }` ADMIN branch, which is boost-eligible
   * and never billed. Quoting "30 credits a month" to an account that is never
   * debited is the same class of untruth as hiding a price from one that is.
   *
   * Both predicates, therefore, and in this order: entitlement first, money
   * second, the same ordering `evaluatePremiumRailOffer` and
   * `evaluateEditRequestReadiness` both use.
   */
  const eligible =
    planKnown && isExternalHandoffPlan(plan) && balance?.metered === true;
  const included = planKnown ? includedBoostedCampaigns(plan) : 0;

  // How many included slots are already spent. `null` until it lands; the badge
  // falls back to the plain entitlement rather than showing a wrong figure. A
  // failure is silent on purpose: this is a label, not a gate.
  const [usedIncluded, setUsedIncluded] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/campaigns/boosted-picker", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { usedIncluded?: unknown };
        if (live && typeof body.usedIncluded === "number") {
          setUsedIncluded(body.usedIncluded);
        }
      } catch {
        /* label only */
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!planKnown || !eligible) return null;

  /* ⛳ PRICING AS UI, NOT PROSE (owner 2026-08-26: *"for boosted I dont like
     the paragrpah just expresss that in the ui on the card maybe a lable or
     something"*, and earlier *"it should reflect that in the ui insteadd,
     '2/3 included' or something like that"*).
     THREE facts, three labels: what the plan includes (a LIVE count, not a
     static "3 a month"), what an extra one costs, and the per-post
     per-platform charge. */
  return (
    <div data-testid="boosted-price" className="flex flex-wrap items-center gap-1.5">
      {included > 0 && (
        <span
          data-testid="boosted-included-count"
          className="border border-themed px-2 py-0.5 text-[11px] text-themed"
        >
          {/* Says LEFT explicitly. "2 of 3 included" reads both ways, and
              BoostCampaignPanel's own "Included used" stat counts the other
              direction; an unlabelled figure here would put two contradictory
              readings on one product.

              ⛔ MAX's inclusion is `Infinity` since 2026-08-31, so the "left of
              N" arithmetic has no denominator there — it says so in words
              instead. Never "Infinity left". */}
          {isUnlimitedIncluded(included) ? (
            "Unlimited included"
          ) : (
            <>
              <span className="font-mono tabular-nums">
                {usedIncluded === null ? included : Math.max(0, included - usedIncluded)}
              </span>{" "}
              left of <span className="font-mono tabular-nums">{included}</span> included
            </>
          )}
        </span>
      )}
      <span className="border border-themed px-2 py-0.5 text-[11px] text-themed-muted">
        <span className="font-mono tabular-nums">+{PREMIUM_POST_CREDITS}</span>{" "}
        credits ({dollars(PREMIUM_POST_CREDITS)}) per platform, per post
      </span>
      {footnote && (
        <span
          data-testid="boosted-cost-timing"
          className="basis-full text-[11px] text-themed-muted"
        >
          {footnote}
        </span>
      )}
    </div>
  );
}
