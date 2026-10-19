/**
 * lib/plan/premium-rail.ts — SHOULD THIS CREATOR BE OFFERED THE PREMIUM RAIL,
 * AND MAY THEY PRESS IT RIGHT NOW?
 *
 * The client half of the two-rail model. `lib/plan/publish-routing.ts` decides
 * where a post GOES; this module decides what the composer may SHOW, and it is
 * deliberately a separate question with a different answer shape:
 *
 *   resolvePublishRouting   →  AUTO_PUBLISH | EXTERNAL_HANDOFF   (server, final)
 *   evaluatePremiumRailOffer →  hide | disable+reason | offer     (client, before)
 *
 * ═══ WHY THIS EXISTS AT ALL: THE SILENT DOWNGRADE ══════════════════════════
 * `resolvePublishRouting` NEVER THROWS. An opt-in from a tier that cannot reach
 * the partner (LITE/FREE/ADMIN), or on a deployment where the handoff Sheet is
 * unconfigured, is silently downgraded to the free API rail and NOT charged.
 * That is the right server behaviour — a stray flag must not fail a paying
 * customer's schedule — but it is a terrible thing to build a control on top of
 * without thinking, because the creator would flip a switch, be charged
 * nothing, receive the ordinary API post, and believe they bought the premium
 * one. Silence is only safe when nobody was ever offered the choice.
 *
 * So the rule this module encodes is: **NEVER RENDER THE TOGGLE IN A STATE THE
 * SERVER WOULD SILENTLY DOWNGRADE.** The two downgrade conditions are exactly
 * the two `offered: false` reasons below, and they are read from the SAME
 * inputs the server reads (`isExternalHandoffPlan`, and the Sheet-availability
 * boolean the gate route derives from `missingHandoffSheetEnvVars()`).
 *
 * ═══ HIDE vs DISABLE — THE LINE, AND WHY IT IS DRAWN THERE ═════════════════
 * `ComposerAssetsStep` states the house rule: "a control that vanishes teaches
 * nobody anything; a disabled control with a reason teaches the rule in one
 * read." That rule is right for a blocker the creator can CLEAR. It is wrong
 * for one they cannot, and here it would be actively harmful:
 *
 *   HIDE     PLAN_INELIGIBLE and RAIL_UNAVAILABLE. Nothing the creator does in
 *            this composer changes either answer, AND both are silent-downgrade
 *            conditions — a visible-but-explained control would advertise a
 *            product this deployment cannot deliver. `RAIL_UNAVAILABLE` is true
 *            in EVERY environment today (lib/sheets/handoff-config.ts: "nothing
 *            here is present in the repo today"), so a rendered
 *            "temporarily unavailable" plate would appear for every PRO/MAX
 *            creator forever — a "coming soon" affordance in all but the words,
 *            and __tests__/design/no-coming-soon.test.ts exists because those
 *            keep coming back. Render NOTHING.
 *            ⚠️ HIDING FOR AN INELIGIBLE TIER IS ALSO THE COMPOSER'S OWN
 *            PRECEDENT: lib/planner/composer-steps.ts omits the whole `assets`
 *            step for LITE rather than showing a refusal, because "showing it
 *            would be showing a permanent no".
 *
 *   DISABLE  INSUFFICIENT_CREDITS and ACCOUNT_FROZEN. Both are the creator's
 *            OWN state, both are fixable (top up; talk to support), and both
 *            are what requirement 2 of this lane calls the affordability
 *            pre-check: a creator must not be able to opt in and then eat a
 *            402 at submit. Rendered, greyed, with the reason.
 *
 * ═══ THE PRICE IS READ, NEVER WRITTEN ══════════════════════════════════════
 * {@link PREMIUM_RAIL_CREDIT_COST} comes from `priceCredits("PREMIUM_POST", 1)`
 * — the same call `lib/scheduling/hooks.ts` charges from. A literal here would
 * be a second price that a rate-table version bump could not move, and the
 * whole point of the versioned table is that the number lives in one place.
 *
 * ⚠️ IT IS A PER-PLATFORM UNIT PRICE SINCE 2026-08-12, NOT A POST'S TOTAL.
 * `evaluatePremiumRailOffer` below takes a `platformCount` and multiplies —
 * see its docblock. A caller that renders `PREMIUM_RAIL_CREDIT_COST` alone is
 * showing the 1-platform floor, not what a multi-platform post will cost.
 *
 * ═══ SPEC Q8: NOTHING CREDIT-WORDED ON A NON-METERED PLAN ══════════════════
 * "LITE isn't credit-metered at all." Today `creditMetered` and `planEligible`
 * happen to name the same two tiers (PRO, MAX), so the metered branch is the
 * only reachable one — but they are SEPARATE predicates in separate modules
 * (`isCreditMeteredPlan` in lib/credits/plans.ts, `isExternalHandoffPlan` here)
 * and nothing forces them to stay equal. So the non-metered branch is written
 * anyway and it renders NO cost, NO balance and NO shortfall. A
 * `__tests__` guard pins the two sets equal today, so if they ever diverge the
 * suite says so rather than a LITE creator seeing a credit price.
 *
 * PURE. Imports only the rate table and the routing predicate, both of which
 * are themselves dependency-free, so this module is safe in a client bundle.
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE. `tailwind.config.ts`'s `content` globs
 * cover ./app/** and ./components/** only — a class literal in lib/ is silently
 * purged. Copy lives here; pixels live in the component.
 */
