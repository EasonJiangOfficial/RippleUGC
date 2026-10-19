"use client";

/**
 * ⛳ WHICH RAIL DOES *THIS* POST GO OUT ON — the one control, and the one
 * explanation, shared by every compose surface.
 *
 * Owner, 2026-08-29, verbatim: *"for boosted camapigns they should be able to
 * post normally with api or boosted, with boosted posting being defualt on
 * toggle, nomral campagins can only post normally"* and *"have the boosted and
 * normal toggle on the posting and planning flow aswell as the post planner
 * slideout"*.
 *
 * The server side of this shipped first (`stampPremiumRail` /
 * `resolvePublishRouting`, lib/plan/publish-routing.ts); the surfaces were
 * still hard-coding `premiumRail = campaignBoosted`, so nobody was ever asked.
 * This is the asking.
 *
 * ═══ THE TABLE, AND WHY THE NORMAL DEAL RENDERS NO CONTROL ═════════════════
 * There are TWO states, not three: the pending-boost state was deleted on
 * 2026-08-31, so this reads `fulfilment` and nothing else.
 *   BOOSTED deal   the segmented control, defaulting to BOOSTED. Both rails
 *                  work, and both are on screen.
 *   NORMAL deal    no control. The boosted rail is not merely unselected, it
 *                  is unreachable (`PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`), and a
 *                  dead segment advertises a product the person cannot buy
 *                  from this screen.
 *
 * The deal page follows the same rule: normal deals keep the separate boost
 * purchase panel, but do not render an unusable Boosted rail or preview.
 *
 * ═══ THE SECOND OWNER REQUEST IS THE SAME STORY, NOT A SECOND NOTICE ═══════
 * *"add in the ui somewhere for normal campaigns auto posting only should be
 * done with warmed up accounts, and for newer accounts to use autoposting and
 * warmup use boosted campaings"*. Warm-up is not a separate thing that happens
 * to be missing: `PREMIUM_POST` is ONE COUPLED ACTION (owner 2026-08-08), so
 * "normal posting" structurally means "no warm-up". `postRailCost` returns that
 * as `warmupIncluded` and this file RENDERS the field rather than deciding it.
 *
 * TONE IS DELIBERATE. A normal deal on an established account is the correct,
 * free, ordinary case — so this is a muted line of advice next to the control,
 * never a warning colour, a border, an icon or a wash.
 */
import {
  SegmentedTabs,
  type SegmentedTabOption,
} from "@/components/dashboard/RangeControls";
import { postRailCost, type PostRail } from "@/lib/credits/premium-post-cost";
import { cn } from "@/lib/utils";
import Link from "next/link";
import {
  BOOSTED_DEAL_TOP_UP_ACTION,
  boostedDealUncoveredMessage,
  type BoostedUncoveredReason,
} from "@/lib/plan/boosted-campaigns";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";

const NOTE = "text-control text-themed-dim";

/**
 * THE ONE PARAGRAPH. Written once and mounted from both compose surfaces so
 * the advice cannot drift into two versions that disagree.
 *
 * The only variation is the way OUT, because it differs by where the reader is
 * standing: on a boosted deal the fix is one switch away; on a normal deal it
 * is a different deal. Everything before that clause is identical text.
 */
export function NormalRailWarmupNote({
  canSwitchToBoosted,
  className,
  testId = "normal-rail-warmup-note",
}: {
  /** Is a boosted rail one toggle away on THIS screen? */
  readonly canSwitchToBoosted: boolean;
  readonly className?: string;
  readonly testId?: string;
}) {
  // ⛳ THE CLAIM IS READ, NOT ASSERTED. `warmupIncluded` is a returned field of
  // the shared cost helper (`PREMIUM_POST` is one coupled action, so a normal
  // post structurally has no warm-up). If that coupling is ever broken, this
  // note retires itself instead of shipping a sentence that became false.
  if (postRailCost({ rail: "NORMAL", unitCredits: 0, platformCount: null })
      .warmupIncluded) {
    return null;
  }
  return (
    <p data-testid={testId} className={cn(NOTE, "text-start", className)}>
      Non-phone posting is free, and warmup is not included, so it works best
      on accounts that already post regularly.{" "}
      {canSwitchToBoosted
        ? "For a newer account, pick Boosted, and it is warmed up before each post."
        : "For a newer account, use a boosted UGC deal instead, because those warm the account up with each post."}
    </p>
  );
}

/**
 * ⛳ BOOSTED POSTING IS PAUSED ON THIS DEAL (owner 2026-10-19). The server's
 * own sentence and both ways out, as links: the deal page holds the switch of
 * the whole UGC deal to normal posting, and the second link is the upgrade
 * (the plan reason) or the top-up (an unpaid monthly charge).
 */
