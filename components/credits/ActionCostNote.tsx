"use client";

/**
 * ActionCostNote — "what is this button about to cost me", on every surface
 * that charges.
 *
 * Owner, 2026-08-27, verbatim: *"you need to mention the cost of editing in
 * all these surfaces involvign sendign clips to be edited into a vieo, I dont
 * see a credit cost for anythign right now in the ui"*, then scoped: *"it
 * needs to be in the planning flow, posting flow, editor slideout, post
 * planner slideout when sending to editor, posting with boosted campaigns
 * becuase of autowarmup and posting cost"*. And, on the schedule control
 * specifically: *"for boosted campaigns on the post planner slideout button
 * for shceudlign post make sure the cost is there for if theyre posting"*.
 *
 * The planning flow already said it (`ComposerAssetsStep`'s toggle) and the
 * editor slideout already said it (`PostEditRequestPanel`'s button label).
 * Everything else charged in silence. This module is the ONE place the two
 * remaining sentences are written, so a fourth surface is a mount rather than
 * a fourth wording to keep in step.
 *
 * ═══ ⛔ EVERY NUMBER IS READ. NONE IS RESTATED. ════════════════════════════
 * Both figures arrive on the wire from `/api/credits/balance`, which resolves
 * them server-side as `priceCredits("PREMIUM_POST", 1)` and
 * `priceCredits("EDIT", 1)` against the versioned rate table
 * (app/api/credits/balance/route.ts). A literal `0.5` or `4` typed into a
 * component is a second price the rate table cannot move, and this repo has
 * been bitten by exactly that. `components/credits/SidebarCredits.tsx` is the
 * pattern being followed, down to the shared `credits()` pluraliser: a rate
 * table may price an action at exactly 1, and "1 credits" reads as a bug to
 * the person seeing it.
 *
 * ═══ SPEC Q8 IS STRUCTURAL HERE, NOT A CONDITION ANYBODY REMEMBERS ═════════
 * A creator outside the credit system (LITE/FREE) must never be shown a credit
 * figure, not even a zero, and ADMIN is never charged. Both fall out of the
 * `balance.metered` narrowing below: this component renders `null` for them,
 * so a caller cannot mount it wrong. It also renders `null` while the fetch is
 * in flight and on a failed one, for the same reason `SidebarCredits` does —
 * a price that flashes in late under a button somebody is already pressing is
 * worse than one that was never promised.
 *
 * ═══ ⚠️ A FLAT PER-POST NUMBER IS WRONG, AND THAT IS THE WHOLE POINT ═══════
 * `PREMIUM_POST` has been priced PER PLATFORM TARGET since rate table v3
 * (owner, 2026-08-12: *"0.5 credits for each platform so when they de-select
 * platforms to post on, it charges them less"*). `postCostCredits` on the wire
 * is therefore the PER-PLATFORM UNIT PRICE, not a post's total — the balance
 * route's own docblock says so — and a surface that renders it alone is
 * quoting the 1-platform floor to somebody posting to three. So
 * {@link PremiumPostCostNote} takes the selected platform count and states
 * BOTH the total and the rate it came from. A caller that genuinely cannot
 * know the count passes `null` and gets the per-platform rate alone, which is
 * true at every fan-out.
 *
 * `EDIT` does NOT multiply: one edit request is one charge however many
 * platforms the finished video eventually posts to. {@link EditCostNote} takes
 * no count for that reason.
 */
import { cn } from "@/lib/utils";
import { credits, useCreditBalance } from "@/components/credits/use-credit-balance";
import { EDITOR_CLAIM_WINDOW_NOTE } from "@/lib/editor/windows";

const NOTE = "text-control text-themed-dim";