import { priceCredits } from "@/lib/credits/rates";
import type { Plan as PrismaPlan } from "@prisma/client";

import { isExternalHandoffPlan } from "./publish-routing";
import { billableBoostedTargetCount } from "@/lib/swello/free-platforms";

/**
 * What ONE premium (partner warmup + post) costs, in whole credits.
 *
 * READ FROM THE RATE TABLE. `lib/scheduling/hooks.ts` charges
 * `priceCredits(SCHEDULED_POST_BILLABLE_ACTION, 1)` — the identical call — so
 * the number the composer shows and the number the server takes cannot drift
 * by a hand edit. Publishing a new rate table version moves both at once.
 */
export const PREMIUM_RAIL_CREDIT_COST = priceCredits("PREMIUM_POST", 1);

/**
 * Everything the composer needs to decide, resolved server-side ONCE.
 *
 * The gate shape `resolvePremiumRailGate` returns for the batch-plan quote.
 * The per-post GET and client hook that used to mirror it are gone.
 */
export interface PremiumRailGate {
  /** The creator's EFFECTIVE plan, never the stored column. Diagnostic only. */
  plan: string;
  /**
   * `isExternalHandoffPlan(effectivePlan)` — MAY this tier reach the partner at
   * all? The first of the two conditions `resolvePublishRouting` downgrades on.
   */
  planEligible: boolean;
  /**
   * Can THIS DEPLOYMENT deliver to the partner right now — i.e. is the handoff
   * Sheet configured? The second downgrade condition.
   *
   * ⚠️ A BOOLEAN, NEVER THE MISSING VARIABLE NAMES. The server knows which of
   * `HANDOFF_SHEET_*` are unset; the browser has no business knowing.
   */
  railAvailable: boolean;
  /** Spec Q8. False ⇒ render NO number of any kind. */
  creditMetered: boolean;
  /** 0 and meaningless when `creditMetered` is false — never rendered there. */
  balanceCredits: number;
  /** {@link PREMIUM_RAIL_CREDIT_COST}, echoed so the client never re-derives. */
  requiredCredits: number;
  /** Operator freeze. `null` for a plan with no credit account to freeze. */
  accountStatus: "ACTIVE" | "FROZEN" | null;
}

/** Why the control is not rendered at all. Neither is fixable from here. */
export type PremiumRailHiddenReason =
  /** Still fetching. Never flash a control that may be about to vanish. */
  | "LOADING"
  /** LITE / FREE / ADMIN. The partner does not serve this tier. */
  | "PLAN_INELIGIBLE"
  /** The handoff Sheet is unconfigured on this deployment. */
  | "RAIL_UNAVAILABLE";

/**
 * Why the control is rendered but cannot be switched on. All are fixable —
 * that is the line HIDE vs DISABLE is drawn on (see the module header).
 *
 * `CAMPAIGN_NOT_BOOSTED` (owner, 2026-08-12): the premium rail only exists
 * inside a BOOSTED campaign. Fixable ("boost this campaign"), unlike
 * `PLAN_INELIGIBLE`/`RAIL_UNAVAILABLE`, so it is a BLOCKED reason and not a
 * third HIDDEN one — see `resolvePublishRouting`'s `campaignBoosted` docblock.
 */
export type PremiumRailBlockedReason =
  | "CAMPAIGN_NOT_BOOSTED"
  | "INSUFFICIENT_CREDITS"
  | "ACCOUNT_FROZEN";

