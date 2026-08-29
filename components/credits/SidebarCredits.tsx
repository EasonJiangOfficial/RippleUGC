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
 * The meter keeps production's `h-1` geometry (components/portfolio/
 * FormStepper.tsx:290) and gains the `rounded-full` track and fill that
 * components/community/LessonAttachmentSlot.tsx:90 uses — which is what stops
 * a 100%-filled bar reading as a slab in a 240px rail.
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
  credits,
  useCreditBalance,
  type CreditBalanceView,
} from "@/components/credits/use-credit-balance";

export interface SidebarCreditsProps {
  /** Pre-fetched balance (tests, harness). Omit and the block fetches itself. */
  balance?: CreditBalanceView | null;
  /** Icon-rail mode: an icon + the bare figure, no meter and no button. */
  collapsed?: boolean;
  /** Surfaced by the sidebar's toast — this component owns no provider. */
  onError?: (message: string) => void;
}

/** Shared frame: a hairline rule separating the readout from the nav above. */
const FRAME = "border-t border-[var(--hairline)]";
const LABEL = "text-label font-medium text-themed-dim";

export function SidebarCredits({
  balance: provided,
  collapsed = false,
  onError,
}: SidebarCreditsProps) {
  const { balance } = useCreditBalance(provided);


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
  if (!balance) return null;

  if (!balance.metered) {
    // ── OWNER SPEC Q8 — LITE/FREE ARE OUTSIDE THE CREDIT SYSTEM. SILENCE. ──
    if (!("unlimited" in balance)) return null;

    // ── ADMIN — never charged. A word, not a figure, and nothing to buy. ──
    return collapsed ? (
      <div
        className={cn(FRAME, "flex justify-center px-2 py-2.5")}
        data-testid="sidebar-credits"
        title="Unlimited credits"
      >
        <Coins className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        <span className="sr-only">Unlimited credits</span>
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
        {/* A FULL bar, not a missing one. The owner asked for a usage bar in
            the nav; rendering the metered branch's bar only would leave admin
            accounts with a bare word and an empty gap where every other plan
            shows a meter. Full is also the honest reading — an unlimited
            account is never depleted. It is deliberately NOT a progressbar
            role: there is no max to announce, so a screen reader gets the
            "Unlimited" text above instead of a meaningless 100%. */}
        <div
          className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]"
          aria-hidden="true"
          data-testid="sidebar-credits-meter-unlimited"
        >
          <div className="h-full w-full rounded-full bg-[var(--link)]" />
        </div>
        {topUpButton}
      </div>
    );
  }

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

  // Credits ROLL OVER (spec Q2, reversed 2026-07-31), so a balance can exceed
  // the month's allotment — the meter clamps at full rather than overflowing.
  const allotment =
    balance.monthlyAllotmentCredits > 0 ? balance.monthlyAllotmentCredits : null;
  const filled = allotment
    ? Math.min(100, Math.round((balance.balanceCredits / allotment) * 100))
    : 0;

  const readout = allotment
    ? `${credits(balance.balanceCredits)} of ${allotment} this month`
    : credits(balance.balanceCredits);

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
   * ⛳ "PER PLATFORM" IS PART OF THE PRICE TOO (fixed 2026-08-28). This read
   * `Post 0.5 credits`, which is the PER-PLATFORM UNIT — not what a post
   * costs. `PREMIUM_POST` has been priced per platform target since rate table
   * v3, so a creator posting to four platforms is charged 2, four times the
   * figure this rail quoted them. The rail cannot know the fan-out (it is not
   * attached to any composer), so it does what `PremiumPostCostNote` does for
   * a `null` platform count: state the RATE, which is true at every fan-out,
   * rather than a total it cannot compute. Never re-add a bare unit here.
   */
  const costs = `Costs: Post ${credits(
    balance.postCostCredits,
  )} per platform · Edit ${credits(balance.editCostCredits)}`;
  const costsSpoken = `A premium post costs ${credits(
    balance.postCostCredits,
  )} per platform, an edit costs ${credits(balance.editCostCredits)}`;

  if (collapsed) {
    // Sane degrade, not a clipped bar: the figure survives, the meter and the
    // button do not fit a 64px rail and are dropped rather than squeezed.
    return (
      <div
        className={cn(FRAME, "flex flex-col items-center gap-1 px-2 py-2.5")}
        data-testid="sidebar-credits"
        title={`${readout}: ${costs}`}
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
          {balance.balanceCredits}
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

      <div className="mt-1.5 flex items-baseline justify-between gap-2">
        <p
          className="font-mono text-control leading-none nums text-themed"
          data-testid="sidebar-credits-amount"
        >
          {credits(balance.balanceCredits)}
        </p>
        {allotment && (
          <span className="font-mono text-label leading-none nums text-themed-dim">
            / {allotment}
          </span>
        )}
      </div>

      {allotment && (
        <div
          className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={allotment}
          aria-valuenow={balance.balanceCredits}
          aria-label={readout}
          data-testid="sidebar-credits-meter"
        >
          <div
            className="h-full rounded-full transition-[width] duration-state ease-state"
            style={{ width: `${filled}%`, background: tone }}
          />
        </div>
      )}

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
          "pointer-events-none absolute inset-x-2 bottom-full z-20 mb-1.5",
          "rounded-md bg-[var(--scrim)] px-2.5 py-1.5",
          "font-mono text-label leading-none nums text-[var(--scrim-label)]",
          "opacity-0 shadow-lg backdrop-blur-sm",
          "transition-opacity duration-state ease-state",
          "group-hover/credits:opacity-100 group-focus-within/credits:opacity-100",
        )}
      >
        {costs}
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