/**
 * What handing this video to an editor costs.
 *
 * ⛳ THE REFUND HALF OF THE SENTENCE IS TRUE, AND IT WAS CHECKED BEFORE IT WAS
 * REPEATED HERE. `EDITOR_CLAIM_WINDOW_NOTE` (lib/editor/windows.ts:115)
 * promises "if no editor takes it within 24 hours, it is cancelled and your
 * credits come back". That refund is real and server-side:
 * `sweepUnclaimedRequests` flips the row and calls `refundEditRequestCredits`
 * (lib/editor/request-sweep.ts:150), and the sweep is genuinely scheduled —
 * `cron.schedule("*&#47;5 * * * *", …)` under the `housekeeping` role in
 * worker/index.ts:5866, pinned by worker/__tests__/edit-request-sweep-cron.test.ts.
 * The creator's own Cancel path refunds too (lib/editor/requests.ts:2270).
 * Propagating a promise the server did not keep is the one thing this note
 * must not do, so the trace is recorded rather than re-run every time.
 */
export function EditCostNote({
  className,
  testId = "edit-cost-note",
  withClaimWindow = true,
}: {
  readonly className?: string;
  readonly testId?: string;
  /** Drop the refund sentence where the surface already carries it. */
  readonly withClaimWindow?: boolean;
}) {
  const { balance } = useCreditBalance();
  if (!balance?.metered) return null;

  return (
    <p className={cn(NOTE, className)} data-testid={testId}>
      Costs {credits(balance.editCostCredits)}, taken when it is sent.
      {withClaimWindow ? ` ${EDITOR_CLAIM_WINDOW_NOTE}` : ""}
    </p>
  );
}

/**
 * What SCHEDULING this post costs, on a UGC Deal that is on the partner rail.
 *
 * ═══ ⚠️ TWO PREDICATES, AND COLLAPSING THEM MISPRICES THE BUTTON ═══════════
 * `partnerRail` and `boostLive` are NOT the same question, and the difference
 * is money:
 *
 *   partnerRail   `isPartnerRailCampaign(deal)` — BOOSTED, **or** boost
 *                 requested and not yet actioned. This is the DISPLAY
 *                 predicate every boosted surface reads (five got it wrong and
 *                 were fixed in 725768c43), and it decides whether this note
 *                 is rendered at all. ⛔ Never `fulfilment === "BOOSTED"`.
 *   boostLive     `fulfilment === CAMPAIGN_FULFILMENT.BOOSTED` — and this is
 *                 what decides whether a CHARGE happens, because it is
 *                 literally the server's gate: `POST /api/posts` computes
 *                 `postCampaignBoosted = postCampaign?.fulfilment ===
 *                 CAMPAIGN_FULFILMENT.BOOSTED` and stamps
 *                 `stampedPremiumRail = postCampaignBoosted`
 *                 (app/api/posts/route.ts:453-456). A deal whose boost is
 *                 still PENDING therefore posts on the free API rail and is
 *                 charged NOTHING, however boosted it looks.
 *
 * So a PENDING deal gets the note, and the note says it is free FOR NOW and
 * what it will cost once the boost activates. Quoting a price on a post the
 * server will not charge for is exactly as wrong as quoting nothing on one it
 * will.
 */
/**
 * The ONE formula for what a boosted post costs, so the sentence and the
 * button label can never quote two different numbers.
 *
 * ⛔ `unitCredits` is ALWAYS `balance.postCostCredits` — i.e. the wire's
 * `priceCredits("PREMIUM_POST", 1)`. Nothing here restates a rate.
 *
 * Floored at one platform for the same reason `evaluatePremiumRailOffer`
 * floors it: a momentarily empty selection must show a real rate, not 0.
 * `null` in means "the surface cannot know the count yet" and gets `null`
 * back, which is the caller's cue to quote the per-platform rate alone.
 */
export function premiumPostTotalCredits(
  unitCredits: number,
  platformCount: number | null,
): number | null {
  if (platformCount === null) return null;
  return unitCredits * Math.max(1, Math.trunc(platformCount));
}

