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
 * TWO DISTINCT CHARGES, never collapsed into one figure:
 *   1. per POST: `PREMIUM_POST_CREDITS`, charged per platform published to
 *      (posting and auto-warmup are one coupled action).
 *   2. per DEAL: `BOOSTED_CAMPAIGN_CREDITS_PER_MONTH` a month, recurring, and
 *      only past the plan's INCLUDED allowance.
 *
 * ⛳ THE EXTRA IS REAL AND BOUNDED (owner, 2026-08-31: *"no for pro it's 1
 * boosted campaign included, with a ceiling of 3"*). Pro's 2nd and 3rd deals
 * are sold at that price; the 4th is refused with "upgrade to Max"
 * (`PLAN_BOOST_CAP`). A revision that briefly deleted this chip made every
 * deal past the first unsellable and Pro loss-making.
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

import {
  INCLUDED_FOR_ADMINS,
  isUnlimitedCredits,
  useCreditBalance,
} from "@/components/credits/use-credit-balance";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  boostedCampaignCeiling,
  includedBoostedCampaigns,
  isUnlimitedIncluded,
} from "@/lib/plan/boosted-campaigns";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
import { isFreeBoostedPlatform } from "@/lib/swello/free-platforms";

const platformDisplayName = (platform: string) => platform.charAt(0) + platform.slice(1).toLowerCase();

/** `0.5 -> "$0.50"`. 1 credit is exactly $1.00 (lib/credits/cash-value.ts). */
/* The dollar equivalent used to sit beside every credit figure here ("30
   credits ($30.00)"). Owner, 2026-09-04: "Don't mention dollars on this."
   Credits are the unit the creator buys and spends; the price of a credit
   lives on the credits page, not on the deal. */

export interface BoostedDealCostSummaryProps {
  /** Final confirmation uses the exact quote from the purchase route. */
  readonly quote?: { entitledCount: number | null; remainingIncluded: number | null; unlimited?: true } | null;
  /** Rendered under the chips, inside the SAME eligibility gate, so a timing
   *  sentence can never appear on a screen that is showing no price. */
  readonly footnote?: ReactNode;
  /** The deal's account platforms. A free one (Snapchat) gets its own chip;
   *  a deal with none shows no free-platform chip at all. */
  readonly platforms?: readonly string[];
}