export type PremiumRailOffer =
  | { readonly offered: false; readonly reason: PremiumRailHiddenReason }
  | {
      readonly offered: true;
      /** `null` ⇒ the creator may switch it on right now. */
      readonly blocked: {
        readonly reason: PremiumRailBlockedReason;
        readonly detail: string;
      } | null;
      /**
       * Spec Q8. When false the caller must render no cost, no balance and no
       * top-up upsell — there is no currency to talk about.
       */
      readonly creditMetered: boolean;
      readonly requiredCredits: number;
      readonly balanceCredits: number;
      /** `requiredCredits - balanceCredits`, floored at 0. 0 when unmetered. */
      readonly shortfallCredits: number;
    };

/** `1 credit` / `2 credits`. A hard-coded plural reads as a bug to whoever has
 *  exactly one left — the same shape `components/credits` uses. */
export function premiumRailCredits(n: number): string {
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/**
 * ⛳ THE ONE PREDICATE BOTH SURFACES CONSUME.
 *
 * ORDER IS LOAD-BEARING, and it is the same ordering discipline
 * `evaluateEditRequestReadiness` uses: the two HIDE conditions are answered
 * BEFORE any credit figure is looked at, so an ineligible creator is never
 * shown a credit upsell for a rail they cannot reach (spec Q8's substance, not
 * just its letter).
 *
 * @param gate `null` while the fetch is in flight.
 * @param platformCount how many `PostTarget`s THIS post is about to carry —
 *   i.e. the composer's current selected-account count. Defaults to 1 so
 *   every existing caller that has not been updated to pass it (the batch
 *   quote in lib/planner/batch-plan.ts, which multiplies by ROW count on top
 *   of this) keeps its pre-2026-08-12 behaviour, the 1-platform floor.
 *   `gate.requiredCredits` is the PER-PLATFORM unit price
 *   (`PREMIUM_RAIL_CREDIT_COST`); this function is what multiplies it out —
 *   see `lib/credits/rates.ts` v3 for why `PREMIUM_POST` prices per platform.
 * @param campaignBoosted is the post's CURRENTLY SELECTED campaign a BOOSTED
 *   campaign (owner, 2026-08-12)? Defaults to `true` so a caller that has not
 *   been updated yet (the batch quote, which prices N items across possibly
 *   different campaigns and cannot represent "boosted" as one flag) keeps its
 *   pre-2026-08-12 behaviour — the SERVER remains the authority either way
 *   (`resolvePublishRouting`'s own `campaignBoosted` gate). The single-post
 *   caller (a single selected campaign) always knows its one campaign and
 *   must pass the real value.
 */
export function evaluatePremiumRailOffer(
  gate: PremiumRailGate | null,
  platformCount = 1,
  campaignBoosted = true,
): PremiumRailOffer {
  if (!gate) return { offered: false, reason: "LOADING" };

  // (1) Tier. `resolvePublishRouting` would downgrade — do not offer.
  if (!gate.planEligible) return { offered: false, reason: "PLAN_INELIGIBLE" };

  // (2) Service. `resolvePublishRouting` would downgrade — do not offer.
  //     True in every environment that exists today; see the module docblock.
  if (!gate.railAvailable) return { offered: false, reason: "RAIL_UNAVAILABLE" };

  // THE TOTAL this post will actually cost: the per-platform unit price times
  // the platform count, floored at 1 platform so a momentarily-empty selection
  // still shows a real price rather than $0.
  const requiredCredits = gate.requiredCredits * Math.max(1, Math.trunc(platformCount));

  // (2b) ⛳ THE CAMPAIGN (owner, 2026-08-12). Unlike (1)/(2) this is FIXABLE
  // from right here — "boost this campaign" — so it is a BLOCKED reason,
  // rendered greyed with an explanation, not a third HIDDEN state. `false`
  // outranks the money checks below: a campaign that cannot carry a premium
  // post at all has nothing to do with the creator's balance.
  if (!campaignBoosted) {
    return {
      offered: true,
      blocked: {
        reason: "CAMPAIGN_NOT_BOOSTED",
        detail: PREMIUM_RAIL_CAMPAIGN_NOT_BOOSTED_DETAIL,
      },
      creditMetered: gate.creditMetered,
      requiredCredits,
      balanceCredits: gate.creditMetered ? gate.balanceCredits : 0,
      shortfallCredits: 0,
    };
  }

  // (3) SPEC Q8 — eligible on a plan that is outside the credit system. There
  //     is no such tier today (see the docblock and the parity guard), but if
  //     one is ever added the rail is offered with NO credit words rather than
  //     with a price the creator cannot be charged.
  if (!gate.creditMetered) {
    return {
      offered: true,
      blocked: null,
      creditMetered: false,
      requiredCredits,
      balanceCredits: 0,
      shortfallCredits: 0,
    };
  }

  const shortfallCredits = Math.max(0, requiredCredits - gate.balanceCredits);

  // (4) The operator freeze outranks the balance: a frozen account cannot spend
  //     a credit it holds, so "top up" would be the wrong instruction.
  if (gate.accountStatus === "FROZEN") {
    return {
      offered: true,
      blocked: { reason: "ACCOUNT_FROZEN", detail: PREMIUM_RAIL_FROZEN_DETAIL },
      creditMetered: true,
      requiredCredits,
      balanceCredits: gate.balanceCredits,
      shortfallCredits,
    };
  }

  // (5) ⛳ THE AFFORDABILITY PRE-CHECK. Without it the creator opts in, walks
  //     the rest of the flow, and eats a 402 `ScheduleCreditsRefusedError` at
  //     submit — the failure this lane exists to prevent.
  //
  //     ⚠️ ADVISORY, EXACTLY LIKE THE EDIT GATE'S BALANCE. The AUTHORITY is
  //     `debitCreditsInTx` inside the scheduling transaction; a creator can
  //     spend between this read and that one. This makes the common case
  //     honest, it does not make the server's refusal unnecessary.
  if (shortfallCredits > 0) {
    return {
      offered: true,
      blocked: {
        reason: "INSUFFICIENT_CREDITS",
        detail:
          `You have ${premiumRailCredits(gate.balanceCredits)}. ` +
          `A premium post to ${platformCount} platform${platformCount === 1 ? "" : "s"} costs ` +
          `${premiumRailCredits(requiredCredits)}. Top up to use it.`,
      },
      creditMetered: true,
      requiredCredits,
      balanceCredits: gate.balanceCredits,
      shortfallCredits,
    };
  }

  return {
    offered: true,
    blocked: null,
    creditMetered: true,
    requiredCredits,
    balanceCredits: gate.balanceCredits,
    shortfallCredits: 0,
  };
}

/**
 * THE LABEL. Sentence case — it is a control, not a heading
 * (__tests__/design/typography-hierarchy.test.ts).
 */
export const PREMIUM_RAIL_LABEL = "Post this one from a real device";

/**
 * THE PITCH, and it is the whole reason anybody pays for this.
 *
 * Owner's framing, which the copy must carry: an API post leaves a DATACENTRE
 * IP through the official API. A premium post is made by hand on a REAL PHONE
 * on a RESIDENTIAL MOBILE connection, after the account has been warmed up — so
 * the platform treats it as though the creator posted it themselves. We are not
 * selling "posting", which every plan already gets for free. We are selling
 * distribution that does not get algorithmically suppressed.
 *
 * ⚠️ DELIBERATELY SAYS NOTHING ABOUT PRICE. The cost sentence is composed
 * separately by {@link premiumRailCostNote} so that spec Q8's "no credit words
 * on a non-metered plan" is a STRUCTURAL property of the copy rather than a
 * conditional inside one string somebody will later simplify.
 */
export const PREMIUM_RAIL_DESCRIPTION =
  "We warm the account up and post it by hand from a real phone on a mobile connection, " +
  "instead of through the platform's API from a datacentre. Same video, distribution that " +
  "isn't treated as automated.";

/** The off-state reassurance: the default is free, and it stays free. */
export const PREMIUM_RAIL_DEFAULT_NOTE =
  "Leave this off and the post goes out the normal way, free, like every other post.";

export const PREMIUM_RAIL_FROZEN_DETAIL =
  "Your credit account is on hold, so it can't pay for a premium post. Contact support to lift it.";

/**
 * The explanation for `CAMPAIGN_NOT_BOOSTED` (owner, 2026-08-12, in substance:
 * "if it's a normal campaign it shouldnt allow the premium boosted posting").
 * Says WHY, not just "unavailable" — a control that only hides teaches
 * nobody anything; this one names the fix.
 */
export const PREMIUM_RAIL_CAMPAIGN_NOT_BOOSTED_DETAIL =
  "Premium posting is part of a boosted campaign. Boost this campaign to post from a real device.";

/**
 * The cost sentence — or `null` on a plan with no credits, which is what makes
 * Q8 structural. A caller renders whatever comes back and never has to
 * remember the rule.
 *
 * ⚠️ `offer.requiredCredits` IS ALREADY THE PLATFORM-SCALED TOTAL (see
 * `evaluatePremiumRailOffer`'s `platformCount` argument) — this function does
 * not multiply again. That is what makes the cost shown here TRACK the
 * composer's selected-account count as platforms are toggled: deselect a
 * platform, re-evaluate the offer with the new count, and this sentence's
 * number falls with it.
 */
export function premiumRailCostNote(offer: PremiumRailOffer): string | null {
  if (!offer.offered || !offer.creditMetered) return null;
  return `${premiumRailCredits(offer.requiredCredits)} total, taken when it's scheduled.`;
}

/**
 * Every tier that MAY be offered the premium rail, derived from the routing
 * table rather than listed. Exported for the parity guard and for admin
 * surfaces; the per-creator answer is always {@link evaluatePremiumRailOffer}.
 */
export function mayBeOfferedPremiumRail(plan: PrismaPlan): boolean {
  return isExternalHandoffPlan(plan);
}

/**
 * ⛳ APPROVE IS THE CHARGE MOMENT (2026-08-15).
 *
 * Held boosted posts are not charged at create. `handleApprovalDecision`
 * charges when someone clicks Approve — including a stranger on
 * `/review/[token]`. These helpers are the one sentence every approval
 * screen must show. Amounts stay off the anonymous payload (a rate is
 * money); authenticated reviewers and the creator may see the number.
 */
export type ApproveCreditAudience = "anonymous" | "reviewer" | "creator";

/** `PREMIUM_POST` is 0.5 credits per platform target. Floor is one platform,
 * except a selection with no billable target (none today: every Boosted
 * platform is billed): that is 0.
 * `selectedCount` is how many targets the post has. */
export function premiumApproveCredits(platformCount: number, selectedCount?: number): number {
  if (selectedCount !== undefined && selectedCount > 0 && Math.trunc(platformCount) <= 0) return 0;
  return PREMIUM_RAIL_CREDIT_COST * Math.max(1, Math.trunc(platformCount));
}

/** The approve price for a post's target platforms (see free-platforms.ts),
 * plus one unit per billed Instagram -> Facebook crosspost (`facebookUnits`,
 * from `facebookCrosspostUnits`), as the authorization debit charges it. */
export function premiumApproveCreditsForPlatforms(platforms: readonly string[], facebookUnits = 0): number {
  return premiumApproveCredits(billableBoostedTargetCount(platforms) + facebookUnits, platforms.length);
}

/** Selects the rows `facebookCrosspostUnits` reads. Spread into a target select. */
export const FACEBOOK_CROSSPOST_TARGET_SELECT = {
  igFacebookCrosspost: true,
  connectedAccount: { select: { platform: true, provider: true, swelloAccountMapping: { select: { facebookLinked: true } } } },
} as const;

/** How many Instagram targets carry a billed Facebook crosspost: an explicit
 * choice, or else (null) the UGC deal default, and only where the Page is
 * linked (schedule-snapshot.ts downgrades an unlinked one, unbilled). Display
 * only: the server decides at authorization. */
export function facebookCrosspostUnits(
  targets: readonly { igFacebookCrosspost: boolean | null; connectedAccount: { platform: string; provider: string; swelloAccountMapping: { facebookLinked: boolean | null } | null } | null }[],
  dealFacebookCrosspost: boolean,
): number {
  return targets.filter(t => t.connectedAccount?.platform === "INSTAGRAM" && t.connectedAccount.provider === "PARTNER"
    && t.connectedAccount.swelloAccountMapping?.facebookLinked === true
    && (t.igFacebookCrosspost ?? dealFacebookCrosspost)).length;
}

export function approveSpendsCreditsCopy(args: {
  readonly audience: ApproveCreditAudience;
  readonly credits?: number | null;
}): string {
  switch (args.audience) {
    case "anonymous":
      return (
        "Approving spends this creator's credits for a boosted post. " +
        "They will not get those credits back from this page."
      );
    case "reviewer":
      return args.credits != null
        ? `Approving spends ${premiumRailCredits(args.credits)} from this creator. Charged now, not at publish.`
        : "Approving spends this creator's credits for a boosted post. Charged now, not at publish.";
    case "creator":
      return args.credits != null
        ? `Approving spends ${premiumRailCredits(args.credits)}. Charged when you approve.`
        : "Approving spends your boosted credits. Charged when you approve.";
    default: {
      const _exhaustive: never = args.audience;
      return _exhaustive;
    }
  }
}
