"use client";

/**
 * PremiumRailControl — THE PER-POST CHOICE BETWEEN THE TWO FULFILMENT RAILS.
 *
 * ═══ WHAT IT IS SELLING ════════════════════════════════════════════════════
 * NOT "posting". Every plan already posts for free, every day, through the API
 * rail (Post-for-Me), bounded only by `PLAN_LIMITS[plan].postsPerDay`. What
 * this control buys is WHERE THE POST COMES FROM: an API post leaves a
 * datacentre IP through the official API; a premium post is made by hand on a
 * real phone on a residential mobile connection, after the partner has warmed
 * the account up. The platform treats the second one as though the creator
 * posted it themselves. The copy (lib/plan/premium-rail.ts) says exactly that,
 * because "2 credits to post" reads as a charge for something the creator
 * already has.
 *
 * ═══ ONE COMPONENT, TWO SURFACES ═══════════════════════════════════════════
 * Mounted by `NewVideoComposer` (the guided composer's SCHEDULE step) and by
 * `PlannerSlideout` (the row slideout's compose form, which is also the
 * blank-draft finalize path). The same precedent `ComposerAssetsStep` set:
 * "one uploader, two homes". Forking it would give two places for the
 * silent-downgrade rule to be got wrong, and the whole reason that rule lives
 * in a pure predicate is so it is stated once.
 *
 * ═══ PRESENTATIONAL. THE GATE ARRIVES AS A PROP. ═══════════════════════════
 * No fetch here — `usePremiumRailGate` is the parent's. That is what lets every
 * state that matters (ineligible tier, unconfigured partner, frozen account,
 * short on credits, affordable) be rendered and asserted without a session, a
 * database, or an environment.
 *
 * ═══ WHY IT SOMETIMES RENDERS NOTHING AT ALL ═══════════════════════════════
 * `resolvePublishRouting` SILENTLY DOWNGRADES an opt-in from an ineligible tier
 * or on a deployment whose handoff Sheet is unconfigured — no throw, no charge,
 * and no way for the creator to tell. A control offered in either state would
 * be a switch that appears to buy something and does not. So those two states
 * render NOTHING; a balance problem renders the control, DISABLED, with the
 * reason. The line is argued in full in lib/plan/premium-rail.ts.
 *
 * The default is OFF and stays off: `checked` is the parent's state, which both
 * surfaces initialise to `PREMIUM_RAIL_OPT_IN_DEFAULT`.
 */
import { Smartphone } from "lucide-react";