export function BoostedDealCostSummary({ footnote, quote, platforms = [] }: BoostedDealCostSummaryProps) {
  const freePlatforms = [...new Set(platforms.filter(isFreeBoostedPlatform))];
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

  // How many included slots are already spent, AND how many there are.
  // `null` until they land. A failure is silent on purpose: this is a label,
  // not a gate.
  const [usedIncluded, setUsedIncluded] = useState<number | null>(null);
  const [entitledCount, setEntitledCount] = useState<number | null | undefined>(
    undefined,
  );
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/campaigns/boosted-picker", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as {
          usedIncluded?: unknown;
          entitledCount?: unknown;
        };
        if (!live) return;
        if (typeof body.usedIncluded === "number") {
          setUsedIncluded(body.usedIncluded);
        }
        // `null` on the wire is UNLIMITED, never "unknown" — see
        // `includedCountForWire`. `undefined` (this state's initial value) is
        // the only "not answered yet".
        if (typeof body.entitledCount === "number" || body.entitledCount === null) {
          setEntitledCount(body.entitledCount);
        }
      } catch {
        /* label only */
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  /**
   * ⛳ THE NUMBER A PURCHASE SURFACE SHOWS IS THE NUMBER THE CHARGE PATH
   * ENFORCES — so read the SERVER's entitlement, not the plan table.
   *
   * This used to be `includedBoostedCampaigns(plan)`: the plan TABLE, with the
   * trial's EFFECTIVE plan (MAX). A trialing creator was therefore told
   * "3 left of 3 included" on step 1 of the boosted wizard and again on the
   * step 7 review, walked all seven steps for a second deal, and was refused at
   * the end with `TRIAL_BOOST_CAP` — because the enforced allowance is
   * `boostedCampaignEntitlement(plan, 0, !trialFunded)`, clamped to
   * `TRIAL_BOOSTED_CAMPAIGN_CAP` (1). The client cannot compute that: `trialFunded`
   * is a server fact. `/api/campaigns/boosted-picker` already answers with the
   * clamped figure as `entitledCount`, and this component was already calling
   * it — so this is the SAME request, reading the field it should have read.
   *
   * Before it lands, fall back to the plan table (`undefined`), which is the
   * previous behaviour and never blanks the chip mid-load.
   */
  const included =
    quote ? (quote.entitledCount ?? Infinity) : entitledCount === undefined
      ? planKnown
        ? includedBoostedCampaigns(plan)
        : 0
      : (entitledCount ?? Infinity);

  // A full admin is never debited: one verdict, no price, no renewal, no
  // per-post chip. The footnote is the hook's timing sentence, which for an
  // admin only repeats this, so it is dropped.
  if (
    planKnown &&
    isExternalHandoffPlan(plan) &&
    (isUnlimitedCredits(balance) || quote?.unlimited === true)
  ) {
    return (
      <div data-testid="boosted-price" className="flex flex-wrap items-center gap-1.5">
        <span
          data-testid="boosted-cost-state"
          className="border border-[var(--color-success)] px-2 py-0.5 text-[11px] text-[var(--color-success)]"
        >
          {INCLUDED_FOR_ADMINS}
        </span>
      </div>
    );
  }

  if (!planKnown || !eligible) return null;

  /**
   * How many INCLUDED slots are still free. `null` while the server count is
   * in flight — never 0, which would read as "you are being charged".
   * Same arithmetic as the "N left of M" chip below, named once so the two
   * chips can never disagree about whether this deal is free.
   */
  const spareIncluded =
    quote ? (quote.remainingIncluded ?? Infinity) : usedIncluded === null ? null : Math.max(0, included - usedIncluded);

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

              ⛔ AN UNLIMITED INCLUSION has no denominator for "left of N", so
              it says so in words instead. Never "Infinity left". MAX's
              inclusion became a plain 3 on 2026-08-31 and this branch is now
              ADMIN-shaped only, but the record still allows the shape. */}
          {isUnlimitedIncluded(included) ? (
            "Unlimited included"
          ) : (
            <>
              <span className="font-mono tabular-nums">
                {spareIncluded ?? included}
              </span>{" "}
              left of <span className="font-mono tabular-nums">{included}</span> included
            </>
          )}
        </span>
      )}
      {/* ⛔ ONLY WHERE THERE IS SOMETHING TO SELL — an inclusion that never
          runs out has no paid band above it, so an "extra" chip would price a
          purchase that can never happen.

          ⛳ THE CEILING IS THE OTHER `Infinity`. MAX is 3 included and NO cap
          (owner, 2026-08-31: *"theres no cap of how many they can pay for"*),
          so the chip must still appear on MAX and must NOT print the word
          "Infinity" as its bound — it says "no cap" instead. Same rule, other
          number: never render either allowance raw. */}
    {!isUnlimitedIncluded(included) && boostedCampaignCeiling(plan) > included && (
        /* ⛳⛳ IS *THIS* DEAL FREE OR NOT — ANSWERED, NOT IMPLIED (owner,
           2026-09-01: *"the cost is confusing, say if its included or if it
           costs, dont make me work it out"*).
           It read "Extra: 30 credits ($30.00) a month per UGC Deal, no cap" in
           every state: a price list, not an answer. The creator had to read it
           against the "N left of M included" chip beside it and do the
           subtraction. This chip now leads with the verdict for the deal they
           are creating.

           ⛔ AND IT STILL NAMES THE PAID BAND AND THE CEILING IN BOTH STATES.
           An earlier revision of this change said only "This one is included"
           while a slot was spare, which deleted the fact that the NEXT one
           costs 30 a month and that Pro stops at 3 — the same information loss
           the docblock above records as having made Pro loss-making once
           already. Included or not, the price and the bound are on screen.

           ⛔ THE SPARE COUNT IS SERVER-MEASURED (`usedIncluded`, from
           /api/campaigns/boosted-picker, counted with `BOOSTED_CAMPAIGN_WHERE`
           — the predicate the charge path prices against). While it is still
           `null` the chip keeps the old neutral wording rather than guessing:
           telling someone "included" when they are about to be charged 30
           credits a month is the one error that must not happen here. No
           `?? 0` anywhere. */
        <span
          data-testid="boosted-cost-state"
          className={`border px-2 py-0.5 text-[11px] ${
            spareIncluded === null
              ? "border-themed text-themed-muted"
              : spareIncluded > 0
                ? "border-[var(--color-success)] text-[var(--color-success)]"
                : "border-themed text-themed"
          }`}
        >
          {spareIncluded === null
            ? "Extra: "
            : spareIncluded > 0
              ? "This one is included. Beyond included: "
              : "This one: "}
          <span className="font-mono tabular-nums">
            {BOOSTED_CAMPAIGN_CREDITS_PER_MONTH}
          </span>{" "}
          credits a month
          {spareIncluded === null ? " per UGC Deal" : ""}
          {isUnlimitedIncluded(boostedCampaignCeiling(plan)) ? (
            ", no cap"
          ) : (
            <>
              , up to{" "}
              <span className="font-mono tabular-nums">
                {boostedCampaignCeiling(plan)}
              </span>
            </>
          )}
        </span>
      )}
      {/* ⛔ NO "+" ON THIS NUMBER (owner, 2026-09-01: *"the + makes it look
          like addition"*). It read "+0.5 credits", which invites the reader to
          add it to the 30 above; it is a SEPARATE, per-platform, per-post
          charge, which the words already say. Checked before removing: this
          was the only "+" prefix on a figure in the app, so nothing else was
          leaning on it to mean "in addition to". */}
      <span className="border border-themed px-2 py-0.5 text-[11px] text-themed-muted">
        <span className="font-mono tabular-nums">{PREMIUM_POST_CREDITS}</span>{" "}
        credits per platform, per post
      </span>
      {/* Free Boosted platforms (Swello's unmetered ones) are never billed;
          named only when this deal has such an account. */}
      {freePlatforms.length > 0 && (
        <span data-testid="boosted-free-platforms" className="border border-themed px-2 py-0.5 text-[11px] text-themed-muted">
          {freePlatforms.map(platformDisplayName).join(", ")}: Free
        </span>
      )}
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
