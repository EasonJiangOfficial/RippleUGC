"use client";

/**
 * The credit readout in the creator sidebar (owner: *"in the nav bar add the
 * credits bar and also getting more credits"*).
 *
 * The compact sibling of `CreditBalanceCard`: same endpoint, same fail-quiet
 * rule, same three states — via the shared `useCreditBalance` hook, so there is
 * exactly one client-side reader of `/api/credits/balance`. What differs is
 * VOLUME. The card explains the pricing model; this is chrome, so it says the
 * balance, how much of the month's allotment is left, and where to buy more.
 *
 * ═══ THE THREE STATES ══════════════════════════════════════════════════════
 *  • metered (PRO/MAX)  → balance + meter + what the next actions cost +
 *    "Get more credits".
 *  • unlimited (ADMIN)  → the word "Unlimited" and NO NUMBER — the API
 *    deliberately sends no numeric field for this case and none is synthesised
 *    here. It DOES carry the "Get more credits" link; see the note below.
 *  • not metered (LITE/FREE) → NOTHING. Owner spec Q8: a creator outside the
 *    credit system must never be shown a credit figure, not even a zero.
 *
 * ⚠️ THE ADMIN BRANCH SHOWS THE LINK, AND THIS DOCBLOCK USED TO DENY IT.
 * It read "NO number and NO top-up" long after the owner had reversed the
 * second half: *"there should be a buy credits button that goes to a page where
 * I can buy credits"* — an admin runs the marketplace and still buys packs for
 * accounts that are charged, even though their own posting never is. The code
 * has offered the link since then and
 * `__tests__/SidebarCredits.test.tsx` has pinned it; only the prose was stale,
 * which is the worst way for the two to disagree. The part that did NOT change,
 * and is still the load-bearing rule, is that no figure is invented for ADMIN:
 * the link goes to a PAGE, never to a checkout for a pack this account cannot
 * spend, and there is deliberately no `balanceCredits: Infinity`.
 *
 * ═══ WHAT THE NEXT ACTIONS COST, NOT JUST WHAT IS LEFT ═════════════════════
 * A balance is only actionable next to a price. "38 credits" answers nothing on
 * its own; "38 credits · post 2 · edit 4" says how many more posts there are.
 * Both figures are already on the wire (`postCostCredits` / `editCostCredits`,
 * server-resolved from the versioned rate table) and were being dropped on the
 * floor here — so this reads them rather than restating 2 and 4, which would go
 * stale the moment a rate version is appended.
 *
 * ═══ WHY A FAILED FETCH RENDERS NOTHING (AND THE CARD OFFERS RETRY) ════════
 * The card is the surface a creator went looking at; an error with a Retry is
 * the honest answer there. This is persistent chrome on every page — a broken
 * "your balance didn't load" strip pinned above the profile row would follow
 * them around the whole app for one flaky request. It stays silent and the next
 * mount re-reads. What NEITHER may do is render a 0: the fail-zero lie tells a
 * creator with a full balance that they cannot post.
 *
 * ═══ IT IS CHROME, SO IT SITS BELOW THE NAV — NOT ABOVE IT ════════════════
 * Owner, 2026-08-26, on the rail: *"looks too chunky"*. It was: a 17px mono
 * figure at font-medium, a full-bleed square saturated-blue meter, a 15px blue
 * text link, and four raw pixel sizes (10/11/15/17) that belonged to no scale.
 * Nothing in the rail around it is that loud, so a passive status readout
 * out-ranked the navigation it hangs under.
 *
 * Every size here now comes from the rail's OWN vocabulary, read off
 * components/layout/Sidebar.tsx rather than invented:
 *   • nav rows and the account name — `text-control` (1160, 1633)
 *   • card headings, meta and inline links — `text-label` (1382, 1414, 1443)
 *   • the inline blue link, verbatim — `text-label font-medium
 *     text-[var(--color-primary)] … hover:opacity-80` (1394)
 *   • the initials chip — `text-micro` (1625)
 * So the figure drops 17px→`text-control`, level with a nav row, and keeps its
 * rank through INK (full `text-themed` against muted neighbours) rather than
 * through size. That is the Linear discipline the redesign is built on.
 *
 * ═══ THE METER IS GONE. OWNER RULING, 2026-08-31 ══════════════════════════
 * The rail used to plot the balance against the month's allotment: a figure, a
 * `/ 190` denominator, and an `h-1` bar. The owner screenshotted it reading
 * **`500 credits / 190`** with the bar completely full and said: *"im not
 * really sure why it's out of 190, there should be no ceiling cap"*.
 *
 * They are right, and the defect is arithmetic rather than taste. The monthly
 * allotment is ADDED to whatever is left (spec Q2, reversed 2026-07-31) and
 * purchased credits stack on top of it, so the balance is not bounded by the
 * allotment and never was. A fraction whose numerator may freely exceed its
 * denominator measures nothing, and the bar it drives can only ever be full or
 * wrong — which is why both `142 / 100` and `500 / 190` read as broken. The
 * fix is not a bigger denominator; it is that there is no denominator.
 *
 * So: the balance is shown plainly. No `/ N`, no meter, and no full bar in the
 * ADMIN branch either (it existed only to keep the two branches symmetric).
 * `__tests__/SidebarCredits.test.tsx` was UPDATED to assert the new truth, not
 * deleted — the clamp case it used to pin is now the absence of a fraction.
 * What stays is the COST context, which is the half that makes a balance
 * actionable at all.
 *
 * ═══ FROZEN IS NOT A SHORTFALL ═════════════════════════════════════════════
 * A frozen account gets the danger treatment and NO top-up button, matching
 * CreditBalanceCard: money does not lift an operator freeze, so selling credits
 * there would take payment for work that still cannot be scheduled.
 */
