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
 *  • metered (PRO/MAX)  → balance + meter + "Get more credits".
 *  • unlimited (ADMIN)  → the word "Unlimited", NO number and NO top-up. The
 *    API deliberately sends no numeric field for this case and none is
 *    synthesised here: there is nothing to buy and nothing to plot.
 *  • not metered (LITE/FREE) → NOTHING. Owner spec Q8: a creator outside the
 *    credit system must never be shown a credit figure, not even a zero.
 *
 * ═══ WHY A FAILED FETCH RENDERS NOTHING (AND THE CARD OFFERS RETRY) ════════
 * The card is the surface a creator went looking at; an error with a Retry is
 * the honest answer there. This is persistent chrome on every page — a broken
 * "your balance didn't load" strip pinned above the profile row would follow
 * them around the whole app for one flaky request. It stays silent and the next
 * mount re-reads. What NEITHER may do is render a 0: the fail-zero lie tells a
 * creator with a full balance that they cannot post.
 *
 * ═══ FROZEN IS NOT A SHORTFALL ═════════════════════════════════════════════
 * A frozen account gets the danger treatment and NO top-up button, matching
 * CreditBalanceCard: money does not lift an operator freeze, so selling credits
 * there would take payment for work that still cannot be scheduled.
 */
import { useState } from "react";
import { Coins, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { startCreditTopup } from "@/components/credits/start-topup";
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
const LABEL = "text-[11px] font-semibold text-themed-dim";

export function SidebarCredits({
  balance: provided,
  collapsed = false,
  onError,
}: SidebarCreditsProps) {
  const { balance } = useCreditBalance(provided);
  const [busy, setBusy] = useState(false);

  // Defined ABOVE the plan branches because both the metered and the unlimited
  // readouts offer it — an admin can still top up (owner: "there should be a
  // buy credits button that goes to a page where I can buy credits"), even
  // though an admin is never charged for their own posting.
  const buy = async () => {
    if (busy) return;
    setBusy(true);
    // "create" is the closed-table token for /posts/create — where the creator
    // spends credits, and the sanest landing after checkout. The route owns the
    // URL; adding a "sidebar" token would mean touching the money route for a
    // return path that is already right.
    const res = await startCreditTopup("create");
    if (!res.ok) {
      setBusy(false);
      onError?.(res.error);
    }
    // On success the browser is already navigating to Stripe — leave `busy` set
    // so a second press cannot open a second checkout session mid-redirect.
  };

  const topUpButton = (
    <button
      type="button"
      onClick={() => void buy()}
      disabled={busy}
      data-testid="sidebar-credits-topup"
      className="mt-2 flex items-center gap-1 text-body-sm font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
      Get more credits
    </button>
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
          className="mt-1.5 font-mono text-[15px] leading-none text-themed"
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
          className="mt-2 h-1 w-full overflow-hidden bg-[var(--surface-hover)]"
          aria-hidden="true"
          data-testid="sidebar-credits-meter-unlimited"
        >
          <div className="h-full w-full bg-[var(--link)]" />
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

  if (collapsed) {
    // Sane degrade, not a clipped bar: the figure survives, the meter and the
    // button do not fit a 64px rail and are dropped rather than squeezed.
    return (
      <div
        className={cn(FRAME, "flex flex-col items-center gap-1 px-2 py-2.5")}
        data-testid="sidebar-credits"
        title={readout}
      >
        <Coins
          className="h-4 w-4 shrink-0"
          style={{ color: frozen || balance.lowBalance ? tone : undefined }}
          aria-hidden="true"
        />
        <span
          className="font-mono text-[10px] leading-none nums text-themed-muted"
          data-testid="sidebar-credits-amount"
        >
          {balance.balanceCredits}
        </span>
        <span className="sr-only">{readout}</span>
      </div>
    );
  }

  return (
    <div className={cn(FRAME, "px-4 py-3")} data-testid="sidebar-credits">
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
          className="font-mono text-[17px] font-medium leading-none nums text-themed"
          data-testid="sidebar-credits-amount"
        >
          {credits(balance.balanceCredits)}
        </p>
        {allotment && (
          <span className="font-mono text-[11px] leading-none nums text-themed-dim">
            / {allotment}
          </span>
        )}
      </div>

      {allotment && (
        <div
          className="mt-2 h-1 w-full overflow-hidden bg-[var(--surface-hover)]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={allotment}
          aria-valuenow={balance.balanceCredits}
          aria-label={readout}
          data-testid="sidebar-credits-meter"
        >
          <div
            className="h-full transition-[width] duration-state ease-state"
            style={{ width: `${filled}%`, background: tone }}
          />
        </div>
      )}

      {frozen ? (
        <p className="mt-2 text-body-sm text-themed-muted">
          Nothing can be scheduled while this account is on hold.
        </p>
      ) : (
        topUpButton
      )}
    </div>
  );
}
