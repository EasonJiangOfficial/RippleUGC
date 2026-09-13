"use client";

/**
 * FulfilmentChoice — the explicit NORMAL vs BOOSTED choice, surfaced in BOTH
 * the create and join campaign wizards' Review step.
 *
 * Owner, 2026-08-14, verbatim: *"make sure a part of the flow for creating or
 * joining a campaign is whether it's a boosted campaign or a normal
 * campaign. I should mention how much it costs in terms of credit"* — and,
 * on what else to explain, *"the difference between posting and warmup"*.
 *
 * NOT a toggle with a default. `value` starts `null` and the caller MUST gate
 * its Finish button on `value !== null` (`primaryDisabled={fulfilment ===
 * null}`) — a silent default would pick BOOSTED or NORMAL for someone who
 * never chose, and one of those silently charges money the other doesn't.
 *
 * ⚠️ THE PRICES ARE NOT WRITTEN HERE ANY MORE. They live in ONE component,
 * `BoostedDealCostSummary` (components/campaigns/BoostedDealCostSummary.tsx),
 * which this screen and the wizard's final confirm step (`StepReview`) both
 * render. Owner, 2026-08-26: *"I dont see a credit cost for anythign right now
 * in the ui"* — the cost was on this screen and missing from the screen where
 * the deal is actually confirmed. Do not re-inline it here: two copies of a
 * price drift, and one of them is then a lie.
 *
 * The two-rail explanation reuses `PLAN_RAILS_SUMMARY` (lib/plan-features.ts)
 * verbatim — the exact sentence already vetted for every other pricing surface —
 * rather than drafting new marketing copy for a fact that must stay identical
 * everywhere it appears.
 *
 * ═══ ⛳ 2026-09-01 — THE TWO CARDS ARE PEERS NOW ═══════════════════════════
 * Owner, on this screen: *"normal looks like the bad option, its just because
 * theres nothing in it, use the space"*, and *"no one knows what an api is"*.
 *
 * NORMAL was not losing on merit, it was losing on LAYOUT. It carried one
 * two-line sentence beside a boosted card with a headline, two bullets and
 * three price chips, in a 768px shell that gave each card about 360px. So the
 * comparison read as "the full option and the empty one" before a word of it
 * was taken in.
 *
 * The fix is STRUCTURAL, not more prose: both cards now have the same shape,
 * a one-line promise over a bulleted list of the same length, and the grid is
 * `items-stretch` so they are the same height. Each card says what its rail
 * DOES about warm-up, which is the real difference and which no copy on this
 * screen stated before today. The shell also went from `max-w-3xl` to
 * `max-w-4xl` (CreateWizardChrome) so two columns have room to be peers.
 *
 * ⛔ "BOOSTING CANNOT BE SWITCHED BACK" STAYS PROMINENT. It is in the step's
 * own subheading AND on the boosted card itself, at the point of decision.
 * It is the only irreversible thing on this screen.
 *
 * Plan + eligibility come from `useCreditBalance()`, the same hook every other
 * credit surface reads (`CreditBalanceCard`, `SidebarCredits`) — this never
 * re-fetches or re-derives the user's plan a second way. See
 * `BoostCampaignPanel` for the sibling surface (this same campaign's fulfilment
 * toggle, AFTER creation) — the "free, unlimited" and ineligible-plan copy below
 * is deliberately the same wording as that panel's.
 */
import Link from "next/link";
import { Rocket, Zap } from "lucide-react";
import type { Plan as PrismaPlan } from "@prisma/client";

import { useCreditBalance } from "@/components/credits/use-credit-balance";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/lib/plan/boosted-campaigns";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { BoostedDealCostSummary } from "@/components/campaigns/BoostedDealCostSummary";
import {
  PLAN_RAILS_SUMMARY,
  PLAN_RAILS_SUMMARY_NO_CREDITS,
} from "@/lib/plan-features";
import { PostingRailsNote } from "@/components/pricing/PostingRailsNote";

export type FulfilmentValue = "NORMAL" | "BOOSTED";

/**
 * ⛳ THE OTHER HALF OF THE COMPARISON, WRITTEN DOWN AT LAST. Owner,
 * 2026-09-01: *"normal posting only works on an account thats already warmed
 * up, it doesnt warm it up before posting, only the phones do that"*.
 *
 * These mirror `BOOSTED_BENEFIT_POINTS` one for one — same count, same shape,
 * same bullet — so the two cards can be read against each other line by line.
 * The second point is the fact that decides the choice, and no copy anywhere
 * on this screen said it before today.
 *
 * ⛔ They are LOCAL rather than shared because they exist only here: the free
 * rail has no other surface that sells it. The moment a second surface needs
 * them, move them to lib/plan-features.ts beside `PLAN_RAILS_SUMMARY` rather
 * than re-typing them.
 */
