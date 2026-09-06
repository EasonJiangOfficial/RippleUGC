"use client";

/**
 * The Hyper Credits balance surface (owner spec Q6/Q7/Q8).
 *
 * ═══ WHY THIS COMPONENT EXISTS ═════════════════════════════════════════════
 * Q6: *"the block must be visible BEFORE the user composes a post, not only
 * when they press Schedule."* The 402 the scheduling seam now returns is
 * honest, but it arrives after the creator has picked a video, chosen accounts
 * and written a caption. This card is the half of Q6 that happens first.
 *
 * ═══ Q8 — A LITE CREATOR MUST SEE NOTHING ══════════════════════════════════
 * "LITE isn't credit-metered at all." Not "sees a zero balance", not "sees a
 * disabled upsell" — nothing. So on `metered: false` this component returns
 * `null` and renders no DOM at all.
 *
 * That is enforced twice, and the second time is the one that matters:
 *   1. here, by the early `return null`;
 *   2. at the API, which sends `{ metered: false }` with NO numeric fields
 *      whatsoever (app/api/credits/balance/route.ts). There is literally no
 *      balance, price or allotment in the payload to render.
 *
 * `__tests__/CreditBalanceCard.test.tsx` asserts the absence by querying for
 * the strings — "credit", "top up", the price, the balance — rather than by
 * inspecting the branch, because "the component returned null" and "the words
 * are not on screen" are different claims and only the second one is the
 * product requirement.
 *
 * ═══ WHAT IT DELIBERATELY DOES NOT DO ══════════════════════════════════════
 * It does not gate, disable or block anything. `debitCreditsInTx` is the only
 * authority on affordability (lib/credits/debit.ts:279) — a balance read here
 * can be stale by the time the user presses Schedule, and a client-side block
 * built on it would either lie or duplicate the server's rule. This is a
 * display, and the server refuses.
 */