export function BoostedDealUncoveredNotice({
  dealId,
  reason = null,
  className,
}: {
  readonly dealId: string;
  readonly reason?: BoostedUncoveredReason | null;
  readonly className?: string;
}) {
  const second = reason === "UNPAID" ? BOOSTED_DEAL_TOP_UP_ACTION : PLAN_UPGRADE_ACTION;
  return (
    <div data-testid="boosted-deal-uncovered" role="status" className={cn("space-y-1", className)}>
      <p className="text-control text-[var(--color-danger)]">{boostedDealUncoveredMessage(reason)}</p>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-control">
        <Link href={`/campaigns/${dealId}`} data-testid="boosted-deal-uncovered-switch" className="font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]">
          Switch this UGC deal to normal posting
        </Link>
        <Link href={second.href} data-testid="boosted-deal-uncovered-upgrade" className="font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]">
          {second.label}
        </Link>
      </p>
    </div>
  );
}

/**
 * ⛳ BOTH RAILS ON SCREEN, ONE OF THEM PICKED — not a switch.
 *
 * Owner, 2026-08-31, verbatim: *"This is not the type of toggle I want. I want
 * a toggle between boosted and normal posting. It should not be like a switch
 * toggle. It should just be like both of them are there and then you switch
 * between them"*.
 *
 * This shipped first as a `ui/Toggle` labelled "Boosted posting", which says
 * *boosted: on or off* and so makes normal posting the ABSENCE of a thing
 * rather than a choice. They are two rails a creator picks between, and the
 * control has to show both.
 *
 * ⚠️ THE PATTERN IS NOT NEW HERE. The UGC deal page (app/campaigns/[id],
 * `ACCOUNT_RAIL_OPTIONS`) already renders exactly this strip over exactly these
 * two rails, on the SHARED `SegmentedTabs`. Same component, same labels, same
 * order, so the two cannot drift into two vocabularies for one decision. The
 * one difference is `radio`: the deal page's strip is a `role="group"` of
 * `aria-pressed` buttons with no arrow-key movement, which is a filter's
 * shape, not a one-of-N choice's. See the `radio` prop's own note.
 *
 * The VALUES are `PostRail`, so the control is the rail, with no mapping layer
 * between what is on screen and what is stamped.
 */
const RAIL_OPTIONS: ReadonlyArray<SegmentedTabOption<PostRail>> = [
  // `accent`: the SELECTED boosted segment wears the product's boosted blue.
  // Only this one takes it — see `SegmentedTabOption.accent`.
  { value: "BOOSTED", label: "Boosted", accent: true },
  { value: "NORMAL", label: "Normal posting" },
];

/**
 * The rail control plus its explanation. Renders the note ALONE wherever there
 * is nothing to choose, so a normal deal still gets the guidance the owner
 * asked for without a dead switch above it.
 */
export function PostRailChoice({
  boostLive,
  rail,
  onRailChange,
  className,
  testId = "post-rail-toggle",
  uncoveredDealId = null,
  uncoveredReason = null,
}: {
  /** `Campaign.fulfilment === BOOSTED` — the same test the server stamps with. */
  readonly boostLive: boolean;
  /**
   * ⛳ OWNER 2026-10-19. The deal id when the plan no longer covers Boosted
   * posting on this boosted deal. Picking Boosted then shows why, with both
   * ways out (switch the deal to normal posting on its page, or upgrade). The
   * server refuses the save with the same sentence.
   */
  readonly uncoveredDealId?: string | null;
  /** Why it is uncovered: the plan (upgrade) or an unpaid monthly charge (top-up). */
  readonly uncoveredReason?: BoostedUncoveredReason | null;
  readonly rail: PostRail;
  readonly onRailChange: (next: PostRail) => void;
  readonly className?: string;
  readonly testId?: string;
}) {
  if (!boostLive) {
    return (
      <NormalRailWarmupNote canSwitchToBoosted={false} className={className} />
    );
  }

  // ⚠️ NO PRICE ON THESE LABELS, ON PURPOSE. `PremiumPostCostNote` mounts
  // directly BELOW this control on both compose surfaces and states the rate,
  // the total AND when it is taken — strictly more than a suffix here could —
  // and `PremiumPostCostSuffix` puts the figure on the button that spends it.
  // A third copy would be the same number three times on one screen. MOUNT
  // THIS WITH THAT NOTE: a surface showing the control and no price is not
  // finished.
  return (
    <div className={cn("space-y-1.5", className)} data-testid={testId}>
      <SegmentedTabs
        radio
        // ⛳ THE SAME EMPHASIS AS THE DEAL PAGE'S STRIP (owner, 2026-09-01:
        // *"make these toggles more noticible theyre too small and have no
        // color or differentiation"*). Both surfaces render this one decision,
        // so they take the one treatment or they drift into two.
        emphasis
        // ⛳ `w-fit`. `SegmentedTabs`' track is a block-level `flex`, so left
        // alone it stretches to the whole compose column and the two segments
        // sit in a wide empty trough. It has to be the width of the choice.
        className="w-fit"
        ariaLabel="Posting rail"
        options={RAIL_OPTIONS}
        value={rail}
        onChange={onRailChange}
        testIdPrefix={testId}
      />
      {/* ⛳ NO SUBTEXT ON THE BOOSTED SIDE (owner, 2026-09-01: *"also remove
          the subtext of 'the partner warms the account up and posts by
          hand'"*). It sat directly under the control and restated what the
          selected segment already says. The NORMAL side keeps its note,
          because that one is ADVICE the label does not carry: it says
          auto-warm-up is not included and what to do about a newer account.
          Nothing renders in the boosted case at all, so the `space-y-1.5`
          wrapper closes up rather than leaving the gap behind. */}
      {rail === "NORMAL" && (
        <NormalRailWarmupNote canSwitchToBoosted className="ps-2" />
      )}
      {rail === "BOOSTED" && uncoveredDealId && (
        <BoostedDealUncoveredNotice dealId={uncoveredDealId} reason={uncoveredReason} className="ps-2" />
      )}
    </div>
  );
}