const NORMAL_POINTS = [
  "Free on every plan, and unlimited.",
  "Best on an account that already posts regularly. It is not warmed up first.",
] as const;

export interface FulfilmentChoiceProps {
  readonly value: FulfilmentValue | null;
  readonly onChange: (next: FulfilmentValue) => void;
  readonly disabled?: boolean;
  // TOMBSTONE (owner 2026-08-26): `allowBoosted` lived here and was false in
  // exactly one place, the join wizard, because a joined UGC Deal could not be
  // boosted. Owner, verbatim: *"im telling you this is wrong you should be able
  // to choose normal vs boosted how else would it become boosted"*. A joined
  // deal is boostable now, counted against the plan entitlement exactly like
  // any other, so the flag has no false case left and is gone. Do not re-add a
  // "hide one of the two options" prop: Step 1 is titled "Choose your UGC Deal
  // type" and a single option is not a choice.
}

export function FulfilmentChoice({
  value,
  onChange,
  disabled,
}: FulfilmentChoiceProps) {
  const { balance, loading } = useCreditBalance();
  const plan = (balance?.plan ?? null) as PrismaPlan | null;
  // Unknown while the balance hasn't resolved — never assume ineligible on a
  // still-loading plan (that would flash "upgrade to boost" at a MAX creator).
  const planKnown = plan !== null && !loading;
  const eligible = planKnown && isExternalHandoffPlan(plan);
  // ═══ SPEC Q8 — THIS SCREEN IS THE ONE THAT NAMES CREDITS TO EVERYBODY ═════
  // A creator outside the credit system (LITE/FREE) must never be shown credit
  // copy, not even a zero. Two strings on this screen were unconditional: the
  // summary's closing "Credits are only for hands-on posting and for editing."
  // and the Normal card's "No credits, ever" chip. Both are read from the SAME
  // `balance.metered` narrowing `ActionCostNote` and `BoostedDealCostSummary`
  // use, so there is one rule on the page rather than three.
  //
  // ⛳ It waits for the fetch on purpose. An unresolved balance shows the
  // credit-free copy and the credit line appears when the plan is known, which
  // is what `BoostedDealCostSummary` on the same card already does — the other
  // order would flash credit copy at the creator who must not see it.
  const metered = !loading && balance?.metered === true;

  return (
    <div className="space-y-3" data-testid="fulfilment-choice">
      <div>
        <p className="text-xs uppercase tracking-wide text-themed-dim">
          Normal or boosted?
        </p>
        <PostingRailsNote
          summary={metered ? PLAN_RAILS_SUMMARY : PLAN_RAILS_SUMMARY_NO_CREDITS}
          className="mt-1 text-sm text-themed-muted"
        />
      </div>

      <div
        role="radiogroup"
        aria-label="UGC Deal fulfilment"
        className="grid items-stretch gap-3 sm:grid-cols-2"
      >
        <label
          className={`flex h-full cursor-pointer flex-col gap-2 rounded-xl border p-4 transition-colors ${
            value === "NORMAL"
              ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]"
              : "border-themed"
          }`}
        >
          <div className="flex items-center gap-2">
            <input
              type="radio"
              name="campaign-fulfilment"
              value="NORMAL"
              checked={value === "NORMAL"}
              onChange={() => onChange("NORMAL")}
              disabled={disabled}
              className="accent-[var(--color-primary)]"
              aria-label="Normal: non-phone posting"
            />
            <Zap className="h-4 w-4 text-themed-dim" aria-hidden="true" />
            <span className="font-medium text-themed">
              Normal: non-phone posting
            </span>
          </div>
          {/* ⛳ NO "API" (owner, 2026-09-01: *"no one knows what an api is"*),
              and the same one-line promise + bullet list the boosted card
              uses, so the two are compared on their CONTENT rather than on
              how much of each card is filled in. */}
          <p className="text-xs text-themed-muted">
            Ripple posts for you, automatically, on schedule.
          </p>
          <ul data-testid="normal-benefits" className="space-y-1">
            {NORMAL_POINTS.map((point) => (
              <li
                key={point}
                className="flex items-start gap-2 text-xs text-themed-muted"
              >
                <span
                  aria-hidden="true"
                  className="mt-[5px] h-[7px] w-[7px] shrink-0 border border-themed"
                />
                <span>{point}</span>
              </li>
            ))}
          </ul>
          {/* The counterweight to the boosted card's price chips: the whole
              point of this rail is that there is no price to print. Hidden for
              a creator outside the credit system — see the Q8 note above; the
              "Free on every plan, and unlimited." bullet still tells them the
              rail costs nothing, in words that name no currency they do not
              have. */}
          {metered && (
            <span
              data-testid="normal-no-credits"
              className="mt-auto w-fit border border-[var(--color-success)] px-2 py-0.5 text-[11px] text-[var(--color-success)]"
            >
              No credits, ever
            </span>
          )}
        </label>

        {(
        <label
          className={`flex h-full flex-col gap-2 rounded-xl border p-4 transition-colors ${
            eligible ? "cursor-pointer" : "opacity-60"
          } ${
            value === "BOOSTED"
              ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]"
              : "border-themed"
          }`}
        >
          <div className="flex items-center gap-2">
            <input
              type="radio"
              name="campaign-fulfilment"
              value="BOOSTED"
              checked={value === "BOOSTED"}
              onChange={() => onChange("BOOSTED")}
              disabled={disabled || !eligible}
              className="accent-[var(--color-primary)]"
              aria-label="Boosted: posting and warm-up on real phones"
            />
            <Rocket className="h-4 w-4 text-themed-dim" aria-hidden="true" />
            <span className="font-medium text-themed">
              Boosted: posting + warm-up on real phones
            </span>
          </div>
          {/* ⛳ WHAT BOOSTED ACTUALLY BUYS — the SHARED constants
              (lib/plan/boosted-campaigns.ts), not a fourth phrasing (owner,
              2026-08-14: "make sure people understand that a boosted campaign
              allows them to auto-post and auto-warm up … across all the
              different screens"). This is the screen where someone chooses
              the rail for the FIRST time, so it is the most consequential
              place for the benefit to be missing; what stood here named "our
              partner's phone farm", which is our supplier, not the customer's
              product. See lib/plan/boosted-campaigns.ts's docblock for why
              the wording avoids both "automatic" and the deleted in-app
              warmup product's name. */}
          <p className="text-xs text-themed-muted">
            {BOOSTED_BENEFIT_HEADLINE}
          </p>
          <ul data-testid="boosted-benefits" className="space-y-1">
            {BOOSTED_BENEFIT_POINTS.map((point) => (
              <li
                key={point}
                className="flex items-start gap-2 text-xs text-themed-muted"
              >
                <span
                  aria-hidden="true"
                  className="mt-[5px] h-[7px] w-[7px] shrink-0 bg-[var(--color-primary)]"
                />
                <span>{point}</span>
              </li>
            ))}
          </ul>

          {!planKnown && (
            <p className="text-xs text-themed-dim" data-testid="boosted-loading">
              Checking your plan…
            </p>
          )}

          {/* ⛳ ONE implementation of this copy, shared with StepReview
              (components/campaigns/BoostedDealCostSummary.tsx). It reads the
              plan and the included-slot count itself and renders NOTHING for a
              plan outside the credit system. */}
          <BoostedDealCostSummary />

          {/* ⛔ THE ONE IRREVERSIBLE THING ON THIS SCREEN, AT THE POINT OF
              DECISION. The step subheading says it too, but a creator who
              scans straight to the cards never reads a subheading. Boosting is
              ONE-WAY for a creator (owner 2026-08-26), so this is not a
              footnote. */}
          {eligible && (
            <p
              data-testid="boosted-one-way"
              className="mt-auto pt-1 text-xs font-medium text-themed"
            >
              Boosting cannot be switched back.
            </p>
          )}

          {planKnown && !eligible && (
            <>
              <p
                className="text-xs text-[var(--color-warning)]"
                data-testid="boosted-ineligible"
              >
                Your plan doesn&apos;t include boosted UGC Deals. Upgrade to Pro
                or Max to have your accounts warmed up and your posts sent for
                you.
              </p>
              {/* ⚠️ THE WAY OUT, AS A REAL LINK. This branch shipped the words
                  "Upgrade to Pro or Max" with nothing to press — the file did
                  not import `next/link` at all. It was the only correctly
                  GREYED-OUT boosted control in the tree and it still never
                  became actionable, which is the worst version of the bug: the
                  creator is told exactly what would fix it and given no way to
                  do it.

                  Same shape as the batch composer's locked auto-edit block
                  (components/posts/composer/BatchMaterialScreen.tsx) — reason
                  on the page, link beneath it, same classes — rather than a
                  fourth refusal pattern. The href and label come from the
                  SHARED `PLAN_UPGRADE_ACTION`, so this screen can never
                  disagree with the server's own refusals about where "upgrade"
                  goes.

                  No `stopPropagation` needed despite sitting inside the
                  `<label>`: per HTML's label activation behaviour a click on an
                  interactive-content descendant (an `<a href>`) does not
                  activate the control, and in this branch the radio is
                  `disabled` anyway. */}
              <Link
                href={PLAN_UPGRADE_ACTION.href}
                data-testid="boosted-ineligible-upgrade"
                className="mt-1.5 inline-block text-xs font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
              >
                {PLAN_UPGRADE_ACTION.label}
              </Link>
            </>
          )}
        </label>
        )}
      </div>
    </div>
  );
}