import Link from "next/link";
import { Coins, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  INCLUDED_FOR_ADMINS,
  credits,
  isUnlimitedCredits,
  useCreditBalance,
  type CreditBalanceView,
} from "@/components/credits/use-credit-balance";
import { useCountUp } from "@/components/credits/use-count-up";

export interface SidebarCreditsProps {
  /** Pre-fetched balance (tests, harness). Omit and the block fetches itself. */
  balance?: CreditBalanceView | null;
  /** Icon-rail mode: an icon + the bare figure, no meter and no button. */
  collapsed?: boolean;
  /**
   * `creditUnlimited` off the plan endpoint. Either this OR the wire's
   * `unlimited: true` makes the readout say "Unlimited", so the rail is right
   * whichever of the two endpoints is first to know the account is an admin.
   */
  unlimited?: boolean;
  /** Surfaced by the sidebar's toast — this component owns no provider. */
  onError?: (message: string) => void;
}

/** Shared frame: a hairline rule separating the readout from the nav above. */
const FRAME = "border-t border-[var(--hairline)]";
const LABEL = "text-label font-medium text-themed-dim";

export function SidebarCredits({
  balance: provided,
  collapsed = false,
  unlimited: planUnlimited = false,
  onError,
}: SidebarCreditsProps) {
  const { balance } = useCreditBalance(provided);

  /**
   * ═══ THE FIGURE COUNTS DOWN WHEN IT IS SPENT ══════════════════════════════
   * Owner, 2026-09-06: *"there should be an animation of the number of credits
   * going down"* — the same report that named the stale readout this rail was
   * showing (see `components/credits/credits-changed.ts`). Now that a spend
   * actually reaches the hook, the number MOVES, and a bare swap from 500 to
   * 498 is the one thing a creator watching for a charge can miss.
   *
   * ⚠️ CALLED BEFORE EVERY EARLY RETURN, and fed `null` for each branch that
   * shows no figure — loading, failed, ADMIN ("Unlimited" is a word), and the
   * Q8 non-metered creator. React requires the unconditional call; passing
   * `null` rather than a stand-in `0` is what keeps the fail-quiet rule intact
   * through the display layer. `useCountUp` never invents a number, and a
   * `null` origin snaps rather than counting up from nothing — so the first
   * paint after a page load does not animate.
   *
   * BOTH RAILS ANIMATE. The collapsed icon rail shows the same figure in the
   * same state, and skipping it there would make the two disagree for 600ms on
   * a sidebar the creator can toggle mid-charge.
   */
  const animated = useCountUp(
    balance && balance.metered ? balance.balanceCredits : null,
  );

  // A LINK to /credits, not a checkout call. It used to open Stripe directly
  // for one fixed pack, which for a non-metered plan 403'd with "Your plan
  // doesn't use credits" — a button to nowhere. /credits shows the packs and
  // the sizing slider, and is reachable by every plan.
  const topUpButton = (
    <Link
      href="/credits"
      data-testid="sidebar-credits-topup"
      className="mt-2 flex items-center gap-1 text-label font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:opacity-80"
    >
      <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
      Get more credits
    </Link>
  );

  // Loading and failed both render nothing — see the header. `balance` is null
  // in both cases, so one guard covers them.
  const adminUnlimited = isUnlimitedCredits(balance, planUnlimited);
  if (!balance && !adminUnlimited) return null;

  if (adminUnlimited || (balance && !balance.metered)) {
    // ── OWNER SPEC Q8 — LITE/FREE ARE OUTSIDE THE CREDIT SYSTEM. SILENCE. ──
    if (!adminUnlimited) return null;

    // ── ADMIN — never charged. A word, not a figure, and nothing to buy. ──
    return collapsed ? (
      <div
        className={cn(FRAME, "flex justify-center px-2 py-2.5")}
        data-testid="sidebar-credits"
        title={`Unlimited credits. ${INCLUDED_FOR_ADMINS}.`}
      >
        <Coins className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        <span className="sr-only">Unlimited credits. {INCLUDED_FOR_ADMINS}.</span>
      </div>
    ) : (
      <div className={cn(FRAME, "px-4 py-3")} data-testid="sidebar-credits">
        <span className={LABEL}>Credits</span>
        <p
          className="mt-1.5 font-mono text-control leading-none text-themed"
          data-testid="sidebar-credits-amount"
        >
          Unlimited
        </p>
        <p className="mt-1.5 text-label text-themed-dim" data-testid="sidebar-credits-admin-note">
          {INCLUDED_FOR_ADMINS}
        </p>
        {/* NO BAR. It existed only so the ADMIN branch stayed symmetric with
            the metered meter beside it; that meter is gone (owner ruling
            2026-08-31, see the header), and a lone decorative full bar under
            the word "Unlimited" measures nothing at all. */}
        {topUpButton}
      </div>
    );
  }

  // Unreachable at runtime (the block above returned for every other shape);
  // here so TypeScript narrows `balance` to the metered view.
  if (!balance || !balance.metered) return null;

  const frozen = balance.accountStatus === "FROZEN";
  const status = frozen ? "On hold" : balance.lowBalance ? "Low" : null;
  // Klein for the ordinary state (`--link`, not `--color-primary`: the latter is
  // overridden at runtime by lib/brand-theme.ts and a light brand colour can
  // drop this 1px bar under 3:1).
  const tone = frozen
    ? "var(--color-danger)"
    : balance.lowBalance
      ? "var(--color-warning)"
      : "var(--link)";

  // NO DENOMINATOR — see the header. Credits roll over and purchased credits
  // stack on top of the allotment, so the balance has no ceiling to be a
  // fraction of.
  //
  // ⚠️ TWO FIGURES, ON PURPOSE. `shown` is the tweening one and is rendered
  // ONLY where a human is looking at it; `readout` and every `sr-only` /
  // `title` string below stay on `balance.balanceCredits`, the real one. A
  // screen reader and a hover tooltip must never be handed a mid-animation
  // frame — an assistive reading of "499.5 credits" that was true for one
  // frame is worse than no animation at all. `?? balance.balanceCredits` so a
  // hook that has nothing to say still renders the truth.
  const shown = animated ?? balance.balanceCredits;
  const readout = credits(balance.balanceCredits);

  /**
   * What the next two actions cost. Read from the wire, never restated: these
   * are `priceCredits("PREMIUM_POST")` and `priceCredits("EDIT")` resolved
   * server-side from the versioned table the ledger charges against, so
   * appending a rate version moves this line with it.
   *
   * ⛳ THE UNIT IS PART OF THE PRICE. This read `Post 2 · Edit 4` — bare
   * numbers with nothing naming what they are — while it was an inline row on
   * a 240px rail, where a sentence would have wrapped to three lines under the
   * meter. Owner, 2026-08-26: "this should say the cost". That width argument
   * died when the costs moved into a FLOATING popover, which is sized by its
   * own content and not by the rail, so the unit fits and now ships.
   *
   * `credits()` rather than a hard-coded plural: a rate table can price an
   * action at exactly 1, and "1 credits" reads as a bug to the person seeing it.
   *
   * ⛳ ONE COST PER LINE, UNDER A "Costs:" LABEL (2026-08-31). The two prices
   * used to be one run joined by a middot, which the rail wrapped mid-phrase —
   * `Post 0.5 credits per` / `platform · Edit 4 credits`. Owner: *"this is
   * formatted weirdly have a costs: then under that each of the costs on
   * separate lines on hover over credits"*. The popover is sized by its own
   * content (`w-max`), so each line stays whole.
   *
   * ⛳ "PER PLATFORM" IS PART OF THE PRICE TOO (fixed 2026-08-28). This read
   * `Post 0.5 credits`, which is the PER-PLATFORM UNIT — not what a post
   * costs. `PREMIUM_POST` has been priced per platform target since rate table
   * v3, so a creator posting to four platforms is charged 2, four times the
   * figure this rail quoted them. The rail cannot know the fan-out (it is not
   * attached to any composer), so it does what `PremiumPostCostNote` does for
   * a `null` platform count: state the RATE, which is true at every fan-out,
   * rather than a total it cannot compute. Never re-add a bare unit here.
   *
   * ⛳ IT IS THE **BOOSTED** RAIL'S PRICE, AND IT SAYS SO (fixed 2026-09-05,
   * QA journey-03). The line read `Post 0.5 credits per platform` — the label
   * of an action, against the price of a DIFFERENT one. `postCostCredits` is
   * `priceCredits("PREMIUM_POST")`, the boosted rail's coupled warmup+post;
   * ordinary API posting is free on every plan and bounded by
   * `PLAN_LIMITS[plan].postsPerDay`, which is what /credits says two clicks
   * away on the same account. This rail is on EVERY creator screen, so the
   * mislabel quoted a price for the thing a creator does most, everywhere,
   * and contradicted the credits page. The free line ships beside it because
   * a price list that omits the free action is the same claim by silence.
   *
   * ⚠️ "PREMIUM" IS RETIRED VOCABULARY. Owner, 2026-09-05: only *"boosted UGC
   * deal"* and *"boosted posting"* — no premium anything. The wire field name
   * `postCostCredits` and the rate key `PREMIUM_POST` are unchanged on
   * purpose (renaming a wire contract in a copy fix makes the two
   * indistinguishable in a bug report — the balance route's docblock makes
   * that argument in full); what a creator READS is what changed.
   */
  const costLines = [
    `Boosted post ${credits(balance.postCostCredits)} per platform`,
    `Edit ${credits(balance.editCostCredits)}`,
    `Ordinary posting free`,
  ];
  const costs = `Costs:\n${costLines.join("\n")}`;
  const costsSpoken = `A boosted post costs ${credits(
    balance.postCostCredits,
  )} per platform, an edit costs ${credits(
    balance.editCostCredits,
  )}, and ordinary posting is free`;

  if (collapsed) {
    // Sane degrade, not a clipped bar: the figure survives, the meter and the
    // button do not fit a 64px rail and are dropped rather than squeezed.
    return (
      <div
        className={cn(FRAME, "flex flex-col items-center gap-1 px-2 py-2.5")}
        data-testid="sidebar-credits"
        title={`${readout}\n${costs}`}
      >
        <Coins
          className="h-4 w-4 shrink-0"
          style={{ color: frozen || balance.lowBalance ? tone : undefined }}
          aria-hidden="true"
        />
        <span
          className="font-mono text-micro leading-none nums text-themed-muted"
          data-testid="sidebar-credits-amount"
        >
          {shown}
        </span>
        <span className="sr-only">
          {readout}. {costsSpoken}.
        </span>
      </div>
    );
  }

  return (
    <div
      className={cn(FRAME, "group/credits relative px-4 py-3")}
      data-testid="sidebar-credits"
    >
      <div className="flex items-center justify-between gap-2">
        <span className={LABEL}>Credits</span>
        {status && (
          <span
            className="font-mono text-micro uppercase"
            style={{ color: tone }}
            data-testid="sidebar-credits-status"
          >
            {status}
          </span>
        )}
      </div>

      <div className="mt-1.5">
        <p
          className="font-mono text-control leading-none nums text-themed"
          style={frozen || balance.lowBalance ? { color: tone } : undefined}
          data-testid="sidebar-credits-amount"
        >
          {credits(shown)}
        </p>
      </div>

      {/* WHAT THE NEXT ACTIONS COST — a HOVER POPOVER, not a third line.
          Owner, 2026-08-26: "make it so the costs show up in a translucent
          black popup on a hover effect, make this more minimal". At rest the
          rail now carries balance, meter and the one action; the price list
          appears over the card only while pointing at it.

          Still rendered when FROZEN: a frozen account needs the prices it will
          face when the hold lifts, and this is a price list, not an offer.

          ⚠️ ACCESSIBILITY IS NOT OPTIONAL HERE. A CSS-only `group-hover` popup
          is invisible to a keyboard and to a screen reader, so the same text
          stays in the DOM unconditionally as `sr-only`, and the popover also
          shows on `focus-within`. The `sr-only` copy is the one that carries
          the spoken sentence; the visible chip is `aria-hidden`.

          `pointer-events-none` so the popover can never sit between the cursor
          and the top-up button underneath it. */}
      <div
        aria-hidden="true"
        data-testid="sidebar-credits-costs"
        className={cn(
          // `w-max` rather than `inset-x-2`: the box is sized by its longest
          // line, which is what keeps "Post 0.5 credits per platform" whole in
          // a 240px rail. `max-w-[calc(100vw-2rem)]` is the only ceiling, so it
          // cannot run off a 390px viewport.
          "pointer-events-none absolute bottom-full left-2 z-20 mb-1.5",
          "w-max max-w-[calc(100vw-2rem)]",
          "rounded-md bg-[var(--scrim)] px-2.5 py-2",
          "font-mono text-label nums text-[var(--scrim-label)]",
          "opacity-0 shadow-lg backdrop-blur-sm",
          "transition-opacity duration-state ease-state",
          "group-hover/credits:opacity-100 group-focus-within/credits:opacity-100",
        )}
      >
        <p className="leading-tight">Costs:</p>
        {costLines.map((line) => (
          <p key={line} className="leading-tight">
            {line}
          </p>
        ))}
      </div>
      <span className="sr-only">{costsSpoken}</span>

      {frozen ? (
        <p className="mt-2 text-label text-themed-muted">
          Nothing can be scheduled while this account is on hold.
        </p>
      ) : (
        topUpButton
      )}
    </div>
  );
}