import { Coins, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";
import {
  credits,
  useCreditBalance,
  type CreditBalanceView,
} from "@/components/credits/use-credit-balance";
import { useCountUp } from "@/components/credits/use-count-up";

// The view type, the pluraliser and the fetch now live in
// `use-credit-balance.ts` — the sidebar's compact block reads the same
// endpoint and must not carry a second copy of the fail-quiet rule. Re-exported
// here because every existing importer (tests, the visual fixtures, the pages)
// takes them from this module.
export {
  credits,
  type CreditBalanceView,
} from "@/components/credits/use-credit-balance";

export interface CreditBalanceCardProps {
  /**
   * Pre-fetched balance. Supply it to render synchronously (a server component
   * that already has the data, a test, the visual harness); omit it and the
   * card fetches `/api/credits/balance` itself.
   */
  balance?: CreditBalanceView | null;
  /** Where "Buy top-up credits" goes. */
  onBuyCredits?: () => void;
  className?: string;
}

export function CreditBalanceCard({
  balance: provided,
  onBuyCredits,
  className,
}: CreditBalanceCardProps) {
  // ⚠️ FAIL QUIET, NOT FAIL ZERO (enforced in the hook): rendering "0 credits"
  // on a failed fetch would tell a creator with a full balance that they cannot
  // post — a worse lie than saying nothing. The server is the authority anyway.
  const { balance, loading, failed, reload: load } = useCreditBalance(provided);

  /**
   * ═══ THE BIG FIGURE MOVES, IT DOES NOT SWAP ═══════════════════════════════
   * Owner, 2026-09-06: *"it needs to be live with an animatino"*, about all
   * three things that move the balance — a spend, a refund, and a Stripe
   * top-up. `SidebarCredits` has tweened since that ruling; this card did not,
   * and this is the card that matters MOST for the purchase leg:
   * `RETURN_PATHS` in app/api/credits/topup/route.ts sends every Stripe return
   * to `/posts/create`, which is the one page that renders this component
   * (app/posts/create/page.tsx:96). So a creator who had just paid watched the
   * 28px figure they were staring at snap from 42 to 542 while the 12px rail
   * beside it counted up — the two readouts disagreeing about whether anything
   * had happened, on the surface bought specifically to watch it happen.
   *
   * ⚠️ CALLED BEFORE THE `loading` / `failed` / Q8 EARLY RETURNS, and fed
   * `null` for every branch with no figure in it. React requires the
   * unconditional call; `null` rather than a stand-in `0` is the fail-quiet
   * rule carried through the display layer. A `null` origin SNAPS, so the
   * first paint after a page load never counts up from nothing.
   *
   * ⚠️ ONLY THE PRINTED FIGURE TWEENS. Every branch below — "out of credits",
   * "running low", the top-up button, `posts left` arithmetic — stays on
   * `balance.balanceCredits`, the server's number. A mid-tween value deciding
   * whether to sell somebody credits would flip the copy for 600ms.
   *
   * No `aria-live` and no `sr-only` twin: there is no live region here, so
   * nothing is re-announced during the tween and the settled figure is what a
   * reader reaches. A duplicate node would also make
   * `credit-balance-amount`'s exact `textContent` contract ambiguous.
   */
  const animated = useCountUp(
    balance && balance.metered ? balance.balanceCredits : null,
  );

  if (loading) {
    return (
      <div
        className={cn(
          "glass-panel flex items-center gap-3 rounded-2xl border border-themed p-4",
          className,
        )}
        data-testid="credit-balance-loading"
      >
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading your credit balance"
          size={14}
        />
        <span className="text-body-sm text-themed-muted">Loading your balance…</span>
      </div>
    );
  }

  if (failed) {
    return (
      <div
        className={cn(
          "glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-themed p-4",
          className,
        )}
        data-testid="credit-balance-error"
      >
        <span className="text-body-sm text-themed-muted">
          Your credit balance didn&apos;t load.
        </span>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }

  // ── ADMIN — UNMETERED BECAUSE IT IS NEVER CHARGED ────────────────────────
  // The opposite of the Q8 case below: not "this tier is outside the product"
  // but "this account cannot run out". Rendered so an admin walking the funnel
  // can see the credit surface instead of a blank space, WITHOUT inventing a
  // number — there is no balance to show and no top-up to sell.
  if (balance && !balance.metered && "unlimited" in balance) {
    return (
      <section
        className={cn("glass-panel rounded-2xl border border-themed p-5", className)}
        data-testid="credit-balance-card"
        aria-label="Hyper Credits balance"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]">
            <Coins className="h-5 w-5 text-[var(--color-primary)]" />
          </div>
          <div className="min-w-0">
            <p className="text-heading-3 text-themed">Unlimited credits</p>
            <p className="mt-1 text-body-sm text-themed-muted">
              Admin accounts are never charged, so posting and editing here
              never spend credits.
            </p>
          </div>
        </div>
      </section>
    );
  }

  // ── OWNER SPEC Q8 — LITE IS OUTSIDE THE CREDIT SYSTEM. RENDER NOTHING. ────
  // Not a zero, not a disabled state, not an upsell: a creator who is not
  // metered on credits must never be shown a credit.
  if (!balance || !balance.metered) return null;

  const frozen = balance.accountStatus === "FROZEN";
  const alert = frozen || balance.lowBalance;

  return (
    <section
      className={cn(
        "glass-panel rounded-2xl border p-5",
        alert
          ? "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)]"
          : "border-themed",
        className,
      )}
      data-testid="credit-balance-card"
      aria-label="Hyper Credits balance"
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
            alert
              ? "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]"
              : "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]",
          )}
        >
          {frozen ? (
            <AlertTriangle className="h-5 w-5 text-[var(--color-warning)]" />
          ) : (
            <Coins
              className={cn(
                "h-5 w-5",
                alert ? "text-[var(--color-warning)]" : "text-[var(--color-primary)]",
              )}
            />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <p className="font-mono text-micro uppercase text-themed-dim">
            Hyper Credits
          </p>
          <p
            className="mt-1.5 font-mono text-[28px] leading-none nums text-themed"
            data-testid="credit-balance-amount"
          >
            {/* `?? balance.balanceCredits` so a hook with nothing to say still
                renders the truth — see the `useCountUp` call above. */}
            {credits(animated ?? balance.balanceCredits)}
          </p>
          <p className="mt-2 text-body-sm text-themed-muted">
            {frozen ? (
              // An operator freeze is not a shortfall. Saying "top up" here
              // would take money for work that still cannot be scheduled.
              <>
                This account is on hold, so nothing can be scheduled right now.
                Contact support to lift it.
              </>
            ) : balance.balanceCredits < balance.postCostCredits ? (
              <>
                You&apos;re out of credits. A post costs{" "}
                {credits(balance.postCostCredits)} per platform. Top up to keep
                scheduling.
              </>
            ) : balance.lowBalance ? (
              <>
                Running low. A post costs {credits(balance.postCostCredits)} per
                platform and an edit costs {credits(balance.editCostCredits)}.
              </>
            ) : (
              /* ⛳ "PER PLATFORM", NOT "ACROSS EVERY PLATFORM" (fixed
                 2026-08-28). This sentence said the exact OPPOSITE of the rate
                 table: `PREMIUM_POST` has been priced PER PLATFORM TARGET
                 since v3 (owner, 2026-08-12: "0.5 credits for each platform so
                 when they de-select platforms to post on, it charges them
                 less"), so "0.5 credits across every platform" quoted a
                 four-platform post at a quarter of what it is charged. The
                 wire field is the UNIT — see the balance route's docblock and
                 components/credits/ActionCostNote.tsx. */
              <>
                A post costs {credits(balance.postCostCredits)} per platform,
                and an edit costs {credits(balance.editCostCredits)}.
              </>
            )}
          </p>
        </div>
      </div>

      {/*
        `justify-between` on each tile, not just `grid`: at 390px "Monthly
        allotment" wraps to two lines and "One post" does not, so top-aligned
        values landed on different baselines in the two tiles. Pinning the value
        to the bottom of the (grid-equalised) tile height keeps the two numbers
        on one line at every width. Caught in the 390px capture, not in review.
      */}
      <div className="mt-4 grid grid-cols-2 gap-3 text-body-sm">
        <div className="flex h-full flex-col justify-between rounded-xl border border-themed bg-black/5 p-3 dark:bg-white/5">
          <p className="text-themed-muted">Monthly allotment</p>
          <p className="mt-0.5 font-semibold text-themed">
            {credits(balance.monthlyAllotmentCredits)}
          </p>
        </div>
        <div className="flex h-full flex-col justify-between rounded-xl border border-themed bg-black/5 p-3 dark:bg-white/5">
          {/* The tile label names the UNIT the number is in. "One post" beside
              the per-platform rate was the same misquote as the sentence
              above — a post to four platforms costs four times this. */}
          <p className="text-themed-muted">One post, per platform</p>
          <p className="mt-0.5 font-semibold text-themed">
            {credits(balance.postCostCredits)}
          </p>
        </div>
      </div>

      {/* REVERSAL of owner spec Q2 (2026-07-31, owner verbatim: "make it
          rollover, including if they buy additional credits — I change my
          mind"). Credits no longer expire at cycle end; the monthly allowance
          is added ON TOP of whatever is left, and purchased credits roll over
          too. See lib/credits/cycle-driver.ts.

          This sentence sits where the balance is read because that is the only
          place the rule is not a surprise. It said the OPPOSITE until today —
          if you change the rollover policy, change this line in the same
          commit. */}
      <p className="mt-3 text-caption text-themed-dim">
        Unused credits roll over: next month&apos;s allowance is added on top of
        your balance.
      </p>

      {!frozen && alert ? (
        <Button
          className="mt-4 w-full"
          onClick={onBuyCredits}
          data-testid="credit-balance-buy"
        >
          Buy top-up credits
        </Button>
      ) : null}
    </section>
  );
}
