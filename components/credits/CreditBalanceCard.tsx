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
import { useCallback, useEffect, useState } from "react";
import { Coins, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";

/** Mirrors `CreditBalanceResponse` in app/api/credits/balance/route.ts. */
export type CreditBalanceView =
  | { metered: false; plan: string }
  | {
      metered: true;
      plan: string;
      balanceCredits: number;
      monthlyAllotmentCredits: number;
      postCostCredits: number;
      editCostCredits: number;
      accountStatus: "ACTIVE" | "FROZEN";
      currentCycleKey: string | null;
      lowBalance: boolean;
    };

/** `1 credit` / `4 credits`. A hard-coded plural reads as a bug to the person
 *  who has exactly one left — the same helper the edit-request board uses. */
export function credits(n: number): string {
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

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
  const [balance, setBalance] = useState<CreditBalanceView | null>(provided ?? null);
  const [loading, setLoading] = useState(provided === undefined);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch("/api/credits/balance");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setBalance((await res.json()) as CreditBalanceView);
    } catch {
      // ⚠️ FAIL QUIET, NOT FAIL ZERO. Rendering "0 credits" on a failed fetch
      // would tell a creator with a full balance that they cannot post — a
      // worse lie than saying nothing. The server is the authority either way.
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (provided === undefined) void load();
  }, [provided, load]);

  useEffect(() => {
    if (provided !== undefined) setBalance(provided);
  }, [provided]);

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
        <span className="text-sm text-themed-muted">Loading your balance…</span>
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
        <span className="text-sm text-themed-muted">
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
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-500/15">
            <Coins className="h-5 w-5 text-blue-500" />
          </div>
          <div className="min-w-0">
            <p className="text-lg font-semibold text-themed">Unlimited credits</p>
            <p className="mt-0.5 text-sm text-themed-muted">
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
        alert ? "border-amber-500/40" : "border-themed",
        className,
      )}
      data-testid="credit-balance-card"
      aria-label="Hyper Credits balance"
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
            alert ? "bg-amber-500/15" : "bg-blue-500/15",
          )}
        >
          {frozen ? (
            <AlertTriangle className="h-5 w-5 text-amber-500" />
          ) : (
            <Coins className={cn("h-5 w-5", alert ? "text-amber-500" : "text-blue-500")} />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
            Hyper Credits
          </p>
          <p
            className="mt-0.5 text-2xl font-semibold leading-tight text-themed"
            data-testid="credit-balance-amount"
          >
            {credits(balance.balanceCredits)}
          </p>
          <p className="mt-1 text-sm text-themed-muted">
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
                {credits(balance.postCostCredits)} — top up to keep scheduling.
              </>
            ) : balance.lowBalance ? (
              <>
                Running low. A post costs {credits(balance.postCostCredits)} and an
                edit costs {credits(balance.editCostCredits)}.
              </>
            ) : (
              <>
                A post costs {credits(balance.postCostCredits)} across every
                platform, and an edit costs {credits(balance.editCostCredits)}.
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
      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div className="flex h-full flex-col justify-between rounded-xl border border-themed bg-black/5 p-3 dark:bg-white/5">
          <p className="text-themed-muted">Monthly allotment</p>
          <p className="mt-0.5 font-semibold text-themed">
            {credits(balance.monthlyAllotmentCredits)}
          </p>
        </div>
        <div className="flex h-full flex-col justify-between rounded-xl border border-themed bg-black/5 p-3 dark:bg-white/5">
          <p className="text-themed-muted">One post</p>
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
      <p className="mt-3 text-xs text-themed-dim">
        Unused credits roll over — next month&apos;s allowance is added on top of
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