import { CostMark } from "@/components/credits/CostMark";
import { Toggle } from "@/components/ui/Toggle";
import {
  balanceAfterNote,
  creditsLabel,
  shortfallNote,
} from "@/lib/plan/cost-copy";
import {
  PREMIUM_RAIL_DEFAULT_NOTE,
  PREMIUM_RAIL_DESCRIPTION,
  PREMIUM_RAIL_LABEL,
  evaluatePremiumRailOffer,
  premiumRailCostNote,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";

export interface PremiumRailControlProps {
  /** `null` while the gate is loading, or after a failed fetch. Renders nothing. */
  readonly gate: PremiumRailGate | null;
  /** The post's current opt-in. Owned by the parent; starts FALSE. */
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  /** Suppress interaction while the parent has a save in flight. */
  readonly disabled?: boolean;
  /** Distinguishes the composer's instance from the slideout's in tests. */
  readonly testId?: string;
  /**
   * ⛳ THE LIVE PRICE INPUT (2026-08-12). How many platforms this post is
   * CURRENTLY targeted at — the composer's selected-account count. Defaults to
   * 1. `PREMIUM_POST` now costs 1 credit PER PLATFORM (lib/credits/rates.ts
   * v3), so this is what makes the shown price fall as the creator deselects
   * platforms: pass `selectedAccounts.length` (or `.size` for a `Set`), not a
   * fixed number, so the control re-renders with the new total on every
   * selection change.
   */
  readonly platformCount?: number;
  /**
   * ⛳ IS THE CURRENTLY SELECTED CAMPAIGN BOOSTED? (owner, 2026-08-12).
   * Premium posting only exists inside a boosted campaign — a normal campaign
   * gets the API rail and nothing else. Pass the selected campaign's
   * `fulfilment === "BOOSTED"`.
   *
   * Defaults to `true` for the SAME reason `evaluatePremiumRailOffer`'s own
   * parameter does: a caller that has not been updated (a future third
   * mount, a visual harness) keeps its pre-2026-08-12 behaviour rather than
   * having every existing render suddenly show a new blocked state. Both
   * production callers (`NewVideoComposer`, `PlannerSlideout`) pass the real
   * value explicitly — the fail-safe direction lives THERE, in what they
   * pass, not in this default.
   */
  readonly campaignBoosted?: boolean;
}

export function PremiumRailControl({
  gate,
  checked,
  onChange,
  disabled,
  testId = "premium-rail-toggle",
  platformCount = 1,
  campaignBoosted = true,
}: PremiumRailControlProps) {
  const offer = evaluatePremiumRailOffer(gate, platformCount, campaignBoosted);

  // LOADING / PLAN_INELIGIBLE / RAIL_UNAVAILABLE — see the docblock. Nothing is
  // rendered, so nothing is promised.
  if (!offer.offered) return null;

  const blocked = offer.blocked;
  // A blocked creator may still switch OFF an opt-in they already made (the
  // balance can fall between the toggle and the submit). Locking the control
  // outright would strand them opted-in and facing a 402 with no way back.
  const lockOn = blocked !== null && !checked;
  // ⛳ THE SAME `platformCount` FEEDS BOTH the offer's platform-scaled total and
  // this breakdown, so the sentence always multiplies out to the figure beside
  // it. See `premiumRailCostNote`'s docblock for why that has to be one value.
  const costNote = premiumRailCostNote(offer, platformCount);
  /**
   * ⛳ THE PRICE, AT THE CONTROL THAT SPENDS IT (owner, 2026-08-14).
   *
   * `costNote` is `null` on a plan that is not credit-metered, which is what
   * keeps spec Q8 STRUCTURAL rather than a condition someone can simplify
   * away — so the whole mark, figure and all, is absent for LITE/FREE/ADMIN
   * rather than conditionally blanked.
   *
   * SHORT vs COST: the shortfall is the creator's OWN state and is fixable, so
   * it changes the mark's label word (not merely its hue — see CostMark) and
   * the detail line becomes the gap rather than the remainder.
   */
  const short = offer.blocked?.reason === "INSUFFICIENT_CREDITS";
  const costDetail = short
    ? shortfallNote(offer.balanceCredits, offer.requiredCredits)
    : balanceAfterNote(offer.balanceCredits, offer.requiredCredits);

  return (
    <div
      data-testid={`${testId}-block`}
      className="rounded-xl border border-themed p-3"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 shrink-0 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-1.5 text-[var(--color-primary)]"
        >
          <Smartphone className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <Toggle
            checked={checked}
            onChange={(next) => {
              // ⛳ THE AFFORDABILITY PRE-CHECK, ENFORCED AND NOT MERELY SHOWN.
              // `Toggle` is already `disabled` here, but a disabled attribute is
              // a presentation fact; this is the invariant. Turning it OFF is
              // always allowed — see `lockOn`.
              if (next && blocked) return;
              onChange(next);
            }}
            disabled={disabled || lockOn}
            tone="blue"
            testId={testId}
            label={PREMIUM_RAIL_LABEL}
            description={PREMIUM_RAIL_DESCRIPTION}
            className="p-0 -mx-0 hover:bg-transparent"
          />
          <div className="mt-2 space-y-1 pl-14">
            {/* Spec Q8 — `premiumRailCostNote` returns null on a plan that is
                not credit-metered, so the price is absent STRUCTURALLY rather
                than by a condition someone can simplify away. */}
            {costNote && (
              <CostMark
                testId={`${testId}-cost`}
                tone={short ? "short" : "cost"}
                label={short ? "Short" : "Cost"}
                amount={creditsLabel(offer.requiredCredits)}
                unitNote={costNote}
                detail={costDetail}
              />
            )}
            {blocked ? (
              <p
                data-testid={`${testId}-blocked`}
                className="text-control text-[var(--color-warning)]"
              >
                {blocked.detail}
              </p>
            ) : (
              !checked && (
                <p className="text-control text-themed-dim">
                  {PREMIUM_RAIL_DEFAULT_NOTE}
                </p>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
