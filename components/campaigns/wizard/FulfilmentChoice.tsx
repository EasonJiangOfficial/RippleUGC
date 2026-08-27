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
 * ⚠️ EVERY NUMBER HERE IS READ, NEVER RE-TYPED. `BOOSTED_CAMPAIGN_CREDITS_PER_MONTH`
 * (lib/plan/boosted-campaigns.ts, itself `priceCredits("BOOSTED_CAMPAIGN")`) and
 * `PREMIUM_POST_CREDITS` (lib/plan/max-benefits.ts, `priceCredits("PREMIUM_POST")`)
 * are the SAME constants the boost route and the composer's premium-rail control
 * read — so this screen can never quote a different price than what actually
 * gets charged. The included-count is `includedBoostedCampaigns(plan)`
 * (PRO 1 / MAX 3 today), so a plan-tier change updates this copy automatically —
 * see that module for why a fixed number must never be hand-typed here (a
 * separate unit is concurrently changing what TRIAL includes).
 *
 * The two-rail explanation reuses `PLAN_RAILS_SUMMARY` (lib/plan-features.ts)
 * verbatim — the exact sentence already vetted for every other pricing surface —
 * rather than drafting new marketing copy for a fact that must stay identical
 * everywhere it appears.
 *
 * Plan + eligibility come from `useCreditBalance()`, the same hook every other
 * credit surface reads (`CreditBalanceCard`, `SidebarCredits`) — this never
 * re-fetches or re-derives the user's plan a second way. See
 * `BoostCampaignPanel` for the sibling surface (this same campaign's fulfilment
 * toggle, AFTER creation) — the "free, unlimited" and ineligible-plan copy below
 * is deliberately the same wording as that panel's.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Rocket, Zap } from "lucide-react";
import type { Plan as PrismaPlan } from "@prisma/client";

import { useCreditBalance } from "@/components/credits/use-credit-balance";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  includedBoostedCampaigns,
} from "@/lib/plan/boosted-campaigns";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
import { PLAN_RAILS_SUMMARY } from "@/lib/plan-features";

export type FulfilmentValue = "NORMAL" | "BOOSTED";

/** `0.5 -> "$0.50"`. 1 credit is exactly $1.00 (lib/credits/cash-value.ts). */
function dollars(credits: number): string {
  return `$${credits.toFixed(2)}`;
}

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
  const included = planKnown ? includedBoostedCampaigns(plan) : 0;

  // How many included slots are already spent. Server-measured with the ONE
  // counting predicate (BOOSTED_CAMPAIGN_WHERE) so the badge can never
  // disagree with what the charge path prices against. `null` until it lands;
  // the badge falls back to the plain entitlement rather than showing a wrong
  // figure. A failure is silent on purpose: this is a label, not a gate.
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

  return (
    <div className="space-y-3" data-testid="fulfilment-choice">
      <div>
        <p className="text-xs uppercase tracking-wide text-themed-dim">
          Normal or boosted?
        </p>
        <p className="mt-1 text-sm text-themed-muted">{PLAN_RAILS_SUMMARY}</p>
      </div>

      <div
        role="radiogroup"
        aria-label="UGC Deal fulfilment"
        className="grid gap-3 sm:grid-cols-2"
      >
        <label
          className={`flex cursor-pointer flex-col gap-2 rounded-xl border p-4 transition-colors ${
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
              aria-label="Normal: auto-posting"
            />
            <Zap className="h-4 w-4 text-themed-dim" aria-hidden="true" />
            <span className="font-medium text-themed">
              Normal: auto-posting
            </span>
          </div>
          <p className="text-xs text-themed-muted">
            Posts go out through the API, automatically. Free, and unlimited,
            on every plan.
          </p>
        </label>

        {(
        <label
          className={`flex flex-col gap-2 rounded-xl border p-4 transition-colors ${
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
              aria-label="Boosted: auto-posting and auto-warmup"
            />
            <Rocket className="h-4 w-4 text-themed-dim" aria-hidden="true" />
            <span className="font-medium text-themed">
              Boosted: auto-posting + auto-warmup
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

          {/* ⛳ PRICING AS UI, NOT PROSE (owner 2026-08-26: *"for boosted I
              dont like the paragrpah just expresss that in the ui on the card
              maybe a lable or something"*, and earlier *"it should reflect
              that in the ui insteadd, '2/3 included' or something like
              that"*).
              THREE facts, three labels, all still present: what the plan
              includes (a LIVE count, not a static "3 a month"), what an extra
              one costs, and the per-post per-platform charge. Every number is
              read from the shared source or the server; nothing here restates
              a pricing rule. */}
          {planKnown && eligible && (
            <div
              data-testid="boosted-price"
              className="flex flex-wrap items-center gap-1.5"
            >
              {included > 0 && (
                <span
                  data-testid="boosted-included-count"
                  className="border border-themed px-2 py-0.5 text-[11px] text-themed"
                >
                  {/* Says LEFT explicitly. "2 of 3 included" reads both ways,
                      and BoostCampaignPanel's own "Included used" stat counts
                      the other direction; an unlabelled figure here would put
                      two contradictory readings on one product. */}
                  <span className="font-mono tabular-nums">
                    {usedIncluded === null ? included : Math.max(0, included - usedIncluded)}
                  </span>{" "}
                  left of <span className="font-mono tabular-nums">{included}</span>{" "}
                  included
                </span>
              )}
              <span className="border border-themed px-2 py-0.5 text-[11px] text-themed-muted">
                Extra:{" "}
                <span className="font-mono tabular-nums">
                  {BOOSTED_CAMPAIGN_CREDITS_PER_MONTH}
                </span>{" "}
                credits ({dollars(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH)}) a month
                per UGC Deal
              </span>
              <span className="border border-themed px-2 py-0.5 text-[11px] text-themed-muted">
                <span className="font-mono tabular-nums">
                  +{PREMIUM_POST_CREDITS}
                </span>{" "}
                credits ({dollars(PREMIUM_POST_CREDITS)}) per platform, per post
              </span>
            </div>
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
