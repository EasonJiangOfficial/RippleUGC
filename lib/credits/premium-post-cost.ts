/**
 * lib/credits/premium-post-cost.ts — WHAT ONE POST COSTS, ON EITHER RAIL.
 *
 * ⛔ ZERO ON EVERY RAIL SINCE 2026-10-21. Owner: *"disable the credits system
 * except for editing"* / *"boosted posting no longer exists"*. Posting costs
 * no credits, so both functions below answer 0 and no warm-up. The exports
 * stay so their importers keep compiling until they drop them.
 *
 * ═══ WHY THIS MODULE MOVED OUT OF A COMPONENT (2026-08-29) ═════════════════
 * `premiumPostTotalCredits` lived in `components/credits/ActionCostNote.tsx`, a
 * `"use client"` module. That was fine while a boosted deal had exactly one
 * rail and the number was only ever rendered. It is not fine now: the creator
 * picks a rail PER POST, so the same arithmetic has to be reachable from the
 * server (route quotes, refusal messages) as well as the client, and a pure
 * money formula parked behind a `"use client"` boundary is how it ends up
 * retyped on the other side. "One number derived twice" is a root cause this
 * repo has already paid for; this file is the one derivation.
 *
 * PURE: no Prisma, no `next/*`, no React. Safe in the worker and in a client
 * bundle. It imports NOTHING — the unit price is passed in, never restated
 * here (see `unitCredits`).
 */

/**
 * The rail a single post goes out on. Deliberately NOT `CampaignFulfilment`:
 * that enum is the CAMPAIGN's billing state ("is the owner paying $25/month
 * for this deal"), and since 2026-08-29 a BOOSTED deal can carry posts on
 * either rail. Conflating the two is how the monthly fee and the per-post
 * charge start reading each other's column.
 */
export type PostRail = "BOOSTED" | "NORMAL";

/**
 * The ONE formula for what a boosted post costs, so the sentence, the button
 * label and any server-side quote can never show three different numbers.
 *
 * ⛔ `unitCredits` is ALWAYS `balance.postCostCredits` — i.e. the wire's
 * `priceCredits("PREMIUM_POST", 1)`, the PER-PLATFORM unit price. Nothing here
 * restates a rate; `lib/credits/rates.ts` is the only place a price is written.
 *
 * Floored at one platform for the same reason `evaluatePremiumRailOffer` floors
 * it: a momentarily empty selection must show a real rate, not 0. `null` in
 * means "the surface cannot know the count yet" and gets `null` back, which is
 * the caller's cue to quote the per-platform rate alone.
 */
export function premiumPostTotalCredits(
  unitCredits: number,
  platformCount: number | null,
  /** Accounts actually selected. When some are selected but none is billable
   *  (no such platform today, see free-platforms.ts), the total is 0. */
  selectedCount?: number,
): number | null {
  void unitCredits;
  void selectedCount;
  if (platformCount === null) return null;
  // Posting costs no credits (2026-10-21).
  return 0;
}

/** What a surface needs to render one rail's choice honestly. */
export interface PostRailCost {
  /**
   * Credits this post will cost. `0` on the normal rail — API posting is not
   * priced at all (`lib/credits/rates.ts` prices no live `POST` action, and
   * LITE holds zero credits yet posts 40×/day). `null` only when the caller
   * passed `platformCount: null`, i.e. it cannot know the fan-out yet.
   */
  readonly credits: number | null;
  /**
   * Does this rail include the partner's account warm-up?
   *
   * ⚠️ THE HONEST ANSWER IS "ONLY ON BOOSTED", AND THE UI MUST SAY SO (owner
   * 2026-08-29: *"create a new ui element for all those surfaces that auto
   * warmup is not included for normal posting"*). This is not a product choice
   * that could go the other way: `PREMIUM_POST` is ONE COUPLED ACTION by the
   * owner's 2026-08-08 ruling (*"posting + autowarmup should be coupled
   * together and cost 2 in total"*) — see the "WHY `PREMIUM_POST` IS ONE ACTION
   * AND NOT `POST` + `WARMUP`" section of lib/credits/rates.ts. There is no
   * warm-up to sell separately and no price for one, so a normal post
   * structurally cannot have it.
   */
  readonly warmupIncluded: boolean;
}

/**
 * ⛳ THE ONE CALL A COMPOSER / PLANNER SURFACE MAKES for its live cost counter.
 *
 * Give it the rail the toggle is currently on and the number of platforms
 * selected; it returns the figure to render and whether to show the "no
 * auto-warmup" note. No surface re-derives either.
 *
 * ⚠️ IT PRICES A RAIL, IT DOES NOT AUTHORISE ONE. Whether the boosted rail is
 * reachable at all is a different question with a different owner —
 * `resolvePublishRouting` (plan eligibility, Sheet availability, and
 * `Campaign.fulfilment`). A NORMAL deal must not render a boosted option even
 * though calling this with `rail: "BOOSTED"` would happily return a price.
 */
export function postRailCost(args: {
  readonly rail: PostRail;
  readonly unitCredits: number;
  readonly platformCount: number | null;
}): PostRailCost {
  // Boosted posting has ended (2026-10-21): every rail is free and none
  // includes the partner's warm-up.
  return { credits: args.platformCount === null ? null : 0, warmupIncluded: false };
}
