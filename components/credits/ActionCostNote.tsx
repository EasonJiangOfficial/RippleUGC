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
 * The figure arrives on the wire from `/api/credits/balance`, which resolves
 * it server-side as `priceCredits("EDIT", 1)` against the versioned rate table
 * (app/api/credits/balance/route.ts). A literal `0.5` or `4` typed into a
 * component is a second price the rate table cannot move, and this repo has
 * been bitten by exactly that. `components/credits/SidebarCredits.tsx` is the
 * pattern being followed, down to the shared `credits()` pluraliser: a rate
 * table may price an action at exactly 1, and "1 credits" reads as a bug to
 * the person seeing it.
 *
 * ═══ SPEC Q8 IS STRUCTURAL HERE, NOT A CONDITION ANYBODY REMEMBERS ═════════
 * A creator outside the credit system (LITE/FREE) must never be shown a credit
 * figure, not even a zero, and ADMIN is never charged. LITE/FREE fall out of
 * the `balance.metered` narrowing below and render `null`; ADMIN (2026-10-12)
 * renders "Included for admins" with no figure, so the cost slot is not
 * silently blank on the one account that walks the whole funnel. It also renders `null` while the fetch is
 * in flight and on a failed one, for the same reason `SidebarCredits` does —
 * a price that flashes in late under a button somebody is already pressing is
 * worse than one that was never promised.
 *
 * ═══ EDITING ONLY SINCE 2026-10-21 ═══════════════════════════════════════
 * Credits pay for edits from Ripple editors and nothing else. Posting is free,
 * so {@link EditCostNote} is the one live note; the two posting notes below
 * render nothing.
 */
import { cn } from "@/lib/utils";
import {
  INCLUDED_FOR_ADMINS,
  credits,
  isUnlimitedCredits,
  useCreditBalance,
} from "@/components/credits/use-credit-balance";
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
  videoCount = 1,
}: {
  readonly className?: string;
  readonly testId?: string;
  /** Drop the refund sentence where the surface already carries it. */
  readonly withClaimWindow?: boolean;
  readonly videoCount?: number;
}) {
  const { balance } = useCreditBalance();
  // ADMIN is never charged: say so instead of going silent, with NO figure.
  if (isUnlimitedCredits(balance)) {
    return (
      <p className={cn(NOTE, className)} data-testid={testId}>
        {INCLUDED_FOR_ADMINS}.
      </p>
    );
  }
  if (!balance?.metered) return null;

  return (
    <p className={cn(NOTE, className)} data-testid={testId}>
      Costs {credits(balance.editCostCredits * videoCount)}, taken when it is sent.
      {withClaimWindow ? ` ${EDITOR_CLAIM_WINDOW_NOTE}` : ""}
    </p>
  );
}

/**
 * ⛔ RETIRED 2026-10-21. Owner: *"disable the credits system except for
 * editing"* / *"boosted posting no longer exists"*. Posting costs no credits
 * on any rail, so these two render NOTHING. They keep their props so the
 * composer and planner keep compiling until they drop the mounts.
 */
export { premiumPostTotalCredits } from "@/lib/credits/premium-post-cost";

export function PremiumPostCostSuffix(_props: {
  readonly partnerRail: boolean;
  readonly boostLive: boolean;
  readonly platformCount: number | null;
  readonly selectedCount?: number;
  readonly testId?: string;
}) {
  return null;
}

export function PremiumPostCostNote(_props: {
  readonly selectedCount?: number;
  readonly partnerRail: boolean;
  readonly boostLive: boolean;
  readonly platformCount: number | null;
  readonly chargedOnApproval?: boolean;
  readonly className?: string;
  readonly testId?: string;
}) {
  return null;
}
