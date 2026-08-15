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
import Link from "next/link";
import { Smartphone } from "lucide-react";

import { Toggle } from "@/components/ui/Toggle";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/components/posts/BoostedMark";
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
   * 1. `PREMIUM_POST` now costs 0.5 credit PER PLATFORM (lib/credits/rates.ts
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
  /**
   * ⛳ WHERE "BOOST THIS CAMPAIGN" GOES (owner, 2026-08-14: *"have boosted
   * greyed out and something that lets them upgrade if they click it"*).
   *
   * The `CAMPAIGN_NOT_BOOSTED` block already named the fix in words; it was
   * not clickable, so the one blocked state that IS fixable from here dead-
   * ended in a sentence. This is the campaign the post is currently filed
   * under; the link goes to its detail page, which is the ONLY place a
   * creator can turn boosting on (`BoostCampaignPanel`, mounted at
   * app/campaigns/[id]/page.tsx:2401).
   *
   * ⚠️ A LINK, NOT AN ACTION. Boosting is 50 credits a MONTH at the CAMPAIGN
   * level — it is not this post's 0.5-credits-per-platform charge, and it is
   * the only recurring charge in the product. Navigating costs nothing;
   * `BoostCampaignPanel` owns the quote and the two-step confirm that states
   * the recurrence before anything is debited. Do NOT turn this into a
   * one-click boost: that is the exact failure another lane is repairing on
   * the boosted picker (a screen that said "3 free included" and charged 150).
   *
   * Optional: absent (no campaign chosen yet in the composer, or a harness
   * mount) renders the same sentence as plain text rather than a link to
   * nowhere.
   */
  readonly campaignId?: string | null;
}

/**
 * The "what's the difference" affordance the owner asked for, next to the
 * choice itself: *"there should be an informational thing that tells the user
 * the difference"*.
 *
 * NATIVE `<details>`, not a popover component — it is keyboard-accessible,
 * screen-reader-labelled and animation-free for free, holds no state, and
 * cannot get stuck open behind a re-render. Closed by default so it never
 * pushes the Schedule button down the page for the people who already know.
 *
 * The copy is the SHARED `BOOSTED_BENEFIT_*` constants — the same two
 * sentences the fulfilment choice and the boost panel use. A fourth phrasing
 * of one product is the thing this whole unit exists to prevent.
 */
function RailDifferenceNote({ testId }: { readonly testId: string }) {
  return (
    <details data-testid={`${testId}-difference`} className="mt-2">
      <summary className="cursor-pointer text-control text-[var(--link)] marker:content-none">
        What is the difference?
      </summary>
      <div className="mt-1.5 space-y-1.5 border-l border-[var(--hairline)] pl-3">
        <p className="text-control text-themed-muted">
          <span className="font-medium text-themed">Normal.</span> Posts go out
          through the API, automatically. Free on every plan, and unlimited.
        </p>
        <p className="text-control text-themed-muted">
          <span className="font-medium text-themed">Boosted.</span>{" "}
          {BOOSTED_BENEFIT_HEADLINE}
        </p>
        <ul className="space-y-1">
          {BOOSTED_BENEFIT_POINTS.map((point) => (
            <li
              key={point}
              className="flex items-start gap-2 text-control text-themed-muted"
            >
              <span
                aria-hidden="true"
                className="mt-[6px] h-[7px] w-[7px] shrink-0 bg-[var(--color-primary)]"
              />
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

export function PremiumRailControl({
  gate,
  checked,
  onChange,
  disabled,
  testId = "premium-rail-toggle",
  platformCount = 1,
  campaignBoosted = true,
  campaignId,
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
  const costNote = premiumRailCostNote(offer);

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
              <p
                data-testid={`${testId}-cost`}
                className="text-control text-themed-muted"
              >
                {costNote}
              </p>
            )}
            {blocked ? (
              <p
                data-testid={`${testId}-blocked`}
                className="text-control text-[var(--color-warning)]"
              >
                {/* ⛳ THE ONE BLOCKED STATE THAT IS FIXABLE FROM HERE gets a
                    way out. A frozen account or an empty balance is not
                    fixable in this control, so those stay as prose. */}
                {blocked.reason === "CAMPAIGN_NOT_BOOSTED" && campaignId ? (
                  <Link
                    data-testid={`${testId}-upgrade`}
                    href={`/campaigns/${campaignId}`}
                    className="underline decoration-dotted underline-offset-2 hover:decoration-solid"
                  >
                    {blocked.detail}
                  </Link>
                ) : (
                  blocked.detail
                )}
              </p>
            ) : (
              !checked && (
                <p className="text-control text-themed-dim">
                  {PREMIUM_RAIL_DEFAULT_NOTE}
                </p>
              )
            )}
            <RailDifferenceNote testId={testId} />
          </div>
        </div>
      </div>
    </div>
  );
}
