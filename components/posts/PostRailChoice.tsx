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
 * ═══ THE TABLE, AND WHY THE NORMAL DEAL RENDERS NO SWITCH ══════════════════
 *   BOOSTED deal, boost LIVE   toggle, defaulting to BOOSTED. Both rails work.
 *   BOOSTED deal, boost PENDING  no toggle. `POST /api/posts` stamps the rail
 *                              from `fulfilment === BOOSTED`, so a pending deal
 *                              posts on the free API rail whatever is sent — a
 *                              switch there would be a control with no effect.
 *   NORMAL deal                no toggle. The boosted rail is not merely
 *                              unselected, it is unreachable
 *                              (`PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`), and a
 *                              disabled switch advertises a product the person
 *                              cannot buy from this screen.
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
import { Toggle } from "@/components/ui/Toggle";
import { postRailCost, type PostRail } from "@/lib/credits/premium-post-cost";
import { cn } from "@/lib/utils";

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
      Normal posting publishes through the API. It is free, and auto-warm-up is
      not included, so it works best on accounts that already post regularly.{" "}
      {canSwitchToBoosted
        ? "For a newer account, turn boosted posting on, and it is warmed up before each post."
        : "For a newer account, use a boosted UGC deal instead, because those warm the account up with each post."}
    </p>
  );
}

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
}: {
  /** `Campaign.fulfilment === BOOSTED` — the same test the server stamps with. */
  readonly boostLive: boolean;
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

  // ⚠️ NO PRICE ON THIS LABEL, ON PURPOSE. `PremiumPostCostNote` mounts
  // directly BELOW this control on both compose surfaces and states the rate,
  // the total AND when it is taken — strictly more than a suffix here could —
  // and `PremiumPostCostSuffix` puts the figure on the button that spends it.
  // A third copy would be the same number three times on one screen. MOUNT
  // THIS WITH THAT NOTE: a surface showing the switch and no price is not
  // finished.
  return (
    <div className={cn("space-y-1.5", className)}>
      <Toggle
        checked={rail === "BOOSTED"}
        onChange={(next) => onRailChange(next ? "BOOSTED" : "NORMAL")}
        label="Boosted posting"
        description="The partner warms the account up and posts by hand."
        testId={testId}
      />
      {rail === "NORMAL" && (
        <NormalRailWarmupNote canSwitchToBoosted className="ps-2" />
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
    ? "No boosted accounts on this UGC deal yet. The Ripple team sets the partner handles up, so ask them to add one, or switch boosted posting off to use your own accounts."
    : "No accounts of your own on this UGC deal yet. Normal posting publishes through the API, so connect one, or turn boosted posting back on to use the partner's accounts.";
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
