/**
 * lib/plan/cost-copy.ts — WHAT A METERED ACTION COSTS, **IN THE UNIT IT IS
 * CHARGED**, in words a creator can predict their bill from.
 *
 * Owner, 2026-08-14, verbatim: *"also make sure it's pretty obvious editing
 * costs 4 credits while posting costs .50 per platform"*.
 *
 * ═══ THE DISTINCTION THIS MODULE EXISTS TO PROTECT ═════════════════════════
 * The two metered actions are priced in DIFFERENT UNITS, and a creator who
 * misses that mis-predicts their bill:
 *
 *   EDIT          4 credits PER VIDEO. ONE charge for one edit, no matter how
 *                 many platforms the finished cut later posts to.
 *   PREMIUM_POST  0.5 credits PER PLATFORM TARGET. A premium post to three
 *                 platforms is three charges of 0.5 = 1.5 credits.
 *
 * So one video, edited, posted premium to three platforms, is 4 + 1.5 = 5.5 —
 * NOT 4 × 3, and NOT 4 + 0.5. Every string below therefore names its unit
 * explicitly. "Editing costs 4" and "posting costs 0.5" are both true and both
 * useless without the unit, and a surface that renders the bare number is
 * exactly the surface a creator will be surprised by.
 *
 * ═══ STANDARD POSTING IS FREE, AND SAYING OTHERWISE IS THE WORSE LIE ═══════
 * `PREMIUM_POST` is the phone-farm rail ONLY (warm the account up, then post it
 * by hand from a real device). Ordinary auto-posting through the API is FREE
 * and unmetered on every plan, bounded only by `PLAN_LIMITS[plan].postsPerDay`
 * — see lib/credits/rates.ts's "THE TWO FULFILMENT RAILS". A blanket "posting
 * costs 0.5 credits" would price a product the creator already owns, and would
 * make LITE (which posts 40×/day and holds no credits at all) look unusable.
 * {@link STANDARD_POSTING_FREE_NOTE} re-exports the wording `lib/plan-features.ts`
 * already got right rather than inventing a second marketing sentence.
 *
 * ═══ EVERY NUMBER IS READ FROM THE RATE TABLE, NEVER TYPED ═════════════════
 * `priceCredits(...)` is the same call `lib/scheduling/hooks.ts` and
 * `lib/editor/creator-requests.ts` DEBIT from. A literal `4` or `0.5` in a
 * component is a second price that a rate-table version bump cannot move, and
 * this repo has already published three rate versions — v3 changed
 * `PREMIUM_POST` from a flat 2 to 0.5 per platform, which would have left every
 * hard-coded quote wrong by 4×. `__tests__/design/credit-cost-visibility.test.tsx`
 * proves the rendered copy tracks the table by MOVING the rate and asserting the
 * copy moves with it.
 *
 * PURE. Imports the rate table and one copy constant; no Prisma, no I/O, no
 * `next/*`. Deliberately NOT in `lib/credits/` — every file there is a root of
 * `lib/credits/__tests__/boundary.test.ts`'s worker-safety walk, whose external
 * allow-list is `@prisma/client` alone, and `lib/plan-features.ts` is outside it.
 *
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE, same rule as `lib/plan/premium-rail.ts`:
 * `tailwind.config.ts`'s `content` globs cover ./app and ./components only, so a
 * class literal in lib/ is silently purged. Copy here; pixels in the component.
 */
import { priceCredits } from "@/lib/credits/rates";
import { PLAN_RAILS_SUMMARY } from "@/lib/plan-features";

/**
 * `1 credit` / `4 credits` / `0.5 credits`. THE one pluraliser for a credit
 * figure — `premiumRailCredits` (lib/plan/premium-rail.ts) and `credits`
 * (components/credits/use-credit-balance.ts) both delegate here rather than
 * carrying a third and a fourth copy of the same ternary.
 */