/**
 * The price ON the control that spends it, as a label suffix.
 *
 * Owner, twice, and the second time because the first fix landed only as the
 * sentence ABOVE the button: *"On boosted campaigns the schedule button on the
 * planner slide out should mention the credits. I don't understand why this is
 * not fixed yet. I already told you about this"*.
 *
 * Deliberately the SAME shape and separator as
 * `SendClipsToEditorButton`'s "Send to editors · 4 credits" rather than a
 * second idiom. The number is this post's REAL total (per-platform unit ×
 * selected platforms), not the 1-platform floor.
 *
 * ⚠️ `boostLive` false renders NOTHING. A pending boost posts on the free API
 * rail (`app/api/posts/route.ts` stamps the rail from `fulfilment ===
 * BOOSTED`), so a figure on that button would be a charge the server never
 * takes. Spec Q8 and ADMIN fall out of the `metered` narrowing, exactly as in
 * the notes above.
 */
export function PremiumPostCostSuffix({
  partnerRail,
  boostLive,
  platformCount,
  testId = "premium-post-cost-label",
}: {
  readonly partnerRail: boolean;
  readonly boostLive: boolean;
  readonly platformCount: number | null;
  readonly testId?: string;
}) {
  const { balance } = useCreditBalance();
  if (!partnerRail || !boostLive || !balance?.metered) return null;
  const total = premiumPostTotalCredits(balance.postCostCredits, platformCount);
  if (total === null) return null;
  return (
    // `ml-1` rather than a leading space: the button is a flex row, so a
    // leading text-node space collapses and the label reads "Post· 2 credits".
    <span data-testid={testId} className="font-mono nums ml-1">
      {"\u00b7 "}
      {credits(total)}
    </span>
  );
}

export function PremiumPostCostNote({
  partnerRail,
  boostLive,
  platformCount,
  chargedOnApproval = false,
  className,
  testId = "premium-post-cost-note",
}: {
  /** `isPartnerRailCampaign(deal)`. False renders nothing: a normal deal posts
   *  through the API for free on every plan, and a price on that would be a
   *  lie that also frightens people off the default. */
  readonly partnerRail: boolean;
  /** `fulfilment === "BOOSTED"` — is the boost actually live? See above. */
  readonly boostLive: boolean;
  /** How many platforms this post targets. `null` when the surface genuinely
   *  cannot know yet, which quotes the per-platform rate instead of a total. */
  readonly platformCount: number | null;
  /** True when this post is HELD (creator or brand approval), so the debit
   *  happens at approve, not at schedule — `POST /api/posts` passes
   *  `willPublish: !needsApproval` and a held post is not charged on create.
   *  Only the WHEN changes; the amount is the same either way. */
  readonly chargedOnApproval?: boolean;
  readonly className?: string;
  readonly testId?: string;
}) {
  const { balance } = useCreditBalance();
  if (!partnerRail || !balance?.metered) return null;

  const unit = balance.postCostCredits;
  const rate = `${credits(unit)} per platform`;

  if (!boostLive) {
    return (
      <p className={cn(NOTE, className)} data-testid={testId}>
        This UGC Deal&apos;s boost is still pending, so this post goes out on
        the normal rail and costs nothing. Once the boost is live, posting and
        auto-warmup cost {rate}.
      </p>
    );
  }

  const count = platformCount === null ? null : Math.max(1, Math.trunc(platformCount));
  const total = premiumPostTotalCredits(unit, platformCount);
  const taken = chargedOnApproval
    ? "taken when it is approved"
    : "taken when it is scheduled";

  return (
    <p className={cn(NOTE, className)} data-testid={testId}>
      Posting and auto-warmup cost <span className="font-mono nums">{rate}</span>
      {count === null || total === null ? (
        `, ${taken}.`
      ) : (
        <>
          {": "}
          <span className="font-mono nums">
            {credits(total)}
          </span>{" "}
          for the {count === 1 ? "1 platform" : `${count} platforms`} selected,
          {` ${taken}.`}
        </>
      )}
    </p>
  );
}