/**
 * ⛳ THE ACCOUNT LIST FOLLOWS THE TOGGLE — the copy, written once here beside
 * the control that causes it (owner, 2026-08-31, verbatim: *"The account list
 * should switch because boosted campaigns could have a different amount of
 * accounts or different accounts connected than the normal posting"*).
 *
 * The FILTERING lives at each surface's existing account filter, because that
 * is the point that already knows the rail. The two surfaces share no account
 * component, so what is shared is this: the SENTENCES. A boosted deal's two
 * rails hold genuinely different handles, so the same fact gets explained the
 * same way in the planner slide-out and in the composer, or it gets explained
 * two ways and one of them goes stale.
 */

/**
 * What happened to the picks when the rail flipped.
 *
 * ⚠️ IT ALWAYS HAPPENS, AND THAT IS WHY IT IS SAID OUT LOUD. The rails are
 * disjoint (`accountMatchesRail`), so nothing can be carried across: three
 * chosen API handles are simply not targets on the boosted rail. Silently
 * keeping them is the defect this whole feature exists to prevent — a post
 * publishing to an account the creator can no longer see on screen.
 */
export function railSwitchNotice(rail: PostRail): string {
  return rail === "BOOSTED"
    ? "Boosted posting uses the partner's accounts, so your picks moved to those."
    : "Normal posting uses your own connected accounts, so your picks moved to those.";
}

/**
 * The rail is empty. Says WHICH rail and what to do, because the fix differs:
 * a creator connects their own account, but only the Ripple team can add a
 * partner handle, so offering "Connect an account" on the boosted rail would be
 * a false affordance.
 */
export function emptyRailNotice(rail: PostRail): string {
  return rail === "BOOSTED"
    ? "No boosted accounts on this UGC deal yet. The Ripple team sets the partner handles up, so ask them to add one, or pick Normal posting to use your own accounts."
    : "No accounts of your own on this UGC deal yet. Non-phone posting needs your connected account, so connect one, or pick Boosted to use the partner's accounts.";
}

/**
 * ⛳ NOTHING IS SELECTED AND SCHEDULE WAS PRESSED. Owner, 2026-08-31, verbatim:
 * *"if the user is posting with Boosted, don't allow them to schedule a post
 * unless they select the social media accounts. If they hit the schedule button
 * without selecting any social media accounts, it should tell them to select
 * some"*.
 *
 * ⚠️ THE REFUSAL ALREADY EXISTED AND IS ALREADY SERVER-SIDE — `createSchema`
 * in app/api/posts/route.ts declares
 * `accountIds: z.array(z.string()).min(1, "Select at least one account")`, so a
 * zero-target post has been a 400 on BOTH rails since long before this. What
 * was missing was not the rule, it was the ADVICE: "select at least one
 * account" is impossible instruction on a boosted deal that holds no partner
 * handles, because there is nothing on screen to select and only the Ripple
 * team can add one. This is the sentence, chosen by which of those two
 * situations the person is actually in.
 *
 * It reuses {@link emptyRailNotice} verbatim for the empty case rather than
 * writing a second explanation of the same fact, so the toast and the empty
 * list under it cannot end up telling the person two different things.
 */
export function noAccountsSelectedNotice({
  rail,
  railEmpty,
}: {
  /** The rail on screen, or null where the deal offers no choice. */
  readonly rail: PostRail | null;
  /** Are there zero accounts to pick from on that rail? */
  readonly railEmpty: boolean;
}): string {
  if (railEmpty && rail) return emptyRailNotice(rail);
  return "Select at least one account to schedule this post.";
}