export function creditsLabel(n: number): string {
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/** `3 platforms` / `1 platform`. */
export function platformsLabel(n: number): string {
  return `${n} ${n === 1 ? "platform" : "platforms"}`;
}

/** What ONE platform target of a premium post costs. Per PLATFORM. */
export const PREMIUM_POST_UNIT_CREDITS = priceCredits("PREMIUM_POST", 1);

/** What ONE edit costs. Per VIDEO, not per platform. */
export const EDIT_UNIT_CREDITS = priceCredits("EDIT", 1);

/**
 * A whole platform count, floored at 1. A momentarily-empty selection quotes
 * the 1-platform floor rather than a free post that does not exist — the same
 * flooring `evaluatePremiumRailOffer` applies, so the quote and the gate agree.
 */
export function wholePlatformCount(platformCount: number): number {
  return Math.max(1, Math.trunc(platformCount));
}

/** What `platformCount` platform targets of a premium post cost, in total. */
export function premiumPostTotalCredits(platformCount: number): number {
  return priceCredits("PREMIUM_POST", wholePlatformCount(platformCount));
}

/**
 * THE UNIT LINE for a premium post: the rate AND the count it is being
 * multiplied by, so the creator can check the total rather than take it on
 * trust. Pairs with {@link premiumPostTotalCredits} as the figure.
 *
 *   "0.5 credits per platform, 3 platforms selected"
 */
export function premiumPostUnitNote(platformCount: number): string {
  return (
    `${creditsLabel(PREMIUM_POST_UNIT_CREDITS)} per platform, ` +
    `${platformsLabel(wholePlatformCount(platformCount))} selected`
  );
}

/**
 * The SHORT unit line for an edit — for a card or a chip, where the full
 * sentence would wrap to three lines. Same words, same source, truncated at
 * the clause boundary rather than reworded, so the card and the control that
 * follows it cannot drift into saying two different things.
 */
export const EDIT_UNIT_SHORT = `${creditsLabel(EDIT_UNIT_CREDITS)} per video`;

/**
 * THE UNIT LINE for an edit. States the per-VIDEO unit outright, because "4
 * credits" next to a platform picker reads as per-platform to anyone who has
 * just been quoted a per-platform price two screens earlier.
 */
export const EDIT_UNIT_NOTE = `${EDIT_UNIT_SHORT}, however many platforms it goes to`;

/**
 * The sentence that keeps the free rail free. Re-exported, not restated — see
 * the header: `lib/plan-features.ts` is the surface that already says this
 * correctly and a second wording is a second thing to keep true.
 */
export const STANDARD_POSTING_FREE_NOTE = PLAN_RAILS_SUMMARY;

/** The short form of the same fact, for a 240px sidebar rail. */
export const STANDARD_POSTING_FREE_SHORT = "Normal posting is free";

/**
 * "4 credits left after this" — the consequence, which is what a bare price
 * cannot say. `null` when the balance is not known or the action is not
 * metered, so a caller renders whatever comes back and never has to remember
 * the rule.
 */
export function balanceAfterNote(
  balanceCredits: number,
  costCredits: number,
): string | null {
  const after = balanceCredits - costCredits;
  if (!Number.isFinite(after) || after < 0) return null;
  return `${creditsLabel(after)} left after this`;
}

/**
 * The HONEST refusal figure. Named separately from `balanceAfterNote` because
 * the two are different sentences to different people: one is a receipt, the
 * other is a shortfall, and rendering "-2 credits left after this" is neither.
 */
export function shortfallNote(
  balanceCredits: number,
  costCredits: number,
): string | null {
  const short = costCredits - balanceCredits;
  if (short <= 0) return null;
  return `${creditsLabel(short)} short`;
}

/**
 * What a TRIAL creator is told instead of a price. Owner, 2026-08-13:
 * *"honestly just dont even do credits for the trial"* — so a trialing account
 * is NOT credit-metered (`isCreditMeteredUser`) and must never be quoted a
 * credit figure it cannot be charged. It still has a finite subsidised-edit
 * budget, and that budget is the honest thing to show in the price's place.
 *
 * `null` when the creator is not trial-funded, so the caller falls through to
 * the metered or the silent branch.
 */
/**
 * The card-sized twin of {@link trialEditsNote} — the same three outcomes in
 * the space a micro label has. `null` for a creator who is not trial-funded.
 */
export function trialEditsShort(trialEditsRemaining: number | null): string | null {
  if (trialEditsRemaining == null) return null;
  if (trialEditsRemaining <= 0) return "No free edits left";
  return `Free on your trial: ${trialEditsRemaining} left`;
}

/**
 * What a creator on a tier WITHOUT editing is told, where a price would go.
 * Names the tiers rather than saying "unavailable", so the card teaches the
 * rule in one read instead of being a door that does not open —
 * `PostEditRequestPanel`'s plan gate already says this in full sentences.
 */
export const EDIT_PLAN_GATE_SHORT = "On Pro and Max";

/** A door that must not open, and the page that actually unblocks it. */
export interface EditDoorBlock {
  /** The micro label on the card. Says the reason, not "unavailable". */
  readonly note: string;
  /** Where the creator can genuinely fix it. */
  readonly href: string;
}

/**
 * ⛳ SHOULD THE "Edit" DOOR OPEN AT ALL, given what the gate already knows?
 *
 * ═══ WHY THIS EXISTS: A REFUSAL AT THE END IS THE WORST PLACE FOR ONE ══════
 * An edit request is refused by `submitEditRequest` for five reasons. FOUR of
 * them are knowable before the creator picks anything — they are properties of
 * the ACCOUNT, and they are all on the gate the fork screen has already
 * fetched. The fifth (`NO_REFERENCE_VIDEO`) is a property of the POST and is
 * decided inside the flow, so it cannot be answered here and is handled by the
 * `assets` step instead.
 *
 * Routing an account that cannot possibly complete a request into five screens
 * of uploading and captioning, only to refuse it at Submit, is the failure this
 * function prevents. Told at the door, the same creator loses one click.
 *
 * ⚠️ THE DESTINATION HAS TO MATCH THE BLOCKER, or the door is honest and the
 * room is still wrong:
 *   PLAN_NOT_ELIGIBLE   /pricing  — the tier has no editing at all.
 *   TRIAL_EDIT_LIMIT    /pricing  — a trialing creator usually still HOLDS
 *                       credits; the thing that unblocks them is a plan, and
 *                       selling credits would be selling the wrong product.
 *   ACCOUNT_FROZEN      /credits  — money does not lift an operator hold, but
 *                       /credits is where the hold is explained, and
 *                       `CreditBalanceCard` deliberately renders NO top-up
 *                       button while frozen, so nobody is sold anything.
 *   INSUFFICIENT_CREDITS /credits — the one case where buying is the fix.
 *
 * `null` ⇒ the door opens. Derived from `evaluateEditRequestReadiness`'s
 * blocker token, never re-decided from the gate's raw fields, so the card and
 * the server cannot disagree about who is blocked.
 */
export function editDoorBlock(blocker: string | undefined): EditDoorBlock | null {
  switch (blocker) {
    case "PLAN_NOT_ELIGIBLE":
      return { note: EDIT_PLAN_GATE_SHORT, href: "/pricing" };
    case "TRIAL_EDIT_LIMIT":
      return { note: "No free edits left", href: "/pricing" };
    case "ACCOUNT_FROZEN":
      return { note: "Credits on hold", href: "/credits" };
    case "INSUFFICIENT_CREDITS":
      return { note: "Not enough credits", href: "/credits" };
    default:
      return null;
  }
}

export function trialEditsNote(trialEditsRemaining: number | null): string | null {
  if (trialEditsRemaining == null) return null;
  if (trialEditsRemaining <= 0) {
    return "You've used every free edit in your trial. Subscribe to send more.";
  }
  return (
    `Free while you're on trial: ${trialEditsRemaining} ` +
    `${trialEditsRemaining === 1 ? "edit" : "edits"} left, no credits taken.`
  );
}
